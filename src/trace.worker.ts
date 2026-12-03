type TraceRequest = { key: string; width: number; height: number; frames: number; rois: number[][]; chunkFrames: number; };
const origin = 'https://aind-open-data.s3.us-west-2.amazonaws.com/';
self.onmessage = async (event: MessageEvent<TraceRequest>) => {
  const { key, width, height, frames, rois, chunkFrames } = event.data;
  const url = origin + key.split('/').map(encodeURIComponent).join('/');
  const frameBytes = width * height * 2;
  const values = rois.map(() => new Float32Array(frames));
  try {
    let next = 0, done = 0;
    const run = async () => {
      while (next < frames) {
        const first = next;
        const count = Math.min(chunkFrames, frames - first);
        next += count;
        const response = await fetch(url, { headers: { Range: `bytes=${first * frameBytes}-${(first + count) * frameBytes - 1}` } });
        if (response.status !== 206) throw new Error(`HTTP ${response.status} reading binary range`);
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength !== count * frameBytes) throw new Error('Incomplete binary range');
        const data = new DataView(bytes);
        for (let f = 0; f < count; f++) {
          const offset = f * frameBytes;
          for (let r = 0; r < rois.length; r++) {
            let sum = 0;
            for (const pixel of rois[r]) sum += data.getUint16(offset + pixel * 2, true);
            values[r][first + f] = sum / rois[r].length;
          }
        }
        done += count;
        self.postMessage({ kind: 'progress', done, total: frames });
      }
    };
    await Promise.all(Array.from({ length: 4 }, run));
    self.postMessage({ kind: 'done', values }, values.map(v => v.buffer));
  } catch (error) { self.postMessage({ kind: 'error', message: String(error) }); }
};
export {};
