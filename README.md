# <img src="public/mark.svg" width="32" height="32" alt=""> MotionMirror

用一个摄像头或一段视频，让浏览器里的 3D 角色跟着你动。你可以录下几次深蹲，转到侧面慢放，或者打开手腕轨迹，看看挥拍时双手走过的路径。

MotionMirror 在本机运行。Python 从画面中估计 33 个人体关键点，Three.js 把动作映射到角色骨骼上。项目自带机器人 **Orbit** 和一段深蹲示例，首次体验无需摄像头、独立显卡或 Unreal Engine。

## 快速开始

推荐使用 **Python 3.11 或 3.12**、**Node.js 22.12 或更新版本**（含 npm），以及支持 WebGL 2 的浏览器。

```sh
git clone https://github.com/the-little-sheep/MotionMirror.git
cd MotionMirror
python start.py
```

Windows 用户也可以下载并解压仓库，双击 [start.cmd](start.cmd)。如果系统使用 `python3` 命令，运行 `python3 start.py`。

首次启动需要联网。启动脚本会创建 `.venv`、安装依赖并构建前端。浏览器会自动打开 [本机页面](http://127.0.0.1:8765/)，同时后台下载并校验 MediaPipe 姿态模型。使用期间请保持终端打开，按 `Ctrl+C` 停止服务。

**先试试示例。** 打开页面后，左侧显示深蹲动作的关节点，右侧的 Orbit 会同步运动。切到「侧面」，把速度调到 0.5×，再拖动时间轴观察屈膝过程。拖动角色可以旋转视角，滚轮可以缩放。

## 捕捉自己的动作

等页面显示「本机已连接」后，让画面里只出现一个人，尽量让头、手和脚都留在画面内。

| 输入 | 操作 |
| --- | --- |
| 摄像头 | 点击「打开摄像头」并允许访问。点击「录制」，再点「停止」进入回放。单次最长 5 分钟。 |
| 本地视频 | 将视频拖到页面，或点击「导入文件」。支持最长 30 分钟的视频，推荐 H.264 编码的 MP4。 |
| 已保存的动作 | 拖入 MotionMirror 导出的 JSON 即可回放，无需原视频。 |

「动作平滑」默认是 56%。静止时手脚抖动，可以往右调。快速挥臂时觉得角色跟不上，可以往左调。打开「骨骼标记」和「手腕轨迹」更容易看出差别。

> 单个摄像头只能估计深度。角色以髋部为中心原地模仿动作，无法还原人在房间里走了多远。转身、肢体遮挡或多人同时入镜都可能影响结果。

## 导出与回放

点击「导出动作」选择格式。视频会边播放边采样，想保留整段动作，请先从头播放到结尾。采样帧数取决于处理速度，最多保存 60,000 帧。

- **JSON** 保存时间戳、图像坐标和三维关节坐标，适合重新导入和切换角色回放。
- **CSV** 按时间和关键点编号排列，适合用表格或 Python 分析。比如筛选 `landmark = 15` 可以查看左手腕轨迹。`x_m`、`y_m`、`z_m` 是相对髋部中心的估计坐标，单位为米。

视频帧通过本机 WebSocket 发送给 Python 服务。导出文件只保存采样数据，不含原始视频。镜像和动作平滑只影响预览与回放，导出时保留原始识别坐标。

## 可选配置

### 用 YOLO11 定位人体

默认模式直接用 MediaPipe 估计姿态。「YOLO11 + Pose」会先检测并裁剪人体区域，再交给 MediaPipe 提取关节。该模式仅在检测到恰好一个人时输出姿态。

1. 完成首次启动，按 `Ctrl+C` 停止服务。
2. 在项目根目录安装 [可选依赖](requirements-yolo.txt)。Windows 使用 `.venv\Scripts\python.exe -m pip install -r requirements-yolo.txt`，Linux 或 macOS 使用 `.venv/bin/python -m pip install -r requirements-yolo.txt`。
3. 在项目根目录新建 `models` 文件夹，将 Ultralytics 官方的 [yolo11n.pt](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt) 放到 `models/yolo11n.pt`。
4. 重启程序，在「人体定位」中选择「YOLO11 + Pose」，再打开摄像头或导入视频。要切换模式，先点击「示例」。

### 加载自己的角色

点击角色名称旁的 **+**，选择不超过 100 MB 的 GLB 文件。模型需要带蒙皮、内嵌贴图，并采用与 UE Mannequin 兼容的骨骼命名。仓库不包含 Manny 或 Quinn 模型。

## 常见问题

- **示例能播放，但模型加载失败**　可手动下载 [Pose Landmarker Lite](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task)，保存为 `models/pose_landmarker_lite.task` 后重启。通过 [服务状态](http://127.0.0.1:8765/api/status) 中的 `ready` 字段确认是否加载成功。
- **三维视图无法启动**　检查浏览器是否开启硬件加速并支持 WebGL 2，重启浏览器后再试。

## 实现与示例来源

- [姿态识别](backend/pose.py) 负责图像解码、人体定位和关键点坐标转换。
- [关节去抖](src/stabilize.ts) 根据位移和置信度调节平滑强度，短暂丢点时保留上一帧的位置。
- [骨骼驱动](src/motion.ts) 将肢体方向转换为骨骼旋转，并根据脚底位置调整角色高度。
- [深蹲示例](public/sample.json) 的关节数据提取自 [TensorFlow.js Pose Detection 测试视频](https://github.com/tensorflow/tfjs-models/tree/master/pose-detection/test_data)。
