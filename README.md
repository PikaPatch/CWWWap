# CWap web

This is the multi-page CWap frontend. It uses Capp for job submission, progress, and analysis actions. Editor1 provides the correction API and the corrected cell model.

## Start the local workspace

From this directory run `./serve.sh`. The script starts Capp and Editor1 when they are not already running, then serves CWap at `http://127.0.0.1:5175`.

The Jobs page stores the returned Capp job ID and job token in browser local storage. There is no registration flow. Results are available through the 3D, contact network, nuclei, and Charts pages. The 3D page uses Editor1 to create `segCell.Cor.nii.gz`. Capp's optional analyses use that corrected file whenever it exists.

## Build

Run `npm run build` to create the production bundle in `dist`.
