import type { PoseFrame } from './motion';

export class Input {
  private ws?: WebSocket;
  private stream?: MediaStream;
  private url?: string;
  private active = true;
  private busy = false;
  private canvas = document.createElement('canvas');
  private context = this.canvas.getContext('2d')!;
  private timeout = 0;
  private last = -1;
  private frameRequest?: number;
  private fresh = true;
  private sequence = 0;
  private sentTime = 0;
  private sentSequence = 0;
  private callback: (pose: PoseFrame, time: number) => void;
  private fail: (message: string) => void;

  constructor(
    private video: HTMLVideoElement,
    onPose: (pose: PoseFrame, t: number) => void,
    onError: (reason: string) => void,
  ) {
    this.callback = onPose;
    this.fail = onError;
  }

  async start(source: File | null, detector: string) {
    const v = this.video;
    if (source) {
      this.url = URL.createObjectURL(source);
      v.src = this.url;
    } else {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (!this.active) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      stream.getVideoTracks()[0].onended = () => this.fail('摄像头已断开');
      v.srcObject = stream;
    }
    await v.play();
    if (!this.active) return;
    if (source) {
      v.pause();
      v.currentTime = 0;
    }
    // A repeated display of the same decoded frame isn't a second measurement.
    if (typeof v.requestVideoFrameCallback === 'function') {
      const markFrame = () => {
        if (!this.active) return;
        this.fresh = true;
        this.frameRequest = v.requestVideoFrameCallback(markFrame);
      };
      markFrame();
    }
    const socket = new WebSocket(
      (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?detector=' + detector,
    );
    this.ws = socket;

    socket.onclose = () => {
      if (this.active) this.fail('本地识别连接已断开，请检查服务后重试');
    };
    socket.onmessage = (e) => {
      clearTimeout(this.timeout);
      this.busy = false;
      if (!this.active || this.sentSequence !== this.sequence) return;
      const value = JSON.parse(e.data);
      if (value.error) this.fail(value.error);
      else this.callback(value, this.sentTime);
    };
  }

  invalidate() {
    this.last = -1;
    this.fresh = true;
    this.sequence++;
  }

  tick() {
    const socket = this.ws,
      v = this.video;
    if (
      !this.active ||
      !socket ||
      socket.readyState !== WebSocket.OPEN ||
      this.busy ||
      v.readyState < 2 ||
      v.seeking
    )
      return;
    const t = v.currentTime;
    if (!this.fresh || Math.abs(this.last - t) < 0.029) return;
    if (this.frameRequest !== undefined) this.fresh = false;
    this.last = t;
    this.busy = true;
    this.sentSequence = this.sequence;
    this.sentTime = t;
    const scale = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight));
    const w = Math.round(v.videoWidth * scale),
      h = Math.round(v.videoHeight * scale);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.context.drawImage(v, 0, 0, w, h);
    this.canvas.toBlob(
      (blob) => {
        if (!this.active || socket.readyState !== WebSocket.OPEN) return;
        if (!blob || this.sequence !== this.sentSequence) {
          this.busy = false;
          return;
        }
        socket.send(blob);
        this.timeout = window.setTimeout(() => this.fail('本地姿态识别超时，请重新连接'), 30000);
      },
      'image/jpeg',
      0.87,
    );
  }

  close() {
    this.active = false;
    if (this.frameRequest !== undefined) this.video.cancelVideoFrameCallback(this.frameRequest);
    this.ws?.close();
    clearTimeout(this.timeout);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.pause();
    this.video.srcObject = null;
    this.video.removeAttribute('src');
    this.video.load();
    if (this.url) URL.revokeObjectURL(this.url);
  }
}
