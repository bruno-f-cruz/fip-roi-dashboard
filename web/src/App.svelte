<script lang="ts">
  import { onMount } from "svelte";
  import { cachedSessions, fetchSessions, type Session } from "./lib/docdb";
  import {
    CHANNELS,
    cameraOf,
    discoverAcquisitions,
    fetchFrame,
    fetchTimes,
    windowFrames,
    type Acquisition,
    type Camera,
    type Channel,
  } from "./lib/fip";
  import { computeTraces, type Progress } from "./lib/compute";
  import type { Circle } from "./lib/roi";
  import { COLORS } from "./lib/colors";
  import FramePanel from "./components/FramePanel.svelte";
  import RoiTable from "./components/RoiTable.svelte";
  import TracePlot from "./components/TracePlot.svelte";
  import Spinner from "./components/Spinner.svelte";

  interface Result {
    times: Float64Array;
    traces: Float32Array[];
    names: string[];
    seconds: number;
    from: number;
    t0: number; // first timestamp of the session, so plots show session time
  }

  let sessions: Session[] = $state([]);
  let sessionsLoading = $state(true);
  let sessionsCount = $state(0);
  let sessionsError = $state("");
  let query = $state("");
  let subjectFilter = $state("");
  let rigFilter = $state("");
  let fromDate = $state("");
  let toDate = $state("");

  let session: Session | null = $state(null);
  let acqs: Acquisition[] = $state([]);
  let acqLoading = $state(false);
  let acqError = $state("");
  let acqIdx = $state(0);
  const acq = $derived(acqs[acqIdx] ?? null);

  let frameIdx = $state(0);
  let frames: Partial<Record<Channel, Uint16Array>> = $state({});
  let framesLoading = $state(false);
  let rois: Record<Camera, Circle[]> = $state({ green_iso: [], red: [] });
  let sel: Record<Camera, number | null> = $state({ green_iso: null, red: null });

  // Default analysis window: minutes 10–15 (slid back if the session is shorter). Extend as needed.
  let fromMin = $state(10);
  let toMin = $state(15);
  let norm: "raw" | "pct" | "z" = $state("raw");
  let results: Partial<Record<Channel, Result>> = $state({});
  let running = $state(false);
  let stage = $state("");
  let progress: Progress | null = $state(null);
  let runError = $state("");
  let abort: AbortController | null = null;

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      const day = Number.isFinite(Date.parse(s.date)) ? new Date(s.date).toISOString().slice(0, 10) : "";
      return (!q || `${s.name} ${s.subject} ${s.rig} ${s.experimenters.join(" ")}`.toLowerCase().includes(q))
        && (!subjectFilter || s.subject === subjectFilter) && (!rigFilter || s.rig === rigFilter)
        && (!fromDate || day >= fromDate) && (!toDate || day <= toDate);
    });
  });
  const subjects = $derived([...new Set(sessions.map((s) => s.subject).filter(Boolean))].sort());
  const rigs = $derived([...new Set(sessions.map((s) => s.rig).filter(Boolean))].sort());
  const nFrames = $derived(acq ? Math.min(...acq.channels.map((c) => c.nFrames)) : 0);

  onMount(async () => {
    const cached = cachedSessions();
    if (cached?.length) sessions = cached; // show last list instantly; refresh below
    try {
      sessions = await fetchSessions((n, partial) => {
        sessionsCount = n;
        sessions = partial;
      });
    } catch (e) {
      sessionsError = String(e);
    } finally {
      sessionsLoading = false;
    }
  });

  let link = $state("s3://aind-open-data/876201_2026-12-02_00-39-35/"); // example asset, pre-filled
  let linkError = $state("");

  /** Open any asset by s3:// or https S3 link (any depth inside the asset), or by bare name in aind-open-data. */
  function openLink(text = link) {
    linkError = "";
    const t = text.trim();
    const m =
      /^s3:\/\/([^/]+)\/([^/]+)/.exec(t) ??
      /^https:\/\/([^.]+)\.s3\.[\w-]+\.amazonaws\.com\/([^/]+)/.exec(t) ??
      (/^[\w.-]+$/.test(t) ? ["", "aind-open-data", t] : null);
    if (!m) {
      linkError = "Expected s3://bucket/<asset-name>/ or an asset name";
      return;
    }
    const name = m[2];
    const known = sessions.find((s) => s.name === name && s.location === `s3://${m[1]}/${name}`);
    const nm = /(\d{4,})_(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})$/.exec(name);
    pick(
      known ?? {
        name,
        location: `s3://${m[1]}/${name}`,
        subject: nm?.[1] ?? "",
        rig: "",
        date: nm ? `${nm[2]}T${nm[3]}:${nm[4]}:${nm[5]}Z` : "",
        experimenters: [],
        streamStart: "",
        streamEnd: "",
      },
    );
  }

  onMount(() => {
    const a = new URLSearchParams(location.search).get("asset");
    if (a) openLink(a); // shareable: ?asset=s3://aind-open-data/<name>
  });

  async function pick(s: Session) {
    session = s;
    acqs = [];
    acqError = "";
    results = {};
    frames = {};
    acqLoading = true;
    try {
      acqs = await discoverAcquisitions(s.location);
      if (!acqs.length) acqError = "No FIP raw binaries (fib/fip_*/<channel>.bin) found in this asset.";
      else selectAcq(0);
    } catch (e) {
      acqError = String(e);
    } finally {
      acqLoading = false;
    }
  }

  function selectAcq(i: number) {
    acqIdx = i;
    results = {};
    frames = {};
    const a = acqs[i];
    rois = { green_iso: a.regions.green_iso.map((c) => ({ ...c })), red: a.regions.red.map((c) => ({ ...c })) };
    sel = { green_iso: null, red: null };
    // Show the first frame of the compute window (minute `fromMin`), found from the timestamps.
    const ch = a.channels[0];
    frameIdx = -1; // nothing to load until the timestamps arrive
    fetchTimes(ch)
      .then((times) => {
        if (acqIdx !== i) return;
        frameIdx = windowFrames(times.subarray(0, Math.min(times.length, ch.nFrames)), fromMin * 60, toMin * 60)[0];
      })
      .catch(() => {
        // No timestamps: estimate from the frame count (FIP runs at ~20 Hz).
        if (acqIdx === i) frameIdx = Math.min(ch.nFrames - 1, Math.round(fromMin * 60 * 20));
      });
  }

  // Load one frame per channel (80 kB range requests) whenever the acquisition or frame index changes.
  let frameTimer: ReturnType<typeof setTimeout>;
  $effect(() => {
    const a = acq;
    const i = frameIdx;
    clearTimeout(frameTimer);
    framesLoading = true;
    if (!a || i < 0) return;
    frameTimer = setTimeout(async () => {
      try {
        const got = await Promise.all(a.channels.map(async (c) => [c.channel, await fetchFrame(c, i)] as const));
        if (a === acq && i === frameIdx) frames = Object.fromEntries(got);
      } catch (e) {
        acqError = String(e);
      } finally {
        framesLoading = false;
      }
    }, 150);
  });

  async function run() {
    if (!acq) return;
    running = true;
    runError = "";
    results = {};
    abort = new AbortController();
    try {
      for (const ch of acq.channels) {
        const cam = cameraOf(ch.channel);
        const set = rois[cam];
        if (!set.length) continue;
        progress = null;
        stage = `${ch.channel}: reading timestamps`;
        const times = await fetchTimes(ch);
        const [start, end] = windowFrames(times.subarray(0, Math.min(times.length, ch.nFrames)), fromMin * 60, toMin * 60);
        stage = `${ch.channel}: streaming frames`;
        const t0 = performance.now();
        const traces = await computeTraces({
          url: ch.binUrl,
          W: ch.W,
          H: ch.H,
          startFrame: start,
          endFrame: end,
          rois: set,
          signal: abort.signal,
          onProgress: (p) => (progress = p),
        });
        results[ch.channel] = {
          times: times.subarray(start, Math.min(end, times.length)),
          traces,
          names: set.map((_, i) => `ROI ${i}`),
          seconds: (performance.now() - t0) / 1000,
          from: start,
          t0: times[0],
        };
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") runError = String(e);
    } finally {
      running = false;
      stage = "";
      progress = null;
    }
  }

  function download() {
    const lines: string[] = [];
    for (const [ch, r] of Object.entries(results) as [Channel, Result][]) {
      if (!lines.length) lines.push(`channel,frame,time_s,${r.names.map((_, i) => `ROI_${i}`).join(",")}`);
      for (let f = 0; f < r.times.length; f++)
        lines.push(`${ch},${r.from + f},${r.times[f]},${r.traces.map((t) => t[f]).join(",")}`);
    }
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${session?.name}_${acq?.name}_roi_traces.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const mb = (b: number) => (b / 1e6).toFixed(0);
  const eta = (p: Progress) => {
    const rate = p.bytes / p.elapsedMs; // bytes/ms
    return rate > 0 ? Math.max(0, Math.round((p.totalBytes - p.bytes) / rate / 1000)) : 0;
  };
</script>

<div class="app">
  <aside>
    <button class="brand" onclick={() => (session = null)}><span class="brand-mark">◉</span> FIP ROI</button>
    <nav><button class:active={!session} onclick={() => (session = null)}>Sessions</button></nav>
    <div class="aside-spacer"></div>
    <div class="aside-foot">{sessions.length.toLocaleString()} raw fib assets<br />DocDB · aind-open-data<br />Read-only · browser calculations</div>
  </aside>

  <main>
    {#if !session}
      <form class="filters" onsubmit={(e) => { e.preventDefault(); openLink(); }}>
        <input class="search" placeholder="Open by link: s3://aind-open-data/<asset>/" aria-label="Asset link" bind:value={link} />
        <button class="primary" type="submit" disabled={!link.trim()}>Open</button>
        {#if linkError}<span class="err">{linkError}</span>{/if}
      </form>
      <div class="filters">
        <input class="search" placeholder="Search animal, rig, or session…" aria-label="Search sessions" bind:value={query} />
        <label>Animal <select bind:value={subjectFilter}><option value="">All</option>{#each subjects as s}<option value={s}>{s}</option>{/each}</select></label>
        <label>Rig <select bind:value={rigFilter}><option value="">All</option>{#each rigs as r}<option value={r}>{r}</option>{/each}</select></label>
        <label>From <input type="date" bind:value={fromDate} /></label>
        <label>To <input type="date" bind:value={toDate} /></label>
        <span class="sp"></span><span class="muted">{filtered.length.toLocaleString()} of {sessions.length.toLocaleString()} sessions</span>
      </div>
      {#if sessionsLoading}<div class="loading"><Spinner label="querying DocDB… {sessionsCount}" /></div>{/if}
      {#if sessionsError}<p class="err">{sessionsError}</p>{/if}
      <div class="session-table"><table><thead><tr><th>Date</th><th>Animal</th><th>Rig</th><th>Experimenter</th><th>Raw session</th><th>Duration</th></tr></thead><tbody>
        {#each filtered as s (s.location)}
          <tr onclick={() => pick(s)} onkeydown={(e) => e.key === "Enter" && pick(s)} tabindex="0">
            <td class="mono">{s.date ? new Date(s.date).toLocaleDateString() : "—"}</td><td class="mono">{s.subject}</td><td class="mono">{s.rig || "—"}</td><td>{s.experimenters.join(", ") || "—"}</td><td class="mono">{s.name}</td><td class="mono">{s.streamStart && s.streamEnd ? `${Math.round((Date.parse(s.streamEnd) - Date.parse(s.streamStart)) / 60000)} min` : "—"}</td>
          </tr>
        {/each}
      </tbody></table></div>
    {:else}
      <button class="back" onclick={() => (session = null)}>Sessions /</button>
      <header>
        <h2 class="mono">{session.name}</h2>
        {#if acqLoading}<Spinner label="listing acquisitions…" />{/if}
        {#if acqs.length > 1}
          <select value={acqIdx} onchange={(e) => selectAcq(+e.currentTarget.value)}>
            {#each acqs as a, i (a.name)}<option value={i}>{a.name}</option>{/each}
          </select>
        {:else if acq}<span class="mono muted">{acq.name}</span>{/if}
        {#if acq}
          <span class="muted"
            >{nFrames.toLocaleString()} frames ·
            {mb(acq.channels.reduce((s, c) => s + c.nFrames * c.W * c.H * 2, 0))} MB total</span
          >
        {/if}
      </header>
      {#if acqError}<p class="err">{acqError}</p>{/if}

      {#if acq}
        <div class="frames-row">
        <section class="frames">
          {#each CHANNELS as ch (ch)}
            {@const info = acq.channels.find((c) => c.channel === ch)}
            {#if info}
              {@const cam = cameraOf(ch)}
              <FramePanel
                title="{ch} · frame {frameIdx.toLocaleString()}"
                frame={frames[ch] ?? null}
                W={info.W}
                H={info.H}
                loading={framesLoading}
                bind:rois={rois[cam]}
                bind:selected={sel[cam]}
              />
            {/if}
          {/each}
        </section>
        <aside class="roi-side">
          {#if acq.channels.some((c) => c.channel !== "red")}
            {@const w = acq.channels.find((c) => c.channel !== "red")!}
            <RoiTable title="Green / iso ROIs" W={w.W} H={w.H} bind:rois={rois.green_iso} bind:selected={sel.green_iso} />
          {/if}
          {#if acq.channels.some((c) => c.channel === "red")}
            {@const w = acq.channels.find((c) => c.channel === "red")!}
            <RoiTable title="Red ROIs" W={w.W} H={w.H} bind:rois={rois.red} bind:selected={sel.red} />
          {/if}
        </aside>
        </div>
        <section class="controls">
          <label class="grow"
            >frame <input type="range" min="0" max={Math.max(0, nFrames - 1)} bind:value={frameIdx} />
            <input type="number" min="0" max={nFrames - 1} bind:value={frameIdx} style="width:90px" />
          </label>
          <span class="muted"
            >Drag to draw a circle · drag inside to move · wheel resizes · Delete removes · green &amp; iso share ROIs (same camera)</span
          >
        </section>
        <section class="controls">
          <button onclick={() => (rois = { green_iso: acq.regions.green_iso.map((c) => ({ ...c })), red: acq.regions.red.map((c) => ({ ...c })) })}>
            reset to rig ROIs
          </button>
          <button onclick={() => (rois = { green_iso: [], red: [] })}>clear</button>
          <span class="muted">{rois.green_iso.length} green/iso ROIs · {rois.red.length} red ROIs</span>
          <span class="sp"></span>
          <label>minutes <input type="number" min="0" step="1" bind:value={fromMin} style="width:60px" />–<input type="number" min="0" step="1" bind:value={toMin} style="width:60px" /></label>
          <button onclick={() => { fromMin = 0; toMin = 1e6; }} title="Average the whole session (downloads the full .bin)">whole session</button>
          <label>
            <select bind:value={norm}>
              <option value="raw">raw</option>
              <option value="pct">ΔF/F vs mean</option>
              <option value="z">z-score</option>
            </select>
          </label>
          {#if running}
            <button onclick={() => abort?.abort()}>cancel</button>
          {:else}
            <button class="primary" onclick={run} disabled={!rois.green_iso.length && !rois.red.length}>Compute traces</button>
          {/if}
          <button onclick={download} disabled={!Object.keys(results).length}>download CSV</button>
        </section>

        {#if running}
          <section class="status">
            <Spinner label={stage} />
            {#if progress}
              <progress value={progress.bytes} max={progress.totalBytes}></progress>
              <span class="mono muted"
                >{mb(progress.bytes)} / {mb(progress.totalBytes)} MB · {(progress.bytes / progress.elapsedMs / 1000).toFixed(0)} MB/s · ~{eta(progress)} s left</span
              >
            {/if}
          </section>
        {/if}
        {#if runError}<p class="err">{runError}</p>{/if}

        <section class="plots">
          {#each CHANNELS as ch (ch)}
            {@const r = results[ch]}
            {#if r}
              <TracePlot
                title="{ch} · min {((r.times[0] - r.t0) / 60).toFixed(1)}–{((r.times[r.times.length - 1] - r.t0) / 60).toFixed(1)} · {r.times.length.toLocaleString()} frames · computed in {r.seconds.toFixed(1)} s"
                t0={r.t0}
                times={r.times}
                traces={r.traces}
                names={r.names}
                colors={COLORS}
                {norm}
              />
            {/if}
          {/each}
        </section>
      {/if}
    {/if}
  </main>
</div>

<style>
  .app {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr);
    height: 100%;
  }
  aside {
    border-right: 1px solid var(--border);
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    min-height: 0;
  }
  .brand { display: flex; align-items: center; gap: 8px; border: 0; background: none; font-size: 15px; font-weight: 600; text-align: left; }
  .brand-mark { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 5px; background: var(--accent); color: white; }
  nav button { display: block; width: 100%; border: 0; background: none; text-align: left; color: var(--text-2); }
  nav button.active { background: var(--surface-2); color: var(--accent); }
  .aside-spacer { flex: 1; }
  .aside-foot { border-top: 1px solid var(--border); padding-top: 10px; color: var(--text-2); font-size: 11px; line-height: 1.8; }
  h2 {
    font-size: 14px;
    margin: 0;
  }
  .filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px; border: 1px solid var(--border); background: var(--surface); }
  .filters label { display: flex; align-items: center; gap: 5px; color: var(--text-2); }
  .filters select { max-width: 130px; }
  .search { min-width: 210px; flex: 1; }
  .loading { padding: 10px; }
  .session-table { overflow: auto; flex: 1; min-height: 0; border: 1px solid var(--border); background: var(--surface); }
  table { border-collapse: collapse; width: 100%; white-space: nowrap; }
  th { position: sticky; top: 0; z-index: 1; background: var(--surface-2); text-align: left; color: var(--text-2); font-weight: 600; }
  th, td { height: 31px; padding: 4px 9px; border-bottom: 1px solid var(--border); }
  tbody tr { cursor: pointer; }
  tbody tr:hover, tbody tr:focus { background: var(--surface-2); outline: none; }
  .back { align-self: start; border: 0; background: none; color: var(--accent); padding: 0; }
  main {
    padding: 14px 18px;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    align-items: center;
  }
  .frames-row {
    display: grid;
    grid-template-columns: minmax(0, 1100px) 280px;
    gap: 10px;
    align-items: start;
  }
  .frames {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 10px;
  }
  .roi-side {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  @media (max-width: 1100px) {
    .frames-row {
      grid-template-columns: 1fr;
    }
  }
  .controls,
  .status {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }
  .grow {
    display: flex;
    gap: 8px;
    align-items: center;
    flex: 1;
    min-width: 280px;
  }
  .grow input[type="range"] {
    flex: 1;
  }
  .sp {
    flex: 1;
  }
  progress {
    width: 240px;
  }
  .plots {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .err {
    color: var(--danger);
  }
  @media (max-width: 800px) { .app { grid-template-columns: 1fr; } aside { flex-direction: row; align-items: center; border-right: 0; border-bottom: 1px solid var(--border); } .aside-spacer, .aside-foot { display: none; } }
</style>
