import { config, DEX_LABELS, PAIR_PRESETS } from '../config.js';
import { cached } from '../lib/cache.js';
import { fetchJson, withQuery, UpstreamError } from '../lib/http.js';
import type { OhlcvBar, PoolSnapshot, TokenMeta } from '../types.js';

interface CgRelationship {
  data?: { id?: string; type?: string };
}

interface RawPoolAttributes {
  address?: string;
  name?: string;
  base_token_price_usd?: string;
  quote_token_price_usd?: string;
  base_token_price_quote_token?: string;
  quote_token_price_base_token?: string;
  reserve_in_usd?: string;
  fdv_usd?: string;
  pool_created_at?: string;
  price_change_percentage?: Record<string, string>;
  volume_usd?: Record<string, string>;
  transactions?: Record<string, { buys?: number; sells?: number }>;
  pool_fee_percentage?: string | null;
}

export interface RawPool {
  id: string;
  type: 'pool';
  attributes: RawPoolAttributes;
  relationships?: {
    base_token?: CgRelationship;
    quote_token?: CgRelationship;
    dex?: CgRelationship;
  };
}

function stripNetwork(id?: string): string {
  if (!id) return '';
  const i = id.indexOf('_');
  return i >= 0 ? id.slice(i + 1) : id;
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function dexLabel(dexId: string): string {
  return DEX_LABELS[dexId] ?? dexId.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** One authenticated CoinGecko call, cached by full URL. */
export async function cgGet<T>(path: string, params: Record<string, string | number | undefined> = {}, ttlMs = 60_000): Promise<T> {
  if (!config.coingeckoKey) throw new UpstreamError('COINGECKO_API_KEY is not configured', 500, '');
  const url = withQuery(`${config.coingeckoBase}${path}`, params);
  return cached(`cg:${url}`, ttlMs, () =>
    fetchJson<T>(url, {
      timeoutMs: 20_000,
      retries: 2,
      headers: { 'x-cg-pro-api-key': config.coingeckoKey },
    }),
  );
}

export function normalizePool(raw: RawPool): PoolSnapshot {
  const a = raw.attributes ?? {};
  const baseAddress = stripNetwork(raw.relationships?.base_token?.data?.id);
  const quoteAddress = stripNetwork(raw.relationships?.quote_token?.data?.id);
  const dexId = raw.relationships?.dex?.data?.id ?? '';
  const nameParts = (a.name ?? '').split(' / ');
  const baseSymbol = nameParts[0]?.trim() || baseAddress.slice(0, 4);
  const quoteSymbol = nameParts[1]?.trim() || quoteAddress.slice(0, 4);
  const tx = a.transactions?.h24;
  const feePct = numOrNull(a.pool_fee_percentage);

  const base: TokenMeta = { address: baseAddress, symbol: baseSymbol, name: baseSymbol, decimals: 0, priceUsd: numOrNull(a.base_token_price_usd) };
  const quote: TokenMeta = { address: quoteAddress, symbol: quoteSymbol, name: quoteSymbol, decimals: 0, priceUsd: numOrNull(a.quote_token_price_usd) };

  return {
    address: a.address ?? stripNetwork(raw.id),
    name: a.name ?? `${baseSymbol} / ${quoteSymbol}`,
    baseSymbol,
    quoteSymbol,
    baseAddress,
    quoteAddress,
    dexId,
    dexLabel: dexLabel(dexId),
    basePriceUsd: num(a.base_token_price_usd),
    quotePriceUsd: num(a.quote_token_price_usd),
    priceQuotePerBase: num(a.base_token_price_quote_token),
    tvlUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    volume6hUsd: num(a.volume_usd?.h6),
    volume1hUsd: num(a.volume_usd?.h1),
    tx24h: (tx?.buys ?? 0) + (tx?.sells ?? 0),
    createdAt: a.pool_created_at ?? null,
    priceChange24hPct: numOrNull(a.price_change_percentage?.h24),
    feeRate: feePct !== null ? feePct / 100 : null,
    feeSource: feePct !== null ? 'dex-api' : 'unknown',
    feeNote: feePct !== null ? 'CoinGecko pool_fee_percentage' : '',
    base,
    quote,
    url: `https://www.geckoterminal.com/solana/pools/${a.address ?? ''}`,
  };
}

/** Token metadata (decimals, supply, price, icon) from CoinGecko onchain. Cached for an hour. */
export async function getTokenMeta(address: string): Promise<TokenMeta | null> {
  try {
    const res = await cgGet<{ data: { attributes: Record<string, unknown> } }>(
      `/onchain/networks/${config.network}/tokens/${address}`,
      {},
      3_600_000,
    );
    const a = res.data?.attributes ?? {};
    return {
      address,
      symbol: String(a.symbol ?? ''),
      name: String(a.name ?? ''),
      decimals: Number(a.decimals ?? 0),
      imageUrl: (a.image_url as string) ?? null,
      coingeckoId: (a.coingecko_coin_id as string) ?? null,
      priceUsd: numOrNull(a.price_usd),
      totalSupply: a.total_supply ? String(a.total_supply) : null,
    };
  } catch {
    return null;
  }
}

export async function hydratePools(pools: PoolSnapshot[]): Promise<PoolSnapshot[]> {
  const mints = new Set<string>();
  for (const p of pools) {
    if (p.baseAddress) mints.add(p.baseAddress);
    if (p.quoteAddress) mints.add(p.quoteAddress);
  }
  const metas = new Map<string, TokenMeta | null>();
  await Promise.all([...mints].map(async (m) => metas.set(m, await getTokenMeta(m))));
  for (const p of pools) {
    const b = metas.get(p.baseAddress);
    const q = metas.get(p.quoteAddress);
    if (b) p.base = { ...b, symbol: p.baseSymbol || b.symbol, priceUsd: p.basePriceUsd };
    if (q) p.quote = { ...q, symbol: p.quoteSymbol || q.symbol, priceUsd: p.quotePriceUsd };
  }
  return pools;
}

export async function getPool(address: string): Promise<PoolSnapshot | null> {
  try {
    const res = await cgGet<{ data: RawPool }>(`/onchain/networks/${config.network}/pools/${address}`, {}, 45_000);
    if (!res.data) return null;
    return normalizePool(res.data);
  } catch {
    return null;
  }
}

export async function searchPools(query: string, page = 1): Promise<PoolSnapshot[]> {
  const res = await cgGet<{ data: RawPool[] }>(
    `/onchain/search/pools`,
    { query, network: config.network, page },
    90_000,
  );
  return (res.data ?? []).map(normalizePool);
}

export async function megafilter(opts: { dexes?: string[]; sort?: string; page?: number; volumeMin?: number } = {}): Promise<PoolSnapshot[]> {
  const res = await cgGet<{ data: RawPool[] }>(
    `/onchain/pools/megafilter`,
    {
      networks: config.network,
      dexes: opts.dexes?.join(','),
      sort: opts.sort ?? 'h24_volume_usd_desc',
      page: opts.page ?? 1,
      h24_volume_usd_min: opts.volumeMin,
    },
    120_000,
  );
  return (res.data ?? []).map(normalizePool);
}

export async function poolsForToken(token: string, sort = 'h24_volume_usd_desc'): Promise<PoolSnapshot[]> {
  const res = await cgGet<{ data: RawPool[] }>(
    `/onchain/networks/${config.network}/tokens/${token}/pools`,
    { page: 1, sort },
    90_000,
  );
  return (res.data ?? []).map(normalizePool);
}

/** Hourly or daily OHLCV, returned ascending in time. `currency=token` prices each bar in quote tokens. */
export async function getOhlcv(pool: string, timeframe: 'hour' | 'day', limit: number, currency: 'usd' | 'token' = 'usd'): Promise<OhlcvBar[]> {
  const res = await cgGet<{ data: { attributes: { ohlcv_list: number[][] } } }>(
    `/onchain/networks/${config.network}/pools/${pool}/ohlcv/${timeframe}`,
    { aggregate: 1, limit: Math.min(limit, 1000), currency },
    timeframe === 'hour' ? 300_000 : 900_000,
  );
  const list = res.data?.attributes?.ohlcv_list ?? [];
  return list
    .map((row) => ({ t: row[0], o: row[1], h: row[2], l: row[3], c: row[4], v: row[5] ?? 0 }))
    .filter((b) => b.t > 0 && b.c > 0 && b.o > 0)
    .sort((a, b) => a.t - b.t);
}

export interface TradeSample {
  ts: number;
  kind: string;
  volumeUsd: number;
  priceUsd: number;
  txHash: string;
}

export async function getRecentTrades(pool: string, minUsd = 100, limit = 100): Promise<TradeSample[]> {
  const res = await cgGet<{ data: Array<{ attributes: Record<string, string | number> }> }>(
    `/onchain/networks/${config.network}/pools/${pool}/trades`,
    { trade_volume_in_usd_greater_than: minUsd, limit },
    120_000,
  );
  return (res.data ?? []).map((t) => {
    const a = t.attributes;
    return {
      ts: Math.floor(new Date(String(a.block_timestamp)).getTime() / 1000),
      kind: String(a.kind ?? ''),
      volumeUsd: num(a.volume_in_usd),
      priceUsd: num(a.price_to_in_usd ?? a.price_from_in_usd),
      txHash: String(a.tx_hash ?? ''),
    };
  });
}

export interface PoolSearchHit {
  pool: PoolSnapshot;
  family: 'orca' | 'raydium' | 'meteora' | 'other';
}

function familyOf(dexId: string): PoolSearchHit['family'] {
  if (dexId.startsWith('orca')) return 'orca';
  if (dexId.startsWith('raydium')) return 'raydium';
  if (dexId.startsWith('meteora')) return 'meteora';
  return 'other';
}

const MAJOR_DEXES = new Set(['orca', 'raydium-clmm', 'raydium', 'raydium-cpmm', 'meteora', 'meteora-damm-v2', 'meteora-dlmm-pro']);

/** Reject LP-token pairs, wrapped duplicates and pools with no real trading. */
function isPlausiblePool(p: PoolSnapshot): boolean {
  const bad = /-|\bLP\b/i;
  if (bad.test(p.baseSymbol) || bad.test(p.quoteSymbol)) return false;
  if (p.baseAddress === p.quoteAddress) return false;
  if (p.tvlUsd > 2_000_000_000) return false;
  const turnover = p.tvlUsd > 0 ? p.volume24hUsd / p.tvlUsd : 0;
  if (turnover < 0.0002) return false;
  return p.tx24h >= 5;
}

/**
 * Resolve a user query (pair label, token symbol, token mint, or pool address) into ranked pools.
 * CoinGecko search covers all Solana pools; the megafilter fills in the deepest majors.
 */
export async function discoverPools(query: string, limit = 10): Promise<PoolSearchHit[]> {
  const q = query.trim();

  // A base58 pool address: fetch directly. A token mint: list its pools.
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q) && !PAIR_PRESETS.some((p) => p.base === q || p.quote === q)) {
    const direct = await getPool(q);
    if (direct) return [{ pool: direct, family: familyOf(direct.dexId) }];
    const tokenPools = await poolsForToken(q).catch(() => []);
    if (tokenPools.length) {
      return tokenPools
        .filter(isPlausiblePool)
        .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
        .slice(0, limit)
        .map((pool) => ({ pool, family: familyOf(pool.dexId) }));
    }
  }

  const hits: PoolSearchHit[] = [];
  const seen = new Set<string>();
  const tryAdd = (pools: PoolSnapshot[]) => {
    for (const p of pools) {
      if (seen.has(p.address)) continue;
      seen.add(p.address);
      hits.push({ pool: p, family: familyOf(p.dexId) });
    }
  };

  try {
    tryAdd(await searchPools(q));
  } catch {
    /* search is best-effort */
  }

  // If the query names one token, pull that token's pools too (search is pair-oriented).
  const symbolMatch = q.match(/^([A-Za-z0-9]{2,10})$/);
  if (symbolMatch) {
    try {
      tryAdd(await poolsForToken(symbolMatch[1].toUpperCase()));
    } catch {
      /* best-effort */
    }
  }

  if (hits.length < 4) {
    try {
      tryAdd(await megafilter({ dexes: [...MAJOR_DEXES], sort: 'h24_volume_usd_desc' }));
    } catch {
      /* best-effort */
    }
  }

  // Prefer major DEXes, deep liquidity, and pools that match the queried pair exactly.
  const tokensInQuery = q.toUpperCase().split(/[\s/_-]+/).filter((t) => t.length >= 2);
  const pairMatch = q.toUpperCase().match(/^([A-Z0-9]{2,12})\s*\/\s*([A-Z0-9]{2,12})$/);
  const scored = hits
    .filter((h) => isPlausiblePool(h.pool))
    .map((h) => {
      const p = h.pool;
      let score = Math.log10(Math.max(p.volume24hUsd, 1)) * 8 + Math.log10(Math.max(p.tvlUsd, 1)) * 4;
      if (MAJOR_DEXES.has(p.dexId)) score += 12;
      if (h.family === 'other') score -= 12;
      if (tokensInQuery.length && tokensInQuery.every((t) => p.name.toUpperCase().includes(t))) score += 25;
      if (tokensInQuery.length === 1 && p.baseSymbol.toUpperCase() === tokensInQuery[0]) score += 15;
      if (pairMatch) {
        const base = p.baseSymbol.toUpperCase();
        const quote = p.quoteSymbol.toUpperCase();
        if (base === pairMatch[1] && quote === pairMatch[2]) score += 90;
        else if (base === pairMatch[2] && quote === pairMatch[1]) score += 70;
        else if (base === pairMatch[1] || quote === pairMatch[1]) score += 5;
        else score -= 60;
      }
      return { h, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.h);

  return scored.slice(0, limit);
}
