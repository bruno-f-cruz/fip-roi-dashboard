<script lang="ts">
  import type { Circle } from "../lib/roi";
  import { percentileWindow } from "../lib/roi";
  import Spinner from "./Spinner.svelte";

  import { COLORS } from "../lib/colors";

  let {
    title,
    frame,
    W,
    H,
    loading,
    rois = $bindable(),
    selected = $bindable(),
  }: {
    title: string;
    frame: Uint16Array | null;
    W: number;
    H: number;
    loading: boolean;
    rois: Circle[];
    selected: number | null;
  } = $props();

  let canvas: HTMLCanvasElement | undefined = $state();
  let svg: SVGSVGElement | undefined = $state();
  let lo = $state(0);
  let hi = $state(1);
  let drag: { kind: "new" | "move"; idx: number; dx: number; dy: number } | null = $state(null);

  // New frame → auto contrast.
  $effect(() => {
    if (!frame) return;
    [lo, hi] = percentileWindow(frame);
  });

  $effect(() => {
    if (!canvas || !frame) return;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    const img = ctx.createImageData(W, H);
    const scale = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < frame.length; i++) {
      const v = Math.max(0, Math.min(255, (frame[i] - lo) * scale));
      const o = i * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
      img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  });

  const pt = (e: PointerEvent) => {
    const b = svg!.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * W, y: ((e.clientY - b.top) / b.height) * H };
  };

  let hover = $state(false);
  // Hit test with a few screen pixels of slack so small ROIs are easy to grab; topmost (last) wins.
  function hitAt(p: { x: number; y: number }): number {
    const slack = (4 * W) / svg!.getBoundingClientRect().width;
    for (let i = rois.length - 1; i >= 0; i--) {
      const c = rois[i];
      if (Math.hypot(c.x - p.x, c.y - p.y) <= c.r + slack) return i;
    }
    return -1;
  }

  function down(e: PointerEvent) {
    const p = pt(e);
    const hit = hitAt(p);
    svg!.setPointerCapture(e.pointerId);
    if (hit >= 0 && !e.shiftKey) {
      selected = hit;
      drag = { kind: "move", idx: hit, dx: rois[hit].x - p.x, dy: rois[hit].y - p.y };
    } else {
      rois = [...rois, { x: p.x, y: p.y, r: 1, name: `ROI ${rois.length}` }];
      selected = rois.length - 1;
      drag = { kind: "new", idx: rois.length - 1, dx: 0, dy: 0 };
    }
  }
  function move(e: PointerEvent) {
    const p = pt(e);
    if (!drag) {
      hover = hitAt(p) >= 0 && !e.shiftKey;
      return;
    }
    const c = rois[drag.idx];
    if (drag.kind === "move") {
      c.x = Math.min(W, Math.max(0, p.x + drag.dx));
      c.y = Math.min(H, Math.max(0, p.y + drag.dy));
    } else {
      c.r = Math.max(1, Math.hypot(p.x - c.x, p.y - c.y));
    }
  }
  function up() {
    // A plain click on empty space shouldn't leave a 1-px ROI behind.
    if (drag?.kind === "new" && rois[drag.idx].r < 2) {
      rois = rois.filter((_, i) => i !== drag!.idx);
      selected = null;
    }
    drag = null;
  }
  function key(e: KeyboardEvent) {
    if ((e.key === "Delete" || e.key === "Backspace") && selected !== null) {
      rois = rois.filter((_, i) => i !== selected);
      selected = null;
    }
  }
  function wheel(e: WheelEvent) {
    if (selected === null) return;
    e.preventDefault();
    rois[selected].r = Math.max(1, rois[selected].r * (e.deltaY < 0 ? 1.05 : 0.95));
  }
</script>

<div class="panel">
  <div class="head">
    <strong>{title}</strong>
    {#if loading}<Spinner size={12} />{/if}
  </div>
  <div class="stage">
    <canvas bind:this={canvas}></canvas>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <svg
      bind:this={svg}
      viewBox="0 0 {W} {H}"
      tabindex="0"
      role="application"
      aria-label="{title} ROI editor"
      class:grab={hover}
      class:dragging={drag !== null}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onkeydown={key}
      onwheel={wheel}
    >
      {#each rois as c, i (i)}
        <circle
          cx={c.x}
          cy={c.y}
          r={c.r}
          fill={selected === i ? COLORS[i % COLORS.length] + "33" : "none"}
          stroke={COLORS[i % COLORS.length]}
          stroke-width={selected === i ? 2 : 1.2}
          vector-effect="non-scaling-stroke"
        />
        <text x={c.x} y={c.y} fill={COLORS[i % COLORS.length]} text-anchor="middle" dominant-baseline="middle" font-size="9"
          >{i}</text
        >
      {/each}
    </svg>
    {#if !frame && !loading}<div class="empty muted">no frame</div>{/if}
  </div>
  <div class="foot mono muted">
    <label
      >min <input type="range" min="0" max="65535" bind:value={lo} />
    </label>
    <label>max <input type="range" min="1" max="65535" bind:value={hi} /></label>
  </div>
</div>

<style>
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px;
    min-width: 0;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }
  .stage {
    position: relative;
    aspect-ratio: 1;
    background: #000;
    border-radius: 4px;
    overflow: hidden;
  }
  canvas,
  svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  canvas {
    image-rendering: pixelated;
  }
  svg {
    cursor: crosshair;
    outline: none;
    touch-action: none;
  }
  svg.grab {
    cursor: grab;
  }
  svg.dragging {
    cursor: grabbing;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
  }
  .foot {
    display: flex;
    gap: 8px;
    margin-top: 6px;
    font-size: 11px;
  }
  .foot input {
    width: 70px;
    padding: 0;
  }
</style>
