import { cached } from '../lib/cache.js';
import { fetchJson, UpstreamError } from '../lib/http.js';
import type { FeeSource, OnchainPool, PoolSnapshot } from '../types.js';

/**
 * Fee-tier resolution. Each pool carries the best available source:
 *  - Orca: fee_rate decoded from the Whirlpool account on Solana mainnet.
 *  - Raydium: official Raydium pools API (same number the program stores in AmmConfig).
 *  - Meteora DLMM: base fee decoded from the LbPair account (dynamic variable fee excluded — conservative).
 *  - Anything else: a protocol-typical constant, flagged as modeled.
 */
export interface FeeResolution {
  rate: number;
  source: FeeSource;
  note: string;
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

async function publicJson<T>(url: string): Promise<T> {
  try {
    return await fetchJson<T>(url, { timeoutMs: 9_000, retries: 1, headers: { 'user-agent': 'RangeLedger/1.0' } });
  } catch (err) {
    if (err instanceof UpstreamError && err.status === 403) {
      return fetchJson<T>(url, { timeoutMs: 9_000, retries: 0, headers: { 'user-agent': BROWSER_UA } });
    }
    throw err;
  }
}

async function orcaApiFee(address: string): Promise<number | null> {
  try {
    const res = await cached(`orca:pool:${address}`, 300_000, () =>
      publicJson<{ data: { feeRate?: number } }>(`https://api.orca.so/v2/solana/pools/${address}`),
    );
    const rate = Number(res.data?.feeRate);
    // Orca reports feeRate in hundredths of a bip (400 = 0.04%).
    return Number.isFinite(rate) && rate > 0 ? rate / 1_000_000 : null;
  } catch {
    return null;
  }
}

async function raydiumApiFee(address: string): Promise<number | null> {
  try {
    const res = await cached(`ray:pool:${address}`, 300_000, () =>
      publicJson<{ data: Array<{ feeRate?: number }> }>(`https://api-v3.raydium.io/pools/info/ids?ids=${address}`),
    );
    const rate = Number(res.data?.[0]?.feeRate);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  } catch {
    return null;
  }
}

export async function resolveFeeRate(pool: PoolSnapshot, onchain?: OnchainPool | null): Promise<FeeResolution> {
  const dex = pool.dexId;

  if (dex === 'orca') {
    if (onchain?.whirlpool?.feeRateBps) {
      return { rate: onchain.whirlpool.feeRateBps / 10_000, source: 'onchain', note: 'Whirlpool fee_rate (onchain, gross of the protocol share)' };
    }
    const api = await orcaApiFee(pool.address);
    if (api) return { rate: api, source: 'dex-api', note: 'Orca pools API feeRate (gross)' };
    return { rate: 0.0004, source: 'modeled', note: 'Assumed 4 bps (Orca tier unavailable)' };
  }

  if (dex.startsWith('raydium')) {
    const api = await raydiumApiFee(pool.address);
    if (api) return { rate: api, source: 'dex-api', note: 'Raydium pools API feeRate (gross of protocol fee)' };
    if (dex === 'raydium') return { rate: 0.0025, source: 'protocol-constant', note: 'Raydium AMM v4 standard 25 bps' };
    return { rate: 0.0004, source: 'modeled', note: 'Assumed 4 bps (Raydium tier unavailable)' };
  }

  if (dex.startsWith('meteora')) {
    if (onchain?.dlmm?.baseFeePct) {
      return {
        rate: onchain.dlmm.baseFeePct / 100,
        source: 'onchain',
        note: `DLMM base fee ${onchain.dlmm.baseFeePct.toFixed(3)}% gross (dynamic variable fee excluded)`,
      };
    }
    return { rate: 0.0004, source: 'modeled', note: 'Assumed 4 bps DLMM base + variable' };
  }

  if (pool.feeRate && pool.feeRate > 0) {
    return { rate: pool.feeRate, source: 'dex-api', note: 'CoinGecko pool_fee_percentage' };
  }

  return { rate: 0.003, source: 'modeled', note: 'Assumed 30 bps for an unknown venue' };
}
