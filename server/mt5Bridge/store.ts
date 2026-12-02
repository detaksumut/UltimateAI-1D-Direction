/**
 * JINI MT5 Bridge — persistence layer.
 *
 * Candles and feed heartbeats are stored in the local SQLite database so that
 * historical OHLC survives restarts and can be audited. Nothing here invents
 * data: only values accepted by validate.ts are written.
 */

import { getDb } from '../../localDb/database';
import {
  MT5_WIRE_TIMEFRAMES,
  type Mt5FeedState,
  type Mt5FeedStatus,
  type Mt5Instrument,
  type Mt5StatusSummary,
  type Mt5WireTimeframe,
  type NormalizedMt5Candle,
  type StoredMt5Candle,
  type ValidatedMt5Push,
} from './types';
import { computeFeedStatus, getStaleThresholdSec } from './validate';

export interface UpsertResult {
  accepted: number;
  rejected: number;
}

interface FeedStateRow {
  instrument: string;
  source_symbol: string | null;
  source_name: string | null;
  bridge_version: string | null;
  server_utc_offset_sec: number | null;
  last_push_at_iso: string | null;
  last_tick_at_iso: string | null;
  last_candle_at_iso: string | null;
  status: string;
  last_error: string | null;
  validation_passed: number;
  validated_at_iso: string | null;
  updated_at_iso: string;
}

function nullNum(value: number | null | undefined): number | null {
  return value === null || value === undefined || !Number.isFinite(value) ? null : value;
}

export function upsertMt5Candles(push: ValidatedMt5Push): UpsertResult {
  if (push.candles.length === 0) return { accepted: 0, rejected: 0 };
  const db = getDb();
  const nowIso = new Date().toISOString();

  const stmt = db.prepare(
    `INSERT INTO mt5_candles (
       instrument, timeframe, bucket_time, broker_time,
       open, high, low, close,
       tick_volume, real_volume, state, source_symbol,
       received_at_iso, updated_at_iso
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(instrument, timeframe, bucket_time) DO UPDATE SET
       broker_time = excluded.broker_time,
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       tick_volume = excluded.tick_volume,
       real_volume = excluded.real_volume,
       state = excluded.state,
       source_symbol = excluded.source_symbol,
       updated_at_iso = excluded.updated_at_iso
     WHERE NOT (mt5_candles.state = 'CLOSED' AND excluded.state = 'OPEN')`
  );

  const run = db.transaction((rows: NormalizedMt5Candle[]) => {
    let accepted = 0;
    let rejected = 0;
    for (const c of rows) {
      const result = stmt.run(
        push.instrument,
        c.timeframe,
        c.bucketTimeSec,
        c.brokerTimeSec,
        c.open,
        c.high,
        c.low,
        c.close,
        c.tickVolume,
        c.realVolume,
        c.state,
        push.sourceSymbol,
        nowIso,
        nowIso
      );
      if (result.changes > 0) accepted += 1;
      else rejected += 1;
    }
    return { accepted, rejected };
  });

  return run(push.candles);
}

export function recordMt5Heartbeat(push: ValidatedMt5Push, error?: string | null): void {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const existing = getMt5FeedState(push.instrument);
  const lastPushAtIso = nowIso;
  const lastTickAtIso = push.tick ? nowIso : existing?.lastTickAtIso ?? null;
  const lastCandleAtIso = push.candles.length > 0 ? nowIso : existing?.lastCandleAtIso ?? null;
  const status: Mt5FeedStatus = error ? 'ERROR' : 'LIVE';

  db.prepare(
    `INSERT INTO mt5_feed_state (
       instrument, source_symbol, source_name, bridge_version,
       server_utc_offset_sec, last_push_at_iso, last_tick_at_iso, last_candle_at_iso,
       status, last_error, validation_passed, validated_at_iso, updated_at_iso
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT validation_passed FROM mt5_feed_state WHERE instrument = ?), 0),
               (SELECT validated_at_iso FROM mt5_feed_state WHERE instrument = ?), ?)
     ON CONFLICT(instrument) DO UPDATE SET
       source_symbol = excluded.source_symbol,
       source_name = excluded.source_name,
       bridge_version = excluded.bridge_version,
       server_utc_offset_sec = excluded.server_utc_offset_sec,
       last_push_at_iso = excluded.last_push_at_iso,
       last_tick_at_iso = excluded.last_tick_at_iso,
       last_candle_at_iso = excluded.last_candle_at_iso,
       status = excluded.status,
       last_error = excluded.last_error,
       updated_at_iso = excluded.updated_at_iso`
  ).run(
    push.instrument,
    push.sourceSymbol,
    push.sourceName,
    push.bridgeVersion,
    push.serverUtcOffsetSec,
    lastPushAtIso,
    lastTickAtIso,
    lastCandleAtIso,
    status,
    error ?? null,
    push.instrument,
    push.instrument,
    nowIso
  );
}

export function setMt5Validation(
  instrument: Mt5Instrument,
  passed: boolean,
  note?: string | null
): void {
  const db = getDb();
  const nowIso = new Date().toISOString();
  // A validation note is informational, NOT a feed error. Real errors are only
  // recorded by recordMt5Heartbeat when persistence fails.
  void note;
  db.prepare(
    `INSERT INTO mt5_feed_state (instrument, status, validation_passed, validated_at_iso, updated_at_iso)
     VALUES (?, 'UNAVAILABLE', ?, ?, ?)
     ON CONFLICT(instrument) DO UPDATE SET
       validation_passed = excluded.validation_passed,
       validated_at_iso = excluded.validated_at_iso,
       last_error = CASE WHEN excluded.validation_passed = 1 THEN NULL ELSE mt5_feed_state.last_error END,
       updated_at_iso = excluded.updated_at_iso`
  ).run(instrument, passed ? 1 : 0, passed ? nowIso : null, nowIso);
}

export function getMt5FeedState(instrument: Mt5Instrument): Mt5FeedState | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM mt5_feed_state WHERE instrument = ?')
    .get(instrument) as FeedStateRow | undefined;
  if (!row) return null;
  return {
    instrument: row.instrument as Mt5Instrument,
    sourceSymbol: row.source_symbol,
    sourceName: row.source_name,
    bridgeVersion: row.bridge_version,
    serverUtcOffsetSec: row.server_utc_offset_sec,
    lastPushAtIso: row.last_push_at_iso,
    lastTickAtIso: row.last_tick_at_iso,
    lastCandleAtIso: row.last_candle_at_iso,
    status: row.status as Mt5FeedStatus,
    lastError: row.last_error,
    updatedAtIso: row.updated_at_iso,
  };
}

export function isMt5ValidationPassed(instrument: Mt5Instrument): boolean {
  const db = getDb();
  const row = db
    .prepare('SELECT validation_passed FROM mt5_feed_state WHERE instrument = ?')
    .get(instrument) as { validation_passed: number } | undefined;
  return Boolean(row?.validation_passed);
}

interface CandleRow {
  instrument: string;
  timeframe: string;
  bucket_time: number;
  broker_time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tick_volume: number | null;
  real_volume: number | null;
  state: string;
  source_symbol: string;
  received_at_iso: string;
  updated_at_iso: string;
}

export function loadMt5Candles(
  instrument: Mt5Instrument,
  timeframe: Mt5WireTimeframe,
  limit = 300
): StoredMt5Candle[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(5000, Math.trunc(limit)));
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM mt5_candles
         WHERE instrument = ? AND timeframe = ?
         ORDER BY bucket_time DESC
         LIMIT ?
       ) ORDER BY bucket_time ASC`
    )
    .all(instrument, timeframe, safeLimit) as CandleRow[];

  return rows.map((row) => ({
    instrument: row.instrument as Mt5Instrument,
    timeframe: row.timeframe as Mt5WireTimeframe,
    bucketTimeSec: row.bucket_time,
    brokerTimeSec: row.broker_time,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    tickVolume: nullNum(row.tick_volume),
    realVolume: nullNum(row.real_volume),
    state: row.state as StoredMt5Candle['state'],
    sourceSymbol: row.source_symbol,
    receivedAtIso: row.received_at_iso,
    updatedAtIso: row.updated_at_iso,
  }));
}

export function getMt5StatusSummary(instrument: Mt5Instrument): Mt5StatusSummary {
  const state = getMt5FeedState(instrument);
  const staleThresholdSec = getStaleThresholdSec();
  const nowMs = Date.now();
  const ageSec = state?.lastPushAtIso
    ? Math.max(0, Math.round((nowMs - Date.parse(state.lastPushAtIso)) / 1000))
    : null;

  const validated = isMt5ValidationPassed(instrument);
  const status: Mt5FeedStatus = state?.lastError
    ? 'ERROR'
    : computeFeedStatus(
        { lastPushAtIso: state?.lastPushAtIso ?? null, hasValidatedState: validated },
        { nowMs, staleThresholdSec }
      );

  const db = getDb();
  const countRows = db
    .prepare(
      'SELECT timeframe, COUNT(*) AS c FROM mt5_candles WHERE instrument = ? GROUP BY timeframe'
    )
    .all(instrument) as Array<{ timeframe: string; c: number }>;
  const candleCounts = {} as Record<Mt5WireTimeframe, number>;
  for (const tf of MT5_WIRE_TIMEFRAMES) candleCounts[tf] = 0;
  for (const row of countRows) {
    if (MT5_WIRE_TIMEFRAMES.includes(row.timeframe as Mt5WireTimeframe)) {
      candleCounts[row.timeframe as Mt5WireTimeframe] = Number(row.c) || 0;
    }
  }

  return {
    instrument,
    status,
    connected: status === 'LIVE' || status === 'LIVE_VALIDATED',
    sourceSymbol: state?.sourceSymbol ?? null,
    sourceName: state?.sourceName ?? null,
    bridgeVersion: state?.bridgeVersion ?? null,
    serverUtcOffsetSec: state?.serverUtcOffsetSec ?? null,
    lastPushAtIso: state?.lastPushAtIso ?? null,
    lastTickAtIso: state?.lastTickAtIso ?? null,
    lastCandleAtIso: state?.lastCandleAtIso ?? null,
    ageSec,
    staleThresholdSec,
    lastError: state?.lastError ?? null,
    candleCounts,
  };
}
