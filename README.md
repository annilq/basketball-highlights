# basketball-highlights

篮球投篮检测与集锦生成的 monorepo。用户上传一段比赛视频，系统检测每次出手与命中，统计命中率，并生成单个进球片段或集锦视频。

项目当前只做检测与导出，不保存结果。没有账号、没有数据库，刷新页面后上一次的检测结果就不在了，需要重新解析。

## 业务与实现状态

| 业务 | 状态 | 实现位置 |
| --- | --- | --- |
| 本地视频上传 | 已实现，写 API 进程本地 `./uploads` | `apps/api/lib/app.ts`、`apps/app/routes/(app)/shot-detection.tsx` |
| 投篮检测与命中率统计 | 已实现，结果直接返回前端 | `apps/api/routers/shotDetection.ts`、`apps/shot-detector/fixed_hoop.py` |
| 单球片段与集锦生成 | 后端已实现，前端只触发并打印返回路径 | `apps/shot-detector/app.py`、`apps/app/lib/queries/shot-detection.ts` |
| 单文件离线 HTML 客户端 | 已实现，浏览器内选视频、识别并导出片段与集锦 | `apps/html-client/` |
| 仪表盘、分析、用户、报告、设置 | 模板占位，数据写死或 TODO | `apps/app/routes/(app)/` |

## 实现结构

### 目录职责

- `apps/app/`：Vite 7 + React 19 单页应用，TanStack Router 管路由，TanStack Query 管服务端状态，`worker.ts` 提供静态资源与 `/api/*` 代理。
- `apps/api/`：Hono + tRPC 接口，把检测与导出请求转发给 Python 服务。
- `apps/shot-detector/`：FastAPI + YOLOv8 + OpenCV 投篮检测服务。
- `apps/html-client/`：单文件离线 HTML 客户端，浏览器内完成检测与导出，不依赖 API、数据库或 Python 服务。
- `packages/ui/`：共享 shadcn/ui 组件；`packages/typescript-config/`：共享 TS 配置。
- `packages/core/`：空占位；`packages/ws-protocol/`：未接入的 WebSocket 示例。
- `infra/`：Terraform 配置，管理 Cloudflare Worker 元数据、DNS 和可选 GCP 资源。

### 投篮检测主链路

1. 用户在 `/shot-detection` 拖入视频或填写 `videoUrl`。前端先 `POST /api/shot-detection/upload`，把文件写到 API 进程本地 `./uploads/` 并拿到 `/uploads/<filename>`。
2. 前端调用 tRPC `shotDetection.detectShots`。`apps/api/routers/shotDetection.ts` 向 `http://localhost:8000/detect-shots` POST `{ video_url }`。
3. Python 服务 `apps/shot-detector/app.py` 调用单例 `ShotDetectorAPI.detect_shots`，返回 `total_attempts`、`total_makes`、`shooting_percentage`、`shot_events[]` 和 `player_tracks[]`。
4. API 用 Zod 校验响应后原样返回，不做落库，也没有其它副作用。
5. 前端用返回值直接在同页渲染统计与逐球列表，`videoUrl` 保存在组件状态里。
6. Generate Clip 与 Generate Highlights 分别调用 `generateShotClip`、`generateHighlights`，转发到 Python 的 `/generate-shot-clip` 与 `/generate-highlights`。前端目前只把返回的 `clip_path` 或 `highlights_path` 打印到控制台。

### 进球判定算法

当前服务在 `apps/shot-detector/fixed_hoop.py`。YOLOv8 只在抽样帧里定位篮筐，逐帧判定不再跑 YOLO。

1. `extract` 读取开头 40 帧并抽样视频多个位置，用 `locate` 在中心裁剪块上以 `conf=0.10` 跑 YOLO，按位置聚类与投票取篮筐中心和宽度。找不到篮筐时抛 `HoopNotFoundError`。
2. `Stabilizer` 用篮板上方的灰度模板做 `cv2.matchTemplate` 跟踪篮筐，把每帧裁剪并缩放到 144x140 的归一化 ROI，篮筐宽度统一为 28 像素。
3. `features` 在 ROI 上计算 9 列特征，包括橙色球体在上下半区的峰值位置与 support、篮网与篮筐区域的帧间运动、网内球体 support。
4. `classify` 按镜头切换分段，把连续接近篮筐的帧归为一次出手，结合篮网持续运动、篮筐扰动与反弹特征判定进球或失球，输出 `(frame, is_make)` 事件和命中率。

`apps/shot-detector/shot_detector.py` 是上游 Avi Shah 的原版逐帧全图 YOLO 实现，仍保留供参考，没有接入 FastAPI。

### 部署形态

`apps/app`、`apps/api` 是 Cloudflare Workers 应用，`apps/app` 通过 service binding 代理 `/api/*` 到 `apps/api`；Terraform 在 `infra/` 中管理 Worker 元数据、DNS 与可选的 GCP 资源。Python 服务通过 `apps/shot-detector/Dockerfile` 独立打包，当前没有接入 Terraform。`apps/api/routers/shotDetection.ts` 将 Python 地址硬编码为 `http://localhost:8000`，跑检测必须同时启动该服务。

上传路由用 `fs.writeFile` 写 API 进程的本地磁盘。Cloudflare Workers 没有可写文件系统，这条路由只在本地 Bun 进程里能跑，`wrangler deploy` 之后会失败。部署前需要先把视频存储换成对象存储。

## 本地运行

需要 Bun 1.3+、Python 3.12+ 和 uv。不需要 PostgreSQL。

```bash
bun install
```

在根目录 `.env` 或 `.env.local` 中配置 `ENVIRONMENT`、`APP_NAME`、`APP_ORIGIN`、`OPENAI_API_KEY`。`apps/api/lib/env.ts` 要求这些字段存在。前端另需 `GOOGLE_CLOUD_PROJECT` 和 `GA_MEASUREMENT_ID`。

```bash
bun dev
```

`bun dev` 同时启动前端应用、API 和 Python 检测服务。单独启动 Python 服务可用以下命令。

```bash
cd apps/shot-detector
uv venv
source .venv/bin/activate
uv sync
uv run uvicorn app:app --port 8000
```

其他命令见 `package.json`，包括 `bun lint`、`bun typecheck`、`bun test`、`bun app:build` 和 `bun api:build`。

离线单文件客户端不需要 API 或 Python 服务，构建后直接打开 HTML：

```bash
bun --cwd apps/html-client build
open apps/html-client/dist/basketball-highlights.html
```

浏览器测试需要提供本机视频夹具目录，详见 `apps/html-client/README.md`。

单文件客户端的发布产物是 `apps/html-client/dist/basketball-highlights.html`。发布、分发、排障、回滚和授权门禁见 [部署与运营指南](apps/html-client/docs/deployment.md)。

## 已知缺口

- 片段与集锦生成没有播放或下载入口，结果路径只打印到控制台。
- 检测结果不持久化。客户关掉页面后想再导出，只能重新解析一遍。
- 上传写本地磁盘，无法直接在 Cloudflare Workers 上运行。
- `apps/app` 里还有仪表盘、分析、用户、报告、设置五个占位页，数据写死，从侧边栏能进入。
