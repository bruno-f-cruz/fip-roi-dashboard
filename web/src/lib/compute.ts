// Orchestrates a worker pool that streams a .bin in parallel range requests and returns ROI traces.
import { circleRuns, runsPixelCount, type Circle } from "./roi";

export interface Progress {
  bytes: number;
  totalBytes: number;
  framesDone: number;
  totalFrames: number;
  elapsedMs: number;
}

export interface ComputeOpts {
  url: string;
  W: number;
  H: number;
  startFrame: number;
  endFrame: number; // exclusive
  rois: Circle[];
  framesPerChunk?: number;
  concurrency?: number; // S3 is HTTP/1.1: ~6 connections per host is the browser limit
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
}

/** traces[r][f - startFrame] = mean of ROI r over frame f. */
export async function computeTraces(o: ComputeOpts): Promise<Float32Array[]> {
  const nRois = o.rois.length;
  const total = o.endFrame - o.startFrame;
  const frameSize = o.W * o.H;
  const perChunk = o.framesPerChunk ?? 200; // 16 MB
  const nChunks = Math.ceil(total / perChunk);
  const workers = Math.min(o.concurrency ?? 6, nChunks);
  const runs = o.rois.map((c) => circleRuns(c, o.W, o.H));
  const counts = runs.map(runsPixelCount);
  const traces = Array.from({ length: nRois }, () => new Float32Array(total));
  const t0 = performance.now();
  let bytes = 0;
  let framesDone = 0;
  let next = 0;

  const pool: Worker[] = [];
  const stop = () => pool.forEach((w) => w.terminate());
  o.signal?.addEventListener("abort", stop);

  try {
    await Promise.all(
      Array.from({ length: workers }, () => {
        const w = new Worker(new URL("./roi.worker.ts", import.meta.url), { type: "module" });
        pool.push(w);
        w.postMessage({ type: "init", url: o.url, frameSize, runs, counts });
        return new Promise<void>((resolve, reject) => {
          const feed = () => {
            if (o.signal?.aborted) return reject(new DOMException("aborted", "AbortError"));
            if (next >= nChunks) return resolve();
            const id = next++;
            const startFrame = o.startFrame + id * perChunk;
            w.postMessage({ type: "job", id, startFrame, nFrames: Math.min(perChunk, o.endFrame - startFrame) });
          };
          w.onmessage = (ev) => {
            const m = ev.data;
            if (m.type === "error") return reject(new Error(m.message));
            const out = m.out as Float32Array;
            const off = m.startFrame - o.startFrame;
            for (let f = 0; f < m.nFrames; f++) for (let r = 0; r < nRois; r++) traces[r][off + f] = out[f * nRois + r];
            bytes += m.bytes;
            framesDone += m.nFrames;
            o.onProgress?.({
              bytes,
              totalBytes: total * frameSize * 2,
              framesDone,
              totalFrames: total,
              elapsedMs: performance.now() - t0,
            });
            feed();
          };
          w.onerror = (e) => reject(new Error(e.message));
          feed();
        });
      }),
    );
  } finally {
    stop();
    o.signal?.removeEventListener("abort", stop);
  }
  return traces;
}
