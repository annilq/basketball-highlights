## 1. Freeze the oracle

- [x] 1.1 Put the current Python detector implementation and its regression fixtures in a reproducible location for the worktree
- [x] 1.2 Capture the golden summary counts, event lists, located hoop values, and sampled frames for the regression videos
- [x] 1.3 Record the browser, codec, and fixture assumptions in the test documentation

## 2. Scaffold the standalone client

- [x] 2.1 Add a new standalone browser client workspace with TypeScript, esbuild, and a single-file build script
- [x] 2.2 Add real-browser test tooling for the engine and built HTML artifact
- [x] 2.3 Verify `file://` startup with an inline Blob Worker, WebAssembly module, and WebCodecs decoder before algorithm work

## 3. Align hoop localization

- [x] 3.1 Export the checkpoint to ONNX and embed it as a build asset
- [x] 3.2 Implement letterbox preprocessing, confidence filtering, class selection, non-maximum suppression, coordinate mapping, and hoop voting for the browser
- [x] 3.3 Compare browser hoop localization with the Python oracle on the sampled frames

## 4. Align video decoding

- [x] 4.1 Implement MP4 and MOV demuxing for H.264 tracks with WebCodecs decoding
- [x] 4.2 Implement keyframe-based seeking, frame-rate fallback, geometry checks, and bounded opening buffers
- [x] 4.3 Compare decoded frame geometry and BGR pixel layout with the Python oracle on sampled frames

## 5. Port the detection algorithm

- [x] 5.1 Port backboard tracking, cut detection, feature extraction, and normalized tile handling
- [x] 5.2 Port shot segmentation, make or miss classification, and the detection result contract
- [x] 5.3 Pass the frozen golden regression with summary matches and event frames within plus or minus nine frames
- [ ] 5.4 Cover no-hoop, decode failure, unsupported media, model load failure, cancellation, and progress lifecycle cases. No-hoop, unsupported media, cancellation, and progress are covered; the decode and model-load failure paths exist in code but do not have dedicated browser fixtures yet.

## 6. Build the client interface

- [x] 6.1 Implement empty, selected, analyzing, done, and error states with file picker and drag and drop
- [x] 6.2 Implement file metadata, progress phases, cancel, summary statistics, event timeline, and video preview
- [x] 6.3 Implement accessible labels, keyboard file selection, and readable typed error messages

## 7. Implement clip export

- [x] 7.1 Implement WebCodecs H.264 encoding and in-browser MP4 muxing for single-shot clips
- [x] 7.2 Implement highlight export with only made events in frame order
- [x] 7.3 Implement clip playback, download, object URL cleanup, and encoder failure handling
- [x] 7.4 Verify clip window, duration tolerance, and valid MP4 output in browser tests

## 8. Single-file build and acceptance

- [x] 8.1 Inline JavaScript, CSS, Worker source, ONNX model, OpenCV.js, and ONNX Runtime Web assets into one HTML file
- [x] 8.2 Make the build fail when Worker source cannot be embedded as raw HTML text; keep all runtime assets inline
- [x] 8.3 Run the offline acceptance test from `file://` with network blocked
- [x] 8.4 Record artifact size, cold-start behavior, and supported browser matrix

## 9. Release gates

- [ ] 9.1 Resolve the checkpoint's AGPL-3.0 obligation or obtain a commercial license before distributing the HTML
- [x] 9.2 Document the supported container and codec scope and the browser requirements for users
- [x] 9.3 Run the repository lint, typecheck, test, and build checks; app checks pass, root typecheck has pre-existing unrelated failures in the existing API and app
