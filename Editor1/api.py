"""Local API for reviewing and correcting completed CWap segmentations."""

from __future__ import annotations

from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.environ.get("CAPP_DATA", ROOT / "Data")).resolve()
APP_DIR = Path(__file__).resolve().parent
RUNNER = APP_DIR / "correction_pipeline.py"
DIST = APP_DIR / "dist"

app = FastAPI(title="CWap Editor1", version="0.1.0")


class CorrectionRequest(BaseModel):
    remove_labels: list[int] = Field(min_length=1)


@contextmanager
def job_lock(job_id: str):
    lock_path = DATA / job_id / "output" / "Editor1" / ".lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def get_job_dir(job_id: str) -> Path:
    try:
        normalized = str(uuid.UUID(job_id))
    except (ValueError, AttributeError) as error:
        raise HTTPException(status_code=422, detail="Job ID must be a UUID.") from error
    return DATA / normalized


def require_file(path: Path, message: str) -> Path:
    if not path.is_file():
        raise HTTPException(status_code=404, detail=message)
    return path


def read_json(path: Path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return fallback


def read_name_maps(nifti_path: Path, output_dir: Path) -> dict[int, str]:
    names: dict[int, str] = {}
    cells_path = output_dir / "cells.json"
    cells = read_json(cells_path, {})
    if isinstance(cells, dict):
        for cell in cells.get("cells", []):
            try:
                names[int(cell["segmentationLabel"])] = str(cell["name"])
            except (KeyError, TypeError, ValueError):
                continue
    elif isinstance(cells, list):
        for cell in cells:
            try:
                names[int(cell["segmentationLabel"])] = str(cell["name"])
            except (KeyError, TypeError, ValueError):
                continue

    import nibabel as nib

    image = nib.load(str(nifti_path))
    for extension in image.header.extensions:
        if extension.get_code() != 6:
            continue
        try:
            metadata = json.loads(extension.get_content())
        except (TypeError, ValueError, NotImplementedError):
            continue
        cell_names = metadata.get("cellNames", {}) if isinstance(metadata, dict) else {}
        if isinstance(cell_names, dict):
            for label, name in cell_names.items():
                try:
                    names.setdefault(int(label), str(name))
                except (TypeError, ValueError):
                    continue

    locations = read_json(output_dir / "gltf" / "locations.json", [])
    if isinstance(locations, list):
        for cell in locations:
            try:
                label = int(cell["segmentationLabel"])
                mesh_name = str(cell["name"])
                if not names.get(label) or names[label].startswith("Cell "):
                    names[label] = mesh_name
            except (KeyError, TypeError, ValueError):
                continue
    return names


def correction_path(job_dir: Path) -> Path:
    return job_dir / "output" / "Editor1" / "correction.json"


def correction_status(job_dir: Path) -> dict:
    return read_json(correction_path(job_dir), {"status": "idle"})


def model_file(job_dir: Path, corrected: bool = False) -> Path:
    if corrected:
        return job_dir / "output" / "gltf.Cor" / "aligned.gltf"
    return job_dir / "output" / "gltf" / "aligned.gltf"


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    job_dir = get_job_dir(job_id)
    output_dir = job_dir / "output"
    correction = correction_status(job_dir)
    corrected = correction.get("status") == "completed"
    nifti_path = require_file(
        output_dir / ("segCell.Cor.nii.gz" if corrected else "segCell.nii.gz"),
        "Job segmentation was not found.",
    )
    require_file(model_file(job_dir, corrected=corrected), "The current glTF model was not found for this job.")

    import nibabel as nib
    import numpy as np

    image = nib.load(str(nifti_path))
    if len(image.shape) != 3:
        raise HTTPException(status_code=422, detail="Job segmentation is not a 3D NIfTI volume.")
    volume = np.asanyarray(image.dataobj)
    values, counts = np.unique(volume, return_counts=True)
    names = read_name_maps(nifti_path, output_dir)
    labels = [
        {
            "label": int(label),
            "name": names.get(int(label), "Cell {}".format(int(label))),
            "voxelCount": int(count),
        }
        for label, count in zip(values, counts)
        if label > 0
    ]

    model_info_dir = output_dir / ("gltf.Cor" if corrected else "gltf")
    model_info = read_json(model_info_dir / "model_info.json", {})
    job_info = read_json(job_dir / "metadata" / "job.json", {})
    return {
        "jobId": str(uuid.UUID(job_id)),
        "sample": model_info.get("sample") or job_info.get("sample") or "CWap sample",
        "timepoint": model_info.get("timepoint"),
        "method": model_info.get("method") or job_info.get("method") or "Segmentation",
        "cellCount": len(labels),
        "labels": labels,
        "correction": correction,
    }


@app.get("/api/jobs/{job_id}/model")
def get_model(job_id: str):
    job_dir = get_job_dir(job_id)
    path = require_file(model_file(job_dir), "Original glTF model was not found for this job.")
    return FileResponse(path, media_type="model/gltf+json", filename="aligned.gltf")


@app.get("/api/jobs/{job_id}/corrected-model")
def get_corrected_model(job_id: str):
    job_dir = get_job_dir(job_id)
    path = require_file(model_file(job_dir, corrected=True), "Corrected glTF model is not ready.")
    return FileResponse(path, media_type="model/gltf+json", filename="aligned.Cor.gltf")


@app.get("/api/jobs/{job_id}/model-download")
def download_model(job_id: str):
    job_dir = get_job_dir(job_id)
    path = require_file(model_file(job_dir), "Original glTF model was not found for this job.")
    return FileResponse(path, media_type="model/gltf+json", filename="aligned.gltf")


@app.get("/api/jobs/{job_id}/corrected-model-download")
def download_corrected_model(job_id: str):
    job_dir = get_job_dir(job_id)
    path = require_file(model_file(job_dir, corrected=True), "Corrected glTF model is not ready.")
    return FileResponse(path, media_type="model/gltf+json", filename="aligned.Cor.gltf")


@app.get("/api/jobs/{job_id}/corrected-nifti")
def download_corrected_nifti(job_id: str):
    job_dir = get_job_dir(job_id)
    path = require_file(job_dir / "output" / "segCell.Cor.nii.gz", "Corrected NIfTI is not ready.")
    return FileResponse(path, media_type="application/gzip", filename="segCell.Cor.nii.gz")


@app.get("/api/jobs/{job_id}/correction")
def get_correction(job_id: str):
    job_dir = get_job_dir(job_id)
    if not job_dir.is_dir():
        raise HTTPException(status_code=404, detail="Job was not found.")
    status = correction_status(job_dir)
    if status.get("status") == "running":
        pid = status.get("pid")
        try:
            os.kill(int(pid), 0)
        except (TypeError, ValueError, ProcessLookupError):
            status = {**status, "status": "failed", "stage": "interrupted", "error": "Correction process stopped before completion."}
            write_status(correction_path(job_dir), status)
    return status


def write_status(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)


@app.post("/api/jobs/{job_id}/correction", status_code=202)
def start_correction(job_id: str, request: CorrectionRequest):
    job_dir = get_job_dir(job_id)
    output_dir = job_dir / "output"
    nifti_path = require_file(output_dir / "segCell.nii.gz", "Job segmentation was not found.")
    require_file(model_file(job_dir), "Original glTF model was not found for this job.")
    if not job_dir.is_dir():
        raise HTTPException(status_code=404, detail="Job was not found.")

    import nibabel as nib
    import numpy as np

    volume = np.asanyarray(nib.load(str(nifti_path)).dataobj)
    labels, counts = np.unique(volume, return_counts=True)
    available = {int(label) for label in labels if label > 0}
    requested = set(request.remove_labels)
    if not requested or any(label <= 0 for label in requested):
        raise HTTPException(status_code=422, detail="Select at least one positive cell label to remove.")
    if requested - available:
        raise HTTPException(status_code=422, detail="One or more selected labels are absent from this segmentation.")
    if requested == available:
        raise HTTPException(status_code=422, detail="At least one cell label must remain in the corrected model.")

    with job_lock(str(uuid.UUID(job_id))):
        previous = correction_status(job_dir)
        if previous.get("status") == "running":
            pid = previous.get("pid")
            try:
                os.kill(int(pid), 0)
            except (TypeError, ValueError, ProcessLookupError):
                pass
            else:
                raise HTTPException(status_code=409, detail="A correction is already running for this job.")

        operation_id = str(uuid.uuid4())
        operation_dir = output_dir / "Editor1" / "runs" / operation_id
        operation_dir.mkdir(parents=True, exist_ok=True)
        state = {
            "operationId": operation_id,
            "status": "running",
            "stage": "queued",
            "stageLabel": "Starting correction",
            "percent": 2,
            "removeLabels": sorted(requested),
            "removedCellCount": len(requested),
            "remainingCellCount": len(available) - len(requested),
        }
        write_status(correction_path(job_dir), state)
        log_path = operation_dir / "correction.log"
        environment = os.environ.copy()
        environment["CAPP_DATA"] = str(DATA)
        try:
            with log_path.open("ab") as log_file:
                process = subprocess.Popen(
                    [
                        sys.executable,
                        str(RUNNER),
                        "--job-id",
                        str(uuid.UUID(job_id)),
                        "--operation-id",
                        operation_id,
                    ],
                    cwd=ROOT,
                    env=environment,
                    stdin=subprocess.DEVNULL,
                    stdout=log_file,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
        except OSError as error:
            failed = {**state, "status": "failed", "stage": "launch", "error": str(error)}
            write_status(correction_path(job_dir), failed)
            raise HTTPException(status_code=500, detail="Could not start niiFilter correction.") from error
        state.update(pid=process.pid)
        write_status(correction_path(job_dir), state)
    return state


if DIST.is_dir() and (DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="editor-assets")


@app.get("/{path:path}")
def serve_editor(path: str):
    if path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found.")
    index = DIST / "index.html"
    if index.is_file():
        requested = (DIST / path).resolve()
        if requested != DIST and DIST in requested.parents and requested.is_file():
            return FileResponse(requested)
        return FileResponse(index)
    raise HTTPException(status_code=404, detail="Build the Editor1 frontend to serve it.")
