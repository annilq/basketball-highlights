import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const htmlPath = resolve(appRoot, "dist/basketball-highlights.html");
const fixturesDir = resolve(
  process.env.HTML_CLIENT_FIXTURE_DIR ??
    resolve(appRoot, "../../shot-detector"),
);
const goldenDir = resolve(appRoot, "test/fixtures");
const shotVideo = resolve(fixturesDir, "shot.mp4");

assert.ok(
  existsSync(htmlPath),
  `Missing build output: ${htmlPath}. Run bun run build first.`,
);
assert.ok(
  existsSync(shotVideo),
  `Missing fixture video: ${shotVideo}. Set HTML_CLIENT_FIXTURE_DIR to the directory containing shot.mp4, 1.mp4, 2.mp4, 3.mp4.`,
);

const distFiles = readdirSync(resolve(appRoot, "dist"));
assert.deepEqual(
  distFiles,
  ["basketball-highlights.html"],
  "The build output must contain exactly one HTML file and no sibling runtime assets.",
);

const macChrome =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const executablePath =
  process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)
    ? process.env.CHROME_PATH
    : existsSync(macChrome)
      ? macChrome
      : undefined;
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : { channel: "chrome" }),
  args: ["--no-sandbox"],
});

async function openOfflinePage() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const blocked: string[] = [];
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (
      url.startsWith("file:") ||
      url.startsWith("blob:") ||
      url.startsWith("data:")
    ) {
      await route.continue();
    } else {
      blocked.push(url);
      await route.abort();
    }
  });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("request", (request) => requests.push(request.url()));
  await page.goto(pathToFileURL(htmlPath).href);
  await page.waitForFunction(
    () => Boolean((window as any).__htmlClient),
    null,
    {
      timeout: 60000,
    },
  );
  return { context, page, blocked, pageErrors, requests };
}

function shiftTime(seconds: number): string {
  return `${seconds.toFixed(1)}s`;
}

try {
  const golden = JSON.parse(
    readFileSync(resolve(goldenDir, "golden-shot.json"), "utf8"),
  ) as {
    total_attempts: number;
    total_makes: number;
    shooting_percentage: number;
    shot_events: Array<{ frame: number; is_make: boolean }>;
  };

  console.log("browser: opening single HTML via file:// with network blocked");
  const run = await openOfflinePage();
  const started = performance.now();
  await run.page.setInputFiles("#file-input", shotVideo);
  await run.page.waitForSelector("#file-card:not([hidden])");
  await run.page.click("#analyze-button");
  await run.page.waitForFunction(
    () =>
      document.querySelector("#video-badge")?.textContent === "分析完成" ||
      !(document.querySelector("#error-section") as HTMLElement | null)?.hidden,
    null,
    { timeout: 300000 },
  );
  await run.page.waitForTimeout(300);

  const analysisTime = performance.now() - started;
  assert.equal(
    (await run.page.textContent("#video-badge")) ?? "",
    "分析完成",
    (await run.page.textContent("#error-message")) ?? "",
  );
  const attempts = Number(await run.page.textContent("#stat-attempts"));
  const makes = Number(await run.page.textContent("#stat-makes"));
  const percentage = Number(await run.page.textContent("#stat-percentage"));
  assert.equal(attempts, golden.total_attempts, "attempt count mismatch");
  assert.equal(makes, golden.total_makes, "make count mismatch");
  assert.equal(percentage, golden.shooting_percentage, "percentage mismatch");

  const rows = await run.page.locator(".event-row").evaluateAll((elements) =>
    elements.map((element) => ({
      frame: Number((element as HTMLElement).dataset.frame),
      isMake: element.classList.contains("is-make"),
    })),
  );
  assert.equal(rows.length, golden.shot_events.length, "event count mismatch");
  let maxFrameDelta = 0;
  rows.forEach((row, index) => {
    const expected = golden.shot_events[index];
    maxFrameDelta = Math.max(
      maxFrameDelta,
      Math.abs(row.frame - expected.frame),
    );
    assert.equal(row.isMake, expected.is_make, `event ${index + 1} make flag`);
  });
  assert.ok(
    maxFrameDelta <= 9,
    `event frame delta ${maxFrameDelta} exceeds tolerance 9`,
  );
  console.log(
    `browser: UI regression passed in ${shiftTime(analysisTime / 1000)}; 103 attempts, 100 makes, max frame delta ${maxFrameDelta}`,
  );

  const firstClip = run.page
    .locator(".event-row button[data-action=clip]")
    .first();
  await firstClip.click();
  await run.page.waitForSelector(
    "#exports-section:not([hidden]) .export-card",
    { timeout: 120000 },
  );
  const clipInfo = await run.page
    .locator(".export-card .download-link")
    .first()
    .evaluate(async (anchor) => {
      const href = (anchor as HTMLAnchorElement).href;
      const blob = await (await fetch(href)).blob();
      const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
      const video = document.createElement("video");
      video.src = URL.createObjectURL(blob);
      const duration = await new Promise<number>((resolve) => {
        const timer = setTimeout(() => resolve(0), 3000);
        video.addEventListener(
          "loadedmetadata",
          () => {
            clearTimeout(timer);
            resolve(video.duration);
          },
          { once: true },
        );
        video.addEventListener(
          "error",
          () => {
            clearTimeout(timer);
            resolve(0);
          },
          { once: true },
        );
      });
      URL.revokeObjectURL(video.src);
      return {
        type: blob.type,
        size: blob.size,
        magic: String.fromCharCode(...head).slice(4, 8),
        duration,
      };
    });
  assert.equal(clipInfo.type, "video/mp4");
  assert.ok(clipInfo.size > 10000, "clip is unexpectedly small");
  assert.equal(clipInfo.magic, "ftyp", "clip is not an MP4 container");
  assert.ok(
    clipInfo.duration > 2.5 && clipInfo.duration < 3.6,
    `clip duration ${clipInfo.duration} is outside the expected two-before and one-after window`,
  );
  console.log(
    `browser: single clip exported through UI (${clipInfo.size} bytes)`,
  );

  await run.page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "browser-probe";
    input.hidden = true;
    document.body.appendChild(input);
  });
  await run.page.setInputFiles("#browser-probe", shotVideo);
  const makeFrames = golden.shot_events
    .filter((event) => event.is_make)
    .slice(0, 2)
    .map((event) => event.frame);
  const highlightsInfo = await run.page.evaluate(async (frames) => {
    const input = document.getElementById("browser-probe") as HTMLInputElement;
    const file = input.files![0];
    const blob = await (window as any).__htmlClient.exportHighlights(
      file,
      frames,
    );
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    return {
      type: blob.type,
      size: blob.size,
      magic: String.fromCharCode(...head).slice(4, 8),
    };
  }, makeFrames);
  assert.equal(highlightsInfo.type, "video/mp4");
  assert.ok(highlightsInfo.size > 10000, "highlights are unexpectedly small");
  assert.equal(highlightsInfo.magic, "ftyp");
  console.log(
    `browser: two-shot highlight reel exported (${highlightsInfo.size} bytes)`,
  );

  if (process.env.HTML_CLIENT_GOLDEN_ALL === "1") {
    for (const name of ["1", "2", "3"]) {
      const video = resolve(fixturesDir, `${name}.mp4`);
      assert.ok(existsSync(video), `Missing fixture video: ${video}`);
      await run.page.setInputFiles("#browser-probe", video);
      const result = await run.page.evaluate(async () => {
        const input = document.getElementById(
          "browser-probe",
        ) as HTMLInputElement;
        return (window as any).__htmlClient.detectVideo(input.files![0]);
      });
      const expected = JSON.parse(
        readFileSync(resolve(goldenDir, `golden-${name}.json`), "utf8"),
      ) as {
        total_attempts: number;
        total_makes: number;
        shooting_percentage: number;
        shot_events: Array<{ frame: number; is_make: boolean }>;
      };
      assert.equal(
        result.total_attempts,
        expected.total_attempts,
        `${name}.mp4 attempt count`,
      );
      assert.equal(
        result.total_makes,
        expected.total_makes,
        `${name}.mp4 make count`,
      );
      assert.equal(
        result.shooting_percentage,
        expected.shooting_percentage,
        `${name}.mp4 percentage`,
      );
      assert.equal(
        result.shot_events.length,
        expected.shot_events.length,
        `${name}.mp4 event count`,
      );
      let delta = 0;
      result.shot_events.forEach(
        (event: { frame: number; is_make: boolean }, index: number) => {
          delta = Math.max(
            delta,
            Math.abs(event.frame - expected.shot_events[index].frame),
          );
          assert.equal(
            event.is_make,
            expected.shot_events[index].is_make,
            `${name}.mp4 event ${index + 1} make flag`,
          );
        },
      );
      assert.ok(delta <= 9, `${name}.mp4 max frame delta ${delta} > 9`);
      console.log(
        `browser: ${name}.mp4 golden passed; max frame delta ${delta}`,
      );
    }
  }

  const cancelCode = await run.page.evaluate(async () => {
    const input = document.getElementById("browser-probe") as HTMLInputElement;
    const file = input.files![0];
    const pending = (window as any).__htmlClient.detectVideo(file);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    (window as any).__htmlClient.cancel();
    try {
      await pending;
      return "resolved";
    } catch (error) {
      return (error as any).code ?? String(error);
    }
  });
  assert.equal(cancelCode, "CANCELLED", "cancelled detection must reject");
  console.log("browser: cancellation rejects with CANCELLED");

  await run.page.setInputFiles(
    "#browser-probe",
    resolve(goldenDir, "no-hoop.mp4"),
  );
  const noHoop = await run.page.evaluate(async () => {
    const input = document.getElementById("browser-probe") as HTMLInputElement;
    try {
      await (window as any).__htmlClient.detectVideo(input.files![0]);
      return { code: "RESOLVED" };
    } catch (error) {
      return { code: (error as any).code, message: String(error) };
    }
  });
  assert.equal(noHoop.code, "HOOP_NOT_FOUND", JSON.stringify(noHoop));
  console.log("browser: no-hoop video returns HOOP_NOT_FOUND");

  await run.page.setInputFiles(
    "#browser-probe",
    resolve(goldenDir, "unsupported-vp9.mp4"),
  );
  const unsupported = await run.page.evaluate(async () => {
    const input = document.getElementById("browser-probe") as HTMLInputElement;
    try {
      await (window as any).__htmlClient.detectVideo(input.files![0]);
      return { code: "RESOLVED" };
    } catch (error) {
      return { code: (error as any).code, message: String(error) };
    }
  });
  assert.equal(
    unsupported.code,
    "UNSUPPORTED_MEDIA",
    JSON.stringify(unsupported),
  );
  console.log("browser: VP9 MP4 returns UNSUPPORTED_MEDIA");

  await run.page.setInputFiles("#file-input", {
    name: "not-a-video.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not a video"),
  });
  await run.page.waitForFunction(
    () =>
      !(document.querySelector("#error-section") as HTMLElement | null)?.hidden,
    null,
    { timeout: 10000 },
  );
  const rejectedMessage = await run.page.textContent("#error-section");
  assert.ok(
    rejectedMessage?.includes("MP4") || rejectedMessage?.includes("MOV"),
    "unsupported extension should explain the supported formats",
  );
  console.log("browser: unsupported file type rejected in UI");

  assert.deepEqual(run.blocked, [], "the app attempted external requests");
  const externalRequests = run.requests.filter(
    (url) =>
      !url.startsWith("file:") &&
      !url.startsWith("blob:") &&
      !url.startsWith("data:"),
  );
  assert.deepEqual(externalRequests, [], "non-local requests were observed");
  assert.deepEqual(run.pageErrors, [], "the page raised runtime errors");
  console.log(
    `browser: offline checks passed; ${run.requests.length} local/blob requests`,
  );
  await run.context.close();
} finally {
  await browser.close();
}
