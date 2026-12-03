// FIP raw-asset discovery and readers (spec: aind-file-standards, modalities/fip).
import { fetchJson, httpsUrl, listPrefix, s3Location, type Fetch } from "./s3";
import type { Circle } from "./roi";

export const CHANNELS = ["green", "iso", "red"] as const;
export type Channel = (typeof CHANNELS)[number];
/** green and iso share one camera (temporal multiplexing); red has its own. ROIs live per camera. */
export type Camera = "green_iso" | "red";
export const cameraOf = (c: Channel): Camera => (c === "red" ? "red" : "green_iso");

export interface ChannelInfo {
  channel: Channel;
  binUrl: string;
  csvUrl: string;
  W: number;
  H: number;
  nFrames: number;
  /** Pre-standard layout: headerless <ts>.csv with time in ms in column 0. */
  legacy?: boolean;
}

export interface Acquisition {
  name: string; // fip_YYYY-MM-DDTHHMMSS
  baseUrl: string; // https://…/fip_…/
  channels: ChannelInfo[]; // those with a .bin present
  regions: Record<Camera, Circle[]>;
}

/** Acquisition folders under `<asset>/fib/` that hold at least one <channel>.bin. */
export async function discoverAcquisitions(location: string, f: Fetch = fetch): Promise<Acquisition[]> {
  const loc = s3Location(httpsUrl(location.replace(/\/?$/, "/")));
  if (!loc) return [];
  const top = await listPrefix(loc.bucket, `${loc.prefix}fib/`, { delimiter: "/" }, f);
  const dirs = top.prefixes.filter((p) => /\/fip_[^/]+\/$/.test(p));
  const found = await Promise.all(
    dirs.map(async (dir) => {
      const l = await listPrefix(loc.bucket, dir, { delimiter: "/" }, f);
      const size = new Map(l.keys.map((k) => [k.key.slice(dir.length), k.size]));
      const baseUrl = httpsUrl(`s3://${loc.bucket}/${dir}`);
      const chans = CHANNELS.filter((c) => size.has(`${c}.bin`) && size.has(`${c}_metadata.json`));
      if (!chans.length) return null;
      const infos = await Promise.all(
        chans.map(async (channel): Promise<ChannelInfo> => {
          const meta = await fetchJson<{ Width?: number; Height?: number; Depth?: string; Channels?: number; Channel?: number }>(
            `${baseUrl}${channel}_metadata.json`,
            f,
          );
          const W = meta.Width ?? 200;
          const H = meta.Height ?? 200;
          const depth = meta.Depth ?? "U16";
          if (depth !== "U16") throw new Error(`Unsupported Depth ${depth} in ${channel}_metadata.json`);
          const nCh = meta.Channels ?? meta.Channel ?? 1;
          if (nCh !== 1) throw new Error(`Unsupported Channels=${nCh}`);
          const bytes = size.get(`${channel}.bin`)!;
          return {
            channel,
            binUrl: `${baseUrl}${channel}.bin`,
            csvUrl: `${baseUrl}${channel}.csv`,
            W,
            H,
            nFrames: Math.floor(bytes / (W * H * 2)),
          };
        }),
      );
      const regions = size.has("regions.json")
        ? parseRegions(await fetchJson(`${baseUrl}regions.json`, f))
        : { green_iso: [], red: [] };
      return { name: dir.slice(0, -1).split("/").pop()!, baseUrl, channels: infos, regions } satisfies Acquisition;
    }),
  );
  const all = [...found.filter((a): a is Acquisition => a !== null), ...legacyAcquisitions(loc.bucket, top.keys, loc.prefix)];
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Older assets keep files directly in fib/: FIP_Raw{G,Iso,R}_<ts>.bin (200×200 uint16) with
 * FIP_Data{G,Iso,R}_<ts>.csv (no header, column 0 = time in ms). ROI files are polygons, so none are preloaded.
 */
function legacyAcquisitions(bucket: string, keys: { key: string; size: number }[], prefix: string): Acquisition[] {
  const names: Record<string, Channel> = { RawG: "green", RawIso: "iso", RawR: "red" };
  const dataName: Record<Channel, string> = { green: "DataG", iso: "DataIso", red: "DataR" };
  const byTs = new Map<string, ChannelInfo[]>();
  for (const { key, size } of keys) {
    const m = /\/FIP_(RawG|RawIso|RawR)_([^/]+)\.bin$/.exec(key);
    if (!m) continue;
    const channel = names[m[1]];
    const base = httpsUrl(`s3://${bucket}/${prefix}fib/`);
    const info: ChannelInfo = {
      channel,
      binUrl: `${base}FIP_${m[1]}_${m[2]}.bin`,
      csvUrl: `${base}FIP_${dataName[channel]}_${m[2]}.csv`,
      W: 200,
      H: 200,
      nFrames: Math.floor(size / 80000),
      legacy: true,
    };
    byTs.set(m[2], [...(byTs.get(m[2]) ?? []), info]);
  }
  return [...byTs].map(([ts, channels]) => ({
    name: `FIP_${ts}`,
    baseUrl: httpsUrl(`s3://${bucket}/${prefix}fib/`),
    channels: channels.sort((a, b) => CHANNELS.indexOf(a.channel) - CHANNELS.indexOf(b.channel)),
    regions: { green_iso: [], red: [] },
  }));
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** regions.json → circles per camera. Accepts the flat spec form and the nested {circle, measurement} form. */
export function parseRegions(j: any): Record<Camera, Circle[]> {
  const conv = (list: any[] | undefined): Circle[] =>
    (list ?? [])
      .map((e, i) => {
        const c = e.circle ?? e;
        const m = e.measurement ?? e;
        if (m.enabled === false) return null;
        return { x: c.center.x, y: c.center.y, r: c.radius, name: m.name ?? `ROI ${m.roi_number ?? i}` } as Circle;
      })
      .filter((c): c is Circle => c !== null);
  return { green_iso: conv(j?.camera_green_iso_roi), red: conv(j?.camera_red_roi) };
}

/** Frame `i` (uint16 little-endian, W*H samples, row-major). */
export async function fetchFrame(ch: ChannelInfo, i: number, f: Fetch = fetch): Promise<Uint16Array> {
  const size = ch.W * ch.H * 2;
  const r = await f(ch.binUrl, { headers: { Range: `bytes=${i * size}-${(i + 1) * size - 1}` } });
  if (!r.ok) throw new Error(`${r.status} reading frame ${i}`);
  return new Uint16Array(await r.arrayBuffer());
}

/**
 * Frame range [start, end) covering `fromS`–`toS` seconds after the first frame. When the recording
 * is shorter than `toS`, the same-length window is slid back to end at the last frame (and clipped to 0).
 */
export function windowFrames(times: ArrayLike<number>, fromS: number, toS: number): [number, number] {
  const n = times.length;
  if (n === 0) return [0, 0];
  const t0 = times[0];
  const dur = times[n - 1] - t0;
  const len = Math.max(0, toS - fromS);
  let a = fromS;
  let b = toS;
  if (b > dur) {
    b = dur;
    a = Math.max(0, dur - len);
  }
  // first index with t - t0 >= x (times are monotonic)
  const idx = (x: number) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] - t0 < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const start = idx(a);
  const end = b >= dur ? n : idx(b);
  return [start, Math.max(start + 1, end)];
}

/** ReferenceTime column (seconds, Harp clock) of <channel>.csv; one entry per frame. */
export async function fetchTimes(ch: ChannelInfo, f: Fetch = fetch): Promise<Float64Array> {
  const r = await f(ch.csvUrl);
  if (!r.ok) throw new Error(`${r.status} reading ${ch.csvUrl}`);
  const text = await r.text();
  const nl = ch.legacy ? -1 : text.indexOf("\n");
  const scale = ch.legacy ? 1e-3 : 1; // legacy column 0 is in ms
  const col = ch.legacy ? 0 : text.slice(0, nl).trim().split(",").indexOf("ReferenceTime");
  if (col < 0) throw new Error("ReferenceTime column missing");
  const out = new Float64Array(ch.nFrames);
  let n = 0;
  let pos = nl + 1;
  while (pos < text.length && n < out.length) {
    let end = text.indexOf("\n", pos);
    if (end < 0) end = text.length;
    let p = pos;
    for (let c = 0; c < col; c++) p = text.indexOf(",", p) + 1;
    out[n++] = parseFloat(text.slice(p, text.indexOf(",", p))) * scale;
    pos = end + 1;
  }
  return n === out.length ? out : out.subarray(0, n);
}
