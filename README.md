# FIP ROI dashboard

Static, fully client-side viewer for raw fiber photometry (FIP) assets.

- Sessions: public raw assets with the `fib` modality, from the AIND DocDB v2 API. The table shows acquisition date, animal, rig, experimenter, raw session, and stream duration, with search and filters.
- Per asset: lists `fib/fip_*/` acquisitions in S3, shows one frame per channel (green, iso, red),
  lets you draw circular ROIs (green and iso share a camera, so they share ROIs; red has its own),
  then streams `<channel>.bin` in parallel HTTP range requests across 6 Web Workers and plots the
  mean of each ROI over time. Nothing leaves the browser.
- Starting ROIs come from the rig's `regions.json`.

Format reference: https://allenneuraldynamics.github.io/aind-file-standards/modalities/fip/

    cd web && npm ci && npm run dev

The GitHub Actions workflow builds `web/dist` and deploys it to GitHub Pages when this repository is pushed to `main` and Pages is set to use GitHub Actions.
