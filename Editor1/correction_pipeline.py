"""Create corrected NIfTI and glTF artifacts for one completed CWap job."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import traceback
import uuid


ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.environ.get("CAPP_DATA", ROOT / "Data")).resolve()
CAPP_DIR = ROOT / "Capp"
CAPP_PYTHON = CAPP_DIR / ".venv" / "bin" / "python"
TOOLS_DIR = CAPP_DIR / "tools"
FILTER_SCRIPT = TOOLS_DIR / "niiFilter" / "remove_labels.py"
EXPORT_SCRIPT = TOOLS_DIR / "nii2gltf" / "export_labels.py"


def write_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def update_status(status_path: Path, operation_id: str, **changes) -> dict:
    state = load_json(status_path)
    if state.get("operationId") != operation_id:
        raise RuntimeError("The active correction operation changed while processing.")
    state.update(changes)
    write_json(status_path, state)
    return state


def load_cell_names(nifti_path: Path) -> dict[int, str]:
    import nibabel as nib

    image = nib.load(str(nifti_path))
    names: dict[int, str] = {}
    for extension in image.header.extensions:
        if extension.get_code() != 6:
            continue
        try:
            metadata = json.loads(extension.get_content())
        except (TypeError, ValueError, NotImplementedError):
            continue
        mapping = metadata.get("cellNames", {}) if isinstance(metadata, dict) else {}
        if isinstance(mapping, dict):
            for label, name in mapping.items():
                try:
                    names[int(label)] = str(name)
                except (TypeError, ValueError):
                    continue
    return names


def run_filter(input_path: Path, output_path: Path, labels: list[int], log_path: Path) -> None:
    command = [
        str(CAPP_PYTHON),
        str(FILTER_SCRIPT),
        str(input_path),
        *[str(label) for label in labels],
        "--output",
        str(output_path),
    ]
    with log_path.open("ab") as log_file:
        result = subprocess.run(command, cwd=ROOT, stdout=log_file, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError("niiFilter failed. See the correction log for details.")


def run_exporter(
    job_dir: Path,
    input_path: Path,
    output_dir: Path,
    operation_dir: Path,
    operation_id: str,
    status_path: Path,
    log_path: Path,
) -> dict:
    source_info = load_json(job_dir / "output" / "gltf" / "model_info.json")
    cells = [
        {"segmentationLabel": label, "name": name}
        for label, name in load_cell_names(input_path).items()
    ]
    cells_path = operation_dir / "cells.json"
    cells_path.write_text(json.dumps(cells, indent=2) + "\n", encoding="utf-8")
    orientation = source_info.get("orientationMatrix")
    source_shape = source_info.get("sourceShapeIJK")
    source_spacing = source_info.get("sourceVoxelSizeUmIJK")
    if not isinstance(orientation, list) or len(orientation) != 3:
        raise ValueError("Original model is missing its orientation matrix.")
    if not isinstance(source_shape, list) or len(source_shape) != 3:
        raise ValueError("Original model is missing source dimensions.")
    if not isinstance(source_spacing, list) or len(source_spacing) != 3:
        raise ValueError("Original model is missing source voxel spacing.")

    progress_path = operation_dir / "gltf-progress.json"
    command = [
        str(CAPP_PYTHON),
        str(EXPORT_SCRIPT),
        str(input_path),
        str(output_dir),
        "--sample",
        str(source_info.get("sample", "CWap sample")),
        "--method",
        str(source_info.get("method", "Segmentation")),
        "--cells",
        str(cells_path),
        "--source-shape",
        *[str(value) for value in source_shape],
        "--source-voxel-size-um",
        *[str(value) for value in source_spacing],
        "--orientation-matrix",
        *[str(value) for row in orientation for value in row],
        "--progress-file",
        str(progress_path),
    ]
    if source_info.get("timepoint") is not None:
        command.extend(["--timepoint", str(source_info["timepoint"])])
    if source_info.get("surfaceLevel") is not None:
        command.extend(["--surface-level", str(source_info["surfaceLevel"])])
    if source_info.get("centerVolume") is False:
        command.append("--no-center")

    with log_path.open("ab") as log_file:
        process = subprocess.Popen(command, cwd=ROOT, stdout=log_file, stderr=subprocess.STDOUT)
        while process.poll() is None:
            try:
                progress = load_json(progress_path)
            except (OSError, json.JSONDecodeError):
                progress = {}
            total = int(progress.get("meshes_total", 0) or 0)
            done = int(progress.get("meshes_done", 0) or 0)
            percent = int(progress.get("percent", 0) or 0)
            stage = progress.get("stage", "meshing")
            label = "Writing glTF model" if stage == "writing_scene" else "Building cell meshes"
            if total:
                label = "{} · {} / {}".format(label, done, total)
            update_status(
                status_path,
                operation_id,
                stage="exporting_gltf",
                stageLabel=label,
                percent=min(95, 38 + round(percent * 0.59)),
                meshesDone=done,
                meshesTotal=total,
            )
            time.sleep(0.35)
        if process.returncode:
            raise RuntimeError("nii2gltf failed. See the correction log for details.")

    info_path = output_dir / "model_info.json"
    info = load_json(info_path)
    corrected_path = job_dir / "output" / "segCell.Cor.nii.gz"
    info["inputFile"] = str(corrected_path.resolve())
    write_json(info_path, info)
    return info


def publish_outputs(stage_nifti: Path, stage_gltf: Path, output_dir: Path, operation_dir: Path) -> None:
    final_nifti = output_dir / "segCell.Cor.nii.gz"
    final_gltf = output_dir / "gltf.Cor"
    backup_dir = operation_dir / "previous"
    backup_dir.mkdir(exist_ok=True)
    backup_nifti = backup_dir / final_nifti.name
    backup_gltf = backup_dir / final_gltf.name
    moved_old_nifti = False
    moved_old_gltf = False
    published_nifti = False
    published_gltf = False
    try:
        if final_nifti.exists():
            os.replace(final_nifti, backup_nifti)
            moved_old_nifti = True
        if final_gltf.exists():
            os.replace(final_gltf, backup_gltf)
            moved_old_gltf = True
        os.replace(stage_nifti, final_nifti)
        published_nifti = True
        os.replace(stage_gltf, final_gltf)
        published_gltf = True
    except OSError:
        if published_nifti:
            final_nifti.unlink(missing_ok=True)
        if published_gltf:
            import shutil

            shutil.rmtree(final_gltf, ignore_errors=True)
        if moved_old_nifti:
            os.replace(backup_nifti, final_nifti)
        if moved_old_gltf:
            os.replace(backup_gltf, final_gltf)
        raise


def run(job_id: str, operation_id: str) -> None:
    job_dir = DATA / job_id
    output_dir = job_dir / "output"
    editor_dir = output_dir / "Editor1"
    operation_dir = editor_dir / "runs" / operation_id
    status_path = editor_dir / "correction.json"
    log_path = operation_dir / "correction.log"
    state = load_json(status_path)
    if state.get("operationId") != operation_id or state.get("status") != "running":
        raise RuntimeError("This correction operation is no longer active.")
    remove_labels = [int(label) for label in state["removeLabels"]]
    source_nifti = output_dir / "segCell.nii.gz"
    stage_nifti = operation_dir / "segCell.Cor.nii.gz"
    stage_gltf = operation_dir / "gltf.Cor"
    stage_gltf.mkdir(parents=True, exist_ok=True)

    update_status(status_path, operation_id, stage="filtering", stageLabel="Removing selected labels", percent=8)
    run_filter(source_nifti, stage_nifti, remove_labels, log_path)
    update_status(status_path, operation_id, stage="filtered", stageLabel="Labels removed · preparing glTF", percent=36)
    info = run_exporter(
        job_dir,
        stage_nifti,
        stage_gltf,
        operation_dir,
        operation_id,
        status_path,
        log_path,
    )
    if not (stage_gltf / "aligned.gltf").is_file():
        raise RuntimeError("nii2gltf finished without creating aligned.gltf.")
    if int(info.get("cellCount", 0)) != int(state["remainingCellCount"]):
        raise RuntimeError("Corrected NIfTI label count does not match the mesh export.")

    update_status(status_path, operation_id, stage="publishing", stageLabel="Saving corrected outputs", percent=97)
    publish_outputs(stage_nifti, stage_gltf, output_dir, operation_dir)
    update_status(
        status_path,
        operation_id,
        status="completed",
        stage="done",
        stageLabel="Correction complete",
        percent=100,
        remainingCellCount=int(info["cellCount"]),
        nifti="output/segCell.Cor.nii.gz",
        gltf="output/gltf.Cor/aligned.gltf",
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--job-id", required=True)
    parser.add_argument("--operation-id", required=True)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        job_id = str(uuid.UUID(args.job_id))
        operation_id = str(uuid.UUID(args.operation_id))
        run(job_id, operation_id)
    except Exception as error:
        try:
            job_dir = DATA / str(uuid.UUID(args.job_id))
            status_path = job_dir / "output" / "Editor1" / "correction.json"
            state = load_json(status_path)
            if state.get("operationId") == args.operation_id:
                state.update(
                    status="failed",
                    stage="failed",
                    stageLabel="Correction failed",
                    error=str(error),
                )
                write_json(status_path, state)
        except Exception:
            traceback.print_exc(file=sys.stderr)
        traceback.print_exc(file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
