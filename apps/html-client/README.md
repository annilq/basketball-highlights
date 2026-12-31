# Standalone HTML client

Single-file, offline basketball shot detection and highlight export. Open one HTML file in desktop Chrome or Edge, choose a local video, and all decoding, inference, tracking, classification, and MP4 encoding happen in the browser.

No server, account, database, network request, CDN, or Python runtime is used at run time.

## Usage

```bash
bun install
bun --cwd apps/html-client build
```

Open `apps/html-client/dist/basketball-highlights.html` in desktop Chrome or Edge. The current build is about 46 MB and contains the ONNX model, OpenCV.js, ONNX Runtime Web, Worker code, and UI in one file.

The built HTML is versioned in this repository and is the distribution artifact. See [Deployment and operations](docs/deployment.md) for build, verification, commit, push, release, rollout, rollback, and troubleshooting procedures.

Supported input is MP4 or MOV with an H.264 video track. The detector keeps the existing product scope: distant, stationary hoops with cuts between views. The first release supports desktop Chromium browsers and keeps results in memory for the current page session.

## Behavior

- Local file selection and drag and drop, with metadata and a video preview.
- Detection phases for hoop localization, frame tracking, and shot classification, with cancel support.
- Summary statistics and an ordered event list with make or miss badges and running counts.
- Single-shot clip export and highlight export as H.264 MP4 files.
- Clip and highlight window: two seconds before the event frame and one second after it. Highlights contain only made shots, in frame order. Clips are silent in the first release.
- Typed failures for missing hoop, decode failure, unsupported media, model load failure, encoder failure, cancellation, and unsupported browsers. Failures never become a zero-attempt result.

## Architecture

- The browser engine runs in a Web Worker created from inline source. The page thread only renders controls and results.
- Frames are demuxed with `mp4box` and decoded with WebCodecs. I420 frames are converted to BGR with the OpenCV.js 4.11 build that matches the Python environment's OpenCV version.
- The I420-to-BGR conversion reproduces the FFmpeg/OpenCV limited-range table conversion used by the Python detector. On sampled frames of `shot.mp4` and `1.mp4`, the browser BGR bytes matched the Python oracle bytes exactly.
- The YOLO checkpoint is exported to ONNX and run with ONNX Runtime Web single-threaded WebAssembly. WebGPU is deferred; the first release ships only the verified WebAssembly path.
- Hoop localization, backboard tracking, feature extraction, shot classification, and the normalized tile contract are ports of the Python detector.
- Clip export uses WebCodecs H.264 encoding and `mp4-muxer`.
- `scripts/build.ts` bundles Worker and page code with esbuild, embeds the model and ONNX Runtime WebAssembly as base64, prepends OpenCV.js, and writes a single HTML file. It fails if the Worker source contains sequences that cannot be embedded as raw HTML text.

## Tests

```bash
bun --cwd apps/html-client test
bun --cwd apps/html-client typecheck
HTML_CLIENT_FIXTURE_DIR=/path/to/shot-detector bun --cwd apps/html-client test:browser
```

The browser suite opens the built file through `file://` with network blocked, drives the UI against the Python golden results, exports a clip and checks its duration, exports a highlight reel, checks cancellation, verifies the no-hoop and VP9-unsupported fixtures, and rejects an unsupported file type. To include the three longer golden videos:

```bash
HTML_CLIENT_FIXTURE_DIR=/path/to/shot-detector \
HTML_CLIENT_GOLDEN_ALL=1 \
bun --cwd apps/html-client test:browser
```

Large video fixtures are not in the repository. `test/fixtures` contains the small golden JSON files. The browser test uses the system Chrome or `CHROME_PATH`; if Chrome is not installed, run `bunx playwright install chromium` and install Chrome or set `CHROME_PATH`.

The unit suite checks the TypeScript classifier against the captured Python feature matrix for the one-minute regression video.

## Python oracle

`test/oracle/python` is a frozen copy of the Python detector used to generate the golden files. The model is exported from the existing `apps/shot-detector/best.pt` checkpoint.

Regenerate the model (requires the Python detector environment with Ultralytics and ONNX tooling):

```bash
bun --cwd apps/html-client oracle:model
```

Regenerate golden JSON files (requires Python OpenCV, NumPy, Torch, and Ultralytics):

```bash
bun --cwd apps/html-client oracle:golden -- --fixture-dir ../shot-detector --out-dir test/fixtures
```

The published results are:

| Video      | Frames | Attempts | Makes | Percentage | Browser max frame delta |
| ---------- | -----: | -------: | ----: | ---------: | ----------------------: |
| `shot.mp4` | 10,130 |      103 |   100 |      97.09 |                       1 |
| `1.mp4`    | 31,939 |       43 |    28 |      65.12 |                       0 |
| `2.mp4`    | 12,382 |       20 |    11 |      55.00 |                       0 |
| `3.mp4`    | 16,928 |       24 |    17 |      70.83 |                       0 |

Measured on this machine in headless Chrome, the one-minute `shot.mp4` run took about 61 seconds in the latest UI test and 48 seconds in an earlier engine-only run. The longer videos took about 145 seconds for `1.mp4`, 63 seconds for `2.mp4`, and 80 seconds for `3.mp4`. These times include locating the hoop, decoding, tracking, and classification. The first analysis also pays the cost of parsing the HTML and initializing OpenCV and ONNX Runtime.

## Known limits

- Only MP4 and MOV containers with H.264 video are supported. HEVC, AV1, WebM, and non-ASCII codec edge cases show an unsupported-media error.
- Clips have no audio track.
- Results do not survive a page reload.
- The browser must be a desktop Chromium browser with WebCodecs and OffscreenCanvas. Firefox and Safari are not first-release targets.
- WebGPU inference is not implemented in this release. Detection runs through single-threaded WebAssembly.
- The checkpoint embeds an AGPL-3.0 license label while the repository root is MIT. Distributing the built HTML with the model embedded requires AGPL-3.0 compliance or a commercial Ultralytics license. This is a release gate, not an optional follow-up.
