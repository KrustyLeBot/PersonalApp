<script>
  import { onMount, onDestroy, tick } from 'svelte';
  import {
    Chart, LineElement, PointElement, LineController, LinearScale, Tooltip, Filler,
  } from 'chart.js';
  import zoomPlugin from 'chartjs-plugin-zoom';

  Chart.register(LineElement, PointElement, LineController, LinearScale, Tooltip, Filler, zoomPlugin);

  export let confidential = false;

  const RANGES = [
    { key: '1S', label: '1S', title: '5 derniers jours de bourse' },
    { key: '1M', label: '1M', title: '30 derniers jours' },
    { key: '3M', label: '3M', title: '3 derniers mois' },
    { key: '1A', label: '1A', title: '12 derniers mois' },
    { key: '5A', label: '5A', title: '5 dernières années' },
  ];
  const TOTAL = '__total__';
  const UP = '#34d399';
  const DOWN = '#f87171';
  const HIDDEN = '••••';

  let range = sessionStorage.getItem('history.range') || '1M';
  let data = null;
  let loading = true;
  let error = '';
  let selected = TOTAL;
  // Visible window, as indices into data.x (the whole range until the user zooms).
  let lo = 0;
  let hi = 0;
  let zoomed = false;

  let chartEl;
  let chart;

  onMount(() => load(range));
  onDestroy(() => chart?.destroy());

  // Only the last range asked for is shown: a slow answer for an earlier tap is dropped.
  let latest = 0;

  async function load(key) {
    const request = ++latest;
    range = key;
    sessionStorage.setItem('history.range', key);
    loading = true;
    error = '';
    try {
      const res = await fetch(`/api/portfolio/history/${key}`);
      const body = res.ok ? await res.json() : new Error(await res.text());
      if (request !== latest) return;
      if (body instanceof Error) throw body;
      data = body;
      if (selected !== TOTAL && !data.series.some((s) => s.label === selected)) selected = TOTAL;
      lo = 0;
      hi = Math.max(0, data.x.length - 1);
      zoomed = false;
    } catch (e) {
      if (request !== latest) return;
      error = e.message;
    } finally {
      if (request === latest) {
        loading = false;
        await tick();
        render();
      }
    }
  }

  const eur0 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const eurCompact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });

  // Svelte re-runs every template expression that uses these when `confidential` changes.
  $: money = (v) => (confidential ? HIDDEN : eur0.format(v));
  $: signedMoney = (v) => (confidential ? HIDDEN : `${v > 0 ? '+' : ''}${eur0.format(v)}`);
  const pct = (v) => (v == null || !isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)} %`);

  // Day slots are UTC midnights (the exchange's calendar day); hour slots are real instants.
  function fmtSlot(ms, long) {
    if (!data) return '';
    if (data.range === '1S') {
      return new Intl.DateTimeFormat('fr-FR', long
        ? { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
        : { weekday: 'short', hour: '2-digit' }).format(new Date(ms));
    }
    const opts = long
      ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }
      : data.range === '5A' ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' };
    return new Intl.DateTimeFormat('fr-FR', { ...opts, timeZone: 'UTC' }).format(new Date(ms));
  }

  $: rows = data ? [
    { key: TOTAL, label: 'Total bourse', sub: '', values: data.total },
    ...data.series.map((s) => ({
      key: s.label, label: s.label, values: s.values,
      sub: s.tickers.length === 1 && s.tickers[0] === s.label ? '' : s.tickers.join(', '),
    })),
  ] : [];
  $: current = rows.find((r) => r.key === selected) || rows[0];

  function stats(values, a, b) {
    if (!values || values.length === 0) return null;
    const start = values[a];
    const end = values[b];
    return { start, end, diff: end - start, pct: start > 0 ? ((end - start) / start) * 100 : null };
  }

  $: head = current ? stats(current.values, lo, hi) : null;
  $: trend = head && head.diff < 0 ? DOWN : UP;
  $: period = data && data.x.length > 0 ? `${fmtSlot(data.x[lo], true)} → ${fmtSlot(data.x[hi], true)}` : '';

  // Re-colour the curve when the visible window's trend or the selected line changes.
  $: if (chart && current) restyle(current, trend);

  function restyle(row, color) {
    const ds = chart.data.datasets[0];
    if (ds.data !== row.values) ds.data = row.values;
    ds.borderColor = color;
    ds.backgroundColor = (ctx) => gradient(ctx, color);
    chart.update('none');
  }

  function gradient(ctx, color) {
    const area = ctx.chart.chartArea;
    if (!area) return 'transparent';
    const g = ctx.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
    g.addColorStop(0, `${color}55`);
    g.addColorStop(1, `${color}00`);
    return g;
  }

  function onWindowChange({ chart: c }) {
    const n = data.x.length;
    lo = Math.max(0, Math.round(c.scales.x.min));
    hi = Math.min(n - 1, Math.round(c.scales.x.max));
    zoomed = lo > 0 || hi < n - 1;
  }

  function resetZoom() {
    chart?.resetZoom();
    lo = 0;
    hi = Math.max(0, (data?.x.length || 1) - 1);
    zoomed = false;
  }

  function render() {
    chart?.destroy();
    chart = null;
    if (!chartEl || !data || data.x.length < 2 || !current) return;
    const n = data.x.length;
    chart = new Chart(chartEl, {
      type: 'line',
      data: {
        // Points are evenly spaced trading slots: nights and weekends do not stretch the curve.
        labels: data.x.map((_, i) => i),
        datasets: [{
          data: current.values,
          borderColor: trend,
          backgroundColor: (ctx) => gradient(ctx, trend),
          borderWidth: 2,
          fill: true,
          tension: 0.25,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointHitRadius: 12,
        }],
      },
      options: {
        maintainAspectRatio: false,
        animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: {
            type: 'linear',
            min: 0,
            max: n - 1,
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: '#64748b',
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 5,
              callback: (v) => (Number.isInteger(v) && v >= 0 && v < n ? fmtSlot(data.x[v], false) : ''),
            },
          },
          y: {
            position: 'right',
            grace: '5%',
            grid: { color: 'rgba(148,163,184,.08)' },
            border: { display: false },
            ticks: {
              color: '#64748b',
              maxTicksLimit: 5,
              display: !confidential,
              callback: (v) => `${eurCompact.format(v)} €`,
            },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            displayColors: false,
            backgroundColor: '#0f172a',
            borderColor: '#334155',
            borderWidth: 1,
            padding: 10,
            callbacks: {
              title: (items) => fmtSlot(data.x[items[0].dataIndex], true),
              label: (item) => {
                const start = current.values[lo];
                const change = start > 0 ? ((item.parsed.y - start) / start) * 100 : null;
                return confidential ? pct(change) : `${eur0.format(item.parsed.y)}  (${pct(change)})`;
              },
            },
          },
          zoom: {
            limits: { x: { min: 0, max: n - 1, minRange: Math.min(4, n - 1) } },
            pan: { enabled: true, mode: 'x', onPanComplete: onWindowChange },
            zoom: {
              mode: 'x',
              wheel: { enabled: true, speed: 0.15 },
              pinch: { enabled: true },
              onZoomComplete: onWindowChange,
            },
          },
        },
      },
    });
  }

  // Confidential mode hides the amounts on the axis as well.
  $: if (chart) {
    chart.options.scales.y.ticks.display = !confidential;
    chart.update('none');
  }
</script>

<div class="panel">
  <div class="ranges" role="tablist">
    {#each RANGES as r}
      <button
        class="range" class:active={range === r.key} title={r.title}
        role="tab" aria-selected={range === r.key}
        on:click={() => (range !== r.key || error) && load(r.key)}
      >{r.label}</button>
    {/each}
  </div>

  {#if loading && !data}
    <div class="center-msg">Chargement de l'historique…</div>
  {:else if error}
    <div class="error-msg">
      {error}
      <button class="retry" on:click={() => load(range)}>Réessayer</button>
    </div>
  {:else if data && data.x.length < 2}
    <div class="center-msg">Aucune position en bourse à retracer.</div>
  {:else if data && head}
    <div class="head" class:dim={loading}>
      <div class="head-label">{current.label}</div>
      <div class="head-value">{money(head.end)}</div>
      <div class="head-change" style="color: {trend}">
        {signedMoney(head.diff)} · {pct(head.pct)}
      </div>
      <div class="head-period">{period}</div>
    </div>

    <div class="chart-wrap" class:dim={loading}>
      <canvas bind:this={chartEl}></canvas>
      {#if zoomed}
        <button class="reset" on:click={resetZoom}>Tout afficher</button>
      {/if}
    </div>
    <p class="hint">Pincer ou molette pour zoomer, glisser pour se déplacer. Valeur des positions actuelles aux cours passés.</p>

    {#if data.missing.length > 0}
      <p class="warn">Sans historique Yahoo, non comptés : {data.missing.join(', ')}.</p>
    {/if}

    <div class="lines">
      {#each rows as r (r.key)}
        {@const s = stats(r.values, lo, hi)}
        <button class="line" class:active={selected === r.key} class:total={r.key === TOTAL}
          on:click={() => (selected = r.key)}>
          <span class="line-name">
            {r.label}
            {#if r.sub}<span class="line-sub">{r.sub}</span>{/if}
          </span>
          <span class="line-value">{money(s.end)}</span>
          <span class="line-change" style="color: {s.diff < 0 ? DOWN : UP}">{pct(s.pct)}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .panel { padding: 1.5rem 0; }

  .center-msg, .error-msg { text-align: center; padding: 2rem; color: #94a3b8; }
  .error-msg { color: #f87171; display: flex; flex-direction: column; align-items: center; gap: .8rem; }
  .retry { background: transparent; border: 1px solid #334155; color: #cbd5e1; padding: .4rem 1rem; border-radius: 6px; cursor: pointer; }

  .ranges { display: inline-flex; gap: .25rem; background: #1e293b; border-radius: 999px; padding: .25rem; margin-bottom: 1.25rem; }
  .range {
    background: transparent; border: none; color: #94a3b8; font-size: .85rem; font-weight: 600;
    padding: .4rem .85rem; border-radius: 999px; cursor: pointer; transition: background .15s, color .15s;
  }
  .range:hover { color: #f1f5f9; }
  .range.active { background: #334155; color: #f1f5f9; }

  .head { margin-bottom: 1rem; transition: opacity .15s; }
  .head-label { font-size: .8rem; color: #64748b; text-transform: uppercase; letter-spacing: .05em; }
  .head-value { font-size: 2rem; font-weight: 700; color: #f1f5f9; font-variant-numeric: tabular-nums; line-height: 1.2; }
  .head-change { font-size: .95rem; font-weight: 600; font-variant-numeric: tabular-nums; }
  .head-period { font-size: .78rem; color: #64748b; margin-top: .15rem; }

  .chart-wrap {
    position: relative; height: 320px; background: #1e293b; border-radius: 10px; padding: 1rem .5rem .5rem 1rem;
    transition: opacity .15s;
  }
  .dim { opacity: .5; }
  .reset {
    position: absolute; top: .6rem; left: .8rem; background: #0f172a; border: 1px solid #334155; color: #cbd5e1;
    font-size: .75rem; padding: .3rem .7rem; border-radius: 999px; cursor: pointer;
  }
  .hint { font-size: .75rem; color: #475569; margin: .5rem 0 1.25rem; }
  .warn { font-size: .8rem; color: #f59e0b; margin: -.75rem 0 1.25rem; }

  .lines { background: #1e293b; border-radius: 10px; overflow: hidden; }
  .line {
    width: 100%; display: grid; grid-template-columns: minmax(0, 1fr) auto 5.5rem; align-items: center; gap: .75rem;
    background: transparent; border: none; border-bottom: 1px solid #0f172a; border-left: 3px solid transparent;
    padding: .75rem 1rem; text-align: left; color: #cbd5e1; font-size: .9rem; cursor: pointer;
  }
  .line:last-child { border-bottom: none; }
  .line:hover { background: #263145; }
  .line.active { border-left-color: #60a5fa; background: #22304a; }
  .line.total .line-name { font-weight: 700; color: #f1f5f9; }
  .line-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #e2e8f0; }
  .line-sub { display: block; font-size: .72rem; color: #64748b; overflow: hidden; text-overflow: ellipsis; }
  .line-value, .line-change { text-align: right; font-variant-numeric: tabular-nums; }
  .line-change { font-weight: 600; }

  @media (max-width: 600px) {
    .panel { padding: 1rem 0; }
    .ranges { display: flex; justify-content: space-between; }
    .range { flex: 1; }
    .head-value { font-size: 1.7rem; }
    .chart-wrap { height: 260px; padding: .6rem .3rem .3rem .6rem; }
    .line { padding: .7rem .8rem; gap: .5rem; grid-template-columns: minmax(0, 1fr) auto 4.6rem; }
  }
</style>
