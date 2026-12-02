/**
 * JINI MT5 Bridge — time normalization.
 *
 * MT5 candle and tick timestamps are expressed in *broker server time*, not
 * UTC. The EA sends `serverUtcOffsetSec = TimeTradeServer() - TimeGMT()` with
 * every push, which already accounts for the broker's DST rules. We subtract
 * that offset to obtain UTC and then align to UTC clock buckets.
 *
 * These are pure functions (no Node/browser deps) so they can be unit tested.
 */

import {
  MT5_TIMEFRAME_PERIOD_SEC,
  type Mt5CandleState,
  type Mt5WireTimeframe,
} from './types';

/** Absolute epoch in seconds, or null when the value is not a usable timestamp. */
export function parseEpochSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Accept seconds or milliseconds.
    const sec = Math.abs(value) >= 1e12 ? value / 1000 : value;
    return Math.floor(sec);
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n)) return null;
      return Math.floor(Math.abs(n) >= 1e12 ? n / 1000 : n);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
  }
  return null;
}

/** Normalize a broker offset (seconds east of UTC) into a sane range. */
export function normalizeOffsetSeconds(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  // Broker offsets realistically range from UTC-12 to UTC+14.
  if (Math.abs(n) > 14 * 3600) return null;
  return Math.trunc(n);
}

export function toUtcFromBroker(brokerSec: number, offsetSec: number): number {
  return brokerSec - offsetSec;
}

export function bucketStartSec(utcSec: number, timeframe: Mt5WireTimeframe): number {
  const period = MT5_TIMEFRAME_PERIOD_SEC[timeframe];
  return Math.floor(utcSec / period) * period;
}

export function isCandleClosed(
  bucketStart: number,
  timeframe: Mt5WireTimeframe,
  nowUtcSec: number
): boolean {
  return nowUtcSec >= bucketStart + MT5_TIMEFRAME_PERIOD_SEC[timeframe];
}

export function resolveCandleState(
  rawState: unknown,
  bucketStart: number,
  timeframe: Mt5WireTimeframe,
  nowUtcSec: number
): Mt5CandleState {
  const value = String(rawState ?? '').toUpperCase();
  if (value === 'OPEN' || value === 'CLOSED') {
    // Trust an explicit CLOSED, but never let a stale payload claim OPEN for a
    // bucket that has already elapsed.
    if (value === 'OPEN' && isCandleClosed(bucketStart, timeframe, nowUtcSec)) {
      return 'CLOSED';
    }
    return value;
  }
  return isCandleClosed(bucketStart, timeframe, nowUtcSec) ? 'CLOSED' : 'OPEN';
}

/**
 * Reject timestamps that are implausibly far in the future (clock desync,
 * wrong offset sign, etc.) or absurdly old.
 */
export function isPlausibleTimestamp(
  utcSec: number,
  timeframe: Mt5WireTimeframe,
  nowUtcSec: number,
  maxFuturePeriods = 2
): boolean {
  const period = MT5_TIMEFRAME_PERIOD_SEC[timeframe];
  const maxFuture = nowUtcSec + period * maxFuturePeriods;
  const minPast = nowUtcSec - period * 60 * 24 * 30; // 30 days of periods back
  return utcSec <= maxFuture && utcSec >= minPast;
}

export function ageSeconds(iso: string | null | undefined, nowMs = Date.now()): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.round((nowMs - parsed) / 1000));
}
