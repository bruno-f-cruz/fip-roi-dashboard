// AIND metadata service (DocDB v2, public, CORS-open): every raw asset that has fiber photometry.
import type { Fetch } from "./s3";

export const DOCDB_URL = "https://api.allenneuraldynamics.org/v2/metadata_index/data_assets";

export const FILTER = { "data_description.modalities.abbreviation": "fib", "data_description.data_level": "raw", location: { $regex: "^s3://aind-open-data/" } };

export const PROJECTION = {
  _id: 0,
  name: 1,
  location: 1,
  "subject.subject_id": 1,
  "acquisition.subject_id": 1,
  "acquisition.instrument_id": 1,
  "acquisition.experimenters": 1,
  "acquisition.acquisition_start_time": 1,
  "acquisition.data_streams.stream_start_time": 1,
  "acquisition.data_streams.stream_end_time": 1,
  "data_description.creation_time": 1,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DocDbRecord = Record<string, any>;

export interface Session {
  name: string;
  location: string;
  subject: string;
  rig: string;
  date: string; // ISO
  experimenters: string[];
  streamStart: string;
  streamEnd: string;
}

/** All records matching `filter`, paged; halves the page on 413. `onPage` reports running count. */
export async function queryDocDb(
  filter: object,
  opts: { f?: Fetch; pageSize?: number; projection?: object; onPage?: (n: number, all: DocDbRecord[]) => void } = {},
): Promise<DocDbRecord[]> {
  const f = opts.f ?? fetch;
  const out: DocDbRecord[] = [];
  let size = opts.pageSize ?? 500;
  const WAVE = 6; // pages requested concurrently (each takes ~1.6 s server-side)
  for (;;) {
    const base = out.length;
    const pages = await Promise.all(
      Array.from({ length: WAVE }, async (_, i) => {
        const q = new URLSearchParams({
          filter: JSON.stringify(filter),
          projection: JSON.stringify(opts.projection ?? PROJECTION),
          sort: JSON.stringify({ _id: 1 }),
          limit: String(size),
          skip: String(base + i * size),
        });
        const r = await f(`${DOCDB_URL}?${q}`);
        if (r.status === 413) return null;
        if (!r.ok) throw new Error(`${r.status} querying DocDB`);
        return (await r.json()) as DocDbRecord[];
      }),
    );
    if (pages.some((p) => p === null) && size > 25) {
      size = Math.max(25, Math.floor(size / 2));
      continue;
    }
    for (const p of pages) out.push(...(p ?? []));
    opts.onPage?.(out.length, out);
    if (pages.some((p) => !p || p.length < size)) return out;
  }
}

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function toSession(d: DocDbRecord): Session {
  const name = s(d.name);
  // Fallback: names are <subject>_<YYYY-MM-DD>_<HH-MM-SS>.
  const m = /^(?:[A-Za-z-]+_)?(\d+)_(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})$/.exec(name);
  const fromName = m ? `${m[2]}T${m[3]}:${m[4]}:${m[5]}Z` : "";
  return {
    name,
    location: s(d.location),
    subject: s(d.subject?.subject_id) || s(d.acquisition?.subject_id) || m?.[1] || "",
    rig: s(d.acquisition?.instrument_id),
    date: s(d.acquisition?.acquisition_start_time) || fromName || s(d.data_description?.creation_time),
    experimenters: Array.isArray(d.acquisition?.experimenters) ? d.acquisition.experimenters.map(String) : [],
    streamStart: s(d.acquisition?.data_streams?.[0]?.stream_start_time),
    streamEnd: s(d.acquisition?.data_streams?.at(-1)?.stream_end_time),
  };
}

const CACHE_KEY = "fip-roi-sessions-v1";

export function cachedSessions(): Session[] | null {
  try {
    const cached: Session[] | null = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    return cached?.filter(firstPerLocation()) ?? null;
  } catch {
    return null;
  }
}

const toSessions = (docs: DocDbRecord[]): Session[] =>
  docs
    .map(toSession)
    .filter((x) => x.name && x.location.startsWith("s3://"))
    // DocDB holds duplicate records for some assets; keep one per location.
    .filter(firstPerLocation())
    .sort((a, b) => b.date.localeCompare(a.date));

function firstPerLocation() {
  const seen = new Set<string>();
  return (s: Session) => !seen.has(s.location) && !!seen.add(s.location);
}

/** `onPage` gets the sessions found so far after every wave, so the list fills in while loading. */
export async function fetchSessions(onPage?: (n: number, partial: Session[]) => void): Promise<Session[]> {
  const docs = await queryDocDb(FILTER, { onPage: (n, all) => onPage?.(n, toSessions(all)) });
  const out = toSessions(docs);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(out));
  } catch {
    /* quota: cache is optional */
  }
  return out;
}
