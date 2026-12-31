import { EngineClient } from "./client";
import {
  EngineError,
  type DetectionResult,
  type EngineProgress,
} from "./types";

const client = new EngineClient();

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
};

const els = {
  dropzone: $<HTMLDivElement>("dropzone"),
  fileInput: $<HTMLInputElement>("file-input"),
  fileCard: $<HTMLDivElement>("file-card"),
  fileName: $<HTMLParagraphElement>("file-name"),
  fileDetail: $<HTMLParagraphElement>("file-detail"),
  changeFile: $<HTMLButtonElement>("change-file"),
  analyzeButton: $<HTMLButtonElement>("analyze-button"),
  capabilityError: $<HTMLDivElement>("capability-error"),
  progressSection: $<HTMLElement>("progress-section"),
  progressPhase: $<HTMLHeadingElement>("progress-phase"),
  progressBar: $<HTMLDivElement>("progress-bar"),
  progressFill: $<HTMLDivElement>("progress-fill"),
  progressDetail: $<HTMLSpanElement>("progress-detail"),
  progressPercent: $<HTMLSpanElement>("progress-percent"),
  cancelButton: $<HTMLButtonElement>("cancel-button"),
  errorSection: $<HTMLElement>("error-section"),
  errorTitle: $<HTMLParagraphElement>("error-title"),
  errorMessage: $<HTMLParagraphElement>("error-message"),
  errorDismiss: $<HTMLButtonElement>("error-dismiss"),
  workspace: $<HTMLDivElement>("workspace"),
  preview: $<HTMLVideoElement>("preview"),
  videoBadge: $<HTMLSpanElement>("video-badge"),
  currentTimeLabel: $<HTMLSpanElement>("current-time-label"),
  durationLabel: $<HTMLSpanElement>("duration-label"),
  stats: $<HTMLDivElement>("stats"),
  statAttempts: $<HTMLParagraphElement>("stat-attempts"),
  statMakes: $<HTMLParagraphElement>("stat-makes"),
  statPercentage: $<HTMLParagraphElement>("stat-percentage"),
  resultEmpty: $<HTMLDivElement>("result-empty"),
  eventList: $<HTMLDivElement>("event-list"),
  highlightsButton: $<HTMLButtonElement>("highlights-button"),
  exportsSection: $<HTMLElement>("exports-section"),
  exportsList: $<HTMLDivElement>("exports-list"),
  exportStatus: $<HTMLSpanElement>("export-status"),
  live: $<HTMLDivElement>("live"),
};

type State = {
  file: File | null;
  objectUrl: string | null;
  clipUrls: string[];
  result: DetectionResult | null;
  fps: number;
  durationSeconds: number;
  busy: boolean;
  abort: AbortController | null;
};

const state: State = {
  file: null,
  objectUrl: null,
  clipUrls: [],
  result: null,
  fps: 30,
  durationSeconds: 0,
  busy: false,
  abort: null,
};

let generation = 0;

const PHASE_LABELS: Record<EngineProgress["phase"], string> = {
  locating: "定位篮筐",
  tracking: "逐帧追踪",
  classifying: "出手分类",
  exporting: "导出视频",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(
      remainder,
    ).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(
    2,
    "0",
  )}`;
}

function baseName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "") || "basketball";
}

function announce(message: string): void {
  els.live.textContent = "";
  window.setTimeout(() => {
    els.live.textContent = message;
  }, 10);
}

function describeError(error: unknown): string {
  if (error instanceof EngineError) {
    switch (error.code) {
      case "HOOP_NOT_FOUND":
        return "没有找到可重复定位的篮筐。请确认视频是固定机位的远景篮筐画面。";
      case "UNSUPPORTED_MEDIA":
        return error.message;
      case "VIDEO_DECODE":
        return `视频解码失败：${error.message}`;
      case "MODEL_LOAD":
        return `模型加载失败：${error.message}`;
      case "CLIP_ENCODE":
        return `片段导出失败：${error.message}`;
      case "UNSUPPORTED_BROWSER":
        return error.message;
      case "CANCELLED":
        return "操作已取消。";
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

function showError(title: string, message: string): void {
  els.errorTitle.textContent = title;
  els.errorMessage.textContent = message;
  els.errorSection.hidden = false;
  announce(`${title}。${message}`);
}

function clearError(): void {
  els.errorSection.hidden = true;
}

function setResultVisible(visible: boolean): void {
  els.stats.hidden = !visible;
  els.eventList.hidden = !visible;
  els.resultEmpty.hidden = visible;
  els.highlightsButton.hidden =
    !visible || !state.result || state.result.total_makes === 0;
  els.highlightsButton.disabled =
    !visible || !state.result || state.result.total_makes === 0;
}

function updateProgress(progress: EngineProgress): void {
  els.progressSection.hidden = false;
  els.progressPhase.textContent = PHASE_LABELS[progress.phase] ?? "处理中";
  let percent = 0;
  let detail = progress.message ?? "处理中";
  if (progress.phase === "locating") {
    percent = progress.total
      ? Math.round((progress.completed / progress.total) * 10)
      : 1;
    detail = "正在定位篮筐…";
  } else if (progress.phase === "tracking") {
    percent = progress.total
      ? Math.round(10 + (progress.completed / progress.total) * 80)
      : 10;
    detail = `已处理 ${progress.completed} / ${progress.total ?? "?"} 帧`;
  } else if (progress.phase === "classifying") {
    percent = 92;
    detail = "正在整理出手事件…";
  } else if (progress.phase === "exporting") {
    percent = progress.total
      ? Math.round((progress.completed / progress.total) * 100)
      : 0;
    detail = `正在编码 ${progress.completed} / ${progress.total ?? "?"} 帧`;
  }
  percent = Math.max(0, Math.min(100, percent));
  els.progressFill.style.width = `${percent}%`;
  els.progressPercent.textContent = `${percent}%`;
  els.progressDetail.textContent = detail;
  els.progressBar.setAttribute("aria-valuenow", String(percent));
  if (progress.phase === "tracking" && progress.total) {
    els.progressBar.setAttribute("aria-valuemax", "100");
  }
}

function cancelActiveJob(): void {
  if (state.abort) {
    state.abort.abort();
    state.abort = null;
  } else {
    client.cancel();
  }
}

function revokeClipUrls(): void {
  for (const url of state.clipUrls) URL.revokeObjectURL(url);
  state.clipUrls = [];
}

function clearExports(): void {
  revokeClipUrls();
  els.exportsList.replaceChildren();
  els.exportsSection.hidden = true;
  els.exportStatus.hidden = true;
}

function resetForNewFile(): void {
  generation += 1;
  cancelActiveJob();
  state.busy = false;
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = null;
  revokeClipUrls();
  state.result = null;
  state.durationSeconds = 0;
  els.exportsList.replaceChildren();
  els.exportsSection.hidden = true;
  els.exportStatus.hidden = true;
  els.stats.hidden = true;
  els.eventList.hidden = true;
  els.eventList.replaceChildren();
  els.resultEmpty.hidden = false;
  els.highlightsButton.hidden = true;
  els.progressSection.hidden = true;
  els.errorSection.hidden = true;
  els.workspace.hidden = true;
  els.preview.pause();
  els.preview.removeAttribute("src");
  els.preview.load();
  els.currentTimeLabel.textContent = "00:00";
  els.durationLabel.textContent = "00:00";
  els.progressFill.style.width = "0%";
  els.progressPercent.textContent = "0%";
  els.progressBar.setAttribute("aria-valuenow", "0");
  els.analyzeButton.disabled = false;
  els.changeFile.disabled = false;
  for (const button of els.eventList.querySelectorAll("button")) {
    button.disabled = false;
  }
}

function isSupportedExtension(file: File): boolean {
  return /\.(mp4|mov)$/i.test(file.name);
}

function waitForMetadata(video: HTMLVideoElement): Promise<number> {
  return new Promise((resolve) => {
    if (
      video.readyState >= 1 &&
      Number.isFinite(video.duration) &&
      video.duration > 0
    ) {
      resolve(video.duration);
      return;
    }
    let settled = false;
    const finish = (duration: number) => {
      if (settled) return;
      settled = true;
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      window.clearTimeout(timer);
      resolve(duration);
    };
    const onLoaded = () => finish(video.duration);
    const onError = () => finish(0);
    const timer = window.setTimeout(() => finish(0), 4000);
    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("error", onError);
  });
}

async function handleFile(file: File): Promise<void> {
  if (!file) return;
  if (!isSupportedExtension(file)) {
    showError("不支持的文件", "请选择 MP4 或 MOV 格式的视频文件。");
    return;
  }
  resetForNewFile();
  clearError();
  state.file = file;
  els.fileName.textContent = file.name;
  els.fileDetail.textContent = `${formatBytes(file.size)} · 读取时长…`;
  els.dropzone.hidden = true;
  els.fileCard.hidden = false;
  els.analyzeButton.hidden = false;
  els.workspace.hidden = false;
  els.videoBadge.textContent = "待分析";
  els.resultEmpty.hidden = false;
  state.objectUrl = URL.createObjectURL(file);
  els.preview.src = state.objectUrl;
  els.preview.load();
  const duration = await waitForMetadata(els.preview);
  if (state.file !== file) return;
  state.durationSeconds = duration > 0 ? duration : 0;
  els.fileDetail.textContent = [
    formatBytes(file.size),
    state.durationSeconds > 0 ? formatTime(state.durationSeconds) : null,
    "MP4 / MOV · H.264",
  ]
    .filter(Boolean)
    .join(" · ");
  els.durationLabel.textContent = formatTime(state.durationSeconds);
}

function setInteractionDisabled(disabled: boolean): void {
  els.analyzeButton.disabled = disabled;
  els.changeFile.disabled = disabled;
  els.highlightsButton.disabled =
    disabled || !state.result || state.result.total_makes === 0;
  for (const button of els.eventList.querySelectorAll("button")) {
    (button as HTMLButtonElement).disabled = disabled;
  }
}

async function analyze(): Promise<void> {
  const file = state.file;
  if (!file || state.busy) return;
  const run = ++generation;
  state.busy = true;
  state.result = null;
  state.abort = new AbortController();
  clearError();
  clearExports();
  setResultVisible(false);
  els.resultEmpty.hidden = false;
  els.videoBadge.textContent = "分析中";
  setInteractionDisabled(true);
  els.progressSection.hidden = false;
  updateProgress({ phase: "locating", completed: 0, message: "正在定位篮筐" });
  const abort = state.abort;
  try {
    const out = await client.detect(file, {
      signal: abort.signal,
      onProgress: updateProgress,
    });
    if (run !== generation) return;
    state.result = out.result;
    state.fps =
      out.fps && Number.isFinite(out.fps) && out.fps >= 8 ? out.fps : 30;
    renderResult(out.result);
    els.videoBadge.textContent = "分析完成";
    els.workspace.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    });
    announce(
      `分析完成，共 ${out.result.total_attempts} 次出手，${out.result.total_makes} 次进球。`,
    );
  } catch (error) {
    if (run !== generation) return;
    if (error instanceof EngineError && error.code === "CANCELLED") {
      els.videoBadge.textContent = "已取消";
      announce("已取消分析。");
    } else {
      els.videoBadge.textContent = "分析失败";
      showError("分析失败", describeError(error));
    }
  } finally {
    if (run === generation) {
      state.abort = null;
      state.busy = false;
      els.progressSection.hidden = true;
      setInteractionDisabled(false);
    }
  }
}

function renderResult(result: DetectionResult): void {
  els.statAttempts.textContent = String(result.total_attempts);
  els.statMakes.textContent = String(result.total_makes);
  els.statPercentage.textContent = result.shooting_percentage.toFixed(2);
  els.stats.hidden = false;
  els.resultEmpty.hidden = true;
  els.eventList.hidden = false;
  const rows: HTMLElement[] = [];
  for (const event of result.shot_events) {
    const row = document.createElement("article");
    row.className = `event-row ${event.is_make ? "is-make" : "is-miss"}`;
    row.dataset.frame = String(event.frame);
    row.dataset.attempts = String(event.attempts);

    const index = document.createElement("div");
    index.className = "event-index";
    index.textContent = String(event.attempts).padStart(2, "0");

    const main = document.createElement("div");
    main.className = "event-main";
    const title = document.createElement("div");
    title.className = "event-title";
    const badge = document.createElement("span");
    badge.className = `badge ${event.is_make ? "badge-make" : "badge-miss"}`;
    badge.textContent = event.is_make ? "进球" : "失球";
    const titleText = document.createElement("span");
    titleText.textContent = `第 ${event.attempts} 次出手`;
    title.append(badge, titleText);
    const detail = document.createElement("p");
    detail.className = "event-detail";
    detail.textContent = `第 ${event.frame} 帧 · ${formatTime(
      event.frame / state.fps,
    )} · 累计 ${event.makes}/${event.attempts}`;
    main.append(title, detail);

    const actions = document.createElement("div");
    actions.className = "event-actions";
    const seek = document.createElement("button");
    seek.type = "button";
    seek.className = "button button-ghost button-small";
    seek.dataset.action = "seek";
    seek.dataset.frame = String(event.frame);
    seek.textContent = "定位";
    actions.append(seek);
    if (event.is_make) {
      const clip = document.createElement("button");
      clip.type = "button";
      clip.className = "button button-primary button-small";
      clip.dataset.action = "clip";
      clip.dataset.frame = String(event.frame);
      clip.dataset.number = String(event.attempts);
      clip.textContent = "导出片段";
      actions.append(clip);
    }
    row.append(index, main, actions);
    rows.push(row);
  }
  els.eventList.replaceChildren(...rows);
  els.highlightsButton.hidden = result.total_makes === 0;
  els.highlightsButton.disabled = result.total_makes === 0;
}

function seekToFrame(frame: number): void {
  const target = Math.max(0, frame / state.fps);
  els.preview.currentTime = target;
  els.preview.play().catch(() => {
    // Playback can be rejected by the browser; the frame is still seeked.
  });
}

function addExport(name: string, label: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  state.clipUrls.push(url);
  const card = document.createElement("article");
  card.className = "export-card";
  const video = document.createElement("video");
  video.controls = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.src = url;
  const body = document.createElement("div");
  body.className = "export-card-body";
  const meta = document.createElement("div");
  meta.style.minWidth = "0";
  const title = document.createElement("p");
  title.className = "export-title";
  title.textContent = label;
  const detail = document.createElement("p");
  detail.className = "export-detail";
  detail.textContent = `${name} · ${formatBytes(blob.size)}`;
  meta.append(title, detail);
  const link = document.createElement("a");
  link.className = "download-link";
  link.href = url;
  link.download = name;
  link.textContent = "下载 MP4";
  body.append(meta, link);
  card.append(video, body);
  els.exportsList.prepend(card);
  els.exportsSection.hidden = false;
  els.exportsSection.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
    block: "nearest",
  });
  announce(`已导出 ${label}。`);
}

async function runExport(
  task: (
    signal: AbortSignal,
    onProgress: (progress: EngineProgress) => void,
  ) => Promise<Blob>,
  name: string,
  label: string,
): Promise<void> {
  const file = state.file;
  if (!file || state.busy) return;
  const run = ++generation;
  state.busy = true;
  state.abort = new AbortController();
  clearError();
  setInteractionDisabled(true);
  els.exportStatus.hidden = false;
  els.exportStatus.textContent = "导出中…";
  els.progressSection.hidden = false;
  updateProgress({
    phase: "exporting",
    completed: 0,
    total: 1,
    message: "正在编码",
  });
  const abort = state.abort;
  try {
    const blob = await task(abort.signal, updateProgress);
    if (run !== generation) return;
    if (state.file === file) addExport(name, label, blob);
  } catch (error) {
    if (run !== generation) return;
    if (error instanceof EngineError && error.code === "CANCELLED") {
      announce("已取消导出。");
    } else {
      showError("导出失败", describeError(error));
    }
  } finally {
    if (run === generation) {
      state.abort = null;
      state.busy = false;
      els.progressSection.hidden = true;
      els.exportStatus.hidden = true;
      setInteractionDisabled(false);
    }
  }
}

function exportClip(frame: number, number: number): void {
  const file = state.file;
  if (!file || state.busy) return;
  const name = `${baseName(file.name)}-shot-${String(number).padStart(
    2,
    "0",
  )}-frame-${frame}.mp4`;
  void runExport(
    (signal, onProgress) =>
      client.exportShotClip(file, frame, { signal, onProgress }),
    name,
    `第 ${number} 球片段`,
  );
}

function exportHighlights(): void {
  const file = state.file;
  const result = state.result;
  if (!file || !result || state.busy) return;
  const frames = result.shot_events
    .filter((event) => event.is_make)
    .map((event) => event.frame);
  if (frames.length === 0) {
    showError("无法导出集锦", "当前结果里没有进球。");
    return;
  }
  const name = `${baseName(file.name)}-highlights.mp4`;
  void runExport(
    (signal, onProgress) =>
      client.exportHighlights(file, frames, { signal, onProgress }),
    name,
    `进球集锦 · ${frames.length} 球`,
  );
}

function checkCapability(): string[] {
  const missing: string[] = [];
  if (typeof Worker !== "function") missing.push("Web Worker");
  if (typeof WebAssembly !== "object") missing.push("WebAssembly");
  if (typeof VideoDecoder !== "function") missing.push("WebCodecs 视频解码");
  if (typeof VideoEncoder !== "function") missing.push("WebCodecs 视频编码");
  if (typeof OffscreenCanvas !== "function") missing.push("OffscreenCanvas");
  return missing;
}

function setupEvents(): void {
  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      els.fileInput.click();
    }
  });
  els.changeFile.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => {
    const file = els.fileInput.files?.[0];
    els.fileInput.value = "";
    if (file) void handleFile(file);
  });
  for (const eventName of ["dragenter", "dragover"]) {
    els.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      els.dropzone.classList.add("is-dragging");
    });
  }
  for (const eventName of ["dragleave", "dragend"]) {
    els.dropzone.addEventListener(eventName, () => {
      els.dropzone.classList.remove("is-dragging");
    });
  }
  els.dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    els.dropzone.classList.remove("is-dragging");
    const file = event.dataTransfer?.files?.[0];
    if (file) void handleFile(file);
  });
  els.analyzeButton.addEventListener("click", () => void analyze());
  els.cancelButton.addEventListener("click", () => {
    cancelActiveJob();
  });
  els.errorDismiss.addEventListener("click", clearError);
  els.highlightsButton.addEventListener("click", exportHighlights);
  els.eventList.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest(
      "button[data-action]",
    ) as HTMLButtonElement | null;
    if (!button) return;
    const frame = Number(button.dataset.frame);
    if (!Number.isFinite(frame)) return;
    if (button.dataset.action === "seek") {
      seekToFrame(frame);
    } else if (button.dataset.action === "clip") {
      exportClip(frame, Number(button.dataset.number) || 0);
    }
  });
  els.preview.addEventListener("timeupdate", () => {
    els.currentTimeLabel.textContent = formatTime(els.preview.currentTime);
  });
  els.preview.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(els.preview.duration)) {
      els.durationLabel.textContent = formatTime(els.preview.duration);
    }
  });
  window.addEventListener("beforeunload", () => {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    revokeClipUrls();
    cancelActiveJob();
  });
}

function init(): void {
  setupEvents();
  const missing = checkCapability();
  if (missing.length > 0) {
    els.capabilityError.hidden = false;
    els.capabilityError.textContent = `当前浏览器缺少 ${missing.join(
      "、",
    )}。请使用桌面版 Chrome 或 Edge 打开这个文件。`;
    els.dropzone.hidden = true;
    els.analyzeButton.hidden = true;
  }
  (window as any).__htmlClient = {
    detectVideo: async (file: File, options: any = {}) =>
      (await client.detect(file, options)).result,
    detectDebug: (file: File, options: any = {}) =>
      client.detectDebug(file, options),
    exportShotClip: (file: File, frame: number, options: any = {}) =>
      client.exportShotClip(file, frame, options),
    exportHighlights: (file: File, frames: number[], options: any = {}) =>
      client.exportHighlights(file, frames, options),
    probeFrame: (file: File, frame: number, options: any = {}) =>
      client.probeFrame(file, frame, options),
    cancel: () => client.cancel(),
  };
}

init();
