/**
 * JINI MT5 Bridge — shared types.
 *
 * Canonical instrument/timeframe vocabulary for the XM MT5 relay. This module
 * is intentionally free of runtime imports so it can be used by the server,
 * tests, and any future shadow-comparison tooling.
 */

export type Mt5Instrument = 'XAUUSD' | 'BTCUSDT';

/** Timeframes physically pushed by the EA. Derived frames are resampled later. */
export type Mt5WireTimeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export const MT5_WIRE_TIMEFRAMES: readonly Mt5WireTimeframe[] = [
  'M1',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
  'D1',
] as const;

export const MT5_TIMEFRAME_PERIOD_SEC: Record<Mt5WireTimeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};

export type Mt5CandleState = 'OPEN' | 'CLOSED';

/**
 * Feed lifecycle status.
 * - UNAVAILABLE: no validated push has ever been received.
 * - STALE: last heartbeat older than the configured threshold.
 * - LIVE: heartbeat fresh, but candles are NOT yet trusted as primary source.
 * - LIVE_VALIDATED: heartbeat fresh AND Phase 5 validation passed.
 * - ERROR: the latest push failed validation.
 */
export type Mt5FeedStatus = 'UNAVAILABLE' | 'STALE' | 'LIVE' | 'LIVE_VALIDATED' | 'ERROR';

export interface RawMt5Candle {
  timeframe?: unknown;
  time?: unknown;
  open?: unknown;
  high?: unknown;
  low?: unknown;
  close?: unknown;
  tickVolume?: unknown;
  realVolume?: unknown;
  state?: unknown;
}

export interface NormalizedMt5Candle {
  timeframe: Mt5WireTimeframe;
  /** UTC clock-aligned bucket start (unix seconds). */
  bucketTimeSec: number;
  /** Original MT5 server-time bucket start before UTC normalization. */
  brokerTimeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tickVolume: number | null;
  realVolume: number | null;
  state: Mt5CandleState;
}

export interface NormalizedMt5Tick {
  bid: number;
  ask: number;
  spread: number;
  timeUtcSec: number | null;
  source: string;
}

export interface NormalizedMt5Depth {
  available: boolean;
  totalBidQty: number;
  totalAskQty: number;
  topBidPrice: number | null;
  topAskPrice: number | null;
}

export interface ValidatedMt5Push {
  instrument: Mt5Instrument;
  sourceSymbol: string;
  sourceName: string;
  bridgeVersion: string;
  serverTimeUtcSec: number;
  serverUtcOffsetSec: number;
  tick: NormalizedMt5Tick | null;
  candles: NormalizedMt5Candle[];
  depth: NormalizedMt5Depth | null;
  warnings: string[];
}

export interface Mt5ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  value: ValidatedMt5Push | null;
}

export interface StoredMt5Candle {
  instrument: Mt5Instrument;
  timeframe: Mt5WireTimeframe;
  bucketTimeSec: number;
  brokerTimeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tickVolume: number | null;
  realVolume: number | null;
  state: Mt5CandleState;
  sourceSymbol: string;
  receivedAtIso: string;
  updatedAtIso: string;
}

export interface Mt5FeedState {
  instrument: Mt5Instrument;
  sourceSymbol: string | null;
  sourceName: string | null;
  bridgeVersion: string | null;
  serverUtcOffsetSec: number | null;
  lastPushAtIso: string | null;
  lastTickAtIso: string | null;
  lastCandleAtIso: string | null;
  status: Mt5FeedStatus;
  lastError: string | null;
  updatedAtIso: string;
}

export interface Mt5StatusSummary {
  instrument: Mt5Instrument;
  status: Mt5FeedStatus;
  connected: boolean;
  sourceSymbol: string | null;
  sourceName: string | null;
  bridgeVersion: string | null;
  serverUtcOffsetSec: number | null;
  lastPushAtIso: string | null;
  lastTickAtIso: string | null;
  lastCandleAtIso: string | null;
  ageSec: number | null;
  staleThresholdSec: number;
  lastError: string | null;
  candleCounts: Record<Mt5WireTimeframe, number>;
}
