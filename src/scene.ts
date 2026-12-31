import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { MotionRig, OPPOSITE, posePoints, type PoseFrame } from './motion';

type XYZ = [number, number, number];
type ViewMode = 'front' | 'side' | 'back' | 'iso';

const AVATAR_HEIGHT = 1.79;
const FOCUS_Y = 0.84;
const TRAIL_LENGTH = 32;
const POSE_EDGES = [
  [11, 12],
  [11, 13],
  [13, 15],
  [15, 17],
  [15, 19],
  [15, 21],
  [12, 14],
  [14, 16],
  [16, 18],
  [16, 20],
  [16, 22],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [27, 29],
  [29, 31],
  [24, 26],
  [26, 28],
  [28, 30],
  [30, 32],
  [27, 31],
  [28, 32],
  [0, 2],
  [0, 5],
  [2, 7],
  [5, 8],
] as const;
const POSE_JOINTS = [0, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 31, 32];
const CENTER = new THREE.Vector3(0, FOCUS_Y, 0);
const VIEWS: Record<ViewMode, XYZ> = {
  front: [0, 1.46, 3.83],
  side: [3.83, 1.46, 0],
  back: [0, 1.46, -3.83],
  iso: [2.67, 2.08, 2.86],
};

function buildFloor(): THREE.Mesh {
  const material = new THREE.MeshStandardMaterial({
    color: 0xdeddd7,
    roughness: 0.91,
    transparent: true,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vStudioFloor;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStudioFloor = position.xy;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vStudioFloor;
        float studioGrid(vec2 point, float spacing) {
          vec2 cell = abs(fract(point / spacing + 0.5) - 0.5);
          vec2 pixel = max(fwidth(point) / spacing, vec2(0.0001));
          vec2 line = 1.0 - smoothstep(pixel * 0.18, pixel * 1.08, cell);
          return max(line.x, line.y);
        }
      `,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 p = vStudioFloor;
        float radius = length(p);
        float distanceFade = 1.0 - smoothstep(1.25, 5.6, radius);
        float minor = studioGrid(p, 0.18) * distanceFade;
        float major = studioGrid(p, 0.72) * distanceFade;
        vec2 axis = 1.0 - smoothstep(fwidth(p) * 0.4, fwidth(p) * 1.5, abs(p));
        float reference = max(axis.x, axis.y) * (1.0 - smoothstep(0.8, 3.5, radius));
        float circleDistance = abs(radius - 0.615);
        float circle = 1.0 - smoothstep(fwidth(radius) * 0.4, fwidth(radius) * 1.45, circleDistance);
        float dash = fract(atan(p.y, p.x) * 5.092958);
        circle *= smoothstep(0.06, 0.16, dash) * (1.0 - smoothstep(0.57, 0.71, dash));
        float marks = minor * 0.055 + major * 0.084 + reference * 0.15 + circle * 0.28;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.265, 0.283, 0.294), marks);
        diffuseColor.a *= 1.0 - smoothstep(2.8, 13.0, radius);
      `,
      );
  };

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(38, 38), material);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.009;
  floor.receiveShadow = true;
  return floor;
}

function radialTexture(stops: [number, string][]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D is unavailable');
  const gradient = context.createRadialGradient(48, 48, 0, 48, 48, 48);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  context.fillStyle = gradient;
  context.fillRect(0, 0, 96, 96);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function buildContactShadow(): THREE.Mesh {
  const texture = radialTexture([
    [0, 'rgba(51, 55, 58, 0.42)'],
    [0.42, 'rgba(51, 55, 58, 0.25)'],
    [0.75, 'rgba(51, 55, 58, 0.08)'],
    [1, 'rgba(51, 55, 58, 0)'],
  ]);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.92, 0.71),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      opacity: 0.66,
      toneMapped: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, -0.006, 0.035);
  shadow.renderOrder = 1;
  return shadow;
}

function bone(parent: THREE.Object3D, name: string, position: XYZ): THREE.Bone {
  const joint = new THREE.Bone();
  joint.name = name;
  joint.position.set(...position);
  parent.add(joint);
  return joint;
}

function buildRobot(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'MotionMirror studio robot';
  const shell = new THREE.MeshPhysicalMaterial({
    color: 0xbcc4c8,
    roughness: 0.39,
    metalness: 0.17,
    clearcoat: 0.24,
    clearcoatRoughness: 0.33,
  });
  const pale = new THREE.MeshPhysicalMaterial({
    color: 0xe1e4df,
    roughness: 0.37,
    metalness: 0.1,
    clearcoat: 0.28,
    clearcoatRoughness: 0.3,
  });
  const metal = new THREE.MeshStandardMaterial({ color: 0x748187, roughness: 0.4, metalness: 0.37 });
  const graphite = new THREE.MeshStandardMaterial({ color: 0x303a41, roughness: 0.59, metalness: 0.16 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x1c252d, roughness: 0.84 });
  const orange = new THREE.MeshStandardMaterial({
    color: 0xc55535,
    roughness: 0.43,
    metalness: 0.22,
    emissive: 0x48190a,
    emissiveIntensity: 0.07,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x162a35,
    roughness: 0.25,
    metalness: 0.15,
    clearcoat: 0.9,
    clearcoatRoughness: 0.2,
  });
  const marking = new THREE.MeshStandardMaterial({
    color: 0x8ea0a6,
    roughness: 0.56,
    emissive: 0x8ea0a6,
    emissiveIntensity: 0.11,
  });
  const unitSphere = new THREE.SphereGeometry(1, 20, 12);
  const unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 24);
  const boxes = new Map<string, RoundedBoxGeometry>();
  type Profile = [height: number, radius: number][];

  function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, xyz: XYZ) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(...xyz);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  }

  function sphere(parent: THREE.Object3D, mat: THREE.Material, xyz: XYZ, size: XYZ) {
    const mesh = add(parent, unitSphere, mat, xyz);
    mesh.scale.set(...size);
    return mesh;
  }

  function box(parent: THREE.Object3D, mat: THREE.Material, xyz: XYZ, size: XYZ, radius: number) {
    const key = [...size, radius].join('/');
    let geometry = boxes.get(key);
    if (!geometry) {
      geometry = new RoundedBoxGeometry(...size, 3, radius);
      boxes.set(key, geometry);
    }
    return add(parent, geometry, mat, xyz);
  }

  function cylinder(
    parent: THREE.Object3D,
    mat: THREE.Material,
    xyz: XYZ,
    radius: number,
    depth: number,
    axis: 'x' | 'y' | 'z',
  ) {
    const mesh = add(parent, unitCylinder, mat, xyz);
    mesh.scale.set(radius, depth, radius);
    if (axis === 'x') mesh.rotation.z = Math.PI / 2;
    if (axis === 'z') mesh.rotation.x = Math.PI / 2;
    return mesh;
  }

  function lathe(
    parent: THREE.Object3D,
    mat: THREE.Material,
    xyz: XYZ,
    x: number,
    z: number,
    profile: Profile,
  ) {
    const geometry = new THREE.LatheGeometry(
      profile.map(([height, radius]) => new THREE.Vector2(radius, height)),
      28,
    );
    const mesh = add(parent, geometry, mat, xyz);
    mesh.scale.set(x, 1, z);
    return mesh;
  }

  function armor(
    parent: THREE.Object3D,
    end: THREE.Bone,
    mat: THREE.Material,
    width: number,
    depth: number,
    profile: Profile,
    center = 0.47,
  ) {
    const axis = end.position.clone();
    const length = axis.length();
    const mesh = lathe(
      parent,
      mat,
      [axis.x * center, axis.y * center, axis.z * center],
      width,
      depth,
      profile.map(([height, radius]) => [height * length, radius]),
    );
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize().negate());
    return mesh;
  }

  const pelvis = bone(root, 'pelvis', [0, 0.966, 0]);
  const spine01 = bone(pelvis, 'spine_01', [0, 0.09, 0]);
  const spine02 = bone(spine01, 'spine_02', [0, 0.102, 0]);
  const spine03 = bone(spine02, 'spine_03', [0, 0.129, 0]);
  const neck = bone(spine03, 'neck_01', [0, 0.143, 0]);
  const head = bone(neck, 'head', [0, 0.083, 0.007]);

  lathe(pelvis, graphite, [0, 0.019, 0], 0.159, 0.096, [
    [-0.065, 0],
    [-0.053, 0.74],
    [-0.03, 0.98],
    [0.029, 1],
    [0.059, 0.78],
    [0.061, 0],
  ]);
  lathe(pelvis, shell, [0, 0.026, 0.012], 0.153, 0.104, [
    [-0.049, 0],
    [-0.044, 0.67],
    [-0.026, 0.98],
    [0.019, 1],
    [0.046, 0.82],
    [0.053, 0.41],
    [0.054, 0],
  ]);
  box(pelvis, graphite, [0, 0.027, 0.111], [0.075, 0.037, 0.012], 0.007);
  box(pelvis, orange, [0, 0.027, 0.118], [0.036, 0.009, 0.008], 0.004);

  lathe(spine01, graphite, [0, 0.012, 0], 0.108, 0.082, [
    [-0.064, 0],
    [-0.059, 0.84],
    [-0.01, 0.92],
    [0.04, 1],
    [0.057, 0.89],
    [0.06, 0],
  ]);
  for (const y of [-0.038, -0.015, 0.009, 0.034]) {
    lathe(spine01, rubber, [0, y, 0], 0.11 + y * 0.11, 0.085, [
      [-0.005, 0.78],
      [-0.003, 1],
      [0.003, 1],
      [0.005, 0.78],
    ]);
  }
  lathe(spine02, metal, [0, -0.023, 0], 0.141, 0.096, [
    [-0.067, 0],
    [-0.056, 0.68],
    [-0.028, 0.93],
    [0.022, 1],
    [0.045, 0.8],
    [0.053, 0],
  ]);
  lathe(spine03, shell, [0, -0.022, 0], 0.224, 0.123, [
    [-0.138, 0],
    [-0.13, 0.54],
    [-0.105, 0.66],
    [-0.058, 0.82],
    [0.005, 0.96],
    [0.047, 1],
    [0.076, 0.93],
    [0.1, 0.72],
    [0.111, 0.37],
    [0.112, 0],
  ]);
  lathe(spine03, pale, [0, -0.019, 0.038], 0.187, 0.111, [
    [-0.119, 0],
    [-0.109, 0.43],
    [-0.084, 0.67],
    [-0.033, 0.88],
    [0.011, 1],
    [0.046, 0.97],
    [0.069, 0.8],
    [0.086, 0.56],
    [0.092, 0],
  ]);
  const chestBadge = cylinder(spine03, graphite, [0, 0.013, 0.145], 0.032, 0.008, 'z');
  chestBadge.scale.x *= 0.94;
  cylinder(spine03, metal, [0, 0.013, 0.15], 0.024, 0.008, 'z');
  cylinder(spine03, graphite, [0, 0.013, 0.155], 0.018, 0.006, 'z');
  box(spine03, orange, [0, 0.013, 0.16], [0.021, 0.006, 0.004], 0.002);
  box(spine03, graphite, [0, 0.004, -0.107], [0.146, 0.169, 0.047], 0.023);
  box(spine03, metal, [0, 0.008, -0.132], [0.105, 0.122, 0.013], 0.01);
  for (const y of [-0.02, 0.001, 0.022, 0.043]) {
    box(spine03, rubber, [0, y, -0.14], [0.063, 0.006, 0.005], 0.002);
  }

  cylinder(neck, graphite, [0, -0.012, 0], 0.069, 0.042, 'y');
  cylinder(neck, metal, [0, 0.013, 0], 0.057, 0.012, 'y');
  cylinder(neck, rubber, [0, 0.044, 0], 0.048, 0.062, 'y');
  lathe(head, shell, [0, 0.107, 0], 0.166, 0.151, [
    [-0.115, 0],
    [-0.112, 0.42],
    [-0.096, 0.64],
    [-0.068, 0.84],
    [-0.037, 0.978],
    [0.004, 1],
    [0.043, 0.99],
    [0.079, 0.9],
    [0.11, 0.72],
    [0.133, 0.46],
    [0.142, 0],
  ]);
  lathe(head, pale, [0, 0.124, -0.004], 0.162, 0.149, [
    [0.023, 0.91],
    [0.047, 0.959],
    [0.071, 0.85],
    [0.097, 0.74],
    [0.118, 0.58],
    [0.128, 0.37],
    [0.133, 0],
  ]);

  function visorPanel(width: number, height: number, depth: number, mat: THREE.Material) {
    const geometry = new THREE.PlaneGeometry(2, 2, 32, 12);
    const points = geometry.getAttribute('position');
    for (let i = 0; i < points.count; i += 1) {
      const u = points.getX(i);
      const v = points.getY(i);
      const x = u * width * Math.sqrt(1 - 0.24 * v ** 12);
      const y = v * height * Math.sqrt(1 - 0.29 * u ** 12);
      const z = depth * Math.sqrt(1 - (x / 0.173) ** 2 - (y / 0.177) ** 2);
      points.setXYZ(i, x, y, z);
    }
    geometry.computeVertexNormals();
    const panel = add(head, geometry, mat, [0, 0.117, 0.006]);
    panel.castShadow = false;
  }

  visorPanel(0.147, 0.05, 0.158, rubber);
  visorPanel(0.136, 0.039, 0.161, glass);
  for (const side of [1, -1]) {
    sphere(head, graphite, [side * 0.152, 0.106, 0.002], [0.034, 0.074, 0.059]);
    cylinder(head, metal, [side * 0.181, 0.107, 0.005], 0.043, 0.018, 'x');
    cylinder(head, rubber, [side * 0.192, 0.107, 0.005], 0.034, 0.008, 'x');
    cylinder(head, orange, [side * 0.197, 0.107, 0.005], 0.024, 0.004, 'x');
    cylinder(head, graphite, [side * 0.2, 0.107, 0.005], 0.014, 0.004, 'x');
    const eye = box(head, marking, [side * 0.054, 0.12, 0.16], [0.045, 0.007, 0.004], 0.002);
    eye.rotation.y = side * 0.28;
  }
  box(head, orange, [0, 0.057, 0.137], [0.036, 0.005, 0.004], 0.002);

  for (const side of [1, -1]) {
    const suffix = side === 1 ? 'l' : 'r';
    const clavicle = bone(spine03, `clavicle_${suffix}`, [side * 0.087, 0.066, 0]);
    const shoulder = bone(clavicle, `upperarm_${suffix}`, [side * 0.142, -0.006, 0]);
    const elbow = bone(shoulder, `lowerarm_${suffix}`, [side * 0.099, -0.269, 0.008]);
    const hand = bone(elbow, `hand_${suffix}`, [side * 0.036, -0.231, 0.025]);
    const thigh = bone(pelvis, `thigh_${suffix}`, [side * 0.104, -0.022, 0]);
    const knee = bone(thigh, `calf_${suffix}`, [side * 0.018, -0.423, 0.025]);
    const foot = bone(knee, `foot_${suffix}`, [side * 0.014, -0.419, -0.04]);
    const toe = bone(foot, `ball_${suffix}`, [side * 0.012, -0.065, 0.114]);

    sphere(shoulder, graphite, [0, 0, 0], [0.103, 0.095, 0.088]);
    sphere(shoulder, pale, [side * 0.028, 0.025, 0.005], [0.095, 0.083, 0.085]);
    cylinder(shoulder, metal, [side * 0.116, 0.006, 0.006], 0.039, 0.012, 'x');
    cylinder(shoulder, orange, [side * 0.123, 0.006, 0.006], 0.026, 0.004, 'x');
    armor(shoulder, elbow, graphite, 0.058, 0.054, [
      [-0.51, 0.42],
      [-0.46, 0.82],
      [-0.17, 0.85],
      [0.23, 1],
      [0.53, 0.64],
      [0.55, 0],
    ]);
    armor(shoulder, elbow, shell, 0.077, 0.067, [
      [-0.4, 0],
      [-0.38, 0.54],
      [-0.31, 0.74],
      [-0.1, 0.86],
      [0.19, 1],
      [0.31, 0.87],
      [0.37, 0.57],
      [0.38, 0],
    ]);
    sphere(elbow, graphite, [0, 0, 0], [0.058, 0.061, 0.055]);
    cylinder(elbow, metal, [side * 0.049, 0, 0], 0.04, 0.018, 'x');
    cylinder(elbow, rubber, [side * 0.061, 0, 0], 0.023, 0.008, 'x');
    armor(elbow, hand, graphite, 0.049, 0.05, [
      [-0.54, 0.5],
      [-0.5, 0.86],
      [0.3, 1],
      [0.5, 0.83],
      [0.54, 0],
    ]);
    const forearm = armor(elbow, hand, pale, 0.063, 0.064, [
      [-0.45, 0],
      [-0.41, 0.66],
      [-0.27, 0.79],
      [0.06, 0.96],
      [0.22, 1],
      [0.35, 0.83],
      [0.43, 0.48],
      [0.44, 0],
    ]);
    box(forearm, orange, [0, -0.061, 1], [0.29, 0.028, 0.07], 0.012);

    sphere(hand, metal, [0, 0, 0], [0.04, 0.04, 0.042]);
    box(hand, graphite, [side * 0.007, -0.051, 0.001], [0.082, 0.098, 0.054], 0.021).rotation.z =
      side * 0.11;
    box(hand, shell, [side * 0.012, -0.044, 0.026], [0.07, 0.077, 0.018], 0.012).rotation.z =
      side * 0.11;
    for (let digit = 0; digit < 4; digit += 1) {
      const x = side * (-0.022 + 0.021 * digit);
      const length = [0.044, 0.049, 0.045, 0.037][digit];
      box(hand, graphite, [x, -0.092 - length * 0.28, 0.002], [0.017, length, 0.024], 0.007).rotation.z =
        side * 0.1;
      box(hand, metal, [x, -0.096, 0.013], [0.013, 0.019, 0.011], 0.005);
    }
    box(hand, graphite, [-side * 0.04, -0.062, 0.017], [0.024, 0.057, 0.031], 0.011).rotation.z =
      -side * 0.35;

    sphere(thigh, graphite, [0, 0, 0], [0.09, 0.075, 0.078]);
    const leg = armor(
      thigh,
      knee,
      shell,
      0.102,
      0.094,
      [
        [-0.46, 0],
        [-0.42, 0.53],
        [-0.31, 0.67],
        [-0.1, 0.85],
        [0.16, 1],
        [0.32, 0.94],
        [0.42, 0.66],
        [0.45, 0],
      ],
      0.49,
    );
    box(leg, pale, [0, 0.024, 0.84], [1.19, 0.185, 0.28], 0.06);
    sphere(knee, graphite, [0, 0, 0], [0.073, 0.076, 0.07]);
    cylinder(knee, metal, [side * 0.071, 0, 0], 0.043, 0.016, 'x');
    cylinder(knee, rubber, [side * 0.082, 0, 0], 0.024, 0.009, 'x');
    box(knee, pale, [0, 0.004, 0.054], [0.107, 0.103, 0.054], 0.022);
    box(knee, orange, [0, 0.005, 0.081], [0.035, 0.009, 0.005], 0.003);
    armor(knee, foot, graphite, 0.049, 0.048, [
      [-0.54, 0.35],
      [-0.44, 0.73],
      [0.37, 1],
      [0.51, 0.63],
      [0.53, 0],
    ]);
    const shin = armor(knee, foot, pale, 0.084, 0.083, [
      [-0.45, 0],
      [-0.42, 0.51],
      [-0.3, 0.61],
      [-0.08, 0.91],
      [0.15, 1],
      [0.34, 0.88],
      [0.4, 0.6],
      [0.42, 0],
    ]);
    box(shin, shell, [0, -0.023, 0.79], [0.78, 0.239, 0.38], 0.039);
    box(shin, graphite, [0, -0.017, 1.002], [0.17, 0.11, 0.024], 0.009);
    for (const y of [-0.047, -0.019, 0.009]) {
      box(shin, metal, [0, y, 1.018], [0.12, 0.005, 0.009], 0.002);
    }

    sphere(foot, graphite, [0, 0.005, 0], [0.052, 0.056, 0.05]);
    box(foot, rubber, [0, -0.091, 0.018], [0.151, 0.037, 0.2], 0.014);
    box(foot, shell, [0, -0.063, 0.041], [0.143, 0.072, 0.214], 0.026);
    box(foot, graphite, [0, -0.049, -0.06], [0.116, 0.043, 0.037], 0.012);
    box(foot, orange, [0, -0.047, -0.078], [0.056, 0.007, 0.006], 0.002);
    box(toe, rubber, [0, -0.024, 0.031], [0.155, 0.037, 0.12], 0.013);
    box(toe, pale, [0, -0.004, 0.032], [0.147, 0.059, 0.121], 0.021);
    box(toe, graphite, [0, 0.017, 0.068], [0.08, 0.004, 0.017], 0.002);
  }
  return root;
}

function disposeRenderables(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points))
      return;
    geometries.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material])
      materials.add(material);
    if (node instanceof THREE.SkinnedMesh) skeletons.add(node.skeleton);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
}

function prepareAvatar(content: THREE.Object3D): THREE.Group {
  const bounds = new THREE.Box3().setFromObject(content, true);
  const height = bounds.max.y - bounds.min.y;
  if (!Number.isFinite(height) || height < 0.0001) throw new Error('模型没有可显示的几何体');
  const center = bounds.getCenter(new THREE.Vector3());
  const pivot = new THREE.Group();
  pivot.position.set(-center.x, -bounds.min.y, -center.z * 0.52);
  pivot.add(content);
  const avatar = new THREE.Group();
  avatar.scale.setScalar(AVATAR_HEIGHT / height);
  avatar.add(pivot);
  return avatar;
}

function prepareImportedMaterials(model: THREE.Object3D): void {
  const changed = new Set<THREE.Material>();
  model.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.castShadow = true;
    if (node instanceof THREE.SkinnedMesh) node.frustumCulled = false;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (!(material instanceof THREE.MeshStandardMaterial) || changed.has(material)) continue;
      changed.add(material);
      const template = /^MI_(Manny|Quinn)_0([12])(?:_|$)/i.exec(material.name);
      const textured = Object.values(material).some((value) => value instanceof THREE.Texture);
      if (!template || textured) continue;
      const painted = template[2] === '1';
      material.color.setHex(painted ? 0xbcc5ca : 0x354653);
      material.metalness = painted ? 0.31 : 0.27;
      material.roughness = painted ? 0.43 : 0.51;
      material.alphaTest = 0;
      material.needsUpdate = true;
    }
  });
}

class WristTrail {
  readonly line: Line2;
  private readonly history: { point: THREE.Vector3; time: number }[] = [];
  private time = 0;
  private readonly start: THREE.InterleavedBufferAttribute;
  private readonly end: THREE.InterleavedBufferAttribute;

  constructor(color: number) {
    const geometry = new LineGeometry().setPositions(new Float32Array(TRAIL_LENGTH * 3));
    this.start = geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute;
    this.end = geometry.getAttribute('instanceEnd') as THREE.InterleavedBufferAttribute;
    this.start.data.setUsage(THREE.DynamicDrawUsage);
    const material = new LineMaterial({
      color,
      linewidth: 1.9,
      transparent: true,
      opacity: 0.66,
      depthTest: false,
      depthWrite: false,
    });
    this.line = new Line2(geometry, material);
    this.line.visible = false;
    this.line.frustumCulled = false;
    this.line.renderOrder = 7;
  }

  push(point: THREE.Vector3 | undefined, dt: number): void {
    this.time += dt;
    const previous = this.history.at(-1);
    if (point && previous && point.distanceToSquared(previous.point) > 0.65 ** 2)
      this.history.length = 0;
    if (
      point &&
      (!this.history.length ||
        (previous &&
          this.time - previous.time >= 0.024 &&
          point.distanceToSquared(previous.point) >= 0.005 ** 2))
    )
      this.history.push({ point, time: this.time });
    while (
      this.history.length > TRAIL_LENGTH ||
      (this.history[0] && this.time - this.history[0].time > 0.92)
    ) {
      this.history.shift();
    }

    for (let i = 1; i < this.history.length; i += 1) {
      const a = this.history[i - 1].point;
      const b = this.history[i].point;
      this.start.setXYZ(i - 1, a.x, a.y, a.z);
      this.end.setXYZ(i - 1, b.x, b.y, b.z);
    }
    this.start.needsUpdate = true;
    this.line.geometry.instanceCount = Math.max(0, this.history.length - 1);
    this.line.visible = this.history.length > 1;
  }

  clear(): void {
    this.history.length = 0;
    this.line.visible = false;
    this.time = 0;
  }
}

export class Stage {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(34, 1, 0.05, 55);
  private readonly controls: OrbitControls;
  private readonly loader = new GLTFLoader();
  private readonly leftTrail = new WristTrail(0xc65334);
  private readonly rightTrail = new WristTrail(0x4b788c);
  private readonly bones: THREE.LineSegments;
  private readonly joints: THREE.Points;
  private readonly edgePositions = new THREE.BufferAttribute(new Float32Array(POSE_EDGES.length * 6), 3);
  private readonly jointPositions = new THREE.BufferAttribute(
    new Float32Array(POSE_JOINTS.length * 3),
    3,
  );
  private readonly resizeObserver: ResizeObserver;
  private avatar: THREE.Group;
  private rig: MotionRig;
  private requestId = 0;
  private bonesOn = false;
  private trailOn = false;
  private previousMirror?: boolean;
  private lastPose?: PoseFrame;
  private dirty = true;
  private renderId = 0;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.85));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.91;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const canvas = this.renderer.domElement;
    canvas.className = 'stage-canvas';
    canvas.setAttribute('aria-label', '可拖动旋转的三维人物舞台');
    Object.assign(canvas.style, {
      display: 'block',
      width: '100%',
      height: '100%',
      touchAction: 'none',
      background: 'radial-gradient(ellipse at 49% 35%, #eff1f0 0%, #e7ebed 58%, #dce3e8 100%)',
    });
    container.append(canvas);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.105;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.64;
    this.controls.zoomSpeed = 0.8;
    this.controls.minDistance = 1.65;
    this.controls.maxDistance = 7.2;
    this.controls.minPolarAngle = 0.29;
    this.controls.maxPolarAngle = Math.PI / 2 + 0.12;
    this.controls.target.copy(CENTER);
    this.view('front');

    this.scene.add(new THREE.HemisphereLight(0xf0f6fb, 0xb1a29a, 1.72));
    const key = new THREE.DirectionalLight(0xfff1df, 2.06);
    key.position.set(-3.6, 6.2, 4.3);
    key.target.position.set(0, 0.63, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -2;
    key.shadow.camera.right = 2;
    key.shadow.camera.top = 2.7;
    key.shadow.camera.bottom = -1.8;
    key.shadow.camera.near = 0.6;
    key.shadow.camera.far = 12;
    key.shadow.bias = -0.00026;
    key.shadow.normalBias = 0.015;
    key.shadow.intensity = 0.39;
    this.scene.add(key, key.target);

    const fill = new THREE.DirectionalLight(0xd9e9fa, 0.76);
    fill.position.set(2.9, 2.2, 3.2);
    const rim = new THREE.DirectionalLight(0xe4eefb, 1.24);
    rim.position.set(1.3, 3.1, -3.5);
    this.scene.add(fill, rim, buildFloor(), buildContactShadow());

    this.edgePositions.setUsage(THREE.DynamicDrawUsage);
    this.jointPositions.setUsage(THREE.DynamicDrawUsage);
    this.bones = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', this.edgePositions),
      new THREE.LineBasicMaterial({
        color: 0x4a7d8e,
        opacity: 0.8,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.joints = new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', this.jointPositions),
      new THREE.PointsMaterial({
        map: radialTexture([
          [0, '#fbfcf9'],
          [0.38, '#fbfcf9'],
          [0.54, '#528196'],
          [0.69, '#528196'],
          [0.77, 'transparent'],
          [1, 'transparent'],
        ]),
        size: 0.032,
        color: 0xffffff,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.bones.renderOrder = 8;
    this.joints.renderOrder = 9;
    this.bones.visible = this.joints.visible = false;
    this.bones.frustumCulled = this.joints.frustumCulled = false;
    this.scene.add(this.bones, this.joints, this.leftTrail.line, this.rightTrail.line);

    this.avatar = prepareAvatar(buildRobot());
    this.scene.add(this.avatar);
    this.rig = new MotionRig(this.avatar);
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(container);
    this.resize();
    this.draw();
  }

  async load(url: string | null): Promise<void> {
    const id = ++this.requestId;
    const content = url === null ? buildRobot() : (await this.loader.loadAsync(url)).scene;
    if (id !== this.requestId) {
      disposeRenderables(content);
      return;
    }

    let avatar: THREE.Group | undefined;
    let rig: MotionRig;
    try {
      if (url !== null) prepareImportedMaterials(content);
      avatar = prepareAvatar(content);
      this.scene.add(avatar);
      rig = new MotionRig(avatar);
    } catch (error) {
      avatar?.removeFromParent();
      disposeRenderables(content);
      throw error;
    }

    this.avatar.removeFromParent();
    disposeRenderables(this.avatar);
    this.avatar = avatar;
    this.rig = rig;
    this.resetMotion();
  }

  show(frame: PoseFrame, dt: number, smoothing: number, mirror: boolean): void {
    const seconds = Math.min(0.1, Math.max(0, Number.isFinite(dt) ? dt : 1 / 60));
    if (this.previousMirror !== mirror) {
      this.leftTrail.clear();
      this.rightTrail.clear();
      this.previousMirror = mirror;
    }
    if (!this.lastPose && frame.world.length) this.rig.update(frame, 0.1, 0, mirror);
    this.rig.update(frame, seconds, smoothing, mirror);
    if (frame.world.length || this.lastPose) this.lastPose = frame;
    if (!frame.world.length) {
      this.bones.visible = this.joints.visible = false;
      this.leftTrail.clear();
      this.rightTrail.clear();
      this.dirty = true;
      return;
    }
    const skeleton = this.bonesOn ? posePoints(frame, mirror) : undefined;
    if (skeleton) this.updateSkeleton(skeleton);
    if (this.trailOn) {
      const wrists = this.rig.wristPositions();
      const visibilityLeft = frame.image[mirror ? 16 : 15]?.[3] ?? 1;
      const visibilityRight = frame.image[mirror ? 15 : 16]?.[3] ?? 1;
      const points = wrists.left && wrists.right ? undefined : (skeleton ?? posePoints(frame, mirror));
      this.leftTrail.push(visibilityLeft >= 0.45 ? (wrists.left ?? points?.[15]) : undefined, seconds);
      this.rightTrail.push(
        visibilityRight >= 0.45 ? (wrists.right ?? points?.[16]) : undefined,
        seconds,
      );
    }
    this.dirty = true;
  }

  setBones(on: boolean): void {
    this.bonesOn = on;
    if (on && this.lastPose?.world.length)
      this.updateSkeleton(posePoints(this.lastPose, this.previousMirror ?? false));
    else this.bones.visible = this.joints.visible = false;
    this.dirty = true;
  }

  setTrail(on: boolean): void {
    this.trailOn = on;
    if (!on) {
      this.leftTrail.clear();
      this.rightTrail.clear();
    }
    this.dirty = true;
  }

  view(mode: ViewMode): void {
    const wasDamping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    const [x, y, z] = VIEWS[mode];
    this.controls.target.copy(CENTER);
    this.camera.position.set(x, y, z);
    this.controls.update();
    this.controls.enableDamping = wasDamping;
    this.dirty = true;
  }

  resetMotion(): void {
    this.rig.reset();
    this.leftTrail.clear();
    this.rightTrail.clear();
    this.lastPose = undefined;
    this.bones.visible = this.joints.visible = false;
    this.previousMirror = undefined;
    this.dirty = true;
  }

  dispose(): void {
    ++this.requestId;
    cancelAnimationFrame(this.renderId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    disposeRenderables(this.scene);
    this.scene.traverse((node) => {
      if (node instanceof THREE.DirectionalLight) node.shadow.dispose();
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private updateSkeleton(points: THREE.Vector3[]): void {
    const finite = (index: number) => {
      const source = this.previousMirror ? OPPOSITE[index] : index;
      return (
        points[index] &&
        Number.isFinite(points[index].lengthSq()) &&
        (this.lastPose?.world[source]?.[3] ?? 0) >= 0.35
      );
    };
    POSE_EDGES.forEach(([from, to], index) => {
      const a = points[from];
      const b = points[to];
      if (!finite(from) || !finite(to)) {
        this.edgePositions.setXYZ(index * 2, 0, -20, 0);
        this.edgePositions.setXYZ(index * 2 + 1, 0, -20, 0);
        return;
      }
      this.edgePositions.setXYZ(index * 2, a.x, a.y, a.z);
      this.edgePositions.setXYZ(index * 2 + 1, b.x, b.y, b.z);
    });
    POSE_JOINTS.forEach((pointIndex, bufferIndex) => {
      const point = points[pointIndex];
      if (finite(pointIndex)) this.jointPositions.setXYZ(bufferIndex, point.x, point.y, point.z);
      else this.jointPositions.setXYZ(bufferIndex, 0, -20, 0);
    });
    this.edgePositions.needsUpdate = this.jointPositions.needsUpdate = true;
    this.bones.visible = this.joints.visible = this.bonesOn;
  }

  private readonly resize = () => {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.zoom = Math.min(0.95, this.camera.aspect / 0.78);
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  };

  private readonly draw = () => {
    this.renderId = requestAnimationFrame(this.draw);
    const cameraMoved = this.controls.update();
    if (this.dirty || cameraMoved) {
      this.renderer.render(this.scene, this.camera);
      this.dirty = false;
    }
  };
}
