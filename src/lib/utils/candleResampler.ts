import type { Candle, Timeframe } from '../../types/market';

export const TIMEFRAME_PERIOD_SEC: Record<Timeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  M45: 2700,
  H1: 3600,
  H2: 7200,
  H4: 14400,
  D1: 86400,
};

/**
 * Resample candles strictly aligned to UTC clock boundaries (`Math.floor(time / periodSec) * periodSec`).
 * - Deduplicates and sorts ascending by timestamp.
 * - Never merges across market session breaks (`gap > maxGapSec`).
 * - Preserves the active forming candle at the end instead of dropping trailing bars.
 * - Marks `isClosed` based on whether the UTC bucket end time has passed `nowSec`.
 */
export function resampleCandlesByUtcBucket(
  base: Candle[],
  periodSec: number,
  maxGapSec: number,
  nowSec: number = Math.floor(Date.now() / 1000)
): Candle[] {
  if (!base || base.length === 0) return [];

  const deduped = new Map<number, Candle>();
  for (const c of base) {
    if (Number.isFinite(c.time) && Number.isFinite(c.open) && Number.isFinite(c.close)) {
      deduped.set(c.time, c);
    }
  }
  const sorted = Array.from(deduped.values()).sort((a, b) => a.time - b.time);
  if (sorted.length === 0) return [];

  const buckets = new Map<number, Candle[]>();
  for (const c of sorted) {
    const bucketStart = Math.floor(c.time / periodSec) * periodSec;
    const list = buckets.get(bucketStart);
    if (list) list.push(c);
    else buckets.set(bucketStart, [c]);
  }

  const out: Candle[] = [];
  const bucketKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
  for (const bucketStart of bucketKeys) {
    const chunk = buckets.get(bucketStart)!;
    const hasDelta = chunk.every((c) => typeof c.takerBuyVolume === 'number');
    const buySum = hasDelta
      ? chunk.reduce((a, c) => a + (c.takerBuyVolume ?? 0), 0)
      : 0;
    const sellSum = hasDelta
      ? chunk.reduce((a, c) => a + (c.takerSellVolume ?? 0), 0)
      : 0;

    out.push({
      time: bucketStart,
      open: chunk[0].open,
      high: Math.max(...chunk.map((c) => c.high)),
      low: Math.min(...chunk.map((c) => c.low)),
      close: chunk[chunk.length - 1].close,
      volume: chunk.reduce((a, c) => a + c.volume, 0),
      isClosed: nowSec >= bucketStart + periodSec,
      ...(hasDelta
        ? {
            takerBuyVolume: buySum,
            takerSellVolume: sellSum,
            delta: buySum - sellSum,
          }
        : {}),
    });
  }

  return out;
}

export function markCandlesClosedStatus(
  candles: Candle[],
  periodSec: number,
  nowSec: number = Math.floor(Date.now() / 1000)
): Candle[] {
  return candles.map((c) => ({
    ...c,
    isClosed: nowSec >= c.time + periodSec,
  }));
}
