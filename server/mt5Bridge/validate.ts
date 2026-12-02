/**
 * JINI MT5 Bridge — payload validation and normalization.
 *
 * Every inbound push is untrusted. This module:
 *  - maps broker symbols (e.g. XAUUSD.m, GOLD, BTCUSD) to JINI instruments,
 *  - normalizes broker time to UTC,
 *  - validates OHLC integrity,
 *  - derives OPEN/CLOSED state,
 *  - deduplicates candles within a payload (CLOSED wins over OPEN),
 *  - never invents volume or depth that was not sent.
 */

import {
  MT5_TIMEFRAME_PERIOD_SEC,
  MT5_WIRE_TIMEFRAMES,
  type Mt5FeedStatus,
  type Mt5Instrument,
  type Mt5ValidationResult,
  type Mt5WireTimeframe,
  type NormalizedMt5Candle,
  type NormalizedMt5Depth,
  type NormalizedMt5Tick,
  type ValidatedMt5Push,
} from './types';
import {
  bucketStartSec,
  isPlausibleTimestamp,
  normalizeOffsetSeconds,
  parseEpochSeconds,
  resolveCandleState,
  toUtcFromBroker,
} from './time';

const WIRE_TF_SET = new Set<string>(MT5_WIRE_TIMEFRAMES);

export function getStaleThresholdSec(): number {
  const raw = Number(process.env.JINI_MT5_STALE_SEC);
  return Number.isFinite(raw) && raw >= 5 ? Math.trunc(raw) : 30;
}

export function getBridgeToken(): string {
  return String(process.env.JINI_MT5_BRIDGE_TOKEN || '').trim();
}

function loadSymbolMap(): Record<string, Mt5Instrument> {
  const map: Record<string, Mt5Instrument> = {};
  const raw = process.env.JINI_MT5_SYMBOL_MAP;
  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        const target = String(value ?? '').toUpperCase();
        if (target === 'XAUUSD' || target === 'BTCUSDT') {
          map[key.trim().toUpperCase()] = target;
        }
      }
    } catch {
      // Ignore malformed override JSON; fall back to heuristics below.
    }
  }
  return map;
}

/**
 * Map a broker symbol to a JINI instrument.
 * Explicit JINI_MT5_SYMBOL_MAP overrides always win; otherwise use XAU/GOLD
 * and BTC heuristics. Unknown symbols return null (never guessed).
 */
export function mapBrokerSymbol(raw: unknown): Mt5Instrument | null {
  const symbol = String(raw ?? '').trim().toUpperCase();
  if (!symbol) return null;

  const overrides = loadSymbolMap();
  if (overrides[symbol]) return overrides[symbol];

  // Also allow override keys that are prefixes/suffixes of the broker symbol.
  for (const [key, value] of Object.entries(overrides)) {
    if (key && symbol.includes(key)) return value;
  }

  if (symbol.includes('XAU') || symbol.includes('GOLD')) return 'XAUUSD';
  if (symbol.includes('BTC')) return 'BTCUSDT';
  return null;
}

const finite = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

function nonNegative(value: unknown): number | null {
  const n = finite(value);
  return n === null ? null : Math.max(0, n);
}

function normalizeTick(raw: any, offsetSec: number): { tick: NormalizedMt5Tick | null; error: string | null } {
  if (!raw || typeof raw !== 'object') return { tick: null, error: null };
  const bid = finite(raw.bid);
  const ask = finite(raw.ask);
  if (bid === null || ask === null) {
    return { tick: null, error: 'Tick ditolak: bid/ask tidak numerik.' };
  }
  if (bid <= 0 || ask <= 0) {
    return { tick: null, error: 'Tick ditolak: bid/ask harus positif.' };
  }
  if (ask < bid) {
    return { tick: null, error: 'Tick ditolak: ask < bid.' };
  }
  const spreadRaw = finite(raw.spread);
  const spread = spreadRaw !== null && spreadRaw >= 0 ? spreadRaw : ask - bid;
  const brokerTime = parseEpochSeconds(raw.time);
  const timeUtcSec = brokerTime === null ? null : toUtcFromBroker(brokerTime, offsetSec);
  return {
    tick: {
      bid,
      ask,
      spread,
      timeUtcSec,
      source: String(raw.source || 'MT5'),
    },
    error: null,
  };
}

function normalizeDepth(raw: any): NormalizedMt5Depth | null {
  if (!raw || typeof raw !== 'object' || raw.available !== true) return null;
  const totalBidQty = nonNegative(raw.totalBidQty);
  const totalAskQty = nonNegative(raw.totalAskQty);
  if (totalBidQty === null && totalAskQty === null) return null;
  return {
    available: true,
    totalBidQty: totalBidQty ?? 0,
    totalAskQty: totalAskQty ?? 0,
    topBidPrice: finite(raw.topBidPrice),
    topAskPrice: finite(raw.topAskPrice),
  };
}

interface CandleNormalizeContext {
  offsetSec: number;
  nowUtcSec: number;
  warnings: string[];
}

function normalizeCandle(
  raw: any,
  ctx: CandleNormalizeContext
): NormalizedMt5Candle | null {
  if (!raw || typeof raw !== 'object') {
    ctx.warnings.push('Candle ditolak: bukan objek.');
    return null;
  }
  const tfRaw = String(raw.timeframe ?? '').toUpperCase();
  if (!WIRE_TF_SET.has(tfRaw)) {
    ctx.warnings.push(`Candle ditolak: timeframe tidak didukung (${tfRaw || 'kosong'}).`);
    return null;
  }
  const timeframe = tfRaw as Mt5WireTimeframe;

  const brokerTime = parseEpochSeconds(raw.time);
  if (brokerTime === null) {
    ctx.warnings.push(`Candle ${timeframe} ditolak: timestamp tidak valid.`);
    return null;
  }

  const utcSec = toUtcFromBroker(brokerTime, ctx.offsetSec);
  if (!isPlausibleTimestamp(utcSec, timeframe, ctx.nowUtcSec)) {
    ctx.warnings.push(`Candle ${timeframe} ditolak: timestamp di luar rentang wajar.`);
    return null;
  }
  const bucketTimeSec = bucketStartSec(utcSec, timeframe);

  const open = finite(raw.open);
  const high = finite(raw.high);
  const low = finite(raw.low);
  const close = finite(raw.close);
  if (open === null || high === null || low === null || close === null) {
    ctx.warnings.push(`Candle ${timeframe} ditolak: OHLC tidak lengkap.`);
    return null;
  }
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0) {
    ctx.warnings.push(`Candle ${timeframe} ditolak: OHLC harus positif.`);
    return null;
  }
  const eps = 1e-9;
  if (
    high + eps < Math.max(open, close, low) ||
    low - eps > Math.min(open, close, high) ||
    high + eps < low
  ) {
    ctx.warnings.push(`Candle ${timeframe} ditolak: OHLC tidak konsisten.`);
    return null;
  }

  const state = resolveCandleState(raw.state, bucketTimeSec, timeframe, ctx.nowUtcSec);
  return {
    timeframe,
    bucketTimeSec,
    brokerTimeSec: brokerTime,
    open,
    high,
    low,
    close,
    tickVolume: nonNegative(raw.tickVolume),
    realVolume: nonNegative(raw.realVolume),
    state,
  };
}

function flattenCandles(body: any): unknown[] {
  if (Array.isArray(body?.candles)) return body.candles;
  if (body?.candles && typeof body.candles === 'object') {
    const out: unknown[] = [];
    for (const [tf, list] of Object.entries(body.candles as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item && typeof item === 'object') {
          out.push({ timeframe: tf, ...(item as Record<string, unknown>) });
        }
      }
    }
    return out;
  }
  return [];
}

function dedupeCandles(
  candles: NormalizedMt5Candle[],
  warnings: string[]
): NormalizedMt5Candle[] {
  const byKey = new Map<string, NormalizedMt5Candle>();
  for (const candle of candles) {
    const key = `${candle.timeframe}:${candle.bucketTimeSec}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, candle);
      continue;
    }
    if (existing.state === 'CLOSED' && candle.state === 'OPEN') {
      continue; // Never downgrade a closed candle back to open.
    }
    if (existing.state === 'CLOSED' && candle.state === 'CLOSED') {
      const changed =
        existing.open !== candle.open ||
        existing.high !== candle.high ||
        existing.low !== candle.low ||
        existing.close !== candle.close;
      if (changed) {
        warnings.push(`Candle ${key} dikirim ganda dengan nilai berbeda; versi terakhir dipakai.`);
      }
    }
    byKey.set(key, candle);
  }
  return Array.from(byKey.values()).sort((a, b) => a.bucketTimeSec - b.bucketTimeSec);
}

export interface ValidateOptions {
  nowUtcSec?: number;
}

export function validatePushPayload(
  body: unknown,
  options: ValidateOptions = {}
): Mt5ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const nowUtcSec = options.nowUtcSec ?? Math.floor(Date.now() / 1000);

  if (!body || typeof body !== 'object') {
    return { ok: false, errors: ['Payload bukan objek JSON.'], warnings, value: null };
  }
  const b = body as Record<string, any>;

  const symbolRaw = b.instrument ?? b.sourceSymbol ?? b.symbol;
  const instrument = mapBrokerSymbol(symbolRaw);
  if (!instrument) {
    return {
      ok: false,
      errors: [`Simbol broker tidak dikenali: ${String(symbolRaw ?? 'kosong')}.`],
      warnings,
      value: null,
    };
  }

  const offsetProvided = b.serverUtcOffsetSec !== undefined && b.serverUtcOffsetSec !== null;
  const offsetSec = normalizeOffsetSeconds(b.serverUtcOffsetSec);
  if (offsetProvided && offsetSec === null) {
    warnings.push('serverUtcOffsetSec tidak valid; asumsi UTC (offset 0).');
  }
  const effectiveOffset = offsetSec ?? 0;

  const utcTimeRaw = parseEpochSeconds(b.utcTime);
  const serverTimeRaw = parseEpochSeconds(b.serverTime);
  let serverTimeUtcSec: number;
  if (utcTimeRaw !== null) {
    serverTimeUtcSec = utcTimeRaw;
  } else if (serverTimeRaw !== null) {
    serverTimeUtcSec = toUtcFromBroker(serverTimeRaw, effectiveOffset);
  } else {
    serverTimeUtcSec = nowUtcSec;
    warnings.push('serverTime tidak dikirim; memakai waktu terima server. Feed belum tervalidasi.');
  }

  const { tick, error: tickError } = normalizeTick(b.tick, effectiveOffset);
  if (tickError) warnings.push(tickError);

  const depth = normalizeDepth(b.depth);

  const rawCandles = flattenCandles(b);
  const ctx: CandleNormalizeContext = {
    offsetSec: effectiveOffset,
    nowUtcSec: serverTimeUtcSec,
    warnings,
  };
  const normalized: NormalizedMt5Candle[] = [];
  for (const raw of rawCandles) {
    const candle = normalizeCandle(raw, ctx);
    if (candle) normalized.push(candle);
  }

  // Rejection ratio is measured before dedupe: duplicate buckets are not
  // rejected data, they are the same candle sent more than once.
  const rejectedCount = rawCandles.length - normalized.length;
  if (rawCandles.length > 0 && normalized.length === 0) {
    errors.push('Semua candle dalam payload ditolak validasi.');
  } else if (rawCandles.length > 0 && rejectedCount / rawCandles.length > 0.2) {
    errors.push(`Terlalu banyak candle ditolak (${rejectedCount}/${rawCandles.length}).`);
  }

  const candles = dedupeCandles(normalized, warnings);

  if (!tick && candles.length === 0 && rawCandles.length === 0) {
    errors.push('Payload tidak berisi tick maupun candle.');
  }

  const value: ValidatedMt5Push = {
    instrument,
    sourceSymbol: String(b.sourceSymbol || symbolRaw || instrument),
    sourceName: String(b.sourceName || 'MT5 Local Bridge'),
    bridgeVersion: String(b.bridgeVersion || 'unknown'),
    serverTimeUtcSec,
    serverUtcOffsetSec: effectiveOffset,
    tick,
    candles,
    depth,
    warnings,
  };

  return { ok: errors.length === 0, errors, warnings, value };
}

export interface FeedFreshnessInput {
  lastPushAtIso: string | null;
  hasValidatedState: boolean;
}

/** Compute feed status from heartbeat age (null-safe, testable). */
export function computeFeedStatus(
  input: FeedFreshnessInput,
  opts: { nowMs?: number; staleThresholdSec?: number } = {}
): Mt5FeedStatus {
  if (!input.lastPushAtIso) return 'UNAVAILABLE';
  const nowMs = opts.nowMs ?? Date.now();
  const threshold = opts.staleThresholdSec ?? getStaleThresholdSec();
  const parsed = Date.parse(input.lastPushAtIso);
  if (!Number.isFinite(parsed)) return 'UNAVAILABLE';
  const ageSec = (nowMs - parsed) / 1000;
  if (ageSec > threshold) return 'STALE';
  return input.hasValidatedState ? 'LIVE_VALIDATED' : 'LIVE';
}

export { MT5_TIMEFRAME_PERIOD_SEC };
