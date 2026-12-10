export type ImageFitMode = "cover" | "contain" | "stretch";

export type ImageRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export const computeImageRect = (
  imgW: number,
  imgH: number,
  boxW: number,
  boxH: number,
  fit: ImageFitMode,
  scale = 1,
  offsetX = 0,
  offsetY = 0,
): ImageRect => {
  if (imgW <= 0 || imgH <= 0 || boxW <= 0 || boxH <= 0) {
    return { x: 0, y: 0, width: boxW, height: boxH };
  }
  let width = boxW;
  let height = boxH;
  if (fit !== "stretch") {
    const imgAspect = imgW / imgH;
    const boxAspect = boxW / boxH;
    const useWidth = fit === "cover" ? imgAspect < boxAspect : imgAspect > boxAspect;
    if (useWidth) {
      width = boxW;
      height = boxW / imgAspect;
    } else {
      height = boxH;
      width = boxH * imgAspect;
    }
  }
  width *= scale;
  height *= scale;
  const x = (boxW - width) / 2 + offsetX * boxW;
  const y = (boxH - height) / 2 + offsetY * boxH;
  return { x, y, width, height };
};

const toHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;

const distSq = (a: [number, number, number], b: [number, number, number]) =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

export const quantizeRgb = (pixels: [number, number, number][], maxColors: number): string[] => {
  if (pixels.length === 0) return [];
  if (maxColors <= 0 || pixels.length <= maxColors) {
    return pixels.map(([r, g, b]) => toHex(r, g, b));
  }

  const centroids: [number, number, number][] = [pixels[0]];
  while (centroids.length < maxColors) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < pixels.length; i++) {
      let nearest = Infinity;
      for (const c of centroids) {
        const d = distSq(pixels[i], c);
        if (d < nearest) nearest = d;
      }
      if (nearest > bestDist) {
        bestDist = nearest;
        bestIdx = i;
      }
    }
    if (bestDist <= 0) break;
    centroids.push([...pixels[bestIdx]]);
  }

  const assignments = new Int32Array(pixels.length);
  for (let iter = 0; iter < 8; iter++) {
    let changed = false;
    for (let i = 0; i < pixels.length; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = distSq(pixels[i], centroids[c]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assignments[i] !== best) {
        assignments[i] = best;
        changed = true;
      }
    }
    const sums = centroids.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < pixels.length; i++) {
      const bucket = sums[assignments[i]];
      bucket[0] += pixels[i][0];
      bucket[1] += pixels[i][1];
      bucket[2] += pixels[i][2];
      bucket[3] += 1;
    }
    for (let c = 0; c < centroids.length; c++) {
      const count = sums[c][3];
      if (count > 0) {
        centroids[c] = [sums[c][0] / count, sums[c][1] / count, sums[c][2] / count];
      }
    }
    if (!changed) break;
  }

  const palette = centroids.map(([r, g, b]) => toHex(r, g, b));
  return Array.from(assignments, (idx) => palette[idx]);
};

export const mapRgbaToGrid = (
  rgba: Uint8ClampedArray,
  cols: number,
  rows: number,
  maxColors = 0,
): (string | null)[][] => {
  const opaqueCoords: [number, number][] = [];
  const opaqueRgb: [number, number, number][] = [];
  const grid: (string | null)[][] = Array.from({ length: rows }, () => Array<string | null>(cols).fill(null));

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const offset = (y * cols + x) * 4;
      if ((rgba[offset + 3] ?? 0) < 128) continue;
      opaqueCoords.push([y, x]);
      opaqueRgb.push([rgba[offset], rgba[offset + 1], rgba[offset + 2]]);
    }
  }

  const mapped = quantizeRgb(opaqueRgb, maxColors);
  for (let i = 0; i < opaqueCoords.length; i++) {
    const [y, x] = opaqueCoords[i];
    grid[y][x] = mapped[i];
  }
  return grid;
};
