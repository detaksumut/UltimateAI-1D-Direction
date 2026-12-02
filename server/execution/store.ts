/**
 * JINI Startup Execution Guard — persistent sessions and signal ledger.
 *
 * Restarting JINI creates a NEW execution session with a NEW watermark, so
 * signals from the previous session can never be replayed. The ledger stores
 * signal IDs permanently for duplicate/replay protection.
 *
 * No order-sending function exists in this module.
 */

import { randomUUID } from 'node:crypto';
import { getDb } from '../../localDb/database';
import type {
  ExecutionGuardStatusResponse,
  ExecutionSessionInfo,
  SignalValidationInput,
  SignalValidationResult,
} from '../../src/types/executionGuard';
import { EXECUTION_GUARD_NOTE } from './guard';
import { getEmergencyStopState } from './emergency';

interface SessionRow {
  session_id: string;
  startup_watermark_utc_iso: string;
  activated_at_utc_iso: string;
  active: number;
  created_at_iso: string;
  ended_at_iso: string | null;
}

function toSession(row: SessionRow): ExecutionSessionInfo {
  return {
    sessionId: row.session_id,
    startupWatermarkUtcIso: row.startup_watermark_utc_iso,
    activatedAtUtcIso: row.activated_at_utc_iso,
    active: Boolean(row.active),
    createdAtIso: row.created_at_iso,
    endedAtIso: row.ended_at_iso,
  };
}

/**
 * Start a new execution session. All previous sessions are marked inactive so
 * no signal from an earlier session can be replayed.
 */
export function startExecutionSession(now: Date = new Date()): ExecutionSessionInfo {
  const db = getDb();
  const nowIso = now.toISOString();
  const session: ExecutionSessionInfo = {
    sessionId: randomUUID(),
    startupWatermarkUtcIso: nowIso,
    activatedAtUtcIso: nowIso,
    active: true,
    createdAtIso: nowIso,
    endedAtIso: null,
  };

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE execution_sessions
       SET active = 0, ended_at_iso = COALESCE(ended_at_iso, ?)
       WHERE active = 1`
    ).run(nowIso);
    db.prepare(
      `INSERT INTO execution_sessions (
         session_id, startup_watermark_utc_iso, activated_at_utc_iso,
         active, created_at_iso, ended_at_iso
       ) VALUES (?, ?, ?, 1, ?, NULL)`
    ).run(session.sessionId, nowIso, nowIso, nowIso);
  });
  tx();
  return session;
}

export function getActiveExecutionSession(): ExecutionSessionInfo | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM execution_sessions
       WHERE active = 1
       ORDER BY created_at_iso DESC
       LIMIT 1`
    )
    .get() as SessionRow | undefined;
  return row ? toSession(row) : null;
}

export function getLatestExecutionSession(): ExecutionSessionInfo | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM execution_sessions
       ORDER BY created_at_iso DESC
       LIMIT 1`
    )
    .get() as SessionRow | undefined;
  return row ? toSession(row) : null;
}

/**
 * Boot initialiser. This ALWAYS starts a new session, even if the previous
 * process left an "active" row behind (crash/restart). Reusing the old
 * watermark would make signals formed during the downtime look fresh.
 */
export function initializeExecutionSession(now: Date = new Date()): ExecutionSessionInfo {
  return startExecutionSession(now);
}

export function getSeenSignalIds(): string[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT signal_id FROM execution_signal_ledger')
    .all() as Array<{ signal_id: string }>;
  return rows.map((row) => row.signal_id);
}

export function getExecutedSignalIds(): string[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT signal_id FROM execution_signal_ledger WHERE status = 'EXECUTED'")
    .all() as Array<{ signal_id: string }>;
  return rows.map((row) => row.signal_id);
}

/** Remove a pre-submit ledger row when the order never reached the bridge. */
export function forgetSignalValidation(signalId: string): void {
  if (!signalId) return;
  const db = getDb();
  db.prepare('DELETE FROM execution_signal_ledger WHERE signal_id = ?').run(signalId);
}

export function hasSeenSignal(signalId: string): boolean {
  const db = getDb();
  const row = db
    .prepare('SELECT 1 AS found FROM execution_signal_ledger WHERE signal_id = ?')
    .get(signalId) as { found: number } | undefined;
  return Boolean(row);
}

/**
 * Persist a validation decision. Returns false when the signal ID already
 * exists (duplicate), true when a new ledger entry was written.
 */
export function recordSignalValidation(
  input: SignalValidationInput,
  result: SignalValidationResult
): boolean {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO execution_signal_ledger (
         signal_id, session_id, instrument, direction, event_utc_iso,
         status, code, reason, created_at_iso
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      result.signalId || input.signalId || 'UNKNOWN',
      result.sessionId ?? 'NO_SESSION',
      input.instrument,
      input.direction,
      result.eventUtcIso ?? input.eventUtcIso,
      result.status,
      result.code,
      result.reason,
      result.validatedAtUtcIso
    );
  return info.changes > 0;
}

export function getExecutionGuardStatus(
  now: Date = new Date(),
  opts: { executionEnabled?: boolean; orderSendingEnabled?: boolean } = {}
): ExecutionGuardStatusResponse {
  const executionEnabled = opts.executionEnabled ?? false;
  const orderSendingEnabled = opts.orderSendingEnabled ?? false;
  const session = getActiveExecutionSession();
  const nowIso = now.toISOString();
  const emergencyStop = getEmergencyStopState();
  if (emergencyStop.active) {
    return {
      ok: true,
      status: 'EMERGENCY_STOPPED',
      message:
        'EMERGENCY STOP AKTIF — order baru dihentikan dan antrean belum dieksekusi dibatalkan. Posisi yang sudah terbuka TIDAK ditutup.',
      session,
      serverTimeUtcIso: nowIso,
      executionEnabled,
      orderSendingEnabled: false,
      emergencyStop,
      note: EXECUTION_GUARD_NOTE,
    };
  }
  if (!session) {
    return {
      ok: false,
      status: 'NO_ACTIVE_SESSION',
      message: 'Execution session belum aktif. Sinyal lama tidak akan dieksekusi.',
      session: null,
      serverTimeUtcIso: nowIso,
      executionEnabled,
      orderSendingEnabled,
      emergencyStop,
      note: EXECUTION_GUARD_NOTE,
    };
  }
  return {
    ok: true,
    status: 'WAITING_FOR_NEW_SIGNAL',
    message: 'WAITING FOR NEW SIGNAL — hanya sinyal yang terbentuk setelah startup watermark yang boleh diproses.',
    session,
    serverTimeUtcIso: nowIso,
    executionEnabled,
    orderSendingEnabled,
    emergencyStop,
    note: EXECUTION_GUARD_NOTE,
  };
}
