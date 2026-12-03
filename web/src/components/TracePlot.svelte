<script lang="ts">
  import uPlot from "uplot";
  import "uplot/dist/uPlot.min.css";

  let {
    title,
    times,
    traces,
    names,
    colors,
    norm,
    t0,
  }: {
    title: string;
    times: Float64Array;
    traces: Float32Array[];
    names: string[];
    colors: string[];
    norm: "raw" | "pct" | "z";
    t0?: number;
  } = $props();

  let host: HTMLDivElement | undefined = $state();

  function normalise(t: Float32Array): Float32Array {
    if (norm === "raw") return t;
    let sum = 0;
    for (let i = 0; i < t.length; i++) sum += t[i];
    const mean = sum / t.length;
    const out = new Float32Array(t.length);
    if (norm === "pct") {
      for (let i = 0; i < t.length; i++) out[i] = ((t[i] - mean) / mean) * 100;
    } else {
      let v = 0;
      for (let i = 0; i < t.length; i++) v += (t[i] - mean) ** 2;
      const sd = Math.sqrt(v / t.length) || 1;
      for (let i = 0; i < t.length; i++) out[i] = (t[i] - mean) / sd;
    }
    return out;
  }

  $effect(() => {
    if (!host) return;
    const origin = t0 ?? times[0] ?? 0;
    const x = Array.from(times, (v) => v - origin);
    const data = [x, ...traces.map(normalise)] as unknown as uPlot.AlignedData;
    const css = getComputedStyle(host);
    const fg = css.getPropertyValue("--text-2").trim() || "#888";
    const grid = css.getPropertyValue("--border").trim() || "#ddd";
    const u = new uPlot(
      {
        width: host.clientWidth,
        height: 220,
        series: [
          {},
          ...traces.map((_, i) => ({ label: names[i], stroke: colors[i % colors.length], width: 1 })),
        ],
        scales: { x: { time: false } },
        axes: [
          { stroke: fg, grid: { stroke: grid }, label: "time (s)" },
          {
            stroke: fg,
            grid: { stroke: grid },
            label: norm === "raw" ? "mean ROI value (a.u.)" : norm === "pct" ? "ΔF/F mean (%)" : "z-score",
          },
        ],
      },
      data,
      host,
    );
    const ro = new ResizeObserver(() => u.setSize({ width: host!.clientWidth, height: 220 }));
    ro.observe(host);
    return () => {
      ro.disconnect();
      u.destroy();
    };
  });
</script>

<div class="plot">
  <div class="title"><strong>{title}</strong></div>
  <div bind:this={host}></div>
</div>

<style>
  .plot {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px;
  }
  .title {
    margin-bottom: 4px;
  }
</style>
