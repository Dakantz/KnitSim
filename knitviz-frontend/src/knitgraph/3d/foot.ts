import { Vector3 } from "three";
import type { KnitNode3D } from "./node";

// Original mannequin dimensions in cm. Distance follows the ankle axis, a
// quarter-turn around the heel, then the foot axis pointing along +Z.
const turn = 8;
const radius = 5;
const sole = turn - radius;
const bend = Math.PI * radius / 2;
const toe = bend + 12;
export const footEnd = toe + 4;
export const sockFootCourses = (rowsPer10cm: number) => Math.round(toe * rowsPer10cm / 10);

// Axis distance, half-width, dorsal and plantar radii, lateral offset.
export const sections = [
  [-23, 4.5, 4.7, 4.8, 0], [-19, 4.35, 4.5, 4.75, 0],
  [-12, 3.6, 3.9, 4.1, 0], [-6, 2.95, 3.35, 3.5, 0],
  [-2, 2.75, 3.25, 3.45, 0], [0, 3.12, 3.45, 3.8, 0],
  [bend * 0.45, 3.3, 3.95, 4.35, 0], [bend, 3.25, 3.95, 2.9, 0],
  [bend + 3, 3.45, 3.45, 2.8, -0.15], [bend + 6, 3.93, 2.55, 2.95, -0.22],
  [bend + 9, 4.42, 1.8, 3, -0.25], [toe, 4.55, 1.05, 2.96, -0.26],
  [toe + 2, 4, 0.72, 2.85, -0.65], [toe + 3.5, 2.6, 0.42, 2.6, -1.9],
  [footEnd, 1.3, 0.1, 2.3, -3],
];

function section(s: number, out: Vector3) {
  let i = 1;
  while (i < sections.length - 1 && sections[i][0] < s) i++;
  const a = sections[i - 1], b = sections[i];
  const t = Math.max(0, Math.min(1, (s - a[0]) / (b[0] - a[0])));
  out.set(a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2]), a[3] + t * (b[3] - a[3]));
  return a[4] + t * (b[4] - a[4]);
}

// A sock bridges the gaps between toes; use a rounded box instead of five
// separate contact surfaces so the yarn cannot slip between them.
function envelope(s: number, size: Vector3) {
  const forefoot = Math.max(0, Math.min(1, (s - toe + 5) / 3));
  size.x += 0.45 * Math.exp(-((s / 2) ** 2)) + 0.25 * forefoot;
  size.z += 0.1 * forefoot;
  return 2 + 2 * forefoot;
}

export function footPoint(s: number, angle: number, clearance = 0, fitted = false) {
  const size = new Vector3();
  const x = section(s, size);
  const exponent = fitted ? envelope(s, size) : 2;
  const factor = (Math.abs(Math.cos(angle)) ** exponent + Math.abs(Math.sin(angle)) ** exponent) ** (-1 / exponent);
  const theta = Math.max(0, Math.min(bend, s)) / radius;
  const depth = (size.y - size.z) / 2 + ((size.y + size.z) / 2 + clearance) * Math.sin(angle) * factor;
  return new Vector3(
    x + (size.x + clearance) * Math.cos(angle) * factor,
    turn - Math.min(s, 0) + (depth - radius) * Math.sin(theta),
    radius + Math.max(0, s - bend) + (depth - radius) * Math.cos(theta),
  );
}

export function footCollider(origin: Vector3, clearance: number, scale = 1) {
  const size = new Vector3();
  const local = new Vector3();
  return (p: Vector3) => {
    local.subVectors(p, origin).divideScalar(scale);
    const { y, z } = local;
    if (y > turn + 23 || z > radius + footEnd - bend || (y >= turn && z >= radius)) return false;
    const s = y >= turn ? turn - y : z >= radius ? bend + z - radius
      : radius * Math.atan2(turn - y, radius - z);
    const theta = Math.max(0, Math.min(bend, s)) / radius;
    const sin = Math.sin(theta), cos = Math.cos(theta);
    const x = local.x - section(s, size);
    const exponent = envelope(s, size);
    const d = radius + (y - turn) * sin + (z - radius) * cos - (size.y - size.z) / 2;
    const gap = clearance / scale;
    const r = (Math.abs(x / (size.x + gap)) ** exponent +
      Math.abs(d / ((size.y + size.z) / 2 + gap)) ** exponent) ** (1 / exponent);
    if (r >= 1) return false;
    if (!r) p.x += size.x * scale + clearance;
    else {
      const k = (1 / r - 1) * scale;
      p.x += k * x;
      p.y += k * d * sin;
      p.z += k * d * cos;
    }
    return true;
  };
}

export function fitSock(rows: KnitNode3D[][], scale: Vector3, clearance: number) {
  const last = rows.length - 1;
  let start = last;
  while (start > 0 && rows[start].length < rows[0].length) start--;
  // Keep the short demonstration sock on a proportional mannequin rather
  // than spreading a few courses across the full adult foot.
  const modelScale = Math.min(1, rows[0].length / 52, Math.max(1, start - 1) * scale.y / toe);
  const heel = Math.max(1, start - Math.round(toe * modelScale / scale.y));
  clearance /= modelScale;
  rows.forEach((row, r) => {
    const s = r <= heel ? (r - heel) * scale.y / modelScale : r <= start
      ? toe * (r - heel) / (start - heel)
      : toe + (footEnd - toe) * (r - start) / (last - start);
    row.forEach((node, j) => {
      const angle = (j + 0.5) * 2 * Math.PI / row.length;
      const point = footPoint(s, angle, clearance, true);
      if (r === last) {
        const tip = sections[sections.length - 2];
        point.x = Math.cos(angle) * (tip[1] + clearance) + tip[4];
        point.y = sole / 2 + Math.sign(Math.sin(angle)) * clearance;
        point.z += clearance;
      }
      node.position.copy(point).multiplyScalar(modelScale).divide(scale);
      node.normal.copy(footPoint(s, angle, 1)).sub(footPoint(s, angle)).normalize();
    });
  });
  return modelScale;
}
