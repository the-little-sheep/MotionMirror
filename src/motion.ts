import * as THREE from 'three';

export type PoseFrame = { world: number[][]; image: number[][] };

type Point = THREE.Vector3;
type Landmark = Point | undefined;
type Side = 'l' | 'r';

const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);
const LEFT = new THREE.Vector3(1, 0, 0);
const LANDMARK_COUNT = 33;
export const OPPOSITE = [
  0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 22, 21, 24, 23, 26, 25, 28,
  27, 30, 29, 32, 31,
];
const SIDES: Side[] = ['l', 'r'];
const INDICES = {
  l: {
    shoulder: 11,
    elbow: 13,
    wrist: 15,
    pinky: 17,
    index: 19,
    hip: 23,
    knee: 25,
    ankle: 27,
    heel: 29,
    toe: 31,
  },
  r: {
    shoulder: 12,
    elbow: 14,
    wrist: 16,
    pinky: 18,
    index: 20,
    hip: 24,
    knee: 26,
    ankle: 28,
    heel: 30,
    toe: 32,
  },
};

function landmark(
  frame: PoseFrame,
  index: number,
  mirror: boolean,
): { point: Point; confidence: number } | undefined {
  const source = mirror ? OPPOSITE[index] : index;
  const value = frame.world[source];
  if (!value || !Number.isFinite(value[0]) || !Number.isFinite(value[1]) || !Number.isFinite(value[2]))
    return undefined;
  const worldConfidence = value[3] ?? 1;
  const imageConfidence = frame.image[source]?.[3] ?? 1;
  if (!Number.isFinite(worldConfidence) || !Number.isFinite(imageConfidence)) return undefined;
  return {
    point: new THREE.Vector3(mirror ? -value[0] : value[0], -value[1], -value[2]),
    confidence: Math.min(worldConfidence, imageConfidence),
  };
}

function mean(a?: Point, b?: Point): Landmark {
  return a && b ? a.clone().lerp(b, 0.5) : undefined;
}

function difference(a?: Point, b?: Point): Landmark {
  return a && b ? a.clone().sub(b) : undefined;
}

function unit(vector?: Point, minLength = 0.000001): Landmark {
  return vector && vector.lengthSq() > minLength * minLength ? vector.normalize() : undefined;
}

function perpendicular(vector: Point, axis: Point): Landmark {
  return unit(vector.clone().addScaledVector(axis, -vector.dot(axis)));
}

function direction(a?: Point, b?: Point, minLength?: number): Landmark {
  return unit(difference(a, b), minLength);
}

function position(node?: THREE.Object3D): Landmark {
  return node ? node.getWorldPosition(new THREE.Vector3()) : undefined;
}

function rate(dt: number, timeConstant: number): number {
  return 1 - Math.exp(-dt / timeConstant);
}

function smoothStep(value: number, min: number, max: number): number {
  return THREE.MathUtils.smoothstep(value, min, max);
}

function segmentLength(a?: Point, b?: Point): number | undefined {
  return a && b ? a.distanceTo(b) : undefined;
}

function average(values: (number | undefined)[], fallback: number): number {
  const valid = values.filter((value): value is number => value !== undefined && value > 0.03);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : fallback;
}

// A neutral pose fills only completely missing points. The tracking confidence remains available in PoseFrame.
function neutralPoint(index: number): Point {
  if (index === 0) return new THREE.Vector3(0, 0.69, 0.085);
  if (index < 7) return new THREE.Vector3(index <= 3 ? 0.034 : -0.034, 0.73, 0.06);
  const side = index % 2 === 1 ? 1 : -1;
  if (index < 9) return new THREE.Vector3(side * 0.075, 0.715, 0);
  if (index < 11) return new THREE.Vector3(side * 0.025, 0.68, 0.065);
  if (index < 13) return new THREE.Vector3(side * 0.19, 0.48, 0);
  if (index < 15) return new THREE.Vector3(side * 0.3, 0.2, 0);
  if (index < 23) return new THREE.Vector3(side * 0.35, index < 17 ? -0.04 : -0.11, 0.02);
  if (index < 25) return new THREE.Vector3(side * 0.1, 0, 0);
  if (index < 27) return new THREE.Vector3(side * 0.1, -0.43, 0.02);
  if (index < 29) return new THREE.Vector3(side * 0.1, -0.86, 0);
  return new THREE.Vector3(side * 0.1, -0.92, index < 31 ? -0.04 : 0.13);
}

export function posePoints(frame: PoseFrame, mirror: boolean): Point[] {
  const samples = Array.from({ length: LANDMARK_COUNT }, (_, index) => landmark(frame, index, mirror));
  const tracked = samples.map((sample) =>
    sample && sample.confidence >= 0.35 ? sample.point : undefined,
  );
  const center =
    mean(tracked[23], tracked[24]) ??
    mean(samples[23]?.point, samples[24]?.point) ??
    new THREE.Vector3();
  const shoulders = mean(tracked[11], tracked[12]);
  const ears = mean(tracked[7], tracked[8]);
  const torso = average([segmentLength(center, shoulders)], 0.48);
  const head = average([segmentLength(shoulders, ears)], 0.25);
  const thigh = average(
    [segmentLength(tracked[23], tracked[25]), segmentLength(tracked[24], tracked[26])],
    0.43,
  );
  const calf = average(
    [segmentLength(tracked[25], tracked[27]), segmentLength(tracked[26], tracked[28])],
    0.43,
  );
  // Segment lengths retain standing stature when the user bends their knees or raises their arms.
  const scale = 1.8 / THREE.MathUtils.clamp(torso + head + thigh + calf + 0.15, 1.05, 2.55);
  const soles = [29, 30, 31, 32].flatMap((index) => (tracked[index] ? [tracked[index].y] : []));
  const ankles = [27, 28].flatMap((index) => (tracked[index] ? [tracked[index].y - 0.055] : []));
  const ground = soles.length
    ? Math.min(...soles)
    : ankles.length
      ? Math.min(...ankles)
      : center.y - (thigh + calf + 0.055);
  return samples.map((sample, index) => {
    const point = sample?.point ?? neutralPoint(index).add(center);
    return new THREE.Vector3(
      (point.x - center.x) * scale,
      (point.y - ground) * scale,
      (point.z - center.z) * scale,
    );
  });
}

type Aim = {
  node: THREE.Object3D;
  rest: THREE.Quaternion;
  primary: Point;
  secondary?: Point;
  bendPlane: boolean;
  lostTime: number;
};

type Arm = { collar?: Aim; upper?: Aim; lower?: Aim; hand?: Aim };
type Leg = { upper?: Aim; lower?: Aim; foot?: Aim; contact?: FootContact };
type FootContact = { node: THREE.Object3D; heel: Point; toe: Point; restY: number };
type TrackedPoint = { point?: Point; lostTime: number };

function projectedDirection(vector: Point, parent?: THREE.Object3D | null, bendPlane = false): Point {
  if (!parent) return vector.clone().normalize();
  parent.updateWorldMatrix(true, false);
  if (bendPlane) {
    const transpose = new THREE.Matrix3().setFromMatrix4(parent.matrixWorld).transpose();
    return vector.clone().applyMatrix3(transpose).normalize();
  }
  return vector.clone().transformDirection(new THREE.Matrix4().copy(parent.matrixWorld).invert());
}

function bind(
  node: THREE.Object3D | undefined,
  primary: Landmark,
  secondary?: Point,
  bendPlane = false,
): Aim | undefined {
  if (!node || !primary) return undefined;
  return {
    node,
    rest: node.quaternion.clone().normalize(),
    primary: projectedDirection(primary, node.parent),
    secondary: secondary ? projectedDirection(secondary, node.parent, bendPlane) : undefined,
    bendPlane,
    lostTime: 0,
  };
}

function matchName(name: string): string {
  return (name.split(/[|:]/).at(-1) ?? name).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function steer(
  aim: Aim | undefined,
  target: Landmark,
  across: Landmark,
  dt: number,
  time: number,
  twistWeight = 1,
  reach = 1,
): void {
  if (!aim) return;
  if (!target) {
    aim.lostTime += dt;
    if (aim.lostTime >= 0.22) aim.node.quaternion.slerp(aim.rest, rate(dt, 0.42));
    return;
  }

  aim.lostTime = 0;
  const primary = projectedDirection(target, aim.node.parent);
  const wanted = new THREE.Quaternion().setFromUnitVectors(aim.primary, primary);
  if (aim.secondary && across && twistWeight > 0) {
    const current = perpendicular(aim.secondary.clone().applyQuaternion(wanted), primary);
    const desired = perpendicular(projectedDirection(across, aim.node.parent, aim.bendPlane), primary);
    if (current && desired) {
      const angle = Math.atan2(
        primary.dot(new THREE.Vector3().crossVectors(current, desired)),
        current.dot(desired),
      );
      wanted.premultiply(new THREE.Quaternion().setFromAxisAngle(primary, angle * twistWeight));
    }
  }
  wanted.multiply(aim.rest);
  if (reach < 1) wanted.copy(aim.rest.clone().slerp(wanted, reach));
  aim.node.quaternion.slerp(wanted, rate(dt, time));
}

function bend(upper: Landmark, lower: Landmark): { normal?: Point; weight: number } {
  if (!upper || !lower) return { weight: 0 };
  const normal = new THREE.Vector3().crossVectors(upper, lower);
  return { weight: smoothStep(normal.length(), 0.14, 0.45), normal: unit(normal) };
}

function restBend(upper: Landmark, lower: Landmark, flexion: Point): Landmark {
  if (!upper || !lower) return undefined;
  const normal = new THREE.Vector3().crossVectors(upper, lower);
  return normal.length() > 0.12
    ? normal.normalize()
    : unit(new THREE.Vector3().crossVectors(upper, flexion));
}

function makeContact(foot?: THREE.Object3D, ball?: THREE.Object3D): FootContact | undefined {
  if (!foot) return undefined;
  const ankle = foot.getWorldPosition(new THREE.Vector3());
  const ballPosition = position(ball);
  const toe = ballPosition ?? ankle.clone().add(new THREE.Vector3(0, -0.04, 0.1));
  const heel = ankle.clone().addScaledVector(toe.clone().sub(ankle), -0.36);
  heel.y = toe.y;
  return { node: foot, restY: toe.y, heel: foot.worldToLocal(heel), toe: foot.worldToLocal(toe) };
}

export class MotionRig {
  private readonly tracked: TrackedPoint[] = Array.from({ length: LANDMARK_COUNT }, () => ({
    lostTime: 0,
  }));
  private readonly aims: Aim[] = [];
  private readonly pelvis?: Aim;
  private readonly pelvisPosition?: Point;
  private readonly spine: Aim[] = [];
  private readonly neck: Aim[] = [];
  private readonly head?: Aim;
  private readonly arms: Record<Side, Arm>;
  private readonly legs: Record<Side, Leg>;
  private readonly ground?: number;
  private readonly height: number;
  private priorMirror?: boolean;

  constructor(root: THREE.Object3D) {
    const nodes = new Map<string, THREE.Object3D>();
    root.traverse((node) => {
      const name = matchName(node.name);
      if (name && (!nodes.has(name) || node instanceof THREE.Bone)) nodes.set(name, node);
    });
    const find = (name: string) => nodes.get(matchName(name));
    if (!['pelvis', 'upperarm_l', 'upperarm_r', 'thigh_l', 'thigh_r'].every(find)) {
      throw new Error('角色需要 UE Mannequin 兼容骨骼');
    }
    const pelvisNode = find('pelvis');
    const headNode = find('head');
    const shoulderNodes = { l: find('upperarm_l'), r: find('upperarm_r') };
    const hipNodes = { l: find('thigh_l'), r: find('thigh_r') };
    const hipAcross = () => direction(position(hipNodes.l), position(hipNodes.r));
    const shoulderAcross = () => direction(position(shoulderNodes.l), position(shoulderNodes.r));
    const torsoUp = () =>
      direction(mean(position(shoulderNodes.l), position(shoulderNodes.r)), position(pelvisNode));

    root.updateWorldMatrix(true, true);
    const left = hipAcross() ?? shoulderAcross();
    if (left) {
      const parentUp = projectedDirection(UP, root.parent);
      const restLeft = perpendicular(projectedDirection(left, root.parent), parentUp);
      const targetLeft = perpendicular(projectedDirection(LEFT, root.parent), parentUp);
      if (restLeft && targetLeft) {
        const yaw = Math.atan2(
          parentUp.dot(new THREE.Vector3().crossVectors(restLeft, targetLeft)),
          restLeft.dot(targetLeft),
        );
        root.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(parentUp, yaw)).normalize();
      }
    }
    root.updateWorldMatrix(true, true);

    const register = (
      node: THREE.Object3D | undefined,
      primary: Landmark,
      secondary?: Point,
      bendPlane = false,
    ) => {
      const aim = bind(node, primary, secondary, bendPlane);
      if (aim) this.aims.push(aim);
      return aim;
    };
    const restTorsoUp = torsoUp() ?? UP;
    const restAcross = hipAcross() ?? shoulderAcross() ?? LEFT;
    const restFront = unit(new THREE.Vector3().crossVectors(restAcross, restTorsoUp)) ?? FORWARD;
    this.pelvis = register(pelvisNode, UP, restAcross);
    this.pelvisPosition = pelvisNode?.position.clone();
    for (const name of ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05']) {
      const aim = register(find(name), restTorsoUp, shoulderAcross() ?? restAcross);
      if (aim) this.spine.push(aim);
    }
    const neckBase = mean(position(shoulderNodes.l), position(shoulderNodes.r));
    const restNeckUp = direction(position(headNode), neckBase) ?? restTorsoUp;
    for (const name of ['neck_01', 'neck_02']) {
      const aim = register(find(name), restNeckUp, restAcross);
      if (aim) this.neck.push(aim);
    }
    this.head = register(headNode, UP, restAcross);

    const armFor = (side: Side): Arm => {
      const collar = find(`clavicle_${side}`);
      const upper = shoulderNodes[side];
      const lower = find(`lowerarm_${side}`);
      const hand = find(`hand_${side}`);
      const index = position(find(`index_01_${side}`));
      const pinky = position(find(`pinky_01_${side}`));
      const middle = position(find(`middle_01_${side}`)) ?? mean(index, pinky);
      const upperDirection = direction(position(lower), position(upper));
      const lowerDirection = direction(position(hand), position(lower));
      const elbowPlane = restBend(upperDirection, lowerDirection, restFront);
      return {
        collar: register(collar, direction(position(upper), position(collar))),
        upper: register(upper, upperDirection, elbowPlane, true),
        lower: register(lower, lowerDirection, elbowPlane, true),
        hand: register(
          hand,
          direction(middle, position(hand)) ?? lowerDirection,
          direction(index, pinky),
        ),
      };
    };
    const legFor = (side: Side): Leg => {
      const upper = hipNodes[side];
      const lower = find(`calf_${side}`);
      const foot = find(`foot_${side}`);
      const ball = find(`ball_${side}`);
      const upperDirection = direction(position(lower), position(upper));
      const lowerDirection = direction(position(foot), position(lower));
      const kneePlane = restBend(upperDirection, lowerDirection, restFront.clone().negate());
      const footForward = difference(position(ball), position(foot));
      if (footForward) footForward.y = 0;
      return {
        upper: register(upper, upperDirection, kneePlane, true),
        lower: register(lower, lowerDirection, kneePlane, true),
        foot: register(foot, unit(footForward) ?? restFront, UP),
        contact: makeContact(foot, ball),
      };
    };
    this.arms = { l: armFor('l'), r: armFor('r') };
    this.legs = { l: legFor('l'), r: legFor('r') };
    const soles = SIDES.flatMap((side) => {
      const contact = this.legs[side].contact;
      return contact ? [contact.restY] : [];
    });
    this.ground = soles.length ? Math.min(...soles) : undefined;
    const headY = position(headNode)?.y;
    this.height =
      headY === undefined || this.ground === undefined ? 1.65 : Math.max(0.25, headY - this.ground);
  }

  reset(): void {
    for (const aim of this.aims) {
      aim.node.quaternion.copy(aim.rest);
      aim.lostTime = 0;
    }
    if (this.pelvis && this.pelvisPosition) this.pelvis.node.position.copy(this.pelvisPosition);
    this.clearPoints();
  }

  wristPositions(): { left?: Point; right?: Point } {
    return { left: position(this.arms.l.hand?.node), right: position(this.arms.r.hand?.node) };
  }

  update(frame: PoseFrame, dt: number, smoothing: number, mirror: boolean): void {
    dt = THREE.MathUtils.clamp(Number.isFinite(dt) ? dt : 1 / 60, 0, 0.1);
    smoothing = THREE.MathUtils.clamp(Number.isFinite(smoothing) ? smoothing : 0.5, 0, 1);
    const time = THREE.MathUtils.lerp(0.017, 0.144, smoothing);
    if (this.priorMirror !== mirror) this.clearPoints();
    this.priorMirror = mirror;
    const points = this.track(frame, mirror, dt, smoothing);

    const hips = mean(points[23], points[24]);
    const shoulders = mean(points[11], points[12]);
    const hipsAcross = direction(points[23], points[24], 0.035);
    const shouldersAcross = direction(points[11], points[12], 0.05);
    const torso = direction(shoulders, hips, 0.09);
    const pelvisUp = torso ? UP.clone().lerp(torso, 0.28).normalize() : UP;
    steer(
      this.pelvis,
      hipsAcross ? perpendicular(pelvisUp, hipsAcross) : undefined,
      hipsAcross,
      dt,
      time,
    );
    this.spine.forEach((aim, index) => {
      const reach = (index + 1) / this.spine.length;
      steer(aim, torso, shouldersAcross ?? hipsAcross, dt, time, 1, reach);
    });

    const ears = mean(points[7], points[8]);
    const headAcross = direction(points[7], points[8], 0.035);
    const headRise = direction(ears, shoulders, 0.05);
    const eyes = mean(points[2], points[5]);
    const mouth = mean(points[9], points[10]);
    const faceUp = direction(eyes, mouth, 0.018);
    const headUp =
      headRise && faceUp ? headRise.clone().lerp(faceUp, 0.62).normalize() : (headRise ?? faceUp);
    this.neck.forEach((aim) => steer(aim, headRise, shouldersAcross, dt, time, 0.5, 0.48));
    steer(this.head, headUp, headAcross ?? shouldersAcross, dt, time * 1.2);

    for (const side of SIDES) {
      this.updateArm(side, points, torso ?? UP, dt, time);
      this.updateLeg(side, points, dt, time);
    }
    this.groundPelvis(points, dt, time);
  }

  private clearPoints(): void {
    for (const sample of this.tracked) {
      sample.point = undefined;
      sample.lostTime = 0;
    }
  }

  private track(frame: PoseFrame, mirror: boolean, dt: number, smoothing: number): Landmark[] {
    return this.tracked.map((history, index) => {
      const sample = landmark(frame, index, mirror);
      const threshold = history.lostTime > 0.14 || !history.point ? 0.48 : 0.33;
      if (sample && sample.confidence >= threshold && sample.point.lengthSq() < 16) {
        const time = THREE.MathUtils.lerp(0.007, 0.044, smoothing);
        const weight = 0.6 + 0.4 * smoothStep(sample.confidence, threshold, 0.85);
        if (history.point && history.lostTime < 0.25)
          history.point.lerp(sample.point, rate(dt, time) * weight);
        else history.point = sample.point;
        history.lostTime = 0;
      } else {
        history.lostTime += dt;
      }
      return history.lostTime <= 0.14 ? history.point : undefined;
    });
  }

  private updateArm(side: Side, points: Landmark[], up: Point, dt: number, time: number): void {
    const index = INDICES[side];
    const arm = this.arms[side];
    const upper = direction(points[index.elbow], points[index.shoulder], 0.07);
    const lower = direction(points[index.wrist], points[index.elbow], 0.06);
    const elbow = bend(upper, lower);
    const collar = arm.collar;
    if (collar && upper) {
      const lift = smoothStep(upper.dot(up), -0.2, 0.88);
      const base = collar.primary.clone();
      const parent = collar.node.parent;
      if (parent) {
        parent.updateWorldMatrix(true, false);
        base.transformDirection(parent.matrixWorld);
      }
      steer(collar, base.addScaledVector(up, 0.38 * lift).normalize(), undefined, dt, time);
    } else {
      steer(collar, undefined, undefined, dt, time);
    }
    steer(arm.upper, upper, elbow.normal, dt, time, elbow.weight * 0.86);
    steer(arm.lower, lower, elbow.normal, dt, time, elbow.weight * 0.6);
    const fingers = mean(points[index.index], points[index.pinky]);
    const hand = direction(fingers, points[index.wrist], 0.023);
    const handAcross = direction(points[index.index], points[index.pinky], 0.015);
    steer(arm.hand, hand, handAcross, dt, time * 1.1, 0.78, 0.86);
  }

  private updateLeg(side: Side, points: Landmark[], dt: number, time: number): void {
    const index = INDICES[side];
    const leg = this.legs[side];
    const upper = direction(points[index.knee], points[index.hip], 0.095);
    const lower = direction(points[index.ankle], points[index.knee], 0.095);
    const knee = bend(upper, lower);
    steer(leg.upper, upper, knee.normal, dt, time, knee.weight);
    steer(leg.lower, lower, knee.normal, dt, time, knee.weight * 0.85);
    const foot = direction(points[index.toe], points[index.heel], 0.047);
    const footUp = foot ? perpendicular(UP, foot) : undefined;
    steer(leg.foot, foot, footUp, dt, time * 1.1, 0.9);
  }

  private groundPelvis(points: Landmark[], dt: number, time: number): void {
    if (!this.pelvis || !this.pelvisPosition || this.ground === undefined) return;
    const node = this.pelvis.node;
    const soles = SIDES.flatMap((side) => {
      const contact = this.legs[side].contact;
      const index = INDICES[side];
      if (!contact || !points[index.hip] || !points[index.knee] || !points[index.ankle]) return [];
      contact.node.updateWorldMatrix(true, false);
      return [
        Math.min(
          contact.node.localToWorld(contact.heel.clone()).y,
          contact.node.localToWorld(contact.toe.clone()).y,
        ),
      ];
    });
    const to = this.pelvisPosition.clone();
    if (soles.length) {
      const current = node.getWorldPosition(new THREE.Vector3());
      const neutral = node.parent ? node.parent.localToWorld(to.clone()) : to;
      const offset = current.y - neutral.y + this.ground - Math.min(...soles);
      neutral.y += THREE.MathUtils.clamp(offset, -this.height * 0.61, this.height * 0.13);
      to.copy(node.parent ? node.parent.worldToLocal(neutral) : neutral);
    }
    node.position.lerp(to, rate(dt, soles.length ? time * 0.5 : 0.42));
  }
}
