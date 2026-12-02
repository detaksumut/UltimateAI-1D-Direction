/**
 * JINI Startup Execution Guard — shared status types.
 *
 * The guard is a permanent safety rule: a trading signal may only be executed
 * when it was formed strictly AFTER the current execution session started.
 * Historical/replayed signals are rejected. This module intentionally contains
 * no order-sending capability.
 */

export type ExecutionGuardStatus =
  | 'NO_ACTIVE_SESSION'
  | 'WAITING_FOR_NEW_SIGNAL'
  | 'OLD_SIGNAL_REJECTED'
  | 'FRESH_SIGNAL_VALIDATED'
  | 'READY_FOR_EXECUTION'
  | 'EXECUTION_BLOCKED'
  | 'EMERGENCY_STOPPED';

/**
 * Latched emergency-stop switch owned by the JINI UI. When active, no new order
 * may be sent to MT5 and any queued/unexecuted signal reservations are
 * cancelled. Existing open positions are never closed or modified.
 */
export interface EmergencyStopState {
  active: boolean;
  activatedAtIso: string | null;
  clearedAtIso: string | null;
  reason: string | null;
}

export type SignalBasis = 'TICK' | 'CLOSED_CANDLE';

export type SignalValidationCode =
  | 'NO_ACTIVE_SESSION'
  | 'SESSION_INACTIVE'
  | 'SIGNAL_ID_MISSING'
  | 'SIGNAL_TIMESTAMP_INVALID'
  | 'SIGNAL_TIMESTAMP_FUTURE'
  | 'SIGNAL_BEFORE_STARTUP'
  | 'CANDLE_CLOSE_TIMESTAMP_INVALID'
  | 'CANDLE_BEFORE_STARTUP'
  | 'DUPLICATE_SIGNAL_ID'
  | 'SIGNAL_ALREADY_EXECUTED'
  | 'FEED_NOT_LIVE'
  | 'ACCOUNT_NOT_DEMO'
  | 'VALIDATION_PASSED';

export interface ExecutionSessionInfo {
  sessionId: string;
  /** UTC timestamp that acts as the freshness watermark. */
  startupWatermarkUtcIso: string;
  activatedAtUtcIso: string;
  active: boolean;
  createdAtIso: string;
  endedAtIso: string | null;
}

export interface SignalValidationInput {
  signalId: string;
  instrument: string;
  direction: 'BUY' | 'SELL';
  /** True timestamp of signal formation, UTC. */
  eventUtcIso: string;
  basis: SignalBasis;
  /** Required for closed-candle signals: the candle close timestamp (UTC). */
  candleClosedAtUtcIso?: string | null;
  feedLive: boolean;
  accountDemo: boolean;
}

export interface SignalValidationContext {
  nowUtcIso: string;
  /** Signal IDs already seen (validated or rejected) in this or previous sessions. */
  seenSignalIds?: Iterable<string>;
  /** Signal IDs already sent/executed. */
  executedSignalIds?: Iterable<string>;
  /** Tolerance for small clock skew when checking future timestamps (seconds). */
  maxFutureSkewSec?: number;
}

export interface SignalValidationResult {
  valid: boolean;
  readyForExecution: boolean;
  status: ExecutionGuardStatus;
  code: SignalValidationCode;
  reason: string;
  signalId: string;
  sessionId: string | null;
  startupWatermarkUtcIso: string | null;
  eventUtcIso: string | null;
  validatedAtUtcIso: string;
}

export interface ExecutionGuardStatusResponse {
  ok: boolean;
  status: ExecutionGuardStatus;
  message: string;
  session: ExecutionSessionInfo | null;
  serverTimeUtcIso: string;
  executionEnabled: boolean;
  orderSendingEnabled: boolean;
  emergencyStop: EmergencyStopState;
  note: string;
}
