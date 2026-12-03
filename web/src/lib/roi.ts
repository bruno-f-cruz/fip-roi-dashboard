// ROI geometry → per-row pixel runs, and the hot loop that turns a frame into ROI means.
export interface Circle {
  x: number;
  y: number;
  r: number;
  name?: string;
}

/**
 * Pixel runs of a circle on a W×H grid, flattened as [rowStartIndex, length, ...] where rowStartIndex
 * is the offset of the first covered pixel inside the frame. Pixel (i, j) is centred at (i, j).
 */
export function circleRuns(c: Circle, W: number, H: number): Int32Array {
  const out: number[] = [];
  const r2 = c.r * c.r;
  const y0 = Math.max(0, Math.ceil(c.y - c.r));
  const y1 = Math.min(H - 1, Math.floor(c.y + c.r));
  for (let y = y0; y <= y1; y++) {
    const dy = y - c.y;
    const d2 = r2 - dy * dy;
    if (d2 < 0) continue;
    const dx = Math.sqrt(d2);
    const x0 = Math.max(0, Math.ceil(c.x - dx));
    const x1 = Math.min(W - 1, Math.floor(c.x + dx));
    if (x1 >= x0) out.push(y * W + x0, x1 - x0 + 1);
  }
  return Int32Array.from(out);
}

export const runsPixelCount = (runs: Int32Array): number => {
  let n = 0;
  for (let i = 1; i < runs.length; i += 2) n += runs[i];
  return n;
};

/**
 * Mean of each ROI for `nFrames` consecutive frames in `data` (uint16, frame-major).
 * Writes out[f * nRois + r]. `counts[r]` is the pixel count of ROI r.
 */
export function roiMeans(
  data: Uint16Array,
  frameSize: number,
  nFrames: number,
  runs: Int32Array[],
  counts: number[],
  out: Float32Array,
): void {
  const nRois = runs.length;
  for (let f = 0; f < nFrames; f++) {
    const base = f * frameSize;
    for (let r = 0; r < nRois; r++) {
      const rr = runs[r];
      let sum = 0;
      for (let k = 0; k < rr.length; k += 2) {
        let i = base + rr[k];
        const end = i + rr[k + 1];
        while (i < end) sum += data[i++];
      }
      out[f * nRois + r] = counts[r] ? sum / counts[r] : NaN;
    }
  }
}

/** Percentile display window of a frame (for contrast). */
export function percentileWindow(frame: Uint16Array, lo = 0.5, hi = 99.8): [number, number] {
  const hist = new Uint32Array(65536);
  for (let i = 0; i < frame.length; i++) hist[frame[i]]++;
  const find = (p: number) => {
    const target = (p / 100) * frame.length;
    let acc = 0;
    for (let v = 0; v < 65536; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 65535;
  };
  const a = find(lo);
  const b = find(hi);
  return [a, Math.max(b, a + 1)];
}
