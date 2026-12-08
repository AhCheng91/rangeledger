/* RangeLedger console — vanilla ES module, no build step. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  query: 'SOL/USDC',
  poolAddress: null,
  capital: 10000,
  rangePct: 10,
  lookback: 30,
  plan: null,
  compare: null,
  presets: null,
  hits: [],
  busy: false,
};

const DEMO_ACCOUNT = '4S9tXLuSmcdMEbLtNxgWokBhcVmaoQQR8zv7svaYh7nP';

/* --------------------------------- utils -------------------------------- */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtUsd(n, digits = 0) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${n < 0 ? '-' : ''}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${n < 0 ? '-' : ''}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${n < 0 ? '-' : ''}$${(abs / 1e3).toFixed(abs >= 1e5 ? 0 : 1)}k`;
  return `${n < 0 ? '-' : ''}$${abs.toFixed(digits)}`;
}
function fmtFullUsd(n) {
  if (n === null || n === undefined) return '—';
  return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}
function fmtCompact(n) {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return a >= 1 ? n.toFixed(0) : n.toPrecision(3);
}

function fmtPct(n, digits = 1, signed = true) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const sign = signed && n > 0 ? '+' : '';
  return `${sign}${n.toFixed(digits)}%`;
}
function fmtPrice(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(3)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(4)}`;
}
/** Price in quote-token units — no dollar sign. */
function fmtNumPrice(n) {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (a >= 1) return n.toFixed(4);
  if (a >= 0.01) return n.toFixed(5);
  if (a >= 1e-6) return n.toPrecision(5);
  return n.toExponential(3);
}
const signClass = (n) => (n > 0 ? 'pos-text' : n < 0 ? 'neg-text' : '');
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function showLoading(title, sub) {
  $('#loading-title').textContent = title;
  $('#loading-sub').textContent = sub;
  $('#loading').hidden = false;
}
function hideLoading() { $('#loading').hidden = true; }

function showError(msg) {
  const el = $('#error-banner');
  el.textContent = msg;
  el.hidden = false;
}
function clearError() { $('#error-banner').hidden = true; }

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

/* -------------------------------- boot ---------------------------------- */

async function boot() {
  try {
    const presets = await api('/api/presets');
    state.presets = presets;
    renderPairChips(presets.pairs);
    renderRangeChips(presets.ranges);
  } catch {
    renderPairChips([
      { id: 'sol-usdc', label: 'SOL / USDC', query: 'SOL/USDC' },
      { id: 'jup-usdc', label: 'JUP / USDC', query: 'JUP/USDC' },
    ]);
    renderRangeChips([{ id: 'p10', label: '±10%', pct: 10 }, { id: 'p25', label: '±25%', pct: 25 }, { id: 'full', label: 'Full range', pct: 0 }]);
  }
  checkHealth();
  await run({ query: state.query });
}

async function checkHealth() {
  try {
    const h = await api('/api/health');
    const dot = $('#rpc-dot');
    dot.className = `dot ${h.solanaRpcReachable ? 'dot-ok' : 'dot-bad'}`;
    $('#rpc-label').textContent = h.solanaRpcReachable ? `mainnet · slot ${h.slot}` : 'RPC unreachable';
  } catch {
    $('#rpc-dot').className = 'dot dot-bad';
    $('#rpc-label').textContent = 'offline';
  }
}

/* ------------------------------- controls ------------------------------- */

function renderPairChips(pairs) {
  const host = $('#pair-chips');
  host.innerHTML = pairs.map((p) => `
    <button class="chip" type="button" role="tab" data-query="${esc(p.label)}" aria-pressed="${p.label === state.query}">
      ${esc(p.label)}
    </button>`).join('');
  host.onclick = (e) => {
    const btn = e.target.closest('.chip');
    if (!btn) return;
    state.query = btn.dataset.query;
    state.poolAddress = null;
    $$('#pair-chips .chip').forEach((c) => c.setAttribute('aria-pressed', String(c === btn)));
    $('#custom-query').value = '';
    run({ query: state.query });
  };
}

function renderRangeChips(ranges) {
  const host = $('#range-chips');
  host.innerHTML = ranges.map((r) => `
    <button class="range-chip" type="button" data-pct="${r.pct}" aria-pressed="${r.pct === state.rangePct}">${esc(r.label)}</button>`).join('');
  host.onclick = (e) => {
    const btn = e.target.closest('.range-chip');
    if (!btn) return;
    state.rangePct = Number(btn.dataset.pct);
    $$('#range-chips .range-chip').forEach((c) => c.setAttribute('aria-pressed', String(c === btn)));
    if (state.plan) run({ reusePool: true });
  };
}

/* --------------------------------- run ---------------------------------- */

let runToken = 0;

async function run({ query, reusePool = false } = {}) {
  const token = ++runToken;
  clearError();
  const capital = Number($('#capital').value) || 10000;
  const lookback = Number($('#lookback').value) || 30;
  state.capital = capital;
  state.lookback = lookback;
  if (query) state.query = query;

  showLoading('Resolving pools', 'CoinGecko onchain search + pool toplist');
  $('#run-btn').disabled = true;

  try {
    let poolAddress = reusePool ? state.poolAddress : null;

    if (!poolAddress) {
      const disc = await api(`/api/discover?q=${encodeURIComponent(state.query)}`);
      if (token !== runToken) return;
      state.hits = disc.hits || [];
      if (!state.hits.length) throw new Error(`No Solana pool found for “${state.query}”`);
      poolAddress = state.hits[0].address;
      renderPicker(state.hits, poolAddress);
    }
    state.poolAddress = poolAddress;

    showLoading('Backtesting position', `CoinGecko OHLCV · Solana RPC · Jupiter slippage`);
    const plan = await api('/api/backtest', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pool: poolAddress,
        capitalUsd: state.capital,
        rangePct: state.rangePct === 0 ? 'full' : state.rangePct,
        lookbackDays: state.lookback,
      }),
    });
    if (token !== runToken) return;
    state.plan = plan;
    renderPlan(plan);
    hideLoading();

    refreshCompare(token);
  } catch (err) {
    if (token !== runToken) return;
    hideLoading();
    showError(err.message || 'Something went wrong');
  } finally {
    if (token === runToken) $('#run-btn').disabled = false;
  }
}

async function refreshCompare(token = runToken) {
  try {
    $('#compare-sub').textContent = `Same pair, same capital, same range — comparing ${state.hits.length || ''} candidates`.replace('  ', ' ');
    const cmp = await api(`/api/compare?q=${encodeURIComponent(state.query)}&capitalUsd=${state.capital}&rangePct=${state.rangePct === 0 ? 'full' : state.rangePct}&lookbackDays=${state.lookback}`);
    if (token !== runToken) return;
    state.compare = cmp;
    renderCompare(cmp);
  } catch (err) {
    $('#compare-table').querySelector('tbody').innerHTML = `<tr><td colspan="10" class="muted">Comparison unavailable: ${esc(err.message)}</td></tr>`;
  }
}

/* ------------------------------- picker --------------------------------- */

function renderPicker(hits, selected) {
  const host = $('#pool-picker');
  const list = $('#picker-list');
  if (hits.length <= 1) { host.hidden = true; return; }
  host.hidden = false;
  list.innerHTML = hits.slice(0, 4).map((h) => `
    <button class="picker-item" type="button" data-address="${esc(h.address)}" aria-pressed="${h.address === selected}">
      <div>
        <b>${esc(h.dexLabel)}</b>${h.address === selected ? ' <span class="best-tag">SELECTED</span>' : ''}<br/>
        <span>${esc(h.name)} · ${fmtUsd(h.tvlUsd)} TVL</span>
      </div>
      <span>${fmtUsd(h.volume24hUsd)}/24h</span>
    </button>`).join('');
  list.onclick = (e) => {
    const item = e.target.closest('.picker-item');
    if (!item) return;
    state.poolAddress = item.dataset.address;
    host.hidden = true;
    run({ reusePool: true });
  };
  $('#picker-close').onclick = () => { host.hidden = true; };
}

/* -------------------------------- render -------------------------------- */

function renderPlan(plan) {
  const m = plan.metrics;
  const p = plan.pool;

  $('#pair-title').textContent = p.name;
  $('#dex-tag').textContent = p.dexLabel;
  const srcTag = $('#fee-src-tag');
  srcTag.textContent = `${plan.feeModel.feeSource} fee`;
  srcTag.className = `src-tag ${plan.feeModel.feeSource === 'modeled' || plan.feeModel.feeSource === 'unknown' ? 'src-modeled' : ''}`;

  const addr = $('#pool-addr');
  addr.textContent = `${p.address.slice(0, 10)}…${p.address.slice(-6)}  ·  copy`;
  addr.onclick = async () => {
    try { await navigator.clipboard.writeText(p.address); addr.textContent = 'copied ✓'; setTimeout(() => { addr.textContent = `${p.address.slice(0, 10)}…${p.address.slice(-6)}  ·  copy`; }, 1200); } catch { /* clipboard blocked */ }
  };

  const feePct = (plan.feeModel.feeRate * 100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  $('#hero-stats').innerHTML = [
    ['TVL', fmtUsd(p.tvlUsd)],
    ['24h volume', fmtUsd(p.volume24hUsd)],
    ['Fee tier', `${feePct}%`],
    ['Pool price', `${fmtNumPrice(p.priceQuotePerBase)} ${p.quoteSymbol}`],
  ].map(([label, value]) => `<div class="hero-stat"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');

  renderKpis(plan);
  $('#chart1-sub').textContent = `${plan.params.timeframe === 'hour' ? 'Hourly' : 'Daily'} pool price (${p.quoteSymbol} per ${p.baseSymbol}), shaded band = your LP range`;
  renderPosition(plan);
  renderPriceChart(plan);
  renderPnlChart(plan);
  renderStress(plan);
  renderScan(plan);
  renderRisk(plan);
  renderFeeModel(plan);
  renderOnchain(plan);
  renderWarnings(plan);

  $('#compare-sub').textContent = `Same pair, same capital and range — compared at ${fmtFullUsd(state.capital)} over ${state.lookback}d`;
  $('#blink-endpoint').textContent = `${location.origin}/api/actions/lp-plan`;
  $('#blink-account').textContent = DEMO_ACCOUNT;
  $('#blink-out').hidden = true;
}

function renderKpis(plan) {
  const m = plan.metrics;
  const netClass = m.netAprPct >= 0 ? 'pos' : 'neg';
  const cards = [
    {
      label: 'Net APR (annualized)',
      value: fmtPct(m.netAprPct, 0),
      cls: netClass,
      sub: `${fmtPct(m.totalReturnPct, 2)} over ${m.daysHeld.toFixed(0)}d`,
      tone: signClass(m.netAprPct),
    },
    {
      label: 'Fees earned',
      value: fmtFullUsd(m.grossFeesUsd),
      cls: m.grossFeesUsd > 0 ? 'pos' : '',
      sub: `${fmtPct(m.grossFeeAprPct, 1)} gross fee APR`,
      tone: '',
    },
    {
      label: 'Impermanent loss',
      value: fmtFullUsd(m.ilUsd),
      cls: 'neg',
      sub: `${fmtPct(m.ilPct, 2)} vs HODL`,
      tone: 'neg-text',
    },
    {
      label: 'Price P&L (beta)',
      value: fmtFullUsd(m.pricePnlUsd),
      cls: m.pricePnlUsd >= 0 ? 'pos' : 'neg',
      sub: `price ${fmtPct(m.priceChangePct, 1)} over lookback`,
      tone: signClass(m.pricePnlUsd),
    },
    {
      label: 'Time in range',
      value: `${m.timeInRangePct.toFixed(0)}%`,
      cls: m.timeInRangePct >= 50 ? 'pos' : '',
      sub: `${plan.params.bars} ${plan.params.timeframe} bars · vol ${m.realizedVolAnnualPct.toFixed(0)}%`,
      tone: m.timeInRangePct >= 50 ? 'pos-text' : 'warn-text',
    },
    {
      label: 'Risk grade',
      value: m.riskGrade,
      cls: m.riskScore >= 72 ? 'pos' : m.riskScore >= 58 ? '' : 'neg',
      sub: `${m.riskScore}/100 · slippage ${fmtFullUsd(m.slippageUsd)}`,
      tone: '',
    },
  ];
  $('#kpis').innerHTML = cards.map((c) => `
    <div class="kpi ${c.cls}">
      <span class="kpi-label">${c.label}</span>
      <strong class="kpi-value ${c.tone}">${c.value}</strong>
      <div class="kpi-sub">${c.sub}</div>
    </div>`).join('');
}

function renderPosition(plan) {
  const p = plan.position;
  const rows = [
    ['Entry → exit price', `${fmtNumPrice(plan.params.entryPrice)} → ${fmtNumPrice(plan.params.exitPrice)} ${plan.pool.quoteSymbol}`],
    [`${plan.pool.baseSymbol} at entry`, p.amountBase.toLocaleString('en-US', { maximumFractionDigits: 4 })],
    [`${plan.pool.quoteSymbol} at entry`, p.amountQuote.toLocaleString('en-US', { maximumFractionDigits: 2 })],
    ['Initial base weight', `${p.initialBasePct.toFixed(1)}%`],
    ['Liquidity L', p.liquidity.toFixed(2)],
    ['Held', `${plan.metrics.daysHeld.toFixed(1)}d · ${plan.params.bars} ${plan.params.timeframe} bars`],
  ];
  $('#position-panel').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#data-source').textContent = `${plan.data.ohlcvBars} OHLCV bars · ${plan.data.tradesSampled} recent trades sampled · fetched ${new Date(plan.data.fetchedAt).toLocaleTimeString('en-US')} · ${plan.data.source}`;
}

/* ------------------------------- charts --------------------------------- */

const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_W = 900;
const CHART_H = 268;
const PAD = { top: 16, right: 18, bottom: 26, left: 58 };

function scaleLinear(domain, range) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (v) => r0 + (v - d0) * k;
}

function axisTicks(min, max, count = 4) {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [min];
  const step = span / count;
  return Array.from({ length: count + 1 }, (_, i) => min + step * i);
}

function chartBase(xDomain, yDomain, yFormat) {
  const w = CHART_W;
  const h = CHART_H;
  const plotW = w - PAD.left - PAD.right;
  const plotH = h - PAD.top - PAD.bottom;
  const x = scaleLinear(xDomain, [PAD.left, PAD.left + plotW]);
  const y = scaleLinear(yDomain, [PAD.top + plotH, PAD.top]);
  let grid = '';
  for (const tick of axisTicks(yDomain[0], yDomain[1], 4)) {
    const yy = y(tick);
    grid += `<line class="grid-line" x1="${PAD.left}" x2="${w - PAD.right}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}"/>`;
    grid += `<text class="axis-label" x="${PAD.left - 8}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${yFormat(tick)}</text>`;
  }
  return { x, y, grid, plotW, plotH };
}

function renderPriceChart(plan) {
  const host = $('#chart-price');
  const curve = plan.curve;
  if (!curve.length) return;
  const lower = plan.params.range.lower;
  const upper = plan.params.range.upper;
  const prices = curve.map((p) => p.price);
  const isFull = plan.params.range.mode === 'full';
  const yMin = (isFull ? Math.min(...prices) : Math.min(...prices, lower)) * 0.97;
  const yMax = (isFull ? Math.max(...prices) : Math.max(...prices, upper)) * 1.03;
  const xDomain = [curve[0].t, curve[curve.length - 1].t];
  const { x, y, grid } = chartBase(xDomain, [yMin, yMax], (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v >= 1 ? v.toFixed(2) : v.toPrecision(3)));

  const plotTop = PAD.top;
  const plotBottom = CHART_H - PAD.bottom;
  const bandTop = isFull ? plotTop : Math.max(plotTop, y(upper));
  const bandBottom = isFull ? plotBottom : Math.min(plotBottom, y(lower));
  const n = curve.length;
  const barY = CHART_H - PAD.bottom + 6;
  const barH = 4;

  // In-range / out-of-range state bar under the plot.
  const colW = (CHART_W - PAD.left - PAD.right) / Math.max(n - 1, 1);
  let stateBar = '';
  for (let i = 0; i < n; i++) {
    const frac = curve[i].inRange;
    const color = frac >= 0.5 ? 'rgba(47,227,182,0.85)' : 'rgba(255,198,92,0.55)';
    stateBar += `<rect x="${(x(curve[i].t) - colW / 2).toFixed(1)}" y="${barY}" width="${(colW + 0.4).toFixed(1)}" height="${barH}" fill="${color}"/>`;
  }

  const path = curve.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.price).toFixed(1)}`).join(' ');
  const area = `${path} L${x(curve[n - 1].t).toFixed(1)},${CHART_H - PAD.bottom} L${x(curve[0].t).toFixed(1)},${CHART_H - PAD.bottom} Z`;
  const entryY = y(plan.params.entryPrice);

  const xLabels = [0, Math.floor(n / 2), n - 1].map((i) => {
    const px = x(curve[i].t);
    const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    return `<text class="axis-label" x="${px.toFixed(1)}" y="${CHART_H - 8}" text-anchor="${anchor}">${dateFmt.format(new Date(curve[i].t * 1000))}</text>`;
  }).join('');

  const last = curve[n - 1];
  host.innerHTML = `
    <svg viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none" role="img" aria-label="Pool price with LP range band">
      <defs>
        <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#dfe9f6" stop-opacity="0.10"/>
          <stop offset="100%" stop-color="#dfe9f6" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${grid}
      <rect x="${PAD.left}" y="${bandTop.toFixed(1)}" width="${CHART_W - PAD.left - PAD.right}" height="${Math.max(1, bandBottom - bandTop).toFixed(1)}"
            fill="rgba(47,227,182,0.075)" stroke="rgba(47,227,182,0.38)" stroke-dasharray="4 4"/>
      <text class="axis-label" x="${CHART_W - PAD.right - 4}" y="${(bandTop - 5).toFixed(1)}" text-anchor="end" fill="#4fd9ba">${isFull ? 'full range' : `upper ${fmtNumPrice(upper)} ${plan.pool.quoteSymbol}`}</text>
      <text class="axis-label" x="${CHART_W - PAD.right - 4}" y="${(bandBottom + 12).toFixed(1)}" text-anchor="end" fill="#4fd9ba">${isFull ? '' : `lower ${fmtNumPrice(lower)} ${plan.pool.quoteSymbol}`}</text>
      <line x1="${PAD.left}" x2="${CHART_W - PAD.right}" y1="${entryY.toFixed(1)}" y2="${entryY.toFixed(1)}" stroke="#4a5b72" stroke-dasharray="2 6"/>
      <text class="axis-label" x="${PAD.left + 4}" y="${(entryY - 4).toFixed(1)}" text-anchor="start" fill="#7d8ea6">entry ${fmtNumPrice(plan.params.entryPrice)}</text>
      <path d="${area}" fill="url(#priceFill)"/>
      <path d="${path}" fill="none" stroke="#e6eef9" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(last.t).toFixed(1)}" cy="${y(last.price).toFixed(1)}" r="3" fill="#e6eef9"/>
      ${stateBar}
      ${xLabels}
    </svg>
    <div class="chart-tip" id="tip-price" hidden></div>`;

  attachHover(host, '#tip-price', curve, (pt) => {
    const inR = pt.inRange >= 0.5;
    return `<b>${dateTimeFmt.format(new Date(pt.t * 1000))}</b><br/>Price ${fmtNumPrice(pt.price)} ${plan.pool.quoteSymbol}<br/>
      <span style="color:${inR ? 'var(--teal)' : 'var(--amber)'}">${inR ? 'in range' : 'out of range'}</span>`;
  }, (pt) => ({ x: x(pt.t), y: y(pt.price) }), CHART_W);
}

function renderPnlChart(plan) {
  const host = $('#chart-pnl');
  const curve = plan.curve;
  if (!curve.length) return;
  const net = curve.map((p) => p.equity - plan.params.capitalUsd);
  const all = [...curve.map((p) => p.feesCum), ...curve.map((p) => p.il), ...net];
  const yMin = Math.min(...all, 0) * 1.08;
  const yMax = Math.max(...all, 0) * 1.08;
  const xDomain = [curve[0].t, curve[curve.length - 1].t];
  const { x, y, grid } = chartBase(xDomain, [yMin, yMax], (v) => fmtUsd(v, 0));

  const line = (vals, color, width = 1.8) => {
    const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(curve[i].t).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"/>`;
  };
  const zeroY = y(0);

  const xLabels = [0, Math.floor(curve.length / 2), curve.length - 1].map((i) => {
    const px = x(curve[i].t);
    const anchor = i === 0 ? 'start' : i === curve.length - 1 ? 'end' : 'middle';
    return `<text class="axis-label" x="${px.toFixed(1)}" y="${CHART_H - 8}" text-anchor="${anchor}">${dateFmt.format(new Date(curve[i].t * 1000))}</text>`;
  }).join('');

  host.innerHTML = `
    <svg viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none" role="img" aria-label="Cumulative fees, impermanent loss and net PnL">
      ${grid}
      <line x1="${PAD.left}" x2="${CHART_W - PAD.right}" y1="${zeroY.toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="#33445c" stroke-dasharray="3 4"/>
      ${line(curve.map((p) => p.feesCum), '#2fe3b6')}
      ${line(curve.map((p) => p.il), '#ff6b6b')}
      ${line(net, '#b394ff', 2.1)}
      ${xLabels}
    </svg>
    <div class="chart-tip" id="tip-pnl" hidden></div>`;

  attachHover(host, '#tip-pnl', curve, (pt, i) => `
      <b>${dateTimeFmt.format(new Date(pt.t * 1000))}</b><br/>
      <span style="color:#2fe3b6">fees ${fmtFullUsd(pt.feesCum)}</span><br/>
      <span style="color:#ff6b6b">IL ${fmtFullUsd(pt.il)}</span><br/>
      <span style="color:#b394ff">net ${fmtFullUsd(pt.equity - plan.params.capitalUsd)}</span>`,
    (pt) => ({ x: x(pt.t), y: y(pt.feesCum) }), CHART_W);
}

function attachHover(host, tipSel, points, html, pos, vbWidth) {
  const svg = host.querySelector('svg');
  const tip = host.querySelector(tipSel);
  if (!svg || !tip) return;
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / rect.width) * vbWidth;
    // nearest point by index (points are evenly indexed in x)
    const plotW = CHART_W - PAD.left - PAD.right;
    const ratio = Math.min(1, Math.max(0, (px - PAD.left) / plotW));
    const idx = Math.round(ratio * (points.length - 1));
    const pt = points[idx];
    if (!pt) return;
    const p = pos(pt, idx);
    const leftPct = (p.x / vbWidth) * 100;
    tip.innerHTML = html(pt, idx);
    tip.style.left = `${Math.min(94, Math.max(6, leftPct))}%`;
    tip.style.top = `${(p.y / CHART_H) * 100}%`;
    tip.hidden = false;
  };
  svg.addEventListener('mousemove', move);
  svg.addEventListener('mouseleave', () => { tip.hidden = true; });
}

/* ------------------------------- other panels --------------------------- */

function renderStress(plan) {
  const rows = plan.stress.map((r) => {
    const base = r.movePct === 0;
    const cls = base ? 'base' : '';
    return `<tr class="${cls}">
      <td class="${r.movePct > 0 ? 'pos-text' : r.movePct < 0 ? 'neg-text' : ''}">${r.movePct > 0 ? '+' : ''}${r.movePct}%</td>
      <td>${fmtNumPrice(r.price)} ${esc(plan.pool.quoteSymbol)}</td>
      <td>${fmtFullUsd(r.positionValue)}</td>
      <td class="muted">${fmtFullUsd(r.hodlValue)}</td>
      <td class="${signClass(r.ilUsd)}">${fmtFullUsd(r.ilUsd)}</td>
      <td class="pos-text">${fmtFullUsd(r.feesUsd)}</td>
      <td class="${signClass(r.netPnlUsd)}">${fmtFullUsd(r.netPnlUsd)}</td>
      <td class="${signClass(r.netPct)}">${fmtPct(r.netPct, 1)}</td>
    </tr>`;
  }).join('');
  $('#stress-table').querySelector('tbody').innerHTML = rows;
}

function renderScan(plan) {
  const rows = plan.rangeScan || [];
  if (!rows.length) return;
  const best = rows.find((r) => r.best);
  $('#scan-best').textContent = best ? `best: ${best.label}` : '—';
  const current = plan.params.range.mode === 'full' ? null : plan.params.range.widthPct;
  $('#scan-table').querySelector('tbody').innerHTML = rows.map((r) => {
    const isCurrent = (r.widthPct ?? null) === current;
    return `<tr class="${r.best ? 'base' : ''}">
      <td>${esc(r.label)}${isCurrent ? '<span class="best-tag">CURRENT</span>' : ''}${r.best ? '<span class="best-tag">BEST</span>' : ''}</td>
      <td class="muted">${fmtPrice(r.lower)} / ${fmtPrice(r.upper)}</td>
      <td class="pos-text">${fmtFullUsd(r.feesUsd)}</td>
      <td class="${signClass(r.ilUsd)}">${fmtFullUsd(r.ilUsd)}</td>
      <td>${r.timeInRangePct.toFixed(0)}%</td>
      <td class="${signClass(r.netAprPct)}"><strong>${fmtPct(r.netAprPct, 0)}</strong></td>
    </tr>`;
  }).join('');
}

function renderRisk(plan) {
  const m = plan.metrics;
  const gradeCls = `g-${m.riskGrade}`;
  const notes = m.riskNotes.length
    ? `<ul class="risk-notes">${m.riskNotes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
    : `<ul class="risk-notes"><li>No structural red flags in this lookback.</li></ul>`;
  $('#risk-panel').innerHTML = `
    <div class="risk">
      <div class="risk-grade ${gradeCls}">${m.riskGrade}</div>
      <div class="risk-meta">
        <div class="risk-score">${m.riskScore}<span class="muted"> / 100</span></div>
        <div class="muted" style="font-size:11.5px">vol ${m.realizedVolAnnualPct.toFixed(0)}% · max DD ${m.maxDrawdownPct.toFixed(1)}%</div>
        <div class="bar"><i style="width:${Math.max(2, m.riskScore)}%"></i></div>
      </div>
    </div>
    ${notes}`;
}

function renderFeeModel(plan) {
  const f = plan.feeModel;
  const feePct = (f.feeRate * 100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  const rows = [
    ['Fee tier', `${feePct}%`],
    ['Fee source', f.feeSource],
    ['Capital / TVL', `${(f.tvlShare * 100).toFixed(3)}%`],
    ['Range density ×', `${f.densityMultiple.toFixed(2)}×`],
    ['Effective fee share', `${(f.feeShare * 100).toFixed(3)}%`],
    ['Slippage (entry + exit)', fmtFullUsd(plan.metrics.slippageUsd)],
    ['Rebalances', String(plan.metrics.rebalances)],
  ];
  $('#fee-model').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  $('#fee-notes').textContent = f.notes.join(' · ');
}

function renderOnchain(plan) {
  const o = plan.onchain;
  const rows = [];
  rows.push(['Pool program', o.pool?.programName ? `${o.pool.programName}` : 'unverified', Boolean(o.pool?.programName)]);
  if (o.pool) rows.push(['Slot', String(o.pool.slot), true]);
  if (o.base) rows.push([`${plan.pool.baseSymbol} mint`, `${o.base.decimals} dec · ${o.base.isToken2022 ? 'Token-2022' : 'SPL'}`, true]);
  if (o.quote) rows.push([`${plan.pool.quoteSymbol} mint`, `${o.quote.decimals} dec · ${o.quote.isToken2022 ? 'Token-2022' : 'SPL'}`, true]);
  if (o.base) {
    const supply = Number(o.base.supply) / Math.pow(10, o.base.decimals);
    rows.push([`${plan.pool.baseSymbol} supply`, supply > 0 ? fmtCompact(supply) : 'native mint', supply > 0]);
  }
  if (o.base) rows.push([`${plan.pool.baseSymbol} mint auth`, o.base.mintAuthority ? 'active' : 'none', !o.base.mintAuthority]);
  if (o.pool?.whirlpool) {
    rows.push(['Fee_rate (onchain)', `${o.pool.whirlpool.feeRateBps} bps · tick ${o.pool.whirlpool.tickSpacing}`, true]);
  }
  if (o.pool?.dlmm) {
    rows.push(['DLMM base factor', `${o.pool.dlmm.baseFactor} · bin ${o.pool.dlmm.binStep ?? '—'}`, Boolean(o.pool.dlmm.binStep)]);
  }

  $('#onchain-panel').innerHTML = `
    <div class="chain-list">
      ${rows.map(([k, v, ok]) => `<div class="chain-row"><span>${esc(k)}</span><code class="${ok ? 'chain-ok' : 'chain-bad'}">${esc(v)}</code></div>`).join('')}
    </div>
    <p class="verify-note">${o.verified ? '✓ Pool and both mints decoded from mainnet RPC' : '⚠ Some onchain reads failed — figures rely on CoinGecko only'}${o.notes.length ? ` · ${esc(o.notes[0])}` : ''}</p>`;
}

function renderWarnings(plan) {
  const warnings = plan.data.warnings || [];
  const panel = $('#warn-panel');
  if (!warnings.length) { panel.hidden = true; return; }
  panel.hidden = false;
  $('#warn-list').innerHTML = warnings.map((w) => `<li>${esc(w)}</li>`).join('');
}

function renderCompare(cmp) {
  const rows = cmp.rows || [];
  const best = rows.filter((r) => !r.error).sort((a, b) => b.netAprPct - a.netAprPct)[0];
  $('#compare-count').textContent = `${rows.length} venues · ${cmp.candidates} pools scanned`;

  if (!rows.length) {
    $('#compare-table').querySelector('tbody').innerHTML = `<tr><td colspan="10" class="muted">No comparable pools found.</td></tr>`;
    return;
  }
  $('#compare-table').querySelector('tbody').innerHTML = rows.map((r) => {
    const p = r.pool;
    if (r.error) {
      return `<tr><td class="name"><div class="venue"><b>${esc(p.dexLabel)}</b><span>${esc(p.address.slice(0, 8))}…</span></div></td>
        <td colspan="9" class="muted" style="text-align:left">${esc(r.error)}</td></tr>`;
    }
    const isBest = best && r === best;
    const feePctC = (r.feeRate * 100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
    return `<tr>
      <td class="name">
        <div class="venue">
          <b>${esc(p.dexLabel)}${isBest ? '<span class="best-tag">BEST NET</span>' : ''}</b>
          <span>${esc(p.name)} · ${esc(p.address.slice(0, 6))}…${esc(p.address.slice(-4))}</span>
        </div>
      </td>
      <td>${fmtUsd(r.tvlUsd)}</td>
      <td>${fmtUsd(r.volume24hUsd)}</td>
      <td>${feePctC}% <span class="muted">${esc(r.feeSource === 'onchain' ? '⛓' : r.feeSource === 'dex-api' ? 'api' : 'est')}</span></td>
      <td class="${r.grossFeeAprPct > 0 ? 'pos-text' : ''}">${fmtPct(r.grossFeeAprPct, 1)}</td>
      <td class="${r.ilPct < 0 ? 'neg-text' : 'pos-text'}">${fmtPct(r.ilPct, 1)}</td>
      <td>${r.timeInRangePct.toFixed(0)}%</td>
      <td>${fmtFullUsd(r.slippageUsd)}</td>
      <td class="${signClass(r.netAprPct)}"><strong>${fmtPct(r.netAprPct, 0)}</strong></td>
      <td><span class="badge-grade g-${r.riskGrade}">${r.riskGrade}</span></td>
    </tr>`;
  }).join('');
}

/* ------------------------------- actions -------------------------------- */

$('#run-btn').addEventListener('click', () => run({ reusePool: Boolean(state.poolAddress) }));
$('#custom-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#custom-query').value.trim();
  if (!q) return;
  state.poolAddress = null;
  $$('#pair-chips .chip').forEach((c) => c.setAttribute('aria-pressed', 'false'));
  run({ query: q });
});
$('#lookback').addEventListener('change', () => { state.lookback = Number($('#lookback').value); if (state.plan) run({ reusePool: true }); });
$('#capital').addEventListener('change', () => { if (state.plan) run({ reusePool: true }); });
$('#refresh-compare').addEventListener('click', () => refreshCompare());

$('#blink-copy').addEventListener('click', async () => {
  const url = `${location.origin}/api/actions/lp-plan`;
  try { await navigator.clipboard.writeText(url); $('#blink-copy').textContent = 'copied ✓'; setTimeout(() => { $('#blink-copy').textContent = 'Copy action URL'; }, 1400); } catch { /* ignore */ }
});

$('#blink-btn').addEventListener('click', async () => {
  if (!state.plan) return;
  const out = $('#blink-out');
  out.hidden = false;
  out.textContent = 'Building unsigned memo transaction…';
  try {
    const res = await api('/api/actions/lp-plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        account: DEMO_ACCOUNT,
        pool: state.plan.pool.address,
        rangePct: state.rangePct === 0 ? 'full' : state.rangePct,
        capitalUsd: state.capital,
        lookbackDays: state.lookback,
      }),
    });
    out.textContent = [
      `plan hash : ${res.planHash}`,
      `message   : ${res.message}`,
      `fee payer : ${res.decoded?.feePayer ?? ''}`,
      `memo      : ${res.decoded?.memo ?? ''}`,
      `tx bytes  : ${Math.floor((res.transaction?.length || 0) * 0.75)} (base64 ${res.transaction?.length || 0} chars)`,
      '',
      res.transaction,
    ].join('\n');
  } catch (err) {
    out.textContent = `Failed: ${err.message}`;
  }
});

boot();
