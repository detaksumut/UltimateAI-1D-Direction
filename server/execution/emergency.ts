/**
 * JINI EMERGENCY STOP — latched runtime switch for demo execution.
 *
 * When active:
 *  - no NEW order may be sent to MT5 (signal and manual paths are blocked),
 *  - queued/unexecuted signal reservations are marked CANCELLED,
 *  - already-open positions are NEVER closed or modified (no close path exists).
 *
 * The state is persisted in SQLite so a process restart does not silently
 * re-enable execution; the operator must explicitly resume from the UI.
 */

import { getDb } from '../../localDb/database';
import type { EmergencyStopState } from '../../src/types/executionGuard';

const STATE_KEY = 'emergency_stop';

const PENDING_LEDGER_STATUSES = ['READY_FOR_EXECUTION', 'FRESH_SIGNAL_VALIDATED'];

interface RuntimeStateRow {
  value_json: string;
}

function defaultState(): EmergencyStopState {
  return {
    active: false,
    activatedAtIso: null,
    clearedAtIso: null,
    reason: null,
  };
}

export function getEmergencyStopState(): EmergencyStopState {
  const db = getDb();
  const row = db
    .prepare('SELECT value_json FROM execution_runtime_state WHERE key = ?')
    .get(STATE_KEY) as RuntimeStateRow | undefined;
  if (!row) return defaultState();
  try {
    const parsed = JSON.parse(row.value_json) as Partial<EmergencyStopState>;
    return {
      active: parsed.active === true,
      activatedAtIso: typeof parsed.activatedAtIso === 'string' ? parsed.activatedAtIso : null,
      clearedAtIso: typeof parsed.clearedAtIso === 'string' ? parsed.clearedAtIso : null,
      reason: typeof parsed.reason === 'string' ? parsed.reason : null,
    };
  } catch {
    return defaultState();
  }
}

function saveState(state: EmergencyStopState): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO execution_runtime_state (key, value_json, updated_at_iso)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_at_iso = excluded.updated_at_iso`
  ).run(STATE_KEY, JSON.stringify(state), new Date().toISOString());
}

export function isEmergencyStopActive(): boolean {
  return getEmergencyStopState().active;
}

export interface EmergencyStopActivation {
  state: EmergencyStopState;
  cancelledSignalIds: string[];
}

/**
 * Latch the emergency stop and cancel any signal reservation that has not yet
 * been sent to the bridge. This never touches execution_orders or open
 * positions, so live positions keep running with their broker-side SL/TP.
 */
export function activateEmergencyStop(reason?: string | null): EmergencyStopActivation {
  const nowIso = new Date().toISOString();
  const previous = getEmergencyStopState();
  const db = getDb();
  let cancelledSignalIds: string[] = [];

  const tx = db.transaction(() => {
    const placeholders = PENDING_LEDGER_STATUSES.map(() => '?').join(',');
    const pending = db
      .prepare(
        `SELECT signal_id FROM execution_signal_ledger WHERE status IN (${placeholders})`
      )
      .all(...PENDING_LEDGER_STATUSES) as Array<{ signal_id: string }>;
    cancelledSignalIds = pending.map((row) => row.signal_id);

    if (cancelledSignalIds.length > 0) {
      const idPlaceholders = cancelledSignalIds.map(() => '?').join(',');
      db.prepare(
        `UPDATE execution_signal_ledger
            SET status = 'CANCELLED', reason = ?
          WHERE signal_id IN (${idPlaceholders})`
      ).run(
        `Dibatalkan oleh EMERGENCY STOP @ ${nowIso}${
          reason && reason.trim() ? `: ${reason.trim()}` : ''
        }`,
        ...cancelledSignalIds
      );
    }

    saveState({
      active: true,
      activatedAtIso: previous.active && previous.activatedAtIso ? previous.activatedAtIso : nowIso,
      clearedAtIso: previous.clearedAtIso,
      reason:
        reason && reason.trim()
          ? reason.trim()
          : 'EMERGENCY STOP diaktifkan dari UI JINI.',
    });
  });
  tx();

  return { state: getEmergencyStopState(), cancelledSignalIds };
}

/** Explicit operator resume. Execution can only restart after this call. */
export function clearEmergencyStop(): EmergencyStopState {
  const previous = getEmergencyStopState();
  saveState({
    active: false,
    activatedAtIso: previous.activatedAtIso,
    clearedAtIso: new Date().toISOString(),
    reason: null,
  });
  return getEmergencyStopState();
}

/**
 * Cancel a single pre-submit reservation. Used to close the race where the
 * emergency stop is pressed between validation and bridge submission.
 */
export function cancelSignalReservation(signalId: string, reason: string): boolean {
  if (!signalId) return false;
  const db = getDb();
  const placeholders = PENDING_LEDGER_STATUSES.map(() => '?').join(',');
  const info = db
    .prepare(
      `UPDATE execution_signal_ledger
          SET status = 'CANCELLED', reason = ?
        WHERE signal_id = ? AND status IN (${placeholders})`
    )
    .run(reason, signalId, ...PENDING_LEDGER_STATUSES);
  return info.changes > 0;
}
