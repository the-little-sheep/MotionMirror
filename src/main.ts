import {
  createIcons,
  createElement,
  CircleHelp,
  FolderOpen,
  Video,
  RotateCcw,
  ScanLine,
  Film,
  SlidersHorizontal,
  FlipHorizontal2,
  Waypoints,
  Spline,
  Box,
  Plus,
  Maximize,
  Focus,
  SkipBack,
  Play,
  Pause,
  SkipForward,
  Repeat,
  Download,
  X,
} from 'lucide';
import { Stage } from './scene';
import { PoseStabilizer } from './stabilize';
import { Input } from './input';
import type { PoseFrame } from './motion';
import { type Clip, type Sample, parseClip, frameIndex, atTime, painter, saveClip } from './clip';

createIcons({
  icons: {
    CircleHelp,
    FolderOpen,
    Video,
    RotateCcw,
    ScanLine,
    Film,
    SlidersHorizontal,
    FlipHorizontal2,
    Waypoints,
    Spline,
    Box,
    Plus,
    Maximize,
    Focus,
    SkipBack,
    Play,
    SkipForward,
    Repeat,
    Download,
    X,
  },
});
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const btn = (id: string) => el<HTMLButtonElement>(id);
const field = (id: string) => el<HTMLInputElement>(id);
const pick = (id: string) => el<HTMLSelectElement>(id);
const text = (id: string, s: string) => {
  if (el(id).textContent !== s) el(id).textContent = s;
};
const vid = el<HTMLVideoElement>('video'),
  modal = el<HTMLDialogElement>('modal');
const drawPose = painter(el<HTMLCanvasElement>('pose'));
const mirror = field('mirror'),
  smooth = field('smooth'),
  scrub = field('scrub');
const speed = pick('speed'),
  avatar = pick('avatar'),
  detector = pick('detector');
const ticks = el<HTMLCanvasElement>('ticks');
let toastId = 0;
function toast(message: string, ms = 3500) {
  text('toast', message);
  el('toast').hidden = false;
  clearTimeout(toastId);
  toastId = window.setTimeout(() => (el('toast').hidden = true), ms);
}
function initStage() {
  try {
    return new Stage(el('stage'));
  } catch (e) {
    toast('无法启动三维视图。请启用浏览器硬件加速和 WebGL 2，再刷新页面。', 600000);
    throw e;
  }
}
const stage = initStage();
const stabilizer = new PoseStabilizer();
const empty: PoseFrame = { image: [], world: [] };
let demo: Clip;
let clip: Clip = { frames: [], duration: 0, name: '', aspect: 9 / 16, fps: 5 };
let mode: 'sample' | 'replay' | 'video' | 'camera' = 'sample';
let input: Input | undefined;
let current: PoseFrame = empty;
let playing = false,
  loop = true,
  recording = false,
  ready = false;
let startTime = 0,
  position = 0,
  lastDraw = 0,
  rateStart = 0,
  received = 0;
let lastPoseTime = 0,
  reframe = true,
  busy = false,
  importVersion = 0;
let customUrl = '',
  activeAvatar = '';
const views = ['front', 'side', 'back', 'iso'] as const;
const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
function view(n: number) {
  stage.view(views[n]);
  viewButtons.forEach((b, i) => b.classList.toggle('selected', i === n));
}
viewButtons.forEach((b, i) => (b.onclick = () => view(i)));
el('stage').onpointermove = (e) => {
  if (e.buttons) viewButtons.forEach((b) => b.classList.remove('selected'));
};
btn('home').onclick = () => view(0);
btn('expand').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await el('viewport').requestFullscreen();
  } catch {
    toast('当前浏览器无法进入全屏');
  }
};
async function loadAvatar(url: string) {
  avatar.disabled = btn('addModel').disabled = true;
  try {
    await stage.load(url || null);
    activeAvatar = avatar.value = url;
    reframe = true;
    return true;
  } catch {
    avatar.value = activeAvatar;
    toast('无法载入角色，请使用带 UE Mannequin 兼容骨骼和蒙皮的 GLB');
    return false;
  } finally {
    avatar.disabled = btn('addModel').disabled = false;
  }
}
avatar.onchange = () => void loadAvatar(avatar.value);
btn('addModel').onclick = () => field('avatarFile').click();
field('avatarFile').onchange = async () => {
  const file = field('avatarFile').files?.[0];
  field('avatarFile').value = '';
  if (!file) return;
  if (!/\.glb$/i.test(file.name) || file.size > 100 * 1024 * 1024) {
    toast('请使用 100 MB 以内的 GLB 文件');
    return;
  }
  const url = URL.createObjectURL(file);
  const option = new Option(file.name.slice(0, -4), url);
  avatar.add(option);
  if (await loadAvatar(url)) {
    if (customUrl) {
      Array.from(avatar.options)
        .find((o) => o.value === customUrl)
        ?.remove();
      URL.revokeObjectURL(customUrl);
    }
    customUrl = url;
  } else {
    option.remove();
    URL.revokeObjectURL(url);
  }
};
function onSlider() {
  text('amount', smooth.value + '%');
  smooth.style.setProperty('--amount', smooth.value + '%');
}
smooth.oninput = onSlider;
mirror.onchange = () => {
  vid.style.transform = mirror.checked ? 'scaleX(-1)' : '';
  reset();
};
field('bones').onchange = () => {
  stage.setBones(field('bones').checked);
  reframe = true;
};
field('trail').onchange = () => {
  stage.setTrail(field('trail').checked);
  reframe = true;
};
function reset() {
  stabilizer.reset();
  stage.resetMotion();
  reframe = true;
}
let exportClip: Clip;
function openModal(exporting: boolean) {
  el('formats').hidden = !exporting;
  el('guide').hidden = exporting;
  if (exporting) {
    setPlaying(false);
    exportClip = clip;
    if (mode === 'video') {
      const frames = clip.frames.slice();
      const duration = Math.min(clip.duration, frames[frames.length - 1].t + 1 / 30);
      const fps = Math.min(60, Math.max(1, frames.length / Math.max(0.05, duration - frames[0].t)));
      exportClip = { ...clip, frames, duration, fps };
    }
    text(
      'summary',
      clip.name +
        ' · ' +
        clip.frames.length +
        ' 帧 · ' +
        clock(exportClip.duration) +
        '。只导出已采样的关节数据。',
    );
  }
  modal.showModal();
}
btn('tips').onclick = () => openModal(false);
btn('save').onclick = () => openModal(true);
modal.querySelector<HTMLButtonElement>('.close')!.onclick = () => modal.close();
modal.onclick = (e) => {
  if (e.target === modal) modal.close();
};
modal.querySelectorAll<HTMLButtonElement>('[data-format]').forEach(
  (b) =>
    (b.onclick = () => {
      saveClip(exportClip, b.dataset.format!);
      modal.close();
    }),
);

function clock(t: number) {
  const seconds = Math.floor(t);
  return (
    [Math.floor(seconds / 60), seconds % 60].map((v) => String(v).padStart(2, '0')).join(':') +
    '.' +
    (Math.floor(t * 10) % 10)
  );
}
function timebar() {
  const span = mode === 'camera' ? Math.max(10, Math.ceil(position / 10) * 10) : clip.duration;
  const w = ticks.clientWidth,
    h = ticks.clientHeight;
  if (w < 1 || h < 1) return;
  const scale = Math.min(2, devicePixelRatio);
  if (ticks.width !== Math.round(w * scale) || ticks.height !== Math.round(h * scale)) {
    ticks.width = Math.round(w * scale);
    ticks.height = Math.round(h * scale);
  }
  const ctx = ticks.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const fraction = span > 0 ? Math.min(1, position / span) : 0;
  const x = 3 + fraction * (w - 6);
  ctx.font = '10px Consolas, monospace';
  const marks = Math.max(2, Math.floor(w / 86));
  for (let j = 0; j <= marks * 10; j++) {
    const px = 3 + (j / (marks * 10)) * (w - 6);
    const major = j % 10 === 0;
    ctx.fillStyle = '#939ba4';
    if (major) {
      ctx.textAlign = j === 0 ? 'left' : j === marks * 10 ? 'right' : 'center';
      ctx.fillText(((j / marks / 10) * span).toFixed(1) + 's', px, 10);
    }
    ctx.fillStyle = px > x ? '#cad0d5' : '#fa7149';
    ctx.fillRect(px, 16, 1, major ? 9 : 5);
  }
  ctx.fillStyle = '#e6eaed';
  ctx.fillRect(3, h - 10, w - 6, 4);
  ctx.fillStyle = '#fb582d';
  ctx.fillRect(3, h - 10, x - 3, 4);
  ctx.fillRect(x - 1, 14, 2, h - 14);
  ctx.beginPath();
  ctx.arc(x, 17, 3, 0, Math.PI * 2);
  ctx.fill();
}
function setPlaying(flag: boolean) {
  playing = flag;
  if (!flag) reframe = true;
  btn('play').replaceChildren(createElement(flag ? Pause : Play));
  if (mode === 'video' && input) {
    if (flag) void vid.play().catch(() => setPlaying(false));
    else vid.pause();
  }
}
function setup() {
  const live = mode === 'camera';
  el('camera').querySelector('span')!.textContent = live ? '关闭摄像头' : '打开摄像头';
  text('filename', clip.name);
  el('filename').title = clip.name;
  text('feed', { sample: 'SAMPLE', replay: 'REPLAY', video: 'VIDEO', camera: 'LIVE' }[mode]);
  vid.hidden = !input;
  vid.style.transform = mirror.checked ? 'scaleX(-1)' : '';
  for (const b of ['back', 'play', 'next', 'loop']) btn(b).disabled = live;
  speed.disabled = scrub.disabled = live;
  btn('record').hidden = !live;
  btn('record').classList.toggle('active', recording);
  btn('record').lastChild!.textContent = recording ? '停止' : '录制';
  btn('save').disabled = live || !clip.frames.some((p) => p.world.length);
  detector.disabled = !!input;
  detector.title = input ? '返回示例后可切换人体定位方式' : '在导入视频或开启摄像头前选择';
  btn('open').disabled = btn('sample').disabled = recording;
  text('rate', input ? '— FPS' : clip.fps.toFixed(clip.fps % 1 ? 1 : 0) + ' FPS');
  rateStart = performance.now();
  received = 0;
  lastPoseTime = 0;
  scrub.max = String(clip.duration || 1);
  position = 0;
  reset();
  current = empty;
  timebar();
}
function seek(t: number) {
  if (mode === 'camera') return;
  position = Math.max(0, Math.min(clip.duration, t));
  if (mode === 'video') {
    input?.invalidate();
    current = empty;
    vid.currentTime = position;
  }
  reset();
}
function toggle() {
  if (mode === 'camera' || !demo || busy) return;
  if (!playing && position >= clip.duration - 0.001) seek(0);
  setPlaying(!playing);
}
function step(direction: number) {
  if (mode === 'camera' || !demo || busy) return;
  setPlaying(false);
  if (mode === 'video') {
    seek(position + (direction * 1) / 30);
    return;
  }
  const index = frameIndex(clip.frames, position);
  const offset = direction < 0 && position > clip.frames[index].t + 0.001 ? 0 : direction;
  seek(clip.frames[Math.max(0, Math.min(clip.frames.length - 1, index + offset))].t);
}
btn('back').onclick = () => step(-1);
btn('next').onclick = () => step(1);
btn('play').onclick = toggle;
btn('loop').onclick = () => {
  loop = !loop;
  btn('loop').setAttribute('aria-pressed', String(loop));
};
scrub.oninput = () => {
  setPlaying(false);
  seek(+scrub.value);
};
speed.onchange = () => {
  vid.playbackRate = +speed.value;
};
document.onkeydown = (e) => {
  if (
    modal.open ||
    e.altKey ||
    e.metaKey ||
    e.ctrlKey ||
    e.target instanceof HTMLSelectElement ||
    e.target instanceof HTMLInputElement
  )
    return;
  const key = e.key.toLowerCase();
  if (key === ' ') {
    e.preventDefault();
    toggle();
  }
  if (key === 'arrowleft' || key === 'arrowright') {
    e.preventDefault();
    step(key === 'arrowleft' ? -1 : 1);
  }
  if (key === 'f') view(0);
  if (key === 'm') mirror.click();
  if (key === 'b') field('bones').click();
  if (key === 'r' && mode === 'camera') btn('record').click();
};

function unload() {
  importVersion++;
  recording = false;
  busy = false;
  input?.close();
  input = undefined;
  setPlaying(false);
}
function replay(data: Clip, sample = false) {
  unload();
  mode = sample ? 'sample' : 'replay';
  clip = data;
  setup();
  setPlaying(true);
}
function retain(frame: Sample) {
  const frames = clip.frames;
  const i = frameIndex(frames, frame.t);
  if (!frames.length || frames[i].t < frame.t - 0.00001) frames.splice(i + 1, 0, frame);
  else if (frames[i].t > frame.t + 0.00001) frames.splice(i, 0, frame);
  else frames[i] = frame;
}
function receive(frame: PoseFrame, t: number) {
  const now = performance.now();
  current = stabilizer.sample(frame, t, +smooth.value / 100);
  lastPoseTime = now;
  reframe = true;
  if (++received > 1 && now - rateStart >= 850) {
    text('rate', Math.round((received * 1000) / (now - rateStart)) + ' FPS');
    received = 0;
    rateStart = now;
  }
  if (mode === 'video' && clip.frames.length < 60000) {
    retain({ ...frame, t });
    if (frame.world.length) btn('save').disabled = false;
  }
  if (recording) {
    const elapsed = (now - startTime) / 1000;
    clip.frames.push({ ...frame, t: elapsed });
    clip.duration = elapsed;
    if (elapsed >= 300) finishRecording();
  }
}
function finishRecording() {
  if (!recording) return;
  recording = false;
  if (!clip.frames.some((p) => p.world.length)) {
    clip.frames = [];
    setup();
    toast('没有捕捉到有效动作，请让全身进入画面后重试');
    return;
  }
  clip.duration = Math.max(clip.duration, (performance.now() - startTime) / 1000);
  clip.name = '摄像头录制';
  clip.fps = Math.max(1, Math.min(60, clip.frames.length / Math.max(0.1, clip.duration)));
  replay(clip);
  toast('录制已完成，导出 JSON 可保留这段动作');
}
function stopCamera() {
  if (recording) finishRecording();
  if (mode === 'camera') replay(demo, true);
}
btn('record').onclick = () => {
  if (recording) {
    finishRecording();
    return;
  }
  recording = true;
  input?.invalidate();
  clip.duration = 0;
  startTime = performance.now();
  setup();
  toast('正在录制关节数据，最长 5 分钟');
};
async function start(source: File | null) {
  if (!ready) {
    toast(el('health').title || '本地识别服务尚未就绪');
    return;
  }
  unload();
  const version = importVersion;
  busy = true;
  const fail = (reason: string) => {
    if (importVersion !== version) return;
    if (recording) finishRecording();
    if (input) replay(demo, true);
    toast(reason, 5400);
  };
  mode = source ? 'video' : 'camera';
  clip = { frames: [], name: source?.name || '本机摄像头', fps: 30, duration: 0, aspect: 16 / 9 };
  input = new Input(vid, receive, fail);
  setup();
  btn('record').disabled = true;
  toast(source ? '正在载入视频…' : '请允许浏览器访问摄像头', 1800);
  try {
    await input.start(source, detector.value);
    if (version !== importVersion) return;
    if (source && (!Number.isFinite(vid.duration) || vid.duration <= 0 || vid.duration > 1800)) {
      fail('请使用时长在 30 分钟以内的本地视频');
      return;
    }
    clip.aspect = vid.videoWidth / vid.videoHeight;
    clip.duration = source ? vid.duration : 0;
    scrub.max = String(clip.duration || 1);
    vid.playbackRate = source ? +speed.value : 1;
    btn('record').disabled = false;
    busy = false;
    if (source) setPlaying(true);
    el('toast').hidden = true;
  } catch {
    fail(
      source ? '视频解码失败，请尝试 H.264 MP4 或 WebM 文件' : '无法打开摄像头，请检查权限及设备占用',
    );
  }
}
btn('camera').onclick = () => {
  if (mode === 'camera') stopCamera();
  else void start(null);
};
btn('sample').onclick = () => {
  if (demo) replay(demo, true);
};
btn('open').onclick = () => field('mediaFile').click();
async function importMedia(f: File) {
  if (recording) return;
  if (f.name.toLowerCase().endsWith('.json')) {
    if (f.size > 200 * 1024 * 1024) {
      toast('动作文件过大');
      return;
    }
    try {
      replay(parseClip(JSON.parse(await f.text()), f.name));
    } catch {
      toast('无法读取关节数据，请导入 MotionMirror 动作 JSON');
    }
  } else if (f.type.startsWith('video/') || /\.(mp4|mov|webm)$/i.test(f.name)) await start(f);
  else toast('请导入视频、动作 JSON 或 GLB 角色');
}
field('mediaFile').onchange = () => {
  const f = field('mediaFile').files?.[0];
  if (f) void importMedia(f);
  field('mediaFile').value = '';
};
document.ondragover = (e) => e.preventDefault();
document.ondrop = (e) => {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (!files?.length) return;
  if (/\.glb$/i.test(files[0].name)) {
    field('avatarFile').files = files;
    field('avatarFile').dispatchEvent(new Event('change'));
  } else void importMedia(files[0]);
};
vid.onended = () => {
  if (mode !== 'video') return;
  if (loop) {
    seek(0);
    setPlaying(true);
  } else setPlaying(false);
};
window.addEventListener('pagehide', () => input?.close());
async function status() {
  let avatars: string[] = [];
  try {
    const res = await fetch('/api/status', { cache: 'no-store', signal: AbortSignal.timeout(3500) });
    const info = await res.json();
    avatars = info.avatars ?? [];
    ready = !!info.ready;
    detector.options[1].disabled = !info.yolo;
    if (!info.yolo && !input) detector.value = 'pose';
    text('health', ready ? '本机已连接' : info.detail?.includes('失败') ? '模型加载失败' : '模型加载中');
    el('health').title = info.detail;
  } catch {
    ready = false;
    text('health', '离线回放');
    el('health').title = '识别需要本机 Python 服务，请运行启动脚本';
  }
  el('health').classList.toggle('online', ready);
  setTimeout(status, ready ? 12000 : 3000);
  return avatars;
}
function draw(now: number) {
  requestAnimationFrame(draw);
  const delta = Math.max(0, (now - lastDraw) / 1000);
  if (delta < 0.014 || busy || !demo) return;
  lastDraw = now;
  if (input) {
    input.tick();
    position =
      mode === 'camera' ? (recording ? (now - startTime) / 1000 : vid.currentTime) : vid.currentTime;
    if (mode === 'camera') scrub.max = String(Math.max(10, Math.ceil(position / 10) * 10));
  } else {
    if (playing) {
      position += Math.min(0.15, delta) * Number(speed.value);
      if (position >= clip.duration) {
        if (loop) {
          position = 0;
          reset();
        } else {
          position = clip.duration;
          setPlaying(false);
        }
      }
    }
    if (playing || reframe || position === clip.duration) {
      current = stabilizer.sample(atTime(clip.frames, position), position, +smooth.value / 100);
    }
  }
  if (reframe || playing || mode === 'camera' || now - lastPoseTime < 300) {
    const pose = mode === 'camera' && now - lastPoseTime > 650 ? empty : current;
    stage.show(
      pose,
      !playing && mode !== 'camera' ? 0.1 : Math.min(0.1, delta),
      !playing && mode !== 'camera' ? 0 : +smooth.value / 100,
      mirror.checked,
    );
    drawPose(pose.image, mirror.checked, clip.aspect, !!input);
    text('joints', pose.image.length ? pose.image.length + ' 点' : '等待入镜');
    reframe = false;
  }
  scrub.value = String(position);
  text('clock', clock(position));
  text('length', mode === 'camera' ? 'LIVE' : clock(clip.duration));
  timebar();
}
new ResizeObserver(() => {
  reframe = true;
}).observe(el('pose'));
async function init() {
  const available = status();
  const res = await fetch('/sample.json');
  demo = parseClip(await res.json(), '深蹲练习');
  replay(demo, true);
  requestAnimationFrame(draw);
  for (const name of await available) {
    const url = '/avatars/' + name.toLowerCase() + '.glb';
    avatar.add(new Option(name, url));
    if (!activeAvatar && avatar.options.length === 2) await loadAvatar(url);
  }
}
void init().catch(() => toast('示例载入失败，请检查前端构建文件', 15000));
