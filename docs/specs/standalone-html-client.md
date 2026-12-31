# Standalone HTML client

## Problem Statement

用户手里已经有本地的篮球视频，想直接得到出手次数、进球次数、命中率和逐球事件，并导出单球片段或进球集锦。现有实现要求用户注册登录，并依赖 Bun API、PostgreSQL、Better Auth 和单独的 Python 检测服务，无法做到双击一个文件就用。用户也不想安装 Python、Node 或其他运行环境，不想做任何配置，希望离线也能工作，视频不离开自己的电脑。

目前项目没有单文件客户端产物。现有 Web 端依赖后端上传、鉴权、数据库和硬编码在本机的 Python 检测地址，生产环境下相关路由甚至没有接上。即使把前端静态化，检测仍需后端，这不满足用户的目标。

## Solution

新增一个独立、可离线运行的单个 HTML 客户端。用户双击 HTML 文件，选择本地视频，浏览器在本地完成视频解码、篮筐定位、逐帧跟踪、特征提取、出手分类、命中统计和剪辑导出。界面展示出手数、进球数、命中率和按帧排序的逐球时间线，并允许生成单个进球的片段或全部进球的集锦，下载为 MP4 文件。

整个应用打包成一个 HTML 文件，JavaScript、CSS、Worker 代码、ONNX 模型、OpenCV.js、ONNX Runtime Web 和其他 WebAssembly 依赖全部内联。运行时不启动服务器，不发送网络请求，不需要登录，也不依赖 CDN。第一版面向桌面版 Chrome 和 Edge，使用浏览器原生的 WebCodecs 和 WebAssembly 能力。

这个客户端复用 Python 检测服务的领域逻辑和回归结果，但不会修改或删除原有前端、API、数据库、边缘路由和 Python 服务。原有系统继续服务需要账号和云端保存的场景，新客户端负责离线、单文件、拿来即用的场景。

## User Stories

1. As a user with a local basketball video, I want to double-click a single HTML file to open the app, so that I do not need to install Python, Node, a server, or any other runtime.
2. As a user with no account, I want to use detection without signing in, so that I can start immediately.
3. As a user working offline, I want the app to work with no network connection, so that I can analyze videos in a gym or on a trip.
4. As a privacy-sensitive user, I want my video to stay on my computer, so that I do not upload personal footage to a server.
5. As a user, I want to see which browsers are supported before I choose a video, so that I am not surprised by an unsupported environment.
6. As a user, I want to select a local MP4 or MOV file from a file picker, so that I can analyze a recording I already have.
7. As a user, I want to drag and drop a video onto the page, so that starting an analysis takes less effort.
8. As a user, I want to see the selected file name, size, and duration, so that I know I picked the right video.
9. As a user, I want a clear message when the container or video codec is unsupported, so that I know what to convert the file to.
10. As a user, I want corrupted or truncated videos to fail with a clear error, so that I am not given a wrong result.
11. As a user, I want the app to tell me when no repeatable hoop could be found, so that I do not mistake a failed analysis for zero shots.
12. As a user, I want to see the current processing phase and progress while analysis runs, so that I know the app is working.
13. As a user, I want to cancel an analysis that is taking too long or was started on the wrong file, so that I can recover without reloading the page.
14. As a user, I want the interface to stay responsive while the browser computes, so that I can read status and cancel.
15. As a user, I want to see total attempts, total makes, and shooting percentage after analysis, so that I get the same summary as the existing product.
16. As a user, I want to see a timeline of shot events ordered by frame, so that I can review when each attempt happened.
17. As a user, I want each event to show make or miss and the running attempt and make counts, so that I can verify the summary.
18. As a user, I want to open a video preview and review the frames around an event, so that I can judge the result visually.
19. As a user, I want the analysis results on the same sample videos to match the Python detector regression results, so that the browser version is trustworthy.
20. As a user, I want to generate a clip for a single made shot, so that I can save that highlight.
21. As a user, I want to generate highlights for all made shots, so that I can get a single summary clip.
22. As a user, I want clips and highlights to include two seconds before and one second after the shot, so that the clip shows the full play.
23. As a user, I want highlights ordered by frame and to include only made shots, so that misses do not appear in the highlight reel.
24. As a user, I want to play and download the generated MP4, so that I can use it outside the app.
25. As a user, I want a clear error and retry path when clip encoding fails, so that I do not lose the analysis result.
26. As a user, I want to select another video without reloading the page, so that I can process several recordings in one session.
27. As a user, I want switching between the summary and detail view to keep my current result, so that I do not need to analyze the video again.
28. As a user on Windows, macOS, or Linux, I want the same single HTML file to work in desktop Chrome and Edge, so that the operating system does not add setup steps.
29. As a user, I want analysis to run on single-threaded WebAssembly regardless of GPU availability, so that a missing GPU does not block analysis.
30. As a user with a long video, I want memory use to stay bounded and the tab not to crash, so that a full match recording can finish.
31. As a user, I want keyboard access to the file picker and readable labels and errors, so that the app is usable without a mouse and with assistive technology.
32. As a reviewer, I want a deterministic browser regression suite against the Python detector oracle, so that future changes cannot silently change detection behavior.
33. As a maintainer, I want the browser client to be an independent app with no dependency on the existing API, database, authentication, or React app, so that the single-file artifact stays simple.
34. As a maintainer, I want the build to fail when the output contains external assets or network URLs, so that the single-file and offline promise cannot regress.

## Implementation Decisions

- Add a new standalone browser client app rather than extending the existing React SPA. The existing SPA, API, database, marketing site, edge router, and Python service remain unchanged.
- Build with TypeScript and esbuild, and use a single-file packaging step that inlines JavaScript, CSS, Worker source, WebAssembly binaries, and model weights into one HTML document. The build must fail if the template references an external asset or if Worker source cannot be embedded safely.
- Target desktop Chrome and Edge as the supported browsers for the first release. The built file must open through the `file://` protocol. Unsupported browsers show an explicit blocking message instead of partially working.
- Use single-threaded WebAssembly so the app does not need cross-origin isolation or special headers under `file://`. The first release ships only the verified WebAssembly path. WebGPU is deferred until its bundle and parity can be verified.
- Keep the existing detection result contract. A successful result has `total_attempts`, `total_makes`, `shooting_percentage`, and `shot_events`, where each event has `frame`, `is_make`, `attempts`, and `makes`. Numeric meanings and event ordering stay compatible with the Python detector.
- Define typed failure categories for no hoop found, video decode failure, unsupported media, model load failure, clip encode failure, and cancellation. These failures are shown to the user directly and never become a silent zero-attempt result.
- Expose one browser engine boundary for detection: `detectVideo(file, options)` accepts a local `File`, an abort signal, and a progress callback, and resolves to the detection result. Clip and highlight export use sibling engine functions with the same abort and progress conventions. The UI depends only on this boundary.
- Run decoding, inference, tracking, feature extraction, classification, and encoding in a Web Worker. The main thread only manages controls, status, results, and downloads. Progress messages use explicit pipeline phases, and cancelling stops the active job and releases its buffers.
- Export the existing YOLO checkpoint to ONNX offline and bundle the ONNX model as an application asset. The browser inference adapter must reproduce the Python detector's letterbox preprocessing, confidence filtering, class selection, non-maximum suppression, box coordinate mapping, and hoop voting logic. The first version ships the unquantized model; quantization is allowed only if the golden regression still passes.
- Demux supported files with an in-browser MP4 parser and decode frames with WebCodecs. Seeking must decode from the nearest keyframe and discard frames until the target frame. Frame geometry changes during the stream are a decode error. Frame rate comes from the container, with the same out-of-range fallback as the Python detector.
- Convert decoded I420 frames to the BGR layout expected by the detector using the same limited-range FFmpeg/OpenCV table conversion as the Python detector. Sampled frames from the regression videos matched the Python BGR bytes exactly.
- Port the Python detection stages, including hoop localization, backboard template tracking, normalized tile feature extraction, shot segmentation, and make or miss classification. Keep the normalized tile contract of 144 by 140 pixels, the normalized hoop width of 28 pixels, all sampling fractions, buffer limits, and classification thresholds. Use OpenCV.js for image operations whose numeric semantics matter and plain typed-array TypeScript for array-only classification.
- Bound memory during analysis. Do not hold all decoded frames in memory. The opening localization buffer keeps the same byte cap and minimum frame count as the Python detector, and decoding is streamed for the main pass.
- Keep the existing product scope for detection, which is distant, stationary hoops with cuts between views. Do not claim support for moving cameras, multiple hoops, live streams, or other sports.
- Define clip semantics once for both single-shot clips and highlights: two seconds before the event frame and one second after it. Highlights include only made shots, ordered by frame. The Python API's older three-second-before-window behavior is not copied.
- Encode clips as H.264 MP4 with WebCodecs and an in-browser MP4 muxer. Clips are silent in the first version, matching the existing OpenCV clip output. If no supported video encoder is available, show an actionable error instead of silently producing an incompatible file.
- Generate clips as Blob URLs for playback and download. Revoke old object URLs when the user replaces the video or regenerates clips.
- Keep results in memory for the current page session. Persisting history across page reloads or browser restarts is not required in the first version.
- The UI is a single-page workflow with empty, selected, analyzing, done, and error states. It includes file selection and drag and drop, metadata display, progress and cancel, summary statistics, event timeline, clip controls, and download actions.
- The running app makes zero network requests. There is no analytics, telemetry, CDN, remote font, remote model, or remote worker. All runtime code and assets are in the HTML file.
- Treat the Python detector as the oracle for behavior. Freeze the oracle implementation, the video fixtures, and their expected results before parity work begins. Any divergence must be explained as an intentional product decision and recorded in the spec.
- Do not ship the embedded model until the Ultralytics AGPL-3.0 obligation is satisfied or a commercial license is obtained. This is a release gate, not a follow-up improvement.

## Testing Decisions

- Tests assert observable behavior. They must not mock the decoder, the ONNX model, OpenCV operations, or the worker protocol. A test should fail when the user-visible result, error, progress, or artifact changes, and keep passing when internal helpers are renamed or reorganized.
- Use two seams. The primary seam is the browser engine boundary `detectVideo`, `exportShotClip`, and `exportHighlights`, exercised in a real Chromium browser page so WebCodecs and WebAssembly run for real. The acceptance seam is the built single HTML file opened through `file://` with network disabled and driven through the UI.
- Run engine tests against the same fixtures and expected values as the Python detector regression. The required cases are:
  - The one-minute regression video produces 103 attempts, 100 makes, and 97.09 percent, with each event frame within plus or minus 9 frames of the Python output.
  - The three longer sample videos produce 43 attempts and 28 makes at 65.12 percent, 20 attempts and 11 makes at 55.00 percent, and 24 attempts and 17 makes at 70.83 percent.
- Add smaller engine tests for observable failure behavior and lifecycle. The first release covers no hoop found, unsupported codec, cancellation, and the unsupported file type UI path. Decode failure, geometry change, and model load failure are typed in code but do not yet have dedicated browser fixtures.
- Add an engine check that clip output has the configured pre-roll and post-roll and that highlights contain only makes in frame order. Verify the downloaded bytes are a valid MP4 with the expected duration tolerance.
- Add a development-only parity harness that compares located hoop coordinates, sampled frame pixels, feature rows, and event lists against the Python oracle when a golden case fails. This harness is diagnostic and not a replacement for the behavior tests.
- Run the engine regression in headless Chromium with the WebAssembly execution provider so CI does not depend on a GPU. The WebGPU path is deferred and must be verified to produce the same results before it is enabled.
- The acceptance test opens the built file directly from disk, verifies there is exactly one HTML artifact with no sibling runtime assets, blocks all network requests, selects a fixture video, waits for the summary, asserts the expected counts, generates one clip and one highlight reel, and confirms both downloads are non-empty MP4 files.
- The build test checks that the template contains no external script or stylesheet references, and the browser acceptance test blocks and records every non-local request.
- Existing prior art is the Python detector regression suite with its event-level frame tolerance and published statistics. The repository has no existing browser end-to-end tests, so the new browser harness starts with this client.
- Large video fixtures stay outside version control or are provided through a documented test environment variable. Tests that require missing fixtures fail with a clear message instead of silently skipping.

## Out of Scope

- Removing, rewriting, or deploying the existing React SPA, Hono API, tRPC routers, Better Auth, PostgreSQL schema, Drizzle migrations, edge worker, or Python FastAPI service.
- Accounts, login, cloud sync, server-side history, sharing links, teams, billing, analytics, and telemetry.
- Backend processing, remote video URLs, HTTP upload, or any behavior that requires a server process.
- Flet, Pyodide, or a pure-Python browser implementation.
- Live streams, camera capture, multiple simultaneous videos, batch queues, and drag and drop of several files.
- Audio tracks in exported clips, clip trimming controls, slow motion, subtitles, thumbnails, and social formats.
- Live or 4K performance guarantees. Memory must stay bounded and long videos must be able to finish, but no frame-rate target is promised.
- Moving cameras, multiple hoops in one frame, non-basketball footage, detection accuracy improvements, and model training or retraining.
- Mobile browsers, Firefox, and Safari as supported targets for the first release.
- Persisting results across page reloads, offline install as a PWA, auto-update, and automatic model download.
- Repository cleanup, deleting legacy backend code, and migrating existing users or data.

## Further Notes

- The project issue tracker is not currently connected, so this spec is stored in the worktree. Run `/setup-matt-pocock-skills` to connect the tracker and publish it with the `ready-for-agent` label.
- The local source checkout contains uncommitted Python detector changes and untracked sample videos. The worktree starts from the last commit. Freeze the current oracle and its fixtures before starting parity work, otherwise the golden baseline will not be reproducible.
- The main technical risks are browser color conversion versus OpenCV BGR frames and exact YOLO postprocessing versus Ultralytics. The staged gates are browser capability under `file://`, hoop localization parity, decode pixel parity, full golden regression, clip encoding, and single-file offline acceptance.
- The existing sample videos are large. The one-minute fixture is about 31 MB, while the longer fixtures are 72 to 141 MB. They should not be added to the repository.
- Distribution of the HTML file includes the embedded model weights. The AGPL-3.0 label on the checkpoint and the repository's MIT license must be reconciled before any external distribution.
