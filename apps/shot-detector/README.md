# shot-detector

FastAPI 投篮检测服务。输入视频 URL，返回出手次数、命中次数、命中率与逐球事件，并可生成单球片段和集锦视频。整体链路见根目录 `README.md`。

## 运行

```bash
uv venv
source .venv/bin/activate
uv sync
uv run uvicorn app:app --port 8000
```

投篮和篮球检测权重为 `best.pt`，可通过 `MODEL_PATH` 覆盖。球员检测默认使用 Ultralytics `yolov8n.pt`，可通过 `PLAYER_MODEL_PATH` 指定本地权重。首次运行会由 Ultralytics 获取默认球员权重。`utils.py:get_device()` 按顺序选择 cuda、mps、cpu。

## 接口

| 方法与路径                  | 请求体                                             | 响应                                                                             |
| --------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------- |
| `POST /detect-shots`        | `{ "video_url": "..." }`                           | 投篮统计、匿名 `player_tracks`，以及带 `player_label`（可能为 `null`）的逐球事件 |
| `POST /generate-shot-clip`  | `{ "video_url", "shot_frame": 0, "duration": 3 }`  | `{ "clip_path" }`                                                                |
| `POST /generate-highlights` | `{ "video_url", "output_path": "highlights.mp4" }` | `{ "highlights_path" }`                                                          |
| `GET /health`               | 无                                                 | `{ "status": "healthy", "timestamp": ... }`                                      |
| `GET /`                     | 无                                                 | 服务名与端点列表                                                                 |

`apps/api/routers/shotDetection.ts` 直接向 `http://localhost:8000` 调用前三个端点。

## 实现

- `app.py`：FastAPI 入口，用 `@lru_cache` 的 `get_detector()` 单例注入 `ShotDetectorAPI`。
- `shot_detector_api.py`：先检测投篮和篮筐，再用 BoT-SORT 扫描球员与篮球。只有球路能从单一球员附近连续追到目标篮筐时才填写 `player_label`；证据不明确时留空。`video_url` 为 http(s) 时先把视频下载到临时文件再解码（检测需要反复 seek，HTTP 流做不到），三个阶段共用同一份本地文件。调用共享模型时显式传 `classes=None`，因为 Ultralytics 会把上一次的类别过滤留在 predictor 上，`classes=[0]` 会让后续调用再也检不到篮筐。`generate_shot_clip` 截取 `shot_frame` 之前 `duration` 秒，`generate_highlights` 只运行进球检测再逐段拼接。
- `player_tracking.py` 与 `player_botsort.yaml`：提供比赛内匿名标签、球路关联和球员追踪参数。
- `hoop_selection.py`：全画幅定位并选出「正在比赛的那一个篮筐」。按约 1 秒抽样、`imgsz=1280` 检测所有候选筐；用相位相关估计相机位移，把相邻抽样的检测关联成跟随摇摄的轨迹；再按球员聚集度、篮球进近、持续时间、置信度、尺寸稳定性加权排序选出一条轨迹。赢出的轨迹会延展到整条时间线（允许暂时出画后再捕获），最终产出分段锚点 `HoopTrack`。无可靠候选时返回空轨迹，由调用方抛错，不静默返回 0/0。
- `fixed_hoop.py`：用 `hoop_selection` 的分段锚点逐帧重定位篮筐，模板匹配跟踪后把 ROI 归一化到 144x140、提取 9 列颜色与运动特征，最后按镜头分段判定进球与失球。锚点按帧插值，越界窗口用局部复制边界补齐（贴边篮筐不再直接失跟踪）；镜头切换需同时满足缩略图差异大与相位相关峰值低，避免把摇摄误判为切镜。失败时抛 `HoopNotFoundError` 或 `VideoDecodeError`。
- `shot_detector.py`、`utils.py`、`main.py`、`config.yaml`：上游 Avi Shah 的原版全图 YOLO 检测与训练代码。`shot_detector.py` 未接入 FastAPI；`utils.py` 仍提供 `get_device` 和 `score`。

## 测试

```bash
python -m unittest test_fixed_hoop test_player_tracking
```

`test_fixed_hoop.py` 包含算法回归、模板边界、类型化异常和 API 契约用例；`test_player_tracking.py` 覆盖匿名标签稳定性、明确归属、模糊情况与未知归属。
