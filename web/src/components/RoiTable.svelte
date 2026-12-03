<script lang="ts">
  import type { Circle } from "../lib/roi";
  import { roiColor } from "../lib/colors";

  let {
    title,
    W,
    H,
    rois = $bindable(),
    selected = $bindable(),
  }: {
    title: string;
    W: number;
    H: number;
    rois: Circle[];
    selected: number | null;
  } = $props();

  function add() {
    // New ROI in the centre, nudged so stacked additions stay visible.
    const k = rois.length;
    rois = [...rois, { x: W / 2 + (k % 4) * 6, y: H / 2 + (k % 4) * 6, r: 20, name: `ROI ${k}` }];
    selected = rois.length - 1;
  }
  function remove(i: number) {
    rois = rois.filter((_, j) => j !== i);
    if (selected === i) selected = null;
    else if (selected !== null && selected > i) selected--;
  }
  const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
</script>

<div class="roi-table">
  <div class="head">
    <strong>{title}</strong>
    <button onclick={add} title="Add a circular ROI at the centre">+ add</button>
  </div>
  {#if rois.length}
    <table>
      <thead><tr><th></th><th>x</th><th>y</th><th>r</th><th></th></tr></thead>
      <tbody>
        {#each rois as c, i (i)}
          <tr class:sel={selected === i} onclick={() => (selected = i)}>
            <td><span class="sw" style="background:{roiColor(i)}"></span><span class="mono">{i}</span></td>
            <td><input type="number" step="0.5" value={c.x.toFixed(1)} onchange={(e) => (c.x = clamp(+e.currentTarget.value, 0, W))} /></td>
            <td><input type="number" step="0.5" value={c.y.toFixed(1)} onchange={(e) => (c.y = clamp(+e.currentTarget.value, 0, H))} /></td>
            <td><input type="number" step="0.5" min="1" value={c.r.toFixed(1)} onchange={(e) => (c.r = clamp(+e.currentTarget.value, 1, Math.max(W, H)))} /></td>
            <td><button class="x" title="Remove ROI {i}" aria-label="Remove ROI {i}" onclick={(e) => { e.stopPropagation(); remove(i); }}>✕</button></td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="muted empty">No ROIs. Draw on the frame or press + add.</p>
  {/if}
</div>

<style>
  .roi-table {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    font-weight: 500;
    color: var(--text-2);
    text-align: left;
    font-size: 11px;
  }
  td {
    padding: 2px 2px;
    white-space: nowrap;
  }
  tr {
    cursor: pointer;
  }
  tr.sel td {
    background: var(--surface-2);
  }
  .sw {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    margin-right: 5px;
    vertical-align: -1px;
  }
  input {
    width: 58px;
    padding: 1px 4px;
  }
  .x {
    padding: 0 6px;
    border: 0;
    background: none;
    color: var(--text-2);
  }
  .x:hover {
    color: var(--danger);
  }
  .empty {
    margin: 4px 0;
    font-size: 12px;
  }
</style>
