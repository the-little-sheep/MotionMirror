import type { PoseFrame } from './motion';

export type Sample = PoseFrame & { t: number };
export type Clip = { frames: Sample[]; duration: number; aspect: number; fps: number; name: string };
const valid = (a: unknown): a is number[][] =>
  Array.isArray(a) &&
  (a.length === 0 || a.length === 33) &&
  a.every(
    (p) => Array.isArray(p) && p.length === 4 && p.every((v) => Number.isFinite(v) && Math.abs(v) < 100),
  );
export function parseClip(data: Partial<Clip>, name: string): Clip {
  const fps = Number(data.fps) || 30,
    aspect = Number(data.aspect) || 9 / 16;
  if (
    !data.frames?.length ||
    data.frames.length > 60000 ||
    fps < 1 ||
    fps > 240 ||
    aspect < 0.05 ||
    aspect > 20
  )
    throw Error('不支持的动作格式，请导入 MotionMirror 导出的 JSON');
  let last = -1;
  const frames = data.frames.map((p, i) => {
    const t = Number(p.t ?? i / fps);
    if (
      !Number.isFinite(t) ||
      t < 0 ||
      t < last ||
      !valid(p.world) ||
      !valid(p.image) ||
      p.world.length !== p.image.length
    )
      throw Error('关节数据不完整或时间顺序有误');
    last = t;
    return { t, world: p.world, image: p.image };
  });
  const duration = Number(data.duration ?? last + 1 / fps);
  if (!Number.isFinite(duration) || duration < last || duration <= 0 || duration > 86400)
    throw Error('动作时长无效');
  return { name, frames, fps, duration, aspect };
}

export function frameIndex(frames: Sample[], time: number) {
  let l = 0,
    r = frames.length;
  while (l < r) {
    const m = (l + r) >> 1;
    if (frames[m].t <= time + 0.00001) l = m + 1;
    else r = m;
  }
  return Math.max(0, l - 1);
}

export function atTime(frames: Sample[], time: number): PoseFrame {
  const i = frameIndex(frames, time),
    a = frames[i],
    b = frames[i + 1];
  if (!a || time < a.t - 0.00001 || time - a.t > 0.35) return { image: [], world: [] };
  if (!b || !a.world.length || !b.world.length || b.t - a.t > 0.32 || b.t <= a.t) return a;
  const f = Math.max(0, Math.min(1, (time - a.t) / (b.t - a.t)));
  const blend = (p: number[][], q: number[][]) =>
    p.map((point, j) => point.map((x, k) => x + (q[j][k] - x) * f));
  return { world: blend(a.world, b.world), image: blend(a.image, b.image) };
}

export function saveClip(clip: Clip, format: string) {
  const { fps, duration, frames, aspect } = clip;
  let data: Blob;
  if (format === 'csv') {
    const csv = ['time_s,landmark,x_m,y_m,z_m,visibility,u,v,depth,image_visibility\n'];
    for (const f of frames) {
      if (!f.world.length) csv.push(f.t + ',,,,,,,,,\n');
      f.world.forEach((p, i) => csv.push([f.t, i, ...p, ...f.image[i]].join(',') + '\n'));
    }
    data = new Blob(csv, { type: 'text/csv' });
  } else {
    data = new Blob([JSON.stringify({ fps, duration, aspect, frames })], { type: 'application/json' });
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(data);
  link.download = 'MotionMirror-' + Date.now() + '.' + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

const edges = [
  [11, 12],
  [11, 23],
  [12, 24],
  [23, 24],
  [11, 13],
  [12, 14],
  [13, 15],
  [14, 16],
  [23, 25],
  [24, 26],
  [25, 27],
  [26, 28],
  [27, 29],
  [28, 30],
  [29, 31],
  [30, 32],
  [27, 31],
  [28, 32],
  [15, 19],
  [16, 20],
];
export function painter(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  return (img: number[][], mirror: boolean, aspect: number, overlay: boolean) => {
    const ratio = Math.min(2, devicePixelRatio || 1);
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = w * ratio;
      canvas.height = h * ratio;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!img.length) return;
    const height = Math.min(w / aspect, h) * (overlay ? 1 : 1.03);
    const points = img.map(([x, y, , c]) => [
      w / 2 + (x - 0.5) * height * aspect * (mirror ? -1 : 1),
      h / 2 + (y - 0.5) * height,
      c,
    ]);
    const draw = (a: number[], b: number[], c: string, width: number) => {
      if (a[2] < 0.25 || b[2] < 0.25) return;
      ctx.strokeStyle = c;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    };
    const radius = Math.max(2.3, Math.min(h * 0.009, 4));
    ctx.lineCap = 'round';
    ctx.shadowColor = '#08142188';
    ctx.shadowBlur = 4;
    for (const [i, j] of edges)
      draw(points[i], points[j], i % 2 === 0 || i + 1 === j ? '#fbfcff' : '#ff8355', radius * 0.95);
    const neck = points[11].map((x, k) => (x + points[12][k]) / 2);
    draw(neck, points[0], '#e0e8ec', radius * 0.9);
    for (const i of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]) {
      const [x, y, c] = points[i];
      if (c < 0.25) continue;
      ctx.beginPath();
      ctx.arc(x, y, i === 0 ? radius * 2.5 : radius * 1.42, 0, Math.PI * 2);
      ctx.fillStyle = '#22313d';
      ctx.fill();
      ctx.strokeStyle = i % 2 === 0 ? '#f4fafb' : '#ff8059';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
  };
}
