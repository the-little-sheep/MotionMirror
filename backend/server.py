from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import logging
from urllib.parse import urlsplit

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware
import uvicorn

from .pose import APP_DIR, MAX_JPEG_BYTES, PoseRuntime


LOGGER = logging.getLogger(__name__)
LOCAL_HOSTS = ("localhost", "127.0.0.1")


async def prepare(runtime: PoseRuntime) -> None:
    try:
        await asyncio.to_thread(runtime.initialize)
    except Exception:
        LOGGER.exception("Could not prepare MediaPipe pose model")
        runtime.detail = "姿态模型加载失败。请检查网络、模型文件或启动终端。"


@asynccontextmanager
async def lifespan(app: FastAPI):
    runtime = PoseRuntime()
    app.state.runtime = runtime
    preparation = asyncio.create_task(prepare(runtime))
    try:
        yield
    finally:
        await preparation
        await asyncio.to_thread(runtime.close)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(LOCAL_HOSTS))


@app.get("/api/status")
async def status():
    runtime: PoseRuntime = app.state.runtime
    avatars = [name for name in ("Manny", "Quinn")
               if (APP_DIR / "dist" / "avatars" / f"{name.lower()}.glb").is_file()]
    return {"ready": runtime.ready, "yolo": runtime.yolo_available,
            "detail": runtime.detail, "avatars": avatars}


def local_origin(origin: str | None) -> bool:
    if origin is None:
        return True
    try:
        url = urlsplit(origin)
    except ValueError:
        return False
    return url.scheme in {"http", "https"} and url.hostname in LOCAL_HOSTS


@app.websocket("/ws")
async def pose_stream(socket: WebSocket):
    if not local_origin(socket.headers.get("origin")):
        await socket.close(code=1008)
        return

    await socket.accept()
    runtime: PoseRuntime = app.state.runtime
    use_yolo = socket.query_params.get("detector") == "yolo"
    try:
        while True:
            message = await socket.receive()
            if message["type"] == "websocket.disconnect":
                return
            data = message.get("bytes")
            if data is None:
                await socket.send_json({"error": "请以二进制消息发送 JPEG 图像。"})
                continue
            try:
                result = await asyncio.to_thread(runtime.detect_jpeg, data, use_yolo)
            except (RuntimeError, ValueError) as exc:
                result = {"error": str(exc)}
            except Exception:
                LOGGER.exception("Pose inference failed")
                result = {"error": "本帧处理失败。"}
            await socket.send_json(result)
    except WebSocketDisconnect:
        pass


if (APP_DIR / "dist").is_dir():
    app.mount("/", StaticFiles(directory=APP_DIR / "dist", html=True), name="app")


if __name__ == "__main__":
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8765,
        ws_max_size=MAX_JPEG_BYTES,
        ws_max_queue=1,
        ws_per_message_deflate=False,
    )
