<script lang="ts">
  let { label = "", size = 14 }: { label?: string; size?: number } = $props();
</script>

<span class="wrap" role="status" aria-live="polite">
  <span class="spin" style="width:{size}px;height:{size}px"></span>
  {#if label}<span class="muted">{label}</span>{/if}
</span>

<style>
  .wrap {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .spin {
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: r 0.8s linear infinite;
  }
  @keyframes r {
    to {
      transform: rotate(360deg);
    }
  }
</style>
