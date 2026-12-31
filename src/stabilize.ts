import type { PoseFrame } from './motion';

type Joint = {
  world: number[];
  image: number[];
  seen: number;
  raw: number[];
  spike: boolean;
};

function distance(a: number[], b: number[]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function blend(a: number[], b: number[], alpha: number) {
  return [
    a[0] + (b[0] - a[0]) * alpha,
    a[1] + (b[1] - a[1]) * alpha,
    a[2] + (b[2] - a[2]) * alpha,
    b[3],
  ];
}

// Work in source time. Rendering a camera sample twice must not confirm a spike.
export class PoseStabilizer {
  private joints: (Joint | undefined)[] = [];
  private previous?: PoseFrame;
  private time = -Infinity;
  private seen = -Infinity;

  reset() {
    this.joints = [];
    this.previous = undefined;
    this.time = this.seen = -Infinity;
  }

  sample(frame: PoseFrame, time: number, strength: number): PoseFrame {
    const dt = time - this.time;
    if (dt < 0 || dt > 0.4 || strength <= 0) this.reset();
    if (strength <= 0) return frame;
    if (dt === 0 && this.previous) return this.previous;
    this.time = time;
    if (!frame.world.length) {
      if (this.previous && time - this.seen <= 0.12) return this.previous;
      this.reset();
      return frame;
    }
    this.seen = time;
    const output: PoseFrame = { world: [], image: [] };
    frame.world.forEach((world, i) => {
      const image = frame.image[i];
      const last = this.joints[i];
      const confidence = Math.min(world[3], image[3]);
      const age = last ? time - last.seen : Infinity;
      let joint: Joint = { world, image, seen: time, raw: world, spike: false };
      if (confidence < (last ? 0.38 : 0.48)) {
        if (last && age <= 0.12) joint = last;
        else {
          this.joints[i] = undefined;
          output.world.push([...world.slice(0, 3), 0]);
          output.image.push([...image.slice(0, 3), 0]);
          return;
        }
      } else if (last && age <= 0.4) {
        const gap = distance(world, last.world);
        // Give an implausible jump one more measurement before accepting it.
        if (!last.spike && age < 0.12 && distance(world, last.raw) > 0.1 + 4 * age) {
          joint = { ...last, spike: true };
        } else {
          // World coordinates are in metres. Follow purposeful motion faster
          // than the small depth fluctuations of a stationary joint.
          const motion = Math.min(1, Math.max(0, (gap - 0.018) / 0.14));
          const fast = motion * motion * (3 - 2 * motion);
          const quality = Math.min(1, Math.max(0, (confidence - 0.38) / 0.47));
          const tau = strength * (0.32 - 0.245 * fast) * (1.6 - 0.6 * quality);
          joint.world = blend(last.world, world, 1 - Math.exp(-Math.min(age, dt * 1.5) / tau));
          // Image motion can also come from camera movement or walking.
          const shift = Math.hypot(image[0] - last.image[0], image[1] - last.image[1]);
          const imageTau = Math.min(tau, (strength * 0.22) / (1 + 2200 * shift * shift));
          joint.image = blend(last.image, image, 1 - Math.exp(-age / imageTau));
        }
      }
      this.joints[i] = joint;
      output.world.push(joint.world);
      output.image.push(joint.image);
    });
    this.previous = output;
    return output;
  }
}
