<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { BUCKET, list, objectUrl, parsePrefix, range } from './s3';
  import { listSessions, type Session } from './docdb';

  type Asset = { prefix: string; channels: string[]; sizes: Record<string, number> };
  type Circle = { x: number; y: number; r: number };
  const sample = 's3://aind-open-data/876201_2026-12-02_00-39-35/fib/fip_2026-12-01T164902/';
  let query = sample;
  let assets: Asset[] = [];
  let sessions: Session[] = [];
  let chosen: Session | null = null;
  let search = '', subject = '', rig = '', from = '', to = '';
  let about = false;
  let filtered: Session[] = [];
  $: filtered = sessions.filter(s => {
    const date = Number.isFinite(Date.parse(s.date)) ? new Date(s.date).toISOString().slice(0, 10) : '';
    return `${s.name} ${s.subject} ${s.rig} ${s.experimenters.join(' ')}`.toLowerCase().includes(search.toLowerCase())
      && (!subject || s.subject === subject) && (!rig || s.rig === rig) && (!from || date >= from) && (!to || date <= to);
  });
  let selected: Asset | null = null;
  let channel = '';
  let metadata = { Width: 200, Height: 200, Depth: 'U16', Channel: 1 };
  let frame = 0;
  let frameCount = 0;
  let busy = '';
  let progress = '';
  let error = '';
  let rois: Circle[] = [];
  let draft: Circle | null = null;
  let pixels: Float32Array | null = null;
  let trace: Float32Array[] | null = null;
  let imageCanvas: HTMLCanvasElement;
  let overlayCanvas: HTMLCanvasElement;
  let plotCanvas: HTMLCanvasElement;
  let worker: Worker | null = null;
  let scanCancelled = false;

  function channelKey(name: string) { return `${selected!.prefix}${name}.bin`; }
  function addAsset(asset: Asset) {
    if (assets.some(a => a.prefix === asset.prefix)) return;
    assets = [asset, ...assets].sort((a, b) => b.prefix.localeCompare(a.prefix));
  }
  async function inspect(prefix: string) {
    const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`;
    const listing = await list(normalized, '/');
    const sizes: Record<string, number> = {};
    for (const item of listing.keys) {
      const match = /\/(green|red|iso)\.bin$/.exec(item.key);
      if (match) sizes[match[1]] = item.size;
    }
    const channels = ['green', 'red', 'iso'].filter(c => sizes[c] > 0);
    if (channels.length) addAsset({ prefix: normalized, channels, sizes });
    return channels.length > 0;
  }
  async function openQuery() {
    error = ''; busy = 'Finding acquisition…';
    try {
      const prefix = parsePrefix(query);
      if (!prefix) throw new Error('Enter an S3 acquisition URI or prefix.');
      if (/\/fip_[^/]+\/?$/.test(prefix)) {
        if (!await inspect(prefix)) throw new Error('No channel binaries found at this acquisition.');
        await openAsset(assets.find(a => a.prefix === (prefix.endsWith('/') ? prefix : `${prefix}/`))!);
      } else {
        const result = await list(prefix.endsWith('/') ? prefix : `${prefix}/`, '/');
        for (const p of result.prefixes.filter(p => /\/fip_[^/]+\/$/.test(p))) await inspect(p);
        if (!result.prefixes.length) throw new Error('No FIP acquisitions found at this prefix.');
      }
    } catch (e) { error = String(e); }
    finally { busy = ''; }
  }
  async function scanBucket() {
    scanCancelled = false; error = ''; busy = 'Querying raw fib assets in DocDB…';
    try {
      sessions = await listSessions(n => progress = `${n.toLocaleString()} raw assets`);
      let next = 0, done = 0;
      busy = 'Checking fib folders for FIP acquisitions…';
      const run = async () => {
        while (!scanCancelled && next < sessions.length) {
          const session = sessions[next++];
          try {
            const root = parsePrefix(session.location).replace(/\/$/, '');
            const fib = await list(`${root}/fib/`, '/');
            for (const fip of fib.prefixes.filter(p => /\/fip_[^/]+\/$/.test(p))) {
              if (scanCancelled) break;
              await inspect(fip);
            }
          } catch { /* Other sessions can be inaccessible or incomplete. */ }
          progress = `${++done}/${sessions.length} assets checked · ${assets.length} FIP acquisitions`;
        }
      };
      await Promise.all(Array.from({ length: 12 }, run));
      busy = '';
      if (!scanCancelled) progress = `Scan complete · ${assets.length} FIP acquisitions`;
    } catch (e) { error = String(e); busy = ''; }
  }
  async function openSession(s: Session) {
    chosen = s; about = false; error = '';
    const root = parsePrefix(s.location).replace(/\/$/, '');
    let matches = assets.filter(a => a.prefix.startsWith(`${root}/fib/`));
    if (!matches.length) {
      busy = 'Finding FIP acquisitions…';
      try { const fib = await list(`${root}/fib/`, '/'); for (const p of fib.prefixes.filter(p => /\/fip_[^/]+\/$/.test(p))) await inspect(p); matches = assets.filter(a => a.prefix.startsWith(`${root}/fib/`)); }
      catch (e) { error = String(e); } finally { busy = ''; }
    }
    if (matches.length) await openAsset(matches[0]);
    else error = `No readable FIP acquisition in ${s.name}.`;
  }
  async function openAsset(asset: Asset) {
    stopWorker(); selected = asset; channel = asset.channels[0]; rois = []; trace = null; frame = 0;
    chosen = sessions.find(s => asset.prefix.startsWith(`${parsePrefix(s.location).replace(/\/$/, '')}/fib/`)) ?? chosen;
    await loadChannel();
  }
  async function loadChannel() {
    if (!selected || !channel) return;
    stopWorker(); rois = []; trace = null; error = ''; busy = 'Loading channel metadata…';
    try {
      const response = await fetch(objectUrl(`${selected.prefix}${channel}_metadata.json`));
      if (!response.ok) throw new Error(`Metadata HTTP ${response.status}`);
      const raw = await response.json();
      const value = Array.isArray(raw) ? raw[0] : raw;
      metadata = { Width: Number(value.Width), Height: Number(value.Height), Depth: String(value.Depth), Channel: Number(value.Channels ?? value.Channel) };
      if (!Number.isInteger(metadata.Width) || !Number.isInteger(metadata.Height) || metadata.Width < 1 || metadata.Height < 1) throw new Error('Invalid frame dimensions.');
      if (!/^(U16|uint16|<u2)$/i.test(metadata.Depth)) throw new Error(`Unsupported depth: ${metadata.Depth}`);
      if (metadata.Channel !== 1) throw new Error(`Unsupported channel count: ${metadata.Channel}`);
      const bytes = selected.sizes[channel];
      const frameBytes = metadata.Width * metadata.Height * 2;
      if (bytes % frameBytes) throw new Error('Binary size is not a multiple of frame size.');
      frameCount = bytes / frameBytes;
      frame = 0;
      await loadFrame();
    } catch (e) { error = String(e); }
    finally { busy = ''; }
  }
  async function loadFrame() {
    if (!selected || !channel || !frameCount) return;
    busy = `Loading frame ${frame + 1}…`;
    try {
      const size = metadata.Width * metadata.Height;
      const buffer = await range(channelKey(channel), frame * size * 2, (frame + 1) * size * 2 - 1);
      if (buffer.byteLength !== size * 2) throw new Error('Incomplete frame');
      const view = new DataView(buffer);
      pixels = new Float32Array(size);
      for (let i = 0; i < size; i++) pixels[i] = view.getUint16(i * 2, true);
      await tick(); drawImage(); drawOverlay();
    } catch (e) { error = String(e); }
    finally { busy = ''; }
  }
  function drawImage() {
    if (!imageCanvas || !pixels) return;
    const { Width: w, Height: h } = metadata;
    imageCanvas.width = overlayCanvas.width = w;
    imageCanvas.height = overlayCanvas.height = h;
    const context = imageCanvas.getContext('2d')!;
    const image = context.createImageData(w, h);
    const sorted = Float32Array.from(pixels).sort();
    const lo = sorted[Math.floor(sorted.length * .01)], hi = sorted[Math.floor(sorted.length * .995)];
    const scale = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < pixels.length; i++) {
      const v = Math.max(0, Math.min(255, (pixels[i] - lo) * scale));
      image.data[i * 4] = v;
      image.data[i * 4 + 1] = v;
      image.data[i * 4 + 2] = v;
      image.data[i * 4 + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }
  function drawOverlay() {
    if (!overlayCanvas) return;
    const ctx = overlayCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    for (const circle of rois) {
      ctx.beginPath(); ctx.arc(circle.x, circle.y, circle.r, 0, 2 * Math.PI);
      ctx.strokeStyle = '#31e8bd'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    for (const [circle, color] of [[draft, '#ffd479']] as const) {
      if (!circle) continue;
      ctx.beginPath(); ctx.arc(circle.x, circle.y, circle.r, 0, 2 * Math.PI);
      ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }
  function point(event: PointerEvent): { x: number; y: number } {
    const rect = overlayCanvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * metadata.Width / rect.width, y: (event.clientY - rect.top) * metadata.Height / rect.height };
  }
  function startDraw(event: PointerEvent) {
    if (!pixels) return;
    const p = point(event); draft = { ...p, r: 0 };
    overlayCanvas.setPointerCapture(event.pointerId); drawOverlay();
  }
  function moveDraw(event: PointerEvent) {
    if (!draft) return;
    const p = point(event); draft.r = Math.hypot(p.x - draft.x, p.y - draft.y); drawOverlay();
  }
  function endDraw(event: PointerEvent) {
    if (!draft) return;
    moveDraw(event);
    if (draft.r >= 1) { rois = [...rois, { ...draft }]; trace = null; }
    draft = null; drawOverlay();
  }
  function roiPixels(roi: Circle): number[] {
    const points: number[] = [];
    const { Width: w, Height: h } = metadata;
    for (let y = Math.max(0, Math.floor(roi.y - roi.r)); y < Math.min(h, Math.ceil(roi.y + roi.r)); y++)
      for (let x = Math.max(0, Math.floor(roi.x - roi.r)); x < Math.min(w, Math.ceil(roi.x + roi.r)); x++)
        if ((x + .5 - roi.x) ** 2 + (y + .5 - roi.y) ** 2 <= roi.r ** 2) points.push(y * w + x);
    return points;
  }
  function stopWorker() { worker?.terminate(); worker = null; }
  function calculate() {
    if (!selected || !rois.length || !frameCount) return;
    const points = rois.map(roiPixels);
    if (points.some(p => !p.length)) { error = 'An ROI contains no pixel centers.'; return; }
    stopWorker(); trace = null; error = ''; busy = 'Calculating ROI trace…'; progress = `0/${frameCount} frames`;
    worker = new Worker(new URL('./trace.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = async ({ data }) => {
      if (data.kind === 'progress') progress = `${data.done.toLocaleString()}/${data.total.toLocaleString()} frames (${Math.round(100 * data.done / data.total)}%)`;
      if (data.kind === 'error') { error = data.message; busy = ''; stopWorker(); }
      if (data.kind === 'done') { trace = data.values; busy = ''; stopWorker(); await tick(); drawPlot(); }
    };
    worker.postMessage({ key: channelKey(channel), width: metadata.Width, height: metadata.Height, frames: frameCount, rois: points, chunkFrames: Math.max(1, Math.min(256, Math.floor(16 * 1024 * 1024 / (metadata.Width * metadata.Height * 2)))) });
  }
  function drawPlot() {
    if (!plotCanvas || !trace?.length || !trace[0].length) return;
    const width = plotCanvas.width = Math.max(600, Math.floor(plotCanvas.clientWidth * devicePixelRatio));
    const height = plotCanvas.height = Math.floor(260 * devicePixelRatio);
    const ctx = plotCanvas.getContext('2d')!;
    ctx.fillStyle = '#131b25'; ctx.fillRect(0, 0, width, height);
    let min = Infinity, max = -Infinity;
    for (const series of trace) for (const v of series) { if (v < min) min = v; if (v > max) max = v; }
    const pad = 24 * devicePixelRatio;
    ctx.lineWidth = devicePixelRatio;
    const columns = width - 2 * pad;
    for (let r = 0; r < trace.length; r++) {
      const series = trace[r];
      ctx.strokeStyle = ['#31e8bd', '#e89b39', '#688de8', '#dc5e8b'][r % 4]; ctx.beginPath();
      for (let x = 0; x < columns; x++) {
        const start = Math.floor(x * series.length / columns), end = Math.max(start + 1, Math.floor((x + 1) * series.length / columns));
        let low = Infinity, high = -Infinity;
        for (let i = start; i < end; i++) { low = Math.min(low, series[i]); high = Math.max(high, series[i]); }
        const yy = (v: number) => height - pad - (v - min) / Math.max(1, max - min) * (height - 2 * pad);
        ctx.moveTo(x + pad, yy(low)); ctx.lineTo(x + pad, yy(high));
      }
      ctx.stroke();
    }
    ctx.fillStyle = '#a8b7c8'; ctx.font = `${12 * devicePixelRatio}px sans-serif`;
    ctx.fillText(max.toFixed(1), 6, 14 * devicePixelRatio);
    ctx.fillText(min.toFixed(1), 6, height - 5);
  }
  function downloadCsv() {
    if (!trace) return;
    const body = ['frame,' + trace.map((_, i) => `roi_${i}_mean_u16`).join(',')].concat(Array.from({ length: trace[0].length }, (_, i) => `${i},${trace!.map(series => series[i]).join(',')}`)).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv' }));
    a.download = `fip_${channel}_roi.csv`; a.click(); URL.revokeObjectURL(a.href);
  }
  onMount(() => { scanBucket(); return () => { scanCancelled = true; stopWorker(); }; });
</script>

<svelte:head><title>FIP ROI Explorer</title><meta name="description" content="Client-side FIP image and ROI time-series explorer" /></svelte:head>
<div class="shell"><aside class="sidebar"><button class="brand" onclick={() => { selected = null; chosen = null; about = false; }}><span class="brand-icon">◉</span> FIP ROI</button><nav class="side-nav"><button class:active={!selected && !about} onclick={() => { selected = null; chosen = null; about = false; }}>Sessions</button><button class:active={about} onclick={() => about = true}>About the data</button></nav><div class="side-spacer"></div><div class="side-footer">{sessions.length.toLocaleString()} raw fib assets<br />{assets.length.toLocaleString()} FIP acquisitions<br />DocDB · aind-open-data<br />Read-only · browser calculations</div></aside>
<main>{#if busy}<div class="status" role="status"><span class="spinner"></span>{busy}<span class="status-progress">{progress}</span></div>{/if}{#if error}<div class="error" role="alert">{error}</div>{/if}
{#if about}<section class="panel about"><h1>About FIP ROI Explorer</h1><p>Raw fiber photometry sessions come from the public AIND DocDB metadata index. The dashboard checks each asset's <code>fib/</code> folder for FIP acquisitions and reads frames directly from S3.</p><p>Draw a circle to select pixels, then calculate their mean intensity through time. All processing runs in your browser.</p><a href="https://allenneuraldynamics.github.io/aind-file-standards/modalities/fip/" target="_blank" rel="noreferrer">FIP file standard</a></section>
{:else if selected}<div class="detail"><div class="breadcrumb"><button onclick={() => { selected = null; chosen = null; }}>Sessions</button><span>/</span>{chosen?.name ?? selected.prefix.split('/')[0]}</div><header class="detail-header"><div><h1>{chosen?.name ?? selected.prefix.split('/')[0]}</h1><p class="mono">s3://{BUCKET}/{selected.prefix}</p></div><span class="badge">Raw FIP</span></header><div class="meta-strip"><div><span>Animal</span><strong>{chosen?.subject || '—'}</strong></div><div><span>Rig</span><strong>{chosen?.rig || '—'}</strong></div><div><span>Experimenter</span><strong>{chosen?.experimenters.join(', ') || '—'}</strong></div><div><span>Start</span><strong>{chosen?.start ? new Date(chosen.start).toLocaleString() : '—'}</strong></div><div><span>Frames</span><strong>{frameCount.toLocaleString()}</strong></div></div>
<section class="panel"><div class="panel-header"><h2>Acquisition</h2><div class="tabs">{#each assets.filter(a => a.prefix.split('/')[0] === selected!.prefix.split('/')[0]) as asset}<button class:active={asset.prefix === selected.prefix} onclick={() => openAsset(asset)}>{asset.prefix.split('/').at(-2)}</button>{/each}</div></div><div class="tabs channel-tabs">{#each selected.channels as c}<button class:active={c === channel} onclick={() => { channel = c; loadChannel(); }}>{c}</button>{/each}</div><div class="grid"><div class="viewer"><div class="canvas-wrap"><canvas bind:this={imageCanvas}></canvas><canvas class="overlay" bind:this={overlayCanvas} onpointerdown={startDraw} onpointermove={moveDraw} onpointerup={endDraw} aria-label="Draw circular ROI"></canvas></div></div><div class="controls"><h3>Frame & ROIs</h3><p>Drag on the image to add circular ROIs.</p><label for="frame">Frame {frame + 1} / {frameCount.toLocaleString()}</label><input id="frame" type="range" min="0" max={Math.max(0, frameCount - 1)} bind:value={frame} onchange={loadFrame} /><div class="frame-entry"><input type="number" min="0" max={Math.max(0, frameCount - 1)} bind:value={frame} /><button onclick={loadFrame}>Load frame</button></div>{#if rois.length}<p>{rois.length} ROIs selected</p><button onclick={() => { rois = rois.slice(0, -1); trace = null; drawOverlay(); }}>Undo last</button> <button onclick={() => { rois = []; trace = null; drawOverlay(); }}>Clear</button><p></p><button class="primary" onclick={calculate}>Calculate all traces</button>{/if}</div></div></section>
{#if trace}<section class="panel"><div class="panel-header"><h2>Mean pixel intensity by frame</h2><button onclick={downloadCsv}>Download CSV</button></div><canvas class="plot" bind:this={plotCanvas}></canvas><p class="hint">Mean U16 intensity inside the circle · zero-based frame index.</p></section>{/if}</div>
{:else}<div class="filter-bar"><input class="search" aria-label="Search sessions" placeholder="Search animal, rig, or session…" bind:value={search} /><label>Animal<select bind:value={subject}><option value="">All</option>{#each [...new Set(sessions.map(s => s.subject).filter(Boolean))].sort() as v}<option value={v}>{v}</option>{/each}</select></label><label>Rig<select bind:value={rig}><option value="">All</option>{#each [...new Set(sessions.map(s => s.rig).filter(Boolean))].sort() as v}<option value={v}>{v}</option>{/each}</select></label><label>From<input type="date" bind:value={from} /></label><label>To<input type="date" bind:value={to} /></label><span class="result-count">{filtered.length.toLocaleString()} sessions</span></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Animal</th><th>Rig</th><th>Experimenter</th><th>Raw session</th><th>FIP acquisitions</th></tr></thead><tbody>{#each filtered as s}<tr onclick={() => openSession(s)} onkeydown={e => e.key === 'Enter' && openSession(s)} tabindex="0"><td class="mono">{s.date ? new Date(s.date).toLocaleDateString() : '—'}</td><td class="mono">{s.subject}</td><td class="mono">{s.rig || '—'}</td><td>{s.experimenters.join(', ') || '—'}</td><td class="mono">{s.name}</td><td>{assets.filter(a => a.prefix.startsWith(`${parsePrefix(s.location).replace(/\/$/, '')}/fib/`)).length || '—'}</td></tr>{/each}</tbody></table>{#if !filtered.length && !busy}<div class="empty">No matching sessions.</div>{/if}</div><div class="direct"><label for="uri">Open S3 URI</label><input id="uri" bind:value={query} onkeydown={e => e.key === 'Enter' && openQuery()} /><button onclick={openQuery}>Open</button><button onclick={() => scanCancelled = true}>Stop scan</button></div>{/if}</main></div>
