import 'dotenv/config';

function env(name: string, fallback = ''): string {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
}

export const config = {
  port: Number(env('PORT', '8787')),
  coingeckoKey: env('COINGECKO_API_KEY'),
  coingeckoBase: 'https://pro-api.coingecko.com/api/v3',
  rpcUrl: env('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com'),
  jupiterUrl: env('JUPITER_API_URL', 'https://lite-api.jup.ag/swap/v1'),
  network: 'solana',
} as const;

if (!config.coingeckoKey) {
  console.error('[RangeLedger] COINGECKO_API_KEY is missing. Copy .env.example to .env and add your key.');
}

/** Well-known Solana mints used by the pair presets. */
export const MINTS = {
  SOL: 'So11111111111111111111111111111111111111112',
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
} as const;

export interface PairPreset {
  id: string;
  label: string;
  base: string;
  quote: string;
  baseSymbol: string;
  quoteSymbol: string;
  note: string;
}

export const PAIR_PRESETS: PairPreset[] = [
  { id: 'sol-usdc', label: 'SOL / USDC', base: MINTS.SOL, quote: MINTS.USDC, baseSymbol: 'SOL', quoteSymbol: 'USDC', note: 'Deepest CLMM market on Solana' },
  { id: 'jup-usdc', label: 'JUP / USDC', base: MINTS.JUP, quote: MINTS.USDC, baseSymbol: 'JUP', quoteSymbol: 'USDC', note: 'Governance token, mid-cap' },
  { id: 'bonk-sol', label: 'BONK / SOL', base: MINTS.BONK, quote: MINTS.SOL, baseSymbol: 'BONK', quoteSymbol: 'SOL', note: 'High-turnover meme pair' },
  { id: 'wif-usdc', label: 'WIF / USDC', base: MINTS.WIF, quote: MINTS.USDC, baseSymbol: 'WIF', quoteSymbol: 'USDC', note: 'Meme pair, volatile' },
];

/** DEX labels used across the API and UI. */
export const DEX_LABELS: Record<string, string> = {
  orca: 'Orca',
  raydium: 'Raydium AMM',
  'raydium-clmm': 'Raydium CLMM',
  'raydium-cpmm': 'Raydium CPMM',
  meteora: 'Meteora DLMM',
  'meteora-dlmm-pro': 'Meteora DLMM',
  'meteora-damm-v2': 'Meteora DAMM v2',
  'meteora-dbc': 'Meteora DBC',
  pumpswap: 'PumpSwap',
  'pump-fun': 'Pump.fun',
  'pancakeswap-v3-solana': 'PancakeSwap v3',
  'saros-dlmm': 'Saros DLMM',
  'saros-amm': 'Saros AMM',
  humidifi: 'Humidifi',
  zerofi: 'ZeroFi',
  fluxbeam: 'FluxBeam',
};

/** Programs we can verify pool ownership against on Solana mainnet. */
export const PROGRAMS: Record<string, { name: string; kind: string }> = {
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { name: 'Orca Whirlpool', kind: 'clmm' },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { name: 'Raydium CLMM', kind: 'clmm' },
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': { name: 'Raydium AMM v4', kind: 'amm' },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { name: 'Raydium CPMM', kind: 'amm' },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { name: 'Meteora DLMM', kind: 'dlmm' },
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: { name: 'Meteora DAMM v2', kind: 'amm' },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { name: 'PumpSwap', kind: 'amm' },
};

/** SPL Memo program — used by the Solana Action to write the plan onchain. */
export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export const RANGE_PRESETS = [
  { id: 'p5', label: '±5%', pct: 5 },
  { id: 'p10', label: '±10%', pct: 10 },
  { id: 'p25', label: '±25%', pct: 25 },
  { id: 'p50', label: '±50%', pct: 50 },
  { id: 'full', label: 'Full range', pct: 0 },
];

export const LOOKBACKS = [7, 14, 30] as const;
export type LookbackDays = (typeof LOOKBACKS)[number];
