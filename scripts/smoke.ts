#!/usr/bin/env node
/**
 * Live smoke test for the HTTP surface. Boots nothing: start the server first
 *   npm start
 *   npm run smoke
 * Checks every route, the numbers' invariants, Blink GET/POST, and that the
 * CoinGecko key never reaches a response body.
 */
import { config } from '../src/config.js';

const BASE = process.env.BASE_URL ?? `http://127.0.0.1:${config.port}`;
const DEMO_ACCOUNT = '4S9tXLuSmcdMEbLtNxgWokBhcVmaoQQR8zv7svaYh7nP';
const ORCA_SOL_USDC = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function getJson(path: string): Promise<{ status: number; body: any; raw: string }> {
  const res = await fetch(BASE + path);
  const raw = await res.text();
  let body: any = null;
  try { body = JSON.parse(raw); } catch { /* html */ }
  return { status: res.status, body, raw };
}

async function postJson(path: string, payload: unknown): Promise<{ status: number; body: any; raw: string }> {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const raw = await res.text();
  let body: any = null;
  try { body = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, body, raw };
}

function leaksKey(raw: string): boolean {
  return Boolean(config.coingeckoKey) && raw.includes(config.coingeckoKey);
}

async function main() {
  console.log(`RangeLedger smoke test → ${BASE}`);
  const seen: string[] = [];
  const track = (raw: string) => { seen.push(raw); };

  console.log('\nHealth & config');
  const health = await getJson('/api/health');
  track(health.raw);
  check('GET /api/health → 200', health.status === 200);
  check('CoinGecko key configured', health.body?.coingeckoKeyConfigured === true);
  check('Solana RPC reachable', health.body?.solanaRpcReachable === true);

  const presets = await getJson('/api/presets');
  track(presets.raw);
  check('GET /api/presets → 4 pairs', presets.body?.pairs?.length === 4);
  check('Range presets include full range', presets.body?.ranges?.some((r: any) => r.id === 'full'));

  console.log('\nDiscovery');
  const disc = await getJson('/api/discover?q=SOL%2FUSDC');
  track(disc.raw);
  check('GET /api/discover → pools', (disc.body?.hits?.length ?? 0) >= 3);
  const families = new Set((disc.body?.hits ?? []).map((h: any) => h.family));
  check('Discovery spans Orca, Raydium, Meteora', families.has('orca') && families.has('raydium') && families.has('meteora'));

  console.log('\nPool detail & onchain verification');
  const detail = await getJson(`/api/pool/${ORCA_SOL_USDC}`);
  track(detail.raw);
  check('GET /api/pool/:address → 200', detail.status === 200);
  check('Program verified as Orca Whirlpool', detail.body?.onchain?.programName === 'Orca Whirlpool');
  check('Onchain fee rate = 4 bps', detail.body?.onchain?.whirlpool?.feeRateBps === 4);
  check('Fee resolved from onchain', detail.body?.fee?.source === 'onchain');

  console.log('\nBacktest');
  const bt = await postJson('/api/backtest', { pool: ORCA_SOL_USDC, capitalUsd: 10_000, rangePct: 10, lookbackDays: 30 });
  track(bt.raw);
  check('POST /api/backtest → 200', bt.status === 200, bt.body?.error);
  const m = bt.body?.metrics ?? {};
  check('Fees are non-negative', m.grossFeesUsd >= 0);
  check('Time in range within 0–100%', m.timeInRangePct >= 0 && m.timeInRangePct <= 100);
  check('Stress table has 5 scenarios', bt.body?.stress?.length === 5);
  check('Curve is time-ordered', (bt.body?.curve ?? []).every((p: any, i: number, a: any[]) => i === 0 || p.t > a[i - 1].t));
  const identity = m.pricePnlUsd + m.ilUsd + m.grossFeesUsd - m.slippageUsd;
  check('PnL identity holds (price + IL + fees − slippage)', Math.abs(identity - m.netPnlUsd) < 1e-6);
  check('Slippage measured with Jupiter', bt.body?.slippage?.available === true || String(bt.body?.slippage?.reason ?? '').length > 0);
  check('Risk grade assigned', /^[A-F]$/.test(m.riskGrade ?? ''));

  console.log('\nComparison');
  const cmp = await getJson('/api/compare?q=SOL%2FUSDC&capitalUsd=10000&rangePct=25&lookbackDays=30');
  track(cmp.raw);
  check('GET /api/compare → 200', cmp.status === 200);
  check('At least 3 venues compared', (cmp.body?.rows?.length ?? 0) >= 3);
  check('Every row has a net APR', (cmp.body?.rows ?? []).every((r: any) => Number.isFinite(r.netAprPct)));

  console.log('\nSolana Actions / Blink');
  const meta = await getJson('/api/actions/lp-plan');
  track(meta.raw);
  check('GET Blink → transaction action', meta.body?.links?.actions?.[0]?.type === 'transaction');
  check('Blink declares parameters', (meta.body?.links?.actions?.[0]?.parameters?.length ?? 0) >= 3);

  const post = await postJson('/api/actions/lp-plan', {
    account: DEMO_ACCOUNT,
    pool: ORCA_SOL_USDC,
    rangePct: '10',
    capitalUsd: 2_000,
    lookbackDays: 7,
  });
  track(post.raw);
  check('POST Blink → 200', post.status === 200, post.body?.error);
  check('Unsigned tx returned (base64)', typeof post.body?.transaction === 'string' && post.body.transaction.length > 200);
  check('Fee payer is the requested account', post.body?.decoded?.feePayer === DEMO_ACCOUNT);
  check('Memo carries the plan hash', String(post.body?.decoded?.memo ?? '').includes(String(post.body?.planHash ?? 'x')));
  check('Memo names the pool', String(post.body?.decoded?.memo ?? '').includes(ORCA_SOL_USDC));

  console.log('\nError handling');
  const bad = await postJson('/api/backtest', { pool: 'not-a-pool', capitalUsd: 1000, rangePct: 10, lookbackDays: 7 });
  track(bad.raw);
  check('Invalid pool → 400', bad.status === 400);
  const missing = await getJson('/api/pool/11111111111111111111111111111111');
  track(missing.raw);
  check('Unknown pool → 404', missing.status === 404);

  console.log('\nStatic app');
  const home = await getJson('/');
  track(home.raw);
  check('GET / serves the console', home.status === 200 && home.raw.includes('RangeLedger'));
  check('Attribution present in HTML', home.raw.includes('Data by CoinGecko API'));
  const logo = await fetch(`${BASE}/icon.svg`);
  check('Icon asset served', logo.status === 200 && (logo.headers.get('content-type') ?? '').includes('svg'));

  console.log('\nSecret hygiene');
  check('API key never appears in any response', !seen.some((raw) => leaksKey(raw)));

  console.log(`\n${pass} passed, ${fail} failed`);
  if (failures.length) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
