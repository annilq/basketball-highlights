# Change: Add standalone single-file HTML client

## Why

Users want to analyze local basketball videos and export clips without installing a runtime, starting a server, signing in, or uploading footage. The current product depends on a React app, Hono and tRPC API, PostgreSQL, Better Auth, and a separate Python detection service. Static frontend hosting alone still needs the backend for detection.

The browser can now run the required pipeline locally because the Python detector uses YOLO only for a bounded set of sampled hoop-localization frames, while per-frame work is ordinary OpenCV and NumPy computation. Shipping the whole client as one HTML file gives users a double-click workflow and keeps videos on their machine.

## What Changes

- Add a new standalone browser client app, separate from the existing React SPA, API, database, marketing site, edge worker, and Python service.
- Build the client as one self-contained HTML file with JavaScript, CSS, Worker code, ONNX model, OpenCV.js, and ONNX Runtime Web WebAssembly assets inlined.
- Add a browser detection engine that decodes local MP4 and MOV files, locates the hoop through ONNX Runtime Web, tracks the backboard, extracts the existing features, classifies shot events, and returns the existing detection result shape.
- Add a detection UI with local file selection, progress and cancellation, summary statistics, event timeline, video preview, single-shot clip export, and highlight export.
- Add browser regression tests against the Python detector oracle and an offline acceptance test against the built single HTML file.
- Keep all existing applications and services unchanged. This change is additive and removes no backend capability.

## Impact

- Affected specs: `standalone-html-client` (new capability)
- Affected code: a new standalone browser client app, workspace scripts, browser test configuration, and the generated single-file HTML artifact. Existing apps and packages are not modified.
- Breaking changes: none.
- Runtime dependencies added to the distributed artifact: ONNX model derived from the existing checkpoint, ONNX Runtime Web, OpenCV.js, an MP4 demuxer, and an MP4 muxer. All are embedded in the HTML.

## Release Gate

The checkpoint embeds an AGPL-3.0 license label while the repository root is MIT. Distribution of the HTML file with embedded model weights is blocked until the licensing question is resolved through AGPL-3.0 compliance or a commercial Ultralytics license.
