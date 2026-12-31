# shot-detector

FastAPI 投篮检测服务。输入视频 URL，返回出手次数、命中次数、命中率与逐球事件，并可生成单球片段和集锦视频。整体链路见根目录 `README.md`。

## 运行

```bash
uv venv
source .venv/bin/activate
uv sync
uv run uvicorn app:app --port 8000
```

模型权重为 `best.pt`，可通过环境变量 `MODEL_PATH` 覆盖。`utils.py:get_device()` 按顺序选择 cuda、mps、cpu。

## 接口

| 方法与路径                  | 请求体                                             | 响应                                                                                                       |
| --------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `POST /detect-shots`        | `{ "video_url": "..." }`                           | `{ total_attempts, total_makes, shooting_percentage, shot_events: [{ frame, is_make, attempts, makes }] }` |
| `POST /generate-shot-clip`  | `{ "video_url", "shot_frame": 0, "duration": 3 }`  | `{ "clip_path" }`                                                                                          |
| `POST /generate-highlights` | `{ "video_url", "output_path": "highlights.mp4" }` | `{ "highlights_path" }`                                                                                    |
| `GET /health`               | 无                                                 | `{ "status": "healthy", "timestamp": ... }`                                                                |
| `GET /`                     | 无                                                 | 服务名与端点列表                                                                                           |

`apps/api/routers/shotDetection.ts` 直接向 `http://localhost:8000` 调用前三个端点。

## 实现

- `app.py`：FastAPI 入口，用 `@lru_cache` 的 `get_detector()` 单例注入 `ShotDetectorAPI`。
- `shot_detector_api.py`：`ShotDetectorAPI` 打开视频并调用 `fixed_hoop.detect_fixed`，负责片段与集锦导出。`generate_shot_clip` 截取 `shot_frame` 之前 `duration` 秒，`generate_highlights` 先检测进球再逐段拼接。
- `fixed_hoop.py`：YOLOv8 只在抽样帧中定位篮筐，随后用模板匹配跟踪篮筐、把 ROI 归一化到 144x140、提取 9 列颜色与运动特征，最后按镜头分段判定进球与失球。失败时抛 `HoopNotFoundError` 或 `VideoDecodeError`。
- `shot_detector.py`、`utils.py`、`main.py`、`config.yaml`：上游 Avi Shah 的原版全图 YOLO 检测与训练代码。`shot_detector.py` 未接入 FastAPI；`utils.py` 仍提供 `get_device` 和 `score`。

## 测试

```bash
python -m unittest test_fixed_hoop
```

`test_fixed_hoop.py` 包含算法回归、模板边界、类型化异常和 API 契约用例。
