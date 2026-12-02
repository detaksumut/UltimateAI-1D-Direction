/**
 * JINI Stage C1 — SQLite persistence for the latest XM MT5 account/position
 * snapshot.
 *
 * Positions are stored as a full replacement snapshot. A closed position simply
 * disappears from the next snapshot, so JINI never keeps it as open. No broker
 * value is mutated here.
 */

import { getDb } from '../../localDb/database';
import type {
  Mt5AccountInfo,
  Mt5RawPosition,
} from '../../src/types/mt5Account';
import type { NormalizedAccountPush } from './validate';

export interface StoredAccountSnapshot {
  account: Mt5AccountInfo;
  positions: Mt5RawPosition[];
  sourceName: string;
  bridgeVersion: string;
  serverTimeUtcSec: number | null;
  serverUtcOffsetSec: number | null;
  capturedAtIso: string;
  lastError: string | null;
}

interface AccountSnapshotRow {
  account_login: number;
  account_server: string;
  is_demo: number;
  trade_mode: string;
  currency: string | null;
  company: string | null;
  balance: number | null;
  equity: number | null;
  margin: number | null;
  free_margin: number | null;
  margin_level_pct: number | null;
  leverage: number | null;
  trade_allowed: number;
  expert_trading_allowed: number;
  source_name: string | null;
  bridge_version: string | null;
  server_time_utc_sec: number | null;
  server_utc_offset_sec: number | null;
  captured_at_iso: string;
  account_json: string;
  positions_json: string;
  position_count: number;
  last_error: string | null;
  updated_at_iso: string;
}

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toSnapshot(row: AccountSnapshotRow): StoredAccountSnapshot {
  const account = safeParse<Mt5AccountInfo>(row.account_json, {
    login: row.account_login,
    server: row.account_server,
    company: row.company,
    isDemo: Boolean(row.is_demo),
    tradeMode: row.trade_mode as Mt5AccountInfo['tradeMode'],
    currency: row.currency ?? 'UNKNOWN',
    balance: row.balance ?? 0,
    equity: row.equity ?? 0,
    margin: row.margin ?? 0,
    freeMargin: row.free_margin ?? 0,
    marginLevelPct: row.margin_level_pct,
    leverage: row.leverage ?? 0,
    tradeAllowed: Boolean(row.trade_allowed),
    expertTradingAllowed: Boolean(row.expert_trading_allowed),
  });
  return {
    account,
    positions: safeParse<Mt5RawPosition[]>(row.positions_json, []),
    sourceName: row.source_name ?? 'XM MT5 Local Bridge',
    bridgeVersion: row.bridge_version ?? 'unknown',
    serverTimeUtcSec: row.server_time_utc_sec,
    serverUtcOffsetSec: row.server_utc_offset_sec,
    capturedAtIso: row.captured_at_iso,
    lastError: row.last_error,
  };
}

export function saveAccountSnapshot(
  push: NormalizedAccountPush,
  capturedAtIso = new Date().toISOString()
): void {
  const db = getDb();
  const account = push.account;
  db.prepare(
    `INSERT INTO mt5_account_snapshots (
       account_login, account_server, is_demo, trade_mode, currency, company,
       balance, equity, margin, free_margin, margin_level_pct, leverage,
       trade_allowed, expert_trading_allowed, source_name, bridge_version,
       server_time_utc_sec, server_utc_offset_sec, captured_at_iso,
       account_json, positions_json, position_count, last_error, updated_at_iso
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(account_login, account_server) DO UPDATE SET
       is_demo = excluded.is_demo,
       trade_mode = excluded.trade_mode,
       currency = excluded.currency,
       company = excluded.company,
       balance = excluded.balance,
       equity = excluded.equity,
       margin = excluded.margin,
       free_margin = excluded.free_margin,
       margin_level_pct = excluded.margin_level_pct,
       leverage = excluded.leverage,
       trade_allowed = excluded.trade_allowed,
       expert_trading_allowed = excluded.expert_trading_allowed,
       source_name = excluded.source_name,
       bridge_version = excluded.bridge_version,
       server_time_utc_sec = excluded.server_time_utc_sec,
       server_utc_offset_sec = excluded.server_utc_offset_sec,
       captured_at_iso = excluded.captured_at_iso,
       account_json = excluded.account_json,
       positions_json = excluded.positions_json,
       position_count = excluded.position_count,
       last_error = NULL,
       updated_at_iso = excluded.updated_at_iso`
  ).run(
    account.login,
    account.server,
    account.isDemo ? 1 : 0,
    account.tradeMode,
    account.currency,
    account.company,
    account.balance,
    account.equity,
    account.margin,
    account.freeMargin,
    account.marginLevelPct,
    account.leverage,
    account.tradeAllowed ? 1 : 0,
    account.expertTradingAllowed ? 1 : 0,
    push.sourceName,
    push.bridgeVersion,
    push.serverTimeUtcSec,
    push.serverUtcOffsetSec,
    capturedAtIso,
    JSON.stringify(account),
    JSON.stringify(push.positions),
    push.positions.length,
    capturedAtIso
  );
}

export function getAccountSnapshot(
  accountLogin: number,
  accountServer: string
): StoredAccountSnapshot | null {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT * FROM mt5_account_snapshots WHERE account_login = ? AND account_server = ?'
    )
    .get(accountLogin, accountServer) as AccountSnapshotRow | undefined;
  return row ? toSnapshot(row) : null;
}

export function getLatestAccountSnapshot(): StoredAccountSnapshot | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM mt5_account_snapshots
       ORDER BY captured_at_iso DESC, updated_at_iso DESC
       LIMIT 1`
    )
    .get() as AccountSnapshotRow | undefined;
  return row ? toSnapshot(row) : null;
}

export function listAccountSnapshots(): StoredAccountSnapshot[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM mt5_account_snapshots
       ORDER BY captured_at_iso DESC, updated_at_iso DESC`
    )
    .all() as AccountSnapshotRow[];
  return rows.map(toSnapshot);
}
