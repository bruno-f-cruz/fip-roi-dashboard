export interface Session {
  name: string; location: string; subject: string; rig: string;
  experimenters: string[]; date: string; start: string; end: string;
}
const url = 'https://api.allenneuraldynamics.org/v2/metadata_index/data_assets';
const filter = { 'data_description.modalities.abbreviation': 'fib', 'data_description.data_level': 'raw', location: { $regex: '^s3://aind-open-data/' } };
const projection = { _id: 0, name: 1, location: 1, 'subject.subject_id': 1, 'acquisition.instrument_id': 1, 'acquisition.experimenters': 1, 'acquisition.acquisition_start_time': 1, 'acquisition.data_streams.stream_start_time': 1, 'acquisition.data_streams.stream_end_time': 1 };
export async function listSessions(progress: (n: number) => void): Promise<Session[]> {
  const out: Session[] = []; let limit = 500;
  for (;;) {
    const params = new URLSearchParams({ filter: JSON.stringify(filter), projection: JSON.stringify(projection), sort: JSON.stringify({ _id: 1 }), skip: String(out.length), limit: String(limit) });
    const response = await fetch(`${url}?${params}`);
    if (response.status === 413 && limit > 25) { limit = Math.max(25, Math.floor(limit / 2)); continue; }
    if (!response.ok) throw new Error(`DocDB HTTP ${response.status}`);
    const page = await response.json() as Record<string, any>[];
    for (const d of page) {
      const a = d.acquisition ?? {}, streams: Record<string, any>[] = a.data_streams ?? [];
      out.push({ name: String(d.name ?? ''), location: String(d.location ?? ''), subject: String(d.subject?.subject_id ?? ''), rig: String(a.instrument_id ?? ''), experimenters: Array.isArray(a.experimenters) ? a.experimenters.map(String) : [], date: String(a.acquisition_start_time ?? ''), start: String(streams[0]?.stream_start_time ?? ''), end: String(streams.at(-1)?.stream_end_time ?? '') });
    }
    progress(out.length);
    if (page.length < limit) break;
  }
  return out.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}
