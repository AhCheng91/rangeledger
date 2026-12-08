import { Buffer } from 'node:buffer';
import { config, PROGRAMS } from '../config.js';
import { cached } from '../lib/cache.js';
import { fetchJson } from '../lib/http.js';
import type { OnchainMint, OnchainPool } from '../types.js';

interface RpcResponse<T> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { code: number; message: string };
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  const res = await fetchJson<RpcResponse<T>>(config.rpcUrl, {
    method: 'POST',
    body,
    timeoutMs: 12_000,
    retries: 2,
    headers: { 'content-type': 'application/json' },
  });
  if (res.error) throw new Error(`Solana RPC ${method}: ${res.error.message}`);
  if (res.result === undefined) throw new Error(`Solana RPC ${method}: empty result`);
  return res.result;
}

interface AccountValue {
  data: [string, string] | { program: string; parsed: unknown; space: number };
  owner: string;
  lamports: number;
  executable: boolean;
}

export async function getAccount(address: string): Promise<{ account: AccountValue; slot: number } | null> {
  const res = await rpc<{ context: { slot: number }; value: AccountValue | null }>('getAccountInfo', [
    address,
    { encoding: 'base64', commitment: 'confirmed' },
  ]);
  if (!res.value) return null;
  return { account: res.value, slot: res.context.slot };
}

function readU16(buf: Buffer, off: number): number {
  return buf.readUInt16LE(off);
}

function readU128(buf: Buffer, off: number): bigint {
  return buf.readBigUInt64LE(off) + (buf.readBigUInt64LE(off + 8) << 64n);
}

function readI32(buf: Buffer, off: number): number {
  return buf.readInt32LE(off);
}

/** Decode an Orca Whirlpool account header (Anchor layout, discriminator + known offsets). */
export function decodeWhirlpool(dataB64: string): NonNullable<OnchainPool['whirlpool']> | null {
  const buf = Buffer.from(dataB64, 'base64');
  if (buf.length < 100) return null;
  const tickSpacing = readU16(buf, 41);
  const feeRateBps = readU16(buf, 45);
  const liquidity = readU128(buf, 49);
  const sqrtPriceX64 = readU128(buf, 65);
  const tickCurrentIndex = readI32(buf, 81);
  if (!Number.isFinite(tickSpacing) || feeRateBps <= 0 || feeRateBps > 100_000) return null;
  return {
    feeRateBps: feeRateBps / 100,
    tickSpacing,
    liquidity: liquidity.toString(),
    sqrtPriceX64: sqrtPriceX64.toString(),
    tickCurrentIndex,
  };
}

const DLMM_BIN_STEPS = new Set([1, 2, 3, 4, 5, 8, 10, 15, 20, 25, 30, 40, 50, 80, 100, 125, 200, 250, 400, 500, 1000]);
const DLMM_DISCRIMINATOR = Buffer.from('210b3162b565b10d', 'hex');

/**
 * Decode Meteora DLMM static parameters from an LbPair account:
 * discriminator 8 · static params 8..36 · protocol_share @32 · base_fee_power_factor @34 ·
 * active_id @40 · variable params 40..72 · bin_step @80.
 */
export function decodeDlmm(dataB64: string): NonNullable<OnchainPool['dlmm']> | null {
  const buf = Buffer.from(dataB64, 'base64');
  if (buf.length < 120) return null;
  if (!buf.subarray(0, 8).equals(DLMM_DISCRIMINATOR)) return null;
  const baseFactor = readU16(buf, 8);
  const power = buf.readUInt8(34);
  const candidate = readU16(buf, 80);
  const binStep = DLMM_BIN_STEPS.has(candidate) ? candidate : null;
  // base_fee_rate = base_factor * bin_step * 10 * 10^power, FEE_PRECISION = 1e9 (per Meteora SDK).
  // Gross of the protocol share; the LP fee is slightly lower.
  const baseFeePct = binStep === null ? null : ((baseFactor * binStep * 10 * Math.pow(10, power)) / 1e9) * 100;
  return { baseFactor, binStep, baseFeePct };
}

/** Verify a pool account on Solana mainnet and decode what the program exposes. */
export async function verifyPoolOnchain(address: string): Promise<OnchainPool | null> {
  try {
    const got = await cached(`sol:pool:${address}`, 30_000, () => getAccount(address));
    if (!got) return null;
    const { account, slot } = got;
    const program = PROGRAMS[account.owner];
    const dataB64 = Array.isArray(account.data) ? account.data[0] : '';
    const dataLength = Array.isArray(account.data) ? Buffer.from(dataB64, 'base64').length : account.data.space;

    const pool: OnchainPool = {
      address,
      ownerProgram: account.owner,
      programName: program?.name ?? null,
      programKind: program?.kind ?? null,
      dataLength,
      lamports: account.lamports,
      slot,
    };
    if (program?.name === 'Orca Whirlpool') {
      const wp = decodeWhirlpool(dataB64);
      if (wp) pool.whirlpool = wp;
    }
    if (program?.name === 'Meteora DLMM') {
      const dlmm = decodeDlmm(dataB64);
      if (dlmm) pool.dlmm = dlmm;
    }
    return pool;
  } catch {
    return null;
  }
}

interface ParsedMintAccount {
  decimals: number;
  supply: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
}

/** Mint decimals / supply / authorities via jsonParsed RPC, with the token program recorded. */
export async function verifyMint(mint: string): Promise<OnchainMint | null> {
  try {
    return await cached(`sol:mint:${mint}`, 300_000, async () => {
      const res = await rpc<{
        context: { slot: number };
        value: { owner: string; data: { parsed: { info: ParsedMintAccount } } } | null;
      }>('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
      if (!res.value) return null;
      const info = res.value.data?.parsed?.info;
      if (!info) return null;
      return {
        mint,
        decimals: info.decimals,
        supply: info.supply,
        mintAuthority: info.mintAuthority ?? null,
        freezeAuthority: info.freezeAuthority ?? null,
        tokenProgram: res.value.owner,
        isToken2022: res.value.owner === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
      } satisfies OnchainMint;
    });
  } catch {
    return null;
  }
}

export async function getSlot(): Promise<number | null> {
  try {
    return await rpc<number>('getSlot', [{ commitment: 'confirmed' }]);
  } catch {
    return null;
  }
}

/** Latest blockhash for building an unsigned Solana Action transaction. */
export async function getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
  const res = await rpc<{ context: { slot: number }; value: { blockhash: string; lastValidBlockHeight: number } }>(
    'getLatestBlockhash',
    [{ commitment: 'confirmed' }],
  );
  return res.value;
}
