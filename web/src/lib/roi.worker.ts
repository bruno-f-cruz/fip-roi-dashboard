// Fetches byte ranges of a .bin and reduces each frame to ROI means. Several run per page.
import { roiMeans } from "./roi";

interface Init {
  type: "init";
  url: string;
  frameSize: number; // pixels per frame
  runs: Int32Array[];
  counts: number[];
}
interface Job {
  type: "job";
  id: number;
  startFrame: number;
  nFrames: number;
}

let cfg: Init;

async function fetchBuf(url: string, start: number, end: number): Promise<ArrayBuffer> {
  let err: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
      if (r.status !== 206 && r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const buf = await r.arrayBuffer();
      if (buf.byteLength !== end - start + 1) throw new Error("short read");
      return buf;
    } catch (e) {
      err = e;
      await new Promise((res) => setTimeout(res, 300 * 2 ** attempt));
    }
  }
  throw err;
}

self.onmessage = async (ev: MessageEvent<Init | Job>) => {
  const m = ev.data;
  if (m.type === "init") {
    cfg = m;
    return;
  }
  try {
    const bytesPerFrame = cfg.frameSize * 2;
    const start = m.startFrame * bytesPerFrame;
    const buf = await fetchBuf(cfg.url, start, start + m.nFrames * bytesPerFrame - 1);
    const out = new Float32Array(m.nFrames * cfg.runs.length);
    roiMeans(new Uint16Array(buf), cfg.frameSize, m.nFrames, cfg.runs, cfg.counts, out);
    (self as unknown as Worker).postMessage(
      { type: "done", id: m.id, startFrame: m.startFrame, nFrames: m.nFrames, out, bytes: buf.byteLength },
      [out.buffer],
    );
  } catch (e) {
    (self as unknown as Worker).postMessage({ type: "error", id: m.id, message: String(e) });
  }
};
