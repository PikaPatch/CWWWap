# CWap Editor1

Editor1 opens a completed CWap job by UUID, displays the job's `output/gltf/aligned.gltf`, and lists the positive labels in `output/segCell.nii.gz`. Unchecking a row makes that label's mesh translucent in the preview.

When the user starts a correction, Editor1 runs `Capp/tools/niiFilter/remove_labels.py` and then `Capp/tools/nii2gltf/export_labels.py` in Capp's shared Python environment. It writes the corrected segmentation to `Data/<job-id>/output/segCell.Cor.nii.gz` and the regenerated model to `Data/<job-id>/output/gltf.Cor/aligned.gltf`. The original segmentation and model remain available for comparison.

## Start

Run `./serve.sh` from this directory, then open `http://127.0.0.1:8013`. The server and both processing tools use `Capp/.venv`. The first launch installs the frontend packages and builds the page.

Open a job by pasting its UUID. A job can also be opened directly with `http://127.0.0.1:8013/?jobid=<job-uuid>`.

Set `CAPP_DATA` before starting the server to use a different job data directory. Each correction's progress and log are recorded under `Data/<job-id>/output/Editor1/`.

## Development

Run `npm run dev` for the Vite frontend on port 5174 while the API is available on port 8013. The Vite development server proxies `/api` requests to the local API.
