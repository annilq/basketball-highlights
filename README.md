# basketball-highlights

篮球投篮检测与集锦生成的 monorepo。用户上传一段比赛视频，系统检测每次出手与命中，统计命中率，并生成单个进球片段或集锦视频。

当前代码包含两层内容。营销站面向 AI 篮球高光剪辑 SaaS，实际跑通的业务是投篮检测统计与片段、集锦生成。营销站宣称的 4K 导出、社交平台多格式、批量处理、订阅支付等功能尚未在主应用中实现。

## 业务与实现状态

| 业务                                           | 状态                                              | 实现位置                                                                                      |
| ---------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 营销站（首页、功能、定价、关于，中英双语）     | 已实现静态页面                                    | `apps/web/pages/`，Astro 5 + Tailwind CSS v4                                                  |
| 邮箱密码、Google OAuth、Passkey、邮箱 OTP 登录 | 已实现                                            | `apps/api/lib/auth.ts`，`apps/app/routes/(auth)/login.tsx`                                    |
| 本地视频上传                                   | 已实现，写本地 `./uploads`                        | `apps/api/lib/app.ts`，`apps/app/routes/(app)/shot-detection.tsx`                             |
| 投篮检测与命中率统计                           | 已实现，结果落库                                  | `apps/api/routers/shotDetection.ts`，`apps/shot-detector/fixed_hoop.py`                       |
| 我的投篮与逐球详情                             | 已实现                                            | `apps/app/routes/(app)/my-shots.tsx`，`apps/app/routes/(app)/shotdetectiondetail/$shotId.tsx` |
| 单球片段与集锦生成                             | 后端已实现，前端只触发并打印返回路径              | `apps/shot-detector/app.py`，`apps/app/lib/queries/shot-detection.ts`                         |
| 单文件离线 HTML 客户端                         | 已实现，单文件可离线选视频、识别并导出片段/集锦   | `apps/html-client/`                                                                           |
| 用户角色与侧边栏过滤                           | 仅按 `user.role === "admin"` 过滤菜单，路由无守卫 | `apps/app/components/layout/sidebar.tsx`                                                      |
| 仪表盘、分析、用户、报告、设置、组织接口       | 模板占位，数据写死或 TODO                         | `apps/app/routes/(app)/`，`apps/api/routers/user.ts`，`apps/api/routers/organization.ts`      |

## 实现结构

### 目录职责

- `apps/web/`：Astro 5 静态营销站和 Hono 边缘路由 `worker.ts`。
- `apps/app/`：Vite 7 + React 19 单页应用，TanStack Router 管路由，TanStack Query 管服务端状态。
- `apps/api/`：Hono + tRPC 接口、Better Auth 鉴权、Resend 邮件发送。
- `apps/shot-detector/`：FastAPI + YOLOv8 + OpenCV 投篮检测服务。
- `apps/html-client/`：独立的单文件离线 HTML 客户端，浏览器内完成检测与导出，不依赖 API、数据库或 Python 服务。
- `db/`：Drizzle ORM 表结构、迁移和种子脚本。
- `packages/ui/`：共享 shadcn/ui 组件；`packages/email/`：React Email 模板；`packages/typescript-config/`：共享 TS 配置。
- `packages/core/`：空占位；`packages/ws-protocol/`：未接入的 WebSocket 示例。
- `infra/`：Terraform 配置，管理 Cloudflare Hyperdrive、DNS 和可选 GCP 资源。

### 投篮检测主链路

1. 用户在 `/shot-detection` 拖入视频或填写 `videoUrl`。前端先 `POST /api/shot-detection/upload`，把文件写到 API 进程本地 `./uploads/` 并拿到 `/uploads/<filename>`。
2. 前端调用 tRPC `shotDetection.detectShots`。`apps/api/routers/shotDetection.ts` 向 `http://localhost:8000/detect-shots` POST `{ video_url }`。
3. Python 服务 `apps/shot-detector/app.py` 调用单例 `ShotDetectorAPI.detect_shots`，返回 `total_attempts`、`total_makes`、`shooting_percentage` 和 `shot_events[]`。
4. API 用 Zod 校验响应，把汇总写入 `shotDetection` 表，逐球事件写入 `shotEvent` 表，并按 `ctx.user.id` 归属。
5. `/my-shots` 查询当前用户的检测记录，`/shotdetectiondetail/$shotId` 查询单条记录与按帧排序的事件。
6. 详情页的 Generate Clip 与 Generate Highlights 分别调用 `generateShotClip`、`generateHighlights`，转发到 Python 的 `/generate-shot-clip` 与 `/generate-highlights`。前端目前只把返回的 `clip_path` 或 `highlights_path` 打印到控制台。

### 进球判定算法

当前服务在 `apps/shot-detector/fixed_hoop.py`。YOLOv8 只在抽样帧里定位篮筐，逐帧判定不再跑 YOLO。

1. `extract` 读取开头 40 帧并抽样视频多个位置，用 `locate` 在中心裁剪块上以 `conf=0.10` 跑 YOLO，按位置聚类与投票取篮筐中心和宽度。找不到篮筐时抛 `HoopNotFoundError`。
2. `Stabilizer` 用篮板上方的灰度模板做 `cv2.matchTemplate` 跟踪篮筐，把每帧裁剪并缩放到 144x140 的归一化 ROI，篮筐宽度统一为 28 像素。
3. `features` 在 ROI 上计算 9 列特征，包括橙色球体在上下半区的峰值位置与 support、篮网与篮筐区域的帧间运动、网内球体 support。
4. `classify` 按镜头切换分段，把连续接近篮筐的帧归为一次出手，结合篮网持续运动、篮筐扰动与反弹特征判定进球或失球，输出 `(frame, is_make)` 事件和命中率。

`apps/shot-detector/shot_detector.py` 是上游 Avi Shah 的原版逐帧全图 YOLO 实现，仍保留供参考，没有接入 FastAPI。

### 鉴权与数据模型

`apps/api/lib/auth.ts` 用 Better Auth 和官方 Drizzle adapter 管理用户、会话、组织、团队与 Passkey，邮件通过 Resend 和 `@repo/email` 模板发送。登录时 after hook 设置 `__Host-auth`（HTTPS）或 `auth`（本地 HTTP）路由提示 cookie，`apps/web/worker.ts` 据此决定 `/` 转发到主应用还是返回营销静态页。设计依据见 `docs/adr/001-auth-hint-cookie.md`。

`db/schema/` 共 12 张表，10 张服务 Better Auth 与组织模型，2 张是 `shotDetection` 和 `shotEvent`。`apps/api/worker.ts` 通过 Cloudflare Hyperdrive 连接 Neon PostgreSQL，并在请求上下文中注入 `db`、`dbDirect`、`auth`、`r2`。

### 部署形态

`apps/web`、`apps/app`、`apps/api` 是 Cloudflare Workers 应用，Terraform 在 `infra/` 中管理 Hyperdrive、DNS 与可选的 GCP 资源。Python 服务通过 `apps/shot-detector/Dockerfile` 独立打包，当前没有接入 Terraform。`apps/api/routers/shotDetection.ts` 将 Python 地址硬编码为 `http://localhost:8000`，本地运行检测必须同时启动该服务。`R2_VIDEO_STORAGE` 已绑定但未使用，视频实际写入本地文件系统。

## 本地运行

需要 Bun 1.3+、Python 3.12+、uv 和 PostgreSQL。

```bash
bun install
```

在根目录 `.env` 或 `.env.local` 中配置 `DATABASE_URL`、`BETTER_AUTH_SECRET`、`APP_ORIGIN`、`ENVIRONMENT`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`OPENAI_API_KEY`、`RESEND_API_KEY`、`RESEND_EMAIL_FROM`。`apps/api/lib/env.ts` 要求这些字段全部存在。

```bash
bun --filter @repo/db push
bun dev
```

`bun dev` 同时启动营销站、API、主应用和 Python 检测服务。单独启动 Python 服务可用以下命令。

```bash
cd apps/shot-detector
uv venv
source .venv/bin/activate
uv sync
uv run uvicorn app:app --port 8000
```

其他命令见 `package.json`，包括 `bun lint`、`bun typecheck`、`bun test`、`bun app:build` 和 `bun web:build`。

离线单文件客户端不需要数据库、API 或 Python 服务，构建后直接打开 HTML：

```bash
bun --cwd apps/html-client build
open apps/html-client/dist/basketball-highlights.html
```

浏览器测试需要提供本机视频夹具目录，详见 `apps/html-client/README.md`。

单文件客户端的发布产物是 `apps/html-client/dist/basketball-highlights.html`。发布、分发、排障、回滚和授权门禁见 [部署与运营指南](apps/html-client/docs/deployment.md)。

## 已知缺口

- `apps/web/worker.ts` 未把 `/my-shots`、`/shot-detection`、`/shotdetectiondetail/*` 等路径代理到主应用，生产域名下这些页面会落到营销站资源。
- 营销站英文定价为 `$0/$29/$99`，中文定价为 `$19/$49/$99`。
- 片段与集锦生成没有播放或下载入口，结果路径只打印到控制台。
- `db/migrations/0000_init.sql` 与 `0001_complete_yellow_claw.sql` 重复创建同一批表，空库按顺序迁移会冲突。
