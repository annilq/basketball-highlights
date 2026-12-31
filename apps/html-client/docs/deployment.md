# 单文件 HTML 客户端部署与运营指南

## 交付物

当前发布产物是 `apps/html-client/dist/basketball-highlights.html`。

| 项目       | 值                                                                  |
| ---------- | ------------------------------------------------------------------- |
| 应用版本   | 0.1.0                                                               |
| 产物大小   | 47,881,109 bytes，约 45.66 MiB                                      |
| SHA-256    | `0e8af46fa295d62173a605f38472c575adbb4067f24788071147dfde24e3da3f`  |
| 运行时     | 桌面版 Chrome 或 Edge，支持 WebCodecs、WebAssembly、OffscreenCanvas |
| 服务依赖   | 无。不需要 API、数据库、Python 服务、账号或 CDN                     |
| 已验证环境 | macOS 上的桌面 Chrome，本地 `file://` 打开并阻断网络                |

产物包含界面、Worker、ONNX 模型、OpenCV.js、ONNX Runtime Web 和 MP4 复用器。用户只需要拿到这一个 HTML 文件。

## 用户使用方式

1. 用桌面版 Chrome 或 Edge 打开 `basketball-highlights.html`。
2. 选择或拖入一个 MP4 或 MOV 视频，视频编码需要是 H.264。
3. 等待定位、逐帧追踪和出手分类完成。
4. 查看出手数、进球数和命中率，定位逐球事件，导出单球片段或进球集锦。

视频只在浏览器内存和本机临时对象中处理，不会上传。分析结果不跨页面刷新保存。片段和集锦导出为无音轨 H.264 MP4，窗口为事件帧前 2 秒加后 1 秒。

## 发布流程

发布从干净的 `html-client` 分支开始。当前采用人工发布，尚未接入自动部署工作流。

### 1. 准备环境

- Bun 1.3 或更高版本。
- 桌面 Chrome 或 Edge。默认使用系统 Chrome，也可以用 `CHROME_PATH` 指定浏览器路径。
- 运行完整浏览器回归时，准备本机视频夹具目录，其中包含 `shot.mp4`、`1.mp4`、`2.mp4`、`3.mp4`。
- 只有重新导出模型或黄金数据时才需要 Python 检测环境，需要 OpenCV、NumPy、Torch、Ultralytics 和 ONNX 工具。

### 2. 构建与验证

```bash
bun install
bun --cwd apps/html-client typecheck
bun --cwd apps/html-client test
bun --cwd apps/html-client build

HTML_CLIENT_FIXTURE_DIR=/absolute/path/to/apps/shot-detector \
  bun --cwd apps/html-client test:browser
```

完整黄金回归会额外校验三个长视频，耗时约 5 分钟：

```bash
HTML_CLIENT_FIXTURE_DIR=/absolute/path/to/apps/shot-detector \
HTML_CLIENT_GOLDEN_ALL=1 \
  bun --cwd apps/html-client test:browser
```

发布前必须人工复核以下结果：

- `shot.mp4` 为 103 次出手、100 次进球、97.09%，事件帧偏差不超过 9 帧。
- `1.mp4` 为 43 次出手、28 次进球、65.12%。
- `2.mp4` 为 20 次出手、11 次进球、55.00%。
- `3.mp4` 为 24 次出手、17 次进球、70.83%。
- 片段、集锦、取消、无篮筐、VP9 不支持、非法扩展名和离线网络检查全部通过。

### 3. 检查产物

```bash
ls -lh apps/html-client/dist/basketball-highlights.html
shasum -a 256 apps/html-client/dist/basketball-highlights.html
```

把产物大小和 SHA-256 更新到本文档顶部。产物必须是唯一的运行文件，`dist` 下不应出现额外的脚本、样式、模型或 WebAssembly 文件。

### 4. 提交并推送

HTML 产物已经通过 `.gitignore` 例外纳入版本控制，发布时把源代码、文档和产物一起提交。

```bash
git status
git add apps/html-client docs/specs/standalone-html-client.md openspec/changes/add-standalone-html-client README.md .gitignore
git add apps/html-client/dist/basketball-highlights.html
git commit -m "release(html-client): publish single-file offline client"
git push origin html-client
```

不要手动编辑 `dist/basketball-highlights.html`。需要修改时改源码，重新构建，重新跑测试，再提交新的产物。不要对共享分支做 force push。

如果需要固定版本，可以创建标签并推送：

```bash
git tag html-client-v0.1.0
git push origin html-client-v0.1.0
```

也可以在 GitHub Releases 上附上该 HTML，并写明版本和 SHA-256。是否合并到 `main` 通过正常 PR 评审决定，当前发布分支是 `html-client`。

### 5. 分发

- 直接分发单个 HTML 文件，或把它放进 ZIP 后分发，避免邮件网关改写文件。
- 可以放到内网静态站点、对象存储、CDN 或 GitHub Pages，只需保证 `Content-Type: text/html; charset=utf-8`。
- 不需要为它配置后端、数据库、环境变量、构建流水线或 MIME 映射之外的路由。
- 如果放到 HTTPS 页面，页面内的 Worker、WASM 和模型仍然全部来自同一个 HTML，不会请求额外资源。

## 运营与支持

### 运行特征

- 没有服务器进程、数据库、定时任务、云端日志或遥测。
- 不产生服务端账单。用户机器的 CPU 和内存决定分析速度。
- 界面线程只负责渲染，解码、推理、跟踪、分类和编码都在 Web Worker 中执行。
- 实测参考值，来源是开发机上的桌面 Chrome。`shot.mp4` 约 58 到 65 秒，`1.mp4` 约 145 秒，`2.mp4` 约 63 秒，`3.mp4` 约 80 秒。它们包含定位、解码、跟踪和分类，首次分析还包含解析 HTML、初始化 OpenCV 和 ONNX Runtime 的时间。
- 结果只保存在当前页面会话。刷新或关闭页面后历史消失，这是当前版本的已知行为。

### 常见问题与错误码

| 错误码                | 含义                                            | 用户处理方式                          |
| --------------------- | ----------------------------------------------- | ------------------------------------- |
| `HOOP_NOT_FOUND`      | 没有找到可重复定位的篮筐                        | 确认是固定机位、远景篮筐画面后重试    |
| `UNSUPPORTED_MEDIA`   | 容器或编码不支持                                | 转为 MP4/MOV 加 H.264 后再试          |
| `VIDEO_DECODE`        | 文件损坏、被截断或解码中途尺寸变化              | 重新导出视频；检查文件是否完整        |
| `MODEL_LOAD`          | ONNX 模型在浏览器中初始化失败                   | 确认浏览器版本，重新下载完整 HTML     |
| `CLIP_ENCODE`         | 浏览器无法编码 H.264 MP4，或导出范围为空        | 换用支持 H.264 编码的桌面 Chrome/Edge |
| `CANCELLED`           | 用户取消                                        | 重新开始分析即可                      |
| `UNSUPPORTED_BROWSER` | 浏览器缺少 Worker、WebCodecs 或 OffscreenCanvas | 换用桌面版 Chrome 或 Edge             |

支持人员需要向用户收集以下信息：操作系统、浏览器完整版本、视频容器与编码、文件大小、错误码或错误文案，以及浏览器控制台截图。不要向用户索取原始视频，视频不需要离开用户设备。

### 支持范围与限制

- 只支持 MP4、MOV 容器中的 H.264 视频。HEVC、AV1、VP9、WebM 不在支持范围。
- 只处理固定机位远景篮筐、带镜头切换的视频。不支持移动镜头、一帧多个篮筐、直播和其他运动。
- 第一版片段没有音轨。不支持剪辑微调、字幕、慢动作和社交平台多格式导出。
- 第一版只启用单线程 WebAssembly 推理，WebGPU 路径暂缓。
- 不跨刷新保存历史，不支持账号、云端同步和团队共享。
- 当前浏览器回归和界面目标是桌面 Chrome/Edge。移动端、Firefox、Safari 不是第一版目标。

### 授权与合规

`apps/shot-detector/best.pt` 内嵌 AGPL-3.0 授权标记，而仓库根是 MIT。把模型打包进 HTML 并发给用户属于分发模型权重。对外发布前必须完成 AGPL-3.0 合规评估或取得 Ultralytics 商业许可。在授权问题解决前，只做内部评审或内部测试，不要把 HTML 公开分发。

### 模型与黄金数据更新

需要更新模型或检测基线时：

1. 更新 `apps/shot-detector/best.pt` 或冻结的 Python oracle。
2. 执行 `bun --cwd apps/html-client oracle:model` 重新生成 `assets/best.onnx`。
3. 执行 `bun --cwd apps/html-client oracle:golden -- --fixture-dir /absolute/path/to/apps/shot-detector --out-dir test/fixtures` 更新黄金 JSON。
4. 按需同步 `test/oracle/python`。
5. 重新运行类型检查、单元测试、完整浏览器回归，再重新构建和提交 HTML。
6. 如果模型或阈值发生变化，重新评估授权和发布说明。

### 回滚

发布产物随提交保存，保留上一版的 Git 提交或标签即可回滚。

```bash
git checkout <previous-release-tag>
# 或者恢复上一版 HTML 后单独提交
git checkout <previous-release-tag> -- apps/html-client/dist/basketball-highlights.html
git commit -m "revert(html-client): restore previous single-file build"
git push origin html-client
```

回滚后重新计算产物 SHA-256，并替换分发链接或通知用户使用上一版文件。

## 发布检查清单

- [ ] 应用 `typecheck`、单元测试和构建通过。
- [ ] 默认浏览器套件通过，必要时完整黄金回归通过。
- [ ] 离线 `file://` 手工冒烟通过，网络面板无外部请求。
- [ ] 产物大小和 SHA-256 已更新到本文档。
- [ ] AGPL-3.0 或商业授权门禁已处理。
- [ ] 源码、文档和 `dist/basketball-highlights.html` 一起提交。
- [ ] 已推送到 `origin/html-client`，需要时已打标签或发布 Release。
- [ ] 分发链接、版本号和哈希已告知使用者。
