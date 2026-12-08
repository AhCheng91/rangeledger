import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, LOOKBACKS, PAIR_PRESETS, RANGE_PRESETS } from './config.js';
import { cacheStats } from './lib/cache.js';
import { UpstreamError } from './lib/http.js';
import { discoverPools, getPool, hydratePools } from './services/coingecko.js';
import { buildPlan, getPoolDetail, PlanError } from './services/planner.js';
import { compareQuery } from './services/compare.js';
import { getSlot } from './services/solana.js';
import { blinkMetadata, buildBlinkTransaction, decodeMemoFromTransaction } from './actions/blink.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(cors());
app.use(express.json({ limit: '64kb' }));

function originOf(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  return `${proto}://${req.get('host')}`;
}

function numParam(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function rangeFrom(value: unknown): number | null {
  const raw = String(value ?? '10').toLowerCase();
  if (raw === 'full' || raw === '0' || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(1, Math.min(90, n));
}

app.get('/api/health', async (_req, res) => {
  const slot = await getSlot();
  res.json({
    ok: true,
    service: 'rangeledger',
    version: '1.0.0',
    coingeckoKeyConfigured: Boolean(config.coingeckoKey),
    solanaRpcReachable: slot !== null,
    slot,
    cache: cacheStats(),
    time: new Date().toISOString(),
  });
});

app.get('/api/presets', (_req, res) => {
  res.json({
    pairs: PAIR_PRESETS,
    ranges: RANGE_PRESETS,
    lookbacks: LOOKBACKS,
    capitalSteps: [1000, 5000, 10000, 50000, 100000],
  });
});

app.get('/api/discover', async (req, res, next) => {
  try {
    const q = String(req.query.q ?? 'SOL/USDC');
    const hits = await discoverPools(q, 12);
    await hydratePools(hits.map((h) => h.pool));
    res.json({
      query: q,
      hits: hits.map((h) => ({
        family: h.family,
        address: h.pool.address,
        name: h.pool.name,
        dexId: h.pool.dexId,
        dexLabel: h.pool.dexLabel,
        tvlUsd: h.pool.tvlUsd,
        volume24hUsd: h.pool.volume24hUsd,
        priceQuotePerBase: h.pool.priceQuotePerBase,
        createdAt: h.pool.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/pool/:address', async (req, res, next) => {
  try {
    const detail = await getPoolDetail(req.params.address);
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

app.post('/api/backtest', async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const plan = await buildPlan({
      pool: String(body.pool ?? ''),
      capitalUsd: numParam(body.capitalUsd, 10_000),
      rangePct: rangeFrom(body.rangePct),
      lookbackDays: numParam(body.lookbackDays, 30),
    });
    res.json(plan);
  } catch (err) {
    next(err);
  }
});

app.get('/api/compare', async (req, res, next) => {
  try {
    const result = await compareQuery({
      query: String(req.query.q ?? 'SOL/USDC'),
      capitalUsd: numParam(req.query.capitalUsd, 10_000),
      rangePct: rangeFrom(req.query.rangePct),
      lookbackDays: numParam(req.query.lookbackDays, 30),
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/* ------------------------------ Solana Actions ------------------------------ */

app.get('/api/actions/lp-plan', (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('X-Action-Version', '2.4');
  res.set('X-Blockchain-Ids', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
  res.json(blinkMetadata(originOf(req)));
});

app.post('/api/actions/lp-plan', async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const result = await buildBlinkTransaction(body);
    const decoded = decodeMemoFromTransaction(result.transaction);
    res.set('Access-Control-Allow-Origin', '*');
    res.set('X-Action-Version', '2.4');
    res.set('X-Blockchain-Ids', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
    res.json({
      type: 'transaction',
      transaction: result.transaction,
      message: result.message,
      planHash: result.planHash,
      summary: result.summary,
      decoded,
      links: {
        next: {
          type: 'post',
          href: `${originOf(req)}/api/actions/lp-plan`,
          label: 'Record another plan',
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

app.get('/actions.json', (req, res) => {
  const origin = originOf(req);
  res.json({
    rules: [
      { pathPattern: '/api/actions/*', apiPath: '/api/actions/*' },
      { pathPattern: '/', apiPath: '/' },
    ],
    origin,
  });
});

/* --------------------------------- Static --------------------------------- */

app.get('/icon.svg', (_req, res) => {
  res.type('image/svg+xml').sendFile(path.join(__dirname, '..', 'public', 'icon.svg'));
});

app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h', index: 'index.html' }));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

/* -------------------------------- Errors ---------------------------------- */

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof PlanError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof UpstreamError) {
    res.status(err.status >= 500 ? 502 : err.status).json({ error: err.message });
    return;
  }
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: err instanceof Error ? err.message : 'Request failed' });
    return;
  }
  const message = err instanceof Error ? err.message : 'Unexpected error';
  console.error('[RangeLedger]', message);
  res.status(500).json({ error: message });
});

app.listen(config.port, () => {
  console.log(`[RangeLedger] listening on http://localhost:${config.port}`);
  console.log(`[RangeLedger] CoinGecko key: ${config.coingeckoKey ? 'configured' : 'MISSING'} | RPC: ${config.rpcUrl}`);
});
