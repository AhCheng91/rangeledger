import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { MEMO_PROGRAM_ID } from '../config.js';
import { getLatestBlockhash } from '../services/solana.js';
import { buildPlan, PlanError } from '../services/planner.js';

export interface BlinkMeta {
  icon: string;
  title: string;
  description: string;
  label: string;
  links: {
    actions: Array<{
      type: 'transaction';
      label: string;
      href: string;
      parameters?: Array<Record<string, unknown>>;
    }>;
  };
}

export function blinkMetadata(origin: string): BlinkMeta {
  return {
    icon: `${origin}/icon.svg`,
    title: 'RangeLedger — record an LP plan',
    description:
      'Backtest a Solana concentrated-liquidity position with CoinGecko pool data, then write the plan hash, range and net-APR summary to Solana as a 0-value memo.',
    label: 'Record LP plan',
    links: {
      actions: [
        {
          type: 'transaction',
          label: 'Record plan onchain',
          href: `${origin}/api/actions/lp-plan`,
          parameters: [
            { name: 'pool', type: 'text', label: 'Solana pool address', required: true, patternDescription: 'Base58 pool address' },
            {
              name: 'rangePct',
              type: 'select',
              label: 'Range around entry',
              required: true,
              options: [
                { label: '±5%', value: '5' },
                { label: '±10%', value: '10' },
                { label: '±25%', value: '25' },
                { label: 'Full range', value: 'full' },
              ],
            },
            { name: 'capitalUsd', type: 'number', label: 'Position size (USD)', required: true, min: 50, max: 100000000 },
            {
              name: 'lookbackDays',
              type: 'select',
              label: 'Backtest lookback',
              required: true,
              options: [
                { label: '7 days', value: '7' },
                { label: '14 days', value: '14' },
                { label: '30 days', value: '30' },
              ],
            },
          ],
        },
      ],
    },
  };
}

export interface BlinkPostBody {
  account?: string;
  pool?: string;
  rangePct?: string | number;
  capitalUsd?: string | number;
  lookbackDays?: string | number;
}

export interface BlinkPostResult {
  transaction: string;
  message: string;
  planHash: string;
  summary: {
    pair: string;
    range: string;
    netAprPct: number;
    feesUsd: number;
    ilUsd: number;
    riskGrade: string;
  };
}

function planHash(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

export async function buildBlinkTransaction(body: BlinkPostBody): Promise<BlinkPostResult> {
  if (!body.account) throw new PlanError('Missing `account` (wallet public key)');
  let payer: PublicKey;
  try {
    payer = new PublicKey(body.account);
  } catch {
    throw new PlanError('`account` is not a valid Solana public key');
  }
  if (!body.pool) throw new PlanError('Missing `pool`');

  const rangeRaw = String(body.rangePct ?? '10').toLowerCase();
  const rangePct = rangeRaw === 'full' ? null : Number(rangeRaw);
  if (rangePct !== null && ![5, 10, 25, 50].includes(rangePct)) throw new PlanError('rangePct must be 5, 10, 25, 50 or full');
  const capitalUsd = Number(body.capitalUsd ?? 1000);
  const lookbackDays = Number(body.lookbackDays ?? 30);

  const plan = await buildPlan({ pool: body.pool, capitalUsd, rangePct, lookbackDays });
  const hash = planHash({
    pool: plan.pool.address,
    pair: plan.pool.name,
    capitalUsd,
    range: plan.params.range.label,
    lookbackDays,
    entry: plan.params.entryPrice,
    exit: plan.params.exitPrice,
    netAprPct: Number(plan.metrics.netAprPct.toFixed(2)),
    feesUsd: Number(plan.metrics.grossFeesUsd.toFixed(2)),
    ilUsd: Number(plan.metrics.ilUsd.toFixed(2)),
    generatedAt: plan.data.fetchedAt,
  });

  const memo = [
    'RangeLedger v1',
    `pool:${plan.pool.address}`,
    `pair:${plan.pool.name.replace(/\s/g, '')}`,
    `range:${plan.params.range.mode === 'full' ? 'full' : `${plan.params.range.widthPct}pct`}`,
    `lookback:${lookbackDays}d`,
    `capital:$${Math.round(capitalUsd)}`,
    `netAPR:${plan.metrics.netAprPct.toFixed(2)}%`,
    `fees:$${plan.metrics.grossFeesUsd.toFixed(0)}`,
    `il:${plan.metrics.ilUsd >= 0 ? '+' : '-'}$${Math.abs(plan.metrics.ilUsd).toFixed(0)}`,
    `risk:${plan.metrics.riskGrade}`,
    `hash:${hash}`,
  ].join(' | ');

  if (Buffer.byteLength(memo, 'utf8') > 560) throw new PlanError('Plan memo is too long for a single Solana memo');

  const { blockhash } = await getLatestBlockhash();
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash });
  tx.add(
    new TransactionInstruction({
      programId: new PublicKey(MEMO_PROGRAM_ID),
      keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
      data: Buffer.from(memo, 'utf8'),
    }),
  );

  const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false });

  return {
    transaction: serialized.toString('base64'),
    message: `RangeLedger plan ${hash} recorded for ${plan.pool.name} — ${plan.params.range.label}, net APR ${plan.metrics.netAprPct.toFixed(1)}%, risk ${plan.metrics.riskGrade}`,
    planHash: hash,
    summary: {
      pair: plan.pool.name,
      range: plan.params.range.label,
      netAprPct: plan.metrics.netAprPct,
      feesUsd: plan.metrics.grossFeesUsd,
      ilUsd: plan.metrics.ilUsd,
      riskGrade: plan.metrics.riskGrade,
    },
  };
}

export function decodeMemoFromTransaction(base64: string): { feePayer: string; memo: string | null; blockhash: string } {
  const tx = Transaction.from(Buffer.from(base64, 'base64'));
  const memoIx = tx.instructions.find((ix) => ix.programId.toBase58() === MEMO_PROGRAM_ID);
  return {
    feePayer: tx.feePayer?.toBase58() ?? '',
    memo: memoIx ? memoIx.data.toString('utf8') : null,
    blockhash: tx.recentBlockhash ?? '',
  };
}
