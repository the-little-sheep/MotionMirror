from __future__ import annotations

import hashlib
import importlib.util
import logging
import math
import os
from pathlib import Path
import tempfile
from threading import Lock
from urllib.request import urlopen

import cv2
import mediapipe as mp
import numpy as np


APP_DIR = Path(__file__).resolve().parent.parent
MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker"
MODEL_HASHES = {
    "lite": "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a",
    "full": "5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1",
}
MAX_JPEG_BYTES = 2 * 1024 * 1024
LOGGER = logging.getLogger(__name__)


def cache_dir() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA")
    default_cache = (
        Path(local_app_data) / "MotionMirror" / "models"
        if local_app_data
        else Path.home() / ".cache" / "motionmirror" / "models"
    )
    return Path(os.environ.get("MOTIONMIRROR_CACHE_DIR") or default_cache).expanduser()


def model_path() -> Path:
    override = os.environ.get("MOTIONMIRROR_POSE_MODEL_PATH")
    if override:
        path = Path(override).expanduser()
        if not path.is_file():
            raise FileNotFoundError("MOTIONMIRROR_POSE_MODEL_PATH 指定的模型不存在。")
        return path

    variant = os.environ.get("MOTIONMIRROR_POSE_MODEL", "lite").lower()
    if variant not in MODEL_HASHES:
        raise ValueError("MOTIONMIRROR_POSE_MODEL 指定了不支持的模型。")
    expected_hash = MODEL_HASHES[variant]
    model_name = f"pose_landmarker_{variant}"
    file_name = f"{model_name}.task"
    bundled = APP_DIR / "models" / file_name
    if bundled.is_file() and sha256(bundled) == expected_hash:
        return bundled

    cache = cache_dir()
    target = cache / file_name
    if target.is_file() and sha256(target) == expected_hash:
        return target

    cache.mkdir(parents=True, exist_ok=True)
    url = f"{MODEL_URL}/{model_name}/float16/1/{file_name}"
    temporary = None
    try:
        with urlopen(url, timeout=30) as response:
            with tempfile.NamedTemporaryFile(dir=cache, suffix=".download", delete=False) as output:
                temporary = Path(output.name)
                data = response.read(32 * 1024 * 1024 + 1)
                if len(data) > 32 * 1024 * 1024:
                    raise ValueError("姿态模型下载超过大小限制。")
                output.write(data)
        if sha256(temporary) != expected_hash:
            raise ValueError("姿态模型下载后校验失败。")
        temporary.replace(target)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return target


def sha256(path: Path) -> str:
    with path.open("rb") as model:
        return hashlib.file_digest(model, "sha256").hexdigest()


def yolo_weights() -> Path:
    override = os.environ.get("MOTIONMIRROR_YOLO_WEIGHTS")
    return Path(override).expanduser() if override else APP_DIR / "models" / "yolo11n.pt"


def empty_pose() -> dict[str, list]:
    return {"world": [], "image": []}


class PoseRuntime:
    def __init__(self) -> None:
        self.detail = "正在加载 MediaPipe 姿态模型。"
        yolo_module = importlib.util.find_spec("ultralytics") if yolo_weights().is_file() else None
        self.yolo_available = yolo_module is not None and yolo_module.loader is not None
        self._pose = None
        self._yolo = None
        self._lock = Lock()

    @property
    def ready(self) -> bool:
        return self._pose is not None

    def initialize(self) -> None:
        path = model_path()
        options = mp.tasks.vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_buffer=path.read_bytes()),
            running_mode=mp.tasks.vision.RunningMode.IMAGE,
            num_poses=1,
        )
        self._pose = mp.tasks.vision.PoseLandmarker.create_from_options(options)
        self.detail = "MediaPipe 姿态模型已就绪。"

    def close(self) -> None:
        with self._lock:
            if self._pose is not None:
                self._pose.close()
                self._pose = None
            self._yolo = None

    def detect_jpeg(self, data: bytes, use_yolo: bool = False) -> dict[str, list]:
        if len(data) > MAX_JPEG_BYTES:
            raise ValueError("单帧 JPEG 不可超过 2 MiB。")
        if not data.startswith(b"\xff\xd8\xff"):
            raise ValueError("请发送 JPEG 图像。")
        frame = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if frame is None:
            raise ValueError("无法解码 JPEG 图像。")
        return self.detect(frame, use_yolo)

    def detect(self, frame: np.ndarray, use_yolo: bool = False) -> dict[str, list]:
        height, width = frame.shape[:2]
        left, top, right, bottom = 0, 0, width, height
        with self._lock:
            if self._pose is None:
                raise RuntimeError(self.detail)
            if use_yolo:
                region = self._person_region(frame)
                if region is None:
                    return empty_pose()
                left, top, right, bottom = region
            rgb = cv2.cvtColor(frame[top:bottom, left:right], cv2.COLOR_BGR2RGB)
            result = self._pose.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))

        if not result.pose_landmarks or not result.pose_world_landmarks:
            return empty_pose()
        image_landmarks = result.pose_landmarks[0]
        world_landmarks = result.pose_world_landmarks[0]
        if len(image_landmarks) != 33 or len(world_landmarks) != 33:
            return empty_pose()

        # Project normalized crop coordinates back onto the source image.
        # MediaPipe defines image depth in units of image width.
        region_width, region_height = right - left, bottom - top
        image = [
            [
                (left + point.x * region_width) / width,
                (top + point.y * region_height) / height,
                point.z * region_width / width,
                point.visibility or 0.0,
            ]
            for point in image_landmarks
        ]
        world = [[point.x, point.y, point.z, point.visibility or 0.0] for point in world_landmarks]
        if not all(math.isfinite(value) for point in image + world for value in point):
            return empty_pose()
        return {"world": world, "image": image}

    def _person_region(self, frame: np.ndarray) -> tuple[int, int, int, int] | None:
        if not self.yolo_available:
            raise RuntimeError("YOLO 未启用，请安装可选依赖并配置本地权重。")
        try:
            if self._yolo is None:
                os.environ["YOLO_OFFLINE"] = "true"
                os.environ["YOLO_AUTOINSTALL"] = "false"
                os.environ.setdefault("YOLO_CONFIG_DIR", str(cache_dir().parent / "yolo-settings"))
                from ultralytics import YOLO

                self._yolo = YOLO(str(yolo_weights().resolve()), task="detect")
            results = self._yolo.predict(
                frame,
                classes=[0],
                max_det=2,
                verbose=False,
                device=os.environ.get("MOTIONMIRROR_YOLO_DEVICE") or None,
            )
        except Exception as exc:
            self._yolo = None
            self.yolo_available = False
            LOGGER.exception("Optional YOLO detector failed")
            raise RuntimeError("YOLO 运行失败。可切换为 MediaPipe 模式。") from exc

        boxes = results[0].boxes
        if boxes is None or len(boxes) != 1:
            return None
        x1, y1, x2, y2 = boxes.xyxy[0].tolist()
        margin_x = (x2 - x1) * 0.15
        margin_y = (y2 - y1) * 0.15
        height, width = frame.shape[:2]
        left = max(0, math.floor(x1 - margin_x))
        top = max(0, math.floor(y1 - margin_y))
        right = min(width, math.ceil(x2 + margin_x))
        bottom = min(height, math.ceil(y2 + margin_y))
        if left >= right or top >= bottom:
            return None
        return left, top, right, bottom
