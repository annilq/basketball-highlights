# Python detector oracle snapshot

This directory freezes the Python detector that the browser client must match.

- Snapshot date: 2026-12-31
- Source: the local working tree of this repository, including the then-uncommitted `fixed_hoop.py` improvements
- Files: `fixed_hoop.py`, `shot_detector_api.py`, `utils.py`, `test_fixed_hoop.py`
- Model: `apps/shot-detector/best.pt` (not copied here; `assets/best.onnx` is the embedded browser model)

The snapshot is read-only reference material. The live detector remains in `apps/shot-detector`; do not edit this copy.

## Golden outputs

The browser regression fixtures in `test/fixtures` were generated with this snapshot:

- `golden-shot.json`: 103 attempts, 100 makes, 97.09 percent
- `golden-1.json`: 43 attempts, 28 makes, 65.12 percent
- `golden-2.json`: 20 attempts, 11 makes, 55.00 percent
- `golden-3.json`: 24 attempts, 17 makes, 70.83 percent
- `shot-features.json`: the captured feature matrix, cuts, and frame rate for the one-minute regression video
- `hoop-*.json`: located hoop coordinates and seed indices

The large videos are not in the repository. Provide them through `HTML_CLIENT_FIXTURE_DIR` when running browser tests.

## Regenerating

Use the repository Python environment with `ultralytics`, `torch`, and `opencv-python` installed:

```bash
bun run oracle:golden -- --fixture-dir /absolute/path/to/apps/shot-detector --out-dir test/fixtures
```

Model re-export:

```bash
bun run oracle:model
```

Both scripts write only the requested output paths. `oracle:golden` reads the frozen snapshot, not the live detector, so updating the live detector requires a deliberate snapshot refresh and a new golden run.
