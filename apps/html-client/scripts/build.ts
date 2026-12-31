import { build } from "esbuild";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(appRoot, "dist");
const workerOut = resolve(dist, "worker.bundle.js");
const mainOut = resolve(dist, "main.bundle.js");
const outputHtml = resolve(dist, "basketball-highlights.html");

const ortRoot = resolve(appRoot, "node_modules/onnxruntime-web");
const ortWasm = resolve(ortRoot, "dist/ort-wasm-simd-threaded.wasm");
const opencvPath = resolve(
  appRoot,
  "node_modules/@techstark/opencv-js/dist/opencv.js",
);
const modelPath = resolve(appRoot, "assets/best.onnx");

const base64 = (path: string) => readFileSync(path).toString("base64");

const assetsPreamble = [
  "globalThis.__HTML_CLIENT_ASSETS__ = {",
  `  modelBase64: ${JSON.stringify(base64(modelPath))},`,
  `  ortWasmBase64: ${JSON.stringify(base64(ortWasm))},`,
  "};",
].join("\n");

mkdirSync(dist, { recursive: true });

await build({
  entryPoints: [resolve(appRoot, "src/worker.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  outfile: workerOut,
  minify: true,
  legalComments: "none",
  define: { "import.meta.url": "self.location.href" },
  logLevel: "warning",
});

await build({
  entryPoints: [resolve(appRoot, "src/main.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  outfile: mainOut,
  minify: true,
  legalComments: "none",
  logLevel: "warning",
});

const opencvSource = readFileSync(opencvPath, "utf8");
const workerBundle = readFileSync(workerOut, "utf8");
const workerSource = `${assetsPreamble}\n;\n${opencvSource}\n;\n${workerBundle}`;

if (/<\/script/i.test(workerSource)) {
  throw new Error(
    "Worker source contains </script and cannot be embedded as raw HTML text.",
  );
}
if (workerSource.includes("\u0000")) {
  throw new Error(
    "Worker source contains NUL and cannot be embedded as raw HTML text.",
  );
}
if (workerSource.includes("\r")) {
  throw new Error(
    "Worker source contains CR and cannot be embedded as raw HTML text.",
  );
}

const css = readFileSync(resolve(appRoot, "src/styles.css"), "utf8");
const mainJs = readFileSync(mainOut, "utf8");
const template = readFileSync(
  resolve(appRoot, "src/index.template.html"),
  "utf8",
);
if (
  /<script\b[^>]*\bsrc\s*=/i.test(template) ||
  /<link\b[^>]*\bhref\s*=/i.test(template) ||
  /@import\s+url\(\s*['"]?https?:/i.test(template)
) {
  throw new Error(
    "The HTML template references an external runtime asset; inline it instead.",
  );
}
const html = template
  .replace("/*__CSS__*/", () => css)
  .replace("/*__MAIN_JS__*/", () => mainJs)
  .replace("__WORKER_SOURCE__", () => workerSource);

if (
  html.includes("__WORKER_SOURCE__") ||
  html.includes("/*__MAIN_JS__*/") ||
  html.includes("/*__CSS__*/")
) {
  throw new Error("An HTML template placeholder was not replaced.");
}

writeFileSync(outputHtml, html);
unlinkSync(workerOut);
unlinkSync(mainOut);

console.log(
  JSON.stringify(
    {
      output: outputHtml,
      bytes: statSync(outputHtml).size,
      mib: +(statSync(outputHtml).size / 1048576).toFixed(2),
      opencvBytes: statSync(opencvPath).size,
      ortWasmBytes: statSync(ortWasm).size,
      modelBytes: statSync(modelPath).size,
    },
    null,
    2,
  ),
);

if (process.argv.includes("--serve")) {
  const port = Number(process.env.PORT ?? 5273);
  const server = Bun.serve({
    port,
    fetch() {
      return new Response(Bun.file(outputHtml), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  console.log(`Serving ${outputHtml} at ${server.url}`);
}
