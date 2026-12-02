/**
 * JINI Startup Execution Guard — pure validation logic.
 *
 * A signal is executable ONLY when:
 *  - an execution session is active,
 *  - the signal timestamp is valid and not in the future,
 *  - the signal was formed strictly AFTER the startup watermark,
 *  - closed-candle signals have a candle close AFTER the watermark,
 *  - the signal ID is unique and has never been executed,
 *  - the XM feed is LIVE and the account is Demo.
 *
 * This module never sends orders and never mutates Daily Direction/SMC/TP logic.
 */

import type {
  ExecutionGuardStatus,
  ExecutionSessionInfo,
  SignalBasis,
  SignalValidationCode,
  SignalValidationContext,
  SignalValidationInput,
  SignalValidationResult,
} from '../../src/types/executionGuard';

export const DEFAULT_MAX_FUTURE_SKEW_SEC = 120;

export const EXECUTION_GUARD_NOTE =
  'Fresh-signal guard: only signals newer than the startup watermark may execute. MT5 execution stays demo-only and requires JINI_EXECUTION_ENABLED=true. No close/modify path lives here.';

function parseUtcMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function reject(
  code: SignalValidationCode,
  reason: string,
  status: ExecutionGuardStatus,
  input: SignalValidationInput,
  session: ExecutionSessionInfo | null,
  ctx: SignalValidationContext,
  parsedEventMs: number | null
): SignalValidationResult {
  return {
    valid: false,
    readyForExecution: false,
    status,
    code,
    reason,
    signalId: input.signalId || '',
    sessionId: session?.sessionId ?? null,
    startupWatermarkUtcIso: session?.startupWatermarkUtcIso ?? null,
    eventUtcIso: parsedEventMs === null ? null : new Date(parsedEventMs).toISOString(),
    validatedAtUtcIso: ctx.nowUtcIso,
  };
}

export function evaluateSignalForExecution(
  input: SignalValidationInput,
  session: ExecutionSessionInfo | null,
  ctx: SignalValidationContext
): SignalValidationResult {
  const nowMs = parseUtcMs(ctx.nowUtcIso) ?? Date.now();
  const maxFutureSkewMs = (ctx.maxFutureSkewSec ?? DEFAULT_MAX_FUTURE_SKEW_SEC) * 1000;

  if (!session || !session.active) {
    return reject(
      'NO_ACTIVE_SESSION',
      'Tidak ada execution session aktif; sinyal tidak boleh dieksekusi.',
      'NO_ACTIVE_SESSION',
      input,
      session,
      ctx,
      null
    );
  }

  const watermarkMs = parseUtcMs(session.startupWatermarkUtcIso);
  if (watermarkMs === null) {
    return reject(
      'SESSION_INACTIVE',
      'Startup watermark session tidak valid; sinyal tidak dapat diverifikasi.',
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      null
    );
  }

  if (!input.signalId || !input.signalId.trim()) {
    return reject(
      'SIGNAL_ID_MISSING',
      'Signal ID wajib ada; sinyal tanpa identitas tidak boleh dieksekusi.',
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      null
    );
  }

  const eventMs = parseUtcMs(input.eventUtcIso);
  if (eventMs === null) {
    return reject(
      'SIGNAL_TIMESTAMP_INVALID',
      `Timestamp sinyal tidak valid: ${input.eventUtcIso}.`,
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      null
    );
  }

  if (eventMs > nowMs + maxFutureSkewMs) {
    return reject(
      'SIGNAL_TIMESTAMP_FUTURE',
      `Timestamp sinyal di masa depan: ${input.eventUtcIso}.`,
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      eventMs
    );
  }

  const seen = new Set(ctx.seenSignalIds ?? []);
  if (seen.has(input.signalId)) {
    return reject(
      'DUPLICATE_SIGNAL_ID',
      `Signal ID ${input.signalId} sudah pernah diterima; duplicate ditolak.`,
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      eventMs
    );
  }

  const executed = new Set(ctx.executedSignalIds ?? []);
  if (executed.has(input.signalId)) {
    return reject(
      'SIGNAL_ALREADY_EXECUTED',
      `Signal ID ${input.signalId} sudah pernah dieksekusi; replay ditolak.`,
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      eventMs
    );
  }

  if (eventMs <= watermarkMs) {
    return reject(
      'SIGNAL_BEFORE_STARTUP',
      `Sinyal (${input.eventUtcIso}) terbentuk sebelum startup watermark (${session.startupWatermarkUtcIso}); sinyal lama ditolak.`,
      'OLD_SIGNAL_REJECTED',
      input,
      session,
      ctx,
      eventMs
    );
  }

  if (input.basis === 'CLOSED_CANDLE') {
    const candleMs = parseUtcMs(input.candleClosedAtUtcIso ?? null);
    if (candleMs === null) {
      return reject(
        'CANDLE_CLOSE_TIMESTAMP_INVALID',
        'Sinyal berbasis candle wajib menyertakan candle close timestamp yang valid.',
        'EXECUTION_BLOCKED',
        input,
        session,
        ctx,
        eventMs
      );
    }
    if (candleMs > nowMs + maxFutureSkewMs) {
      return reject(
        'CANDLE_CLOSE_TIMESTAMP_INVALID',
        `Candle close timestamp di masa depan: ${input.candleClosedAtUtcIso}.`,
        'EXECUTION_BLOCKED',
        input,
        session,
        ctx,
        eventMs
      );
    }
    if (candleMs <= watermarkMs) {
      return reject(
        'CANDLE_BEFORE_STARTUP',
        `Candle penentu sinyal ditutup (${input.candleClosedAtUtcIso}) sebelum startup watermark (${session.startupWatermarkUtcIso}); candle lama ditolak.`,
        'OLD_SIGNAL_REJECTED',
        input,
        session,
        ctx,
        eventMs
      );
    }
  }

  if (!input.feedLive) {
    return reject(
      'FEED_NOT_LIVE',
      'Feed XM MT5 tidak LIVE; sinyal tidak boleh dieksekusi.',
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      eventMs
    );
  }

  if (!input.accountDemo) {
    return reject(
      'ACCOUNT_NOT_DEMO',
      'Akun bukan Demo; eksekusi diblokir oleh demo-only guard.',
      'EXECUTION_BLOCKED',
      input,
      session,
      ctx,
      eventMs
    );
  }

  return {
    valid: true,
    readyForExecution: true,
    status: 'READY_FOR_EXECUTION',
    code: 'VALIDATION_PASSED',
    reason: `Sinyal baru ${input.signalId} lolos Startup Execution Guard.`,
    signalId: input.signalId,
    sessionId: session.sessionId,
    startupWatermarkUtcIso: session.startupWatermarkUtcIso,
    eventUtcIso: new Date(eventMs).toISOString(),
    validatedAtUtcIso: ctx.nowUtcIso,
  };
}

export function isFreshSignalBasis(basis: SignalBasis): boolean {
  return basis === 'TICK' || basis === 'CLOSED_CANDLE';
}
