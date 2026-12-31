# Design: Standalone single-file HTML client

## Overview

The HTML client is an independent application. It reuses the Python detector's domain rules and regression dataset but not its server, API, or Python runtime. The build produces one HTML document. At runtime the document starts a Web Worker that owns all decoding, inference, image processing, classification, and encoding. The page thread only renders controls, progress, results, and download actions.

No server process, account, database, network request, CDN, or external asset is part of the runtime.

## Runtime pipeline

1. The user selects or drops a local video file.
2. The worker demuxes the MP4 or MOV container, identifies the video track and keyframes, and opens a WebCodecs video decoder.
3. The worker samples the opening frames and timeline positions, seeks by decoding from the nearest keyframe, and runs hoop localization through ONNX Runtime Web.
4. The detector builds a reference tile, rewinds to the start, and decodes the video sequentially.
5. For each frame, the detector tracks the backboard template, extracts the normalized tile features, detects cuts, and buffers the features needed by classification.
6. Classification produces shot events with frame, make or miss, and cumulative counts. The worker returns the existing detection result shape to the page.
7. Clip export reuses the same media pipeline, decodes the window around selected events, encodes H.264 with WebCodecs, muxes MP4 in the browser, and returns a Blob to the page.

## Detection contract

The public engine boundary accepts a local `File`, an abort signal, and a progress callback. Detection resolves to the same fields as the Python detector: total attempts, total makes, shooting percentage, and shot events with frame, make flag, attempts, and makes. Events are ordered by frame.

Errors are typed categories rather than generic failures: hoop not found, video decode error, unsupported media, model load error, clip encode error, and cancellation. No error becomes a zero-attempt result.

Progress reports an explicit phase and monotonically advancing work inside that phase. The phases are locating, tracking, classifying, and exporting. Cancellation aborts the active worker job and releases frame buffers and object URLs.

## Hoop localization and ONNX inference

The existing checkpoint is exported to ONNX offline and embedded in the HTML. The browser adapter reproduces the Python pipeline's preprocessing and postprocessing, including letterbox sizing, confidence threshold, class selection, non-maximum suppression, box coordinate mapping, and the vote and clustering rules used to choose a hoop.

The first implementation uses the unquantized model. Quantization may be introduced only after the full golden regression passes and must keep the same output on the regression set. The first release uses single-threaded WebAssembly only; WebGPU is deferred until its bundle and parity can be verified.

## Video decoding

MP4 and MOV containers with H.264 video are supported in the first release. The browser demuxer provides track metadata and encoded samples. WebCodecs decodes from the closest keyframe and discards frames until the requested index. Frame rate comes from the container with the same out-of-range fallback used by the Python detector. A geometry change during decoding is an error.

Decoded pixels are converted to the color layout expected by the detector with the FFmpeg/OpenCV limited-range table conversion. Sampled frames from the regression videos matched the Python oracle's BGR bytes exactly, which removes the color-conversion parity risk from the algorithm port.

The opening localization buffer keeps the same byte cap and minimum frame count as the Python detector. Main-pass decoding is sequential and streaming, so the application never holds the whole video as frames.

## Detection algorithm port

The browser port preserves the Python algorithm's normalized tile contract, hoop width contract, sampling fractions, buffer limits, tracking quality threshold, feature definitions, shot segmentation rules, and classification thresholds. Image operations whose numeric behavior matters use OpenCV.js. Array-only classification uses typed-array TypeScript.

The existing product scope stays unchanged: distant, stationary hoops with cuts between views. The port does not promise moving-camera, multi-hoop, live, or non-basketball support.

The Python detector is the oracle. Before parity work begins, the current detector implementation, the video fixtures, and the expected results are frozen in a reproducible location. Any intentional divergence is recorded in the spec.

## Clip export

Single-shot clips and highlights share one window: two seconds before the event frame and one second after it. Highlights contain only made shots, ordered by frame. The older backend behavior that captured only the three seconds before the event is not carried forward.

WebCodecs encodes H.264 and an in-browser MP4 muxer produces the file. Clips are silent in the first version, consistent with the existing OpenCV clip output. An unsupported or missing encoder produces an actionable failure, not a different container without notice.

## Worker and UI

The engine runs in one Web Worker with typed messages for start, progress, result, error, and cancel. The page thread manages file selection, metadata, progress, cancel, summary, event list, video preview, clip controls, and downloads. The UI has empty, selected, analyzing, done, and error states.

Results live in memory for the current page session. Reloading the page starts a new session. Generated clip URLs are Blob URLs and are revoked when replaced.

## Single-file packaging

The build uses TypeScript and esbuild with a packaging step that inlines application code, Worker source, CSS, ONNX weights, WebAssembly binaries, and all other runtime assets into one HTML document. Worker code is started from an inline Blob URL. No CDN or remote asset is loaded.

The artifact must work when opened through `file://` in desktop Chrome or Edge. Single-threaded WebAssembly avoids the cross-origin isolation requirements of threaded WebAssembly. The build fails if an external runtime asset or network URL is introduced.

## Test seams

The primary seam is the browser engine boundary in a real Chromium page. Engine tests call detection and export functions directly, so they cover WebCodecs and WebAssembly without going through UI controls.

The acceptance seam is the built HTML file opened from disk with network blocked and driven through the UI. It covers single-file packaging, file selection, results, and downloads.

The Python detector regression suite is the prior art for golden values. The repository has no existing browser end-to-end test harness.

## Risks

- Browser color conversion can differ from the OpenCV frames produced by FFmpeg.
- YOLO preprocessing and postprocessing can differ from Ultralytics defaults, especially box mapping and non-maximum suppression.
- `file://` may restrict some browser capabilities. The earliest implementation check validates Worker, WebAssembly, and WebCodecs from a local file before algorithm work.
- The single HTML file embeds a model and WebAssembly runtimes, so the artifact will be large. The first release prioritizes correctness and offline availability over size.

## Licensing

Distribution of the generated HTML includes the embedded checkpoint weights. The AGPL-3.0 label on the checkpoint and the repository's MIT license must be reconciled before external distribution.
