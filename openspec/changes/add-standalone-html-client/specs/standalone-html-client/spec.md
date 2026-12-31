## ADDED Requirements

### Requirement: Single-file offline client

The standalone HTML client SHALL be delivered as one HTML file that embeds all runtime code, Worker code, model weights, WebAssembly binaries, styles, and fonts.

#### Scenario: Open from local disk

- **WHEN** a user opens the generated HTML file from local disk in a supported desktop browser
- **THEN** the client starts without a server process, account, configuration, or additional runtime dependency

#### Scenario: Run without network access

- **WHEN** the client is open with network access disabled
- **THEN** video selection, detection, result display, clip export, and download continue to work, and the page attempts no network request

#### Scenario: Reject external runtime assets

- **WHEN** the build output references a script, stylesheet, font, model, worker, or WebAssembly asset outside the HTML file
- **THEN** the build fails

### Requirement: Local video analysis

The client SHALL analyze a locally selected or dropped MP4 or MOV video with an H.264 video track entirely inside the browser.

#### Scenario: Select a supported video

- **WHEN** a user selects a supported local video file
- **THEN** the client displays the file name, size, and duration and allows analysis to start

#### Scenario: Analyze a supported video

- **WHEN** analysis runs on a supported video
- **THEN** the client decodes the video, locates the hoop, processes the frames, and reports attempt, make, and percentage statistics plus ordered shot events

#### Scenario: Reject an unsupported container or codec

- **WHEN** a user selects a file whose container or video codec is not supported
- **THEN** the client explains the unsupported media instead of returning a zero-attempt result

### Requirement: Detection parity

The browser detection engine SHALL reproduce the Python detector's behavior on the frozen regression fixtures.

#### Scenario: Match published regression results

- **WHEN** the regression fixtures are analyzed in the browser
- **THEN** the summary counts and percentages match the Python detector and every event frame is within plus or minus nine frames of the Python event list

#### Scenario: Report no hoop found

- **WHEN** the detector cannot find a repeatable hoop
- **THEN** the client reports a hoop-not-found failure and does not show zero attempts as a successful result

#### Scenario: Report decode failure

- **WHEN** the video is truncated, corrupt, or changes geometry during decoding
- **THEN** the client reports a decode failure instead of completing with partial statistics

### Requirement: Results presentation

The client SHALL present the current analysis result without requiring a page reload or a backend.

#### Scenario: Show summary and events

- **WHEN** analysis completes
- **THEN** the client shows total attempts, total makes, shooting percentage, and shot events ordered by frame with make or miss and running counts

#### Scenario: Switch between summary and detail

- **WHEN** the user switches between the result summary and the event detail view in the same page session
- **THEN** the current result and selected video remain available without running detection again

#### Scenario: Start another video

- **WHEN** the user selects a new video after a result is shown
- **THEN** the old result and generated object URLs are cleared or replaced and the new video can be analyzed

### Requirement: Clip and highlight export

The client SHALL export a single-shot clip or an ordered highlight reel of all made shots as H.264 MP4 files.

#### Scenario: Export a single made shot

- **WHEN** the user requests a clip for a made event
- **THEN** the client encodes a clip from two seconds before the event frame through one second after it and offers the result for playback and download

#### Scenario: Export highlights

- **WHEN** the user requests highlights
- **THEN** the client exports all made events in frame order using the same two-second before and one-second after window

#### Scenario: Exclude misses from highlights

- **WHEN** the event list contains misses
- **THEN** misses do not create highlights

#### Scenario: Encoder failure

- **WHEN** the browser cannot encode the requested MP4
- **THEN** the client shows an actionable export failure and keeps the analysis result available for retry

### Requirement: Progress, cancellation, and typed failures

The client SHALL keep detection work off the page thread and report progress, cancellation, and typed failures.

#### Scenario: Report progress

- **WHEN** analysis or export is running
- **THEN** the client reports the current phase and progress and the interface remains usable

#### Scenario: Cancel a running analysis

- **WHEN** the user cancels a running analysis
- **THEN** the client stops the active job, releases its buffers, and returns to a usable state

#### Scenario: Model load failure

- **WHEN** the embedded model cannot be initialized
- **THEN** the client reports a model load failure and does not start frame processing

### Requirement: Browser capability handling

The client SHALL declare its supported browser baseline and handle missing acceleration without changing detection results.

#### Scenario: Unsupported browser

- **WHEN** the page is opened in a browser without the required WebCodecs and WebAssembly capabilities
- **THEN** the client shows an explicit unsupported-browser message and does not start analysis

#### Scenario: WebGPU unavailable

- **WHEN** WebGPU is unavailable but WebAssembly inference is supported
- **THEN** the client runs detection through the WebAssembly path and returns the same results

#### Scenario: Local-file security model

- **WHEN** the user selects a local video
- **THEN** the video is read through the browser file API and is not uploaded or sent over the network
