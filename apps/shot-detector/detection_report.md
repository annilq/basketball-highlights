# 1.mp4 / 2.mp4 / 3.mp4 投篮检测报告

运行目录：`apps/shot-detector`，模型 `best.pt`，设备 `mps`，使用 `ShotDetectorAPI.detect_shots()`。

## 解析数量（视频 / 帧）

| 视频     | 分辨率  | FPS | 总帧数     | 时长                 | 原始 API 解析 |
| -------- | ------- | --- | ---------- | -------------------- | ------------- |
| 1.mp4    | 720×406 | 30  | 31,939     | 1064.6s (17m45s)     | 成功          |
| 2.mp4    | 960×544 | 30  | 12,382     | 412.7s (6m53s)       | 成功          |
| 3.mp4    | 960×544 | 30  | 16,928     | 564.3s (9m24s)       | 成功          |
| **合计** | -       | -   | **61,249** | **2041.6s (34m02s)** | **3 / 3**     |

## 进球统计

### 1. 原始项目结果（`detect_shots()` 原样运行）

三条视频均返回 **0 次出手、0 个进球**：

| 视频  | 出手数 | 进球数 | 命中率 | 路径                             |
| ----- | ------ | ------ | ------ | -------------------------------- |
| 1.mp4 | 0      | 0      | 0%     | 固定篮筐定位失败 → YOLO 逐帧兜底 |
| 2.mp4 | 0      | 0      | 0%     | 同上                             |
| 3.mp4 | 0      | 0      | 0%     | 同上                             |

原因：三段素材是室内远景小篮筐 + 轻微摄像机平移/变焦。

- `fixed_hoop.Stabilizer` 的模板搜索窗口仅 ±4px，摄像机漂移后匹配质量骤降，`extract()` 直接返回 `None`；
- YOLO 兜底路径要求整帧篮筐置信度 > 0.5、篮球 > 0.3，而远景小篮筐的置信度普遍只有 0.05–0.2，因此检测不到投篮事件。

### 2. 适配后复测（仅放宽模板搜索窗口，分类算法不变）

沿用项目自带的 `fixed_hoop.locate / features / classify`，仅把模板跟踪窗口放宽以容忍轻微镜头漂移，逐帧分析全部 61,249 帧：

| 视频     | 出手数 | 进球数 | 命中率     | 检出帧区间   |
| -------- | ------ | ------ | ---------- | ------------ |
| 1.mp4    | 43     | **28** | 65.12%     | 449 – 31932  |
| 2.mp4    | 20     | **11** | 55.00%     | 884 – 12177  |
| 3.mp4    | 24     | **17** | 70.83%     | 2677 – 16526 |
| **合计** | **87** | **56** | **64.37%** | -            |

对抽检的进球帧（1.mp4 f449、2.mp4 f2494、3.mp4 f7576）和失手帧（1.mp4 f1598、2.mp4 f3620、3.mp4 f3199）逐帧核对，球进网 / 弹框轨迹与判定一致。

## 进球集锦视频

按每次进球事件裁取「进球前 2 秒 ~ 进球后 1 秒」（每段 3 秒，30fps，H.264），按时间顺序拼接为每条源视频一个集锦：

| 源视频 | 进球集锦                 | 进球数 | 帧数  | 时长   |
| ------ | ------------------------ | ------ | ----- | ------ |
| 1.mp4  | `highlights/1_goals.mp4` | 28     | 2,497 | 83.23s |
| 2.mp4  | `highlights/2_goals.mp4` | 11     | 990   | 33.00s |
| 3.mp4  | `highlights/3_goals.mp4` | 17     | 1,530 | 51.00s |

事件时间索引见 `highlights/manifest.json`；生成脚本为 `make_goal_highlights.py`。

## API 业务流程与改造

调用链：`前端 /shot-detection` → `Hono POST /api/shot-detection/upload` 得到 `videoUrl` → `tRPC shotDetection.detectShots` → `FastAPI POST /detect-shots`（`{"video_url"}`）→ `ShotDetectorAPI.detect_shots` → `fixed_hoop.detect_fixed` → `extract`（`locate` / `Stabilizer` / `features`）→ `classify`。结果按 `detectionResultSchema` 校验后写入 `shotDetection`、`shotEvent` 两表，前端仅消费 `id`、`attempts`、`makes`、`shootingPercentage`、`shot_events[].frame/.attempts/.is_make`。Python 返回结构保持不变，TypeScript 侧无需改动。

原实现的 `fixed_hoop.Stabilizer` 搜索窗只有 ±4px，镜头轻微漂移即失败；退回的 `_detect_with_yolo` 需要篮筐置信度 > 0.5，而远景篮筐只有 0.05–0.2，因此静默返回 0/0。本次改造：

- `fixed_hoop.py`：将 ±4px 窗口扩大到 `max(24, 2*span)`，支持模板刷新与越界保护；新增 `tile_bounds`、`_locate_hoop`（多时间点 `locate` 中位数 + 开场校准校验），保留 `locate` / `features` / `classify` 与 144×140、篮筐宽 28 的归一化约定；失败改为抛出 `HoopNotFoundError` / `VideoDecodeError`，不再返回 `None`。
- `shot_detector_api.py`：删除 `_detect_with_yolo` / `_track_yolo` 与 `ShotDetector` 继承，仅保留一条 `detect_fixed` 检测路径，加 `threading.Lock` 保护共享 YOLO 模型。
- `app.py`：`@lru_cache get_detector()` + `Depends` 注入，POST 端点改为同步 `def`，异常仍映射为 HTTP 500。
- `test_fixed_hoop.py`：保留原有 7 项回归测试，新增 10 项单元测试（共 17 项通过）。

验证：`python -m unittest test_fixed_hoop -v` 17/17 通过（`shot.mp4` 103 次出手 / 100 进球 / 97.09%，逐帧 ±9 内）；启动 `uvicorn app:app --port 8000` 后 POST `/detect-shots` 结果见 `api_verification.txt`，与适配复测一致。

## 产物

- `detection_results.json`：原始 `detect_shots()` 完整结果（含耗时与帧数）
- `adaptive_results.json`：适配后逐球事件明细（`shot_events`）
- `api_verification.txt`：FastAPI `/detect-shots`、`/generate-shot-clip`、`/health` 实测记录
- `run_detection.py`：原始批量检测脚本
- `make_goal_highlights.py`：进球片段剪辑与合成脚本
- `analyze_adaptive.py` 已删除，其跟踪逻辑并入 `fixed_hoop.py`
