/**
 * JINI Stage C2 — MT5 execution order contract (demo-only, opt-in).
 *
 * These types describe the bridge between a JINI signal and the LocalRouter →
 * MT5 bridge. Nothing here bypasses the Startup Execution Guard, demo-only
 * checks or the explicit `JINI_EXECUTION_ENABLED` master switch.
 */

import type { Instrument } from './market';
import type { SignalValidationResult } from './executionGuard';

export type ExecutionSide = 'BUY' | 'SELL';

export type ExecutionOutcome =
  | 'DISABLED'
  | 'NOT_AUTO'
  | 'READY'
  | 'ORDER_CHECKED'
  | 'ORDER_FILLED'
  | 'ORDER_REJECTED'
  | 'ORDER_EXPIRED'
  | 'ORDER_TIMEOUT'
  | 'ORDER_ERROR'
  | 'GUARD_REJECTED'
  | 'EMERGENCY_STOPPED';

export interface ExecutionConfigView {
  enabled: boolean;
  dryRun: boolean;
  autoExecute: boolean;
  lot: number;
  maxLot: number;
  /** Optional per-instrument override, e.g. { BTCUSDT: 0.1 }. */
  lotByInstrument: Record<string, number>;
  maxOpenPositions: number;
  /** When true, signal-driven orders skip the open-position cap. */
  signalIgnoreCap: boolean;
  /** Minimum SMC confidence for a countertrend signal to be allowed. */
  contraMinConfidence: number;
  allowedInstruments: Instrument[];
  magic: number;
  brokerSymbols: Record<string, string>;
  baseUrl: string;
}

export interface ExecutionOrderRequest {
  instrument: Instrument;
  side: ExecutionSide;
  /** Capped by `JINI_EXECUTION_MAX_LOT`; defaults to `JINI_EXECUTION_LOT`. */
  volume?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  comment?: string;
  signalId?: string;
  /** Manual proof endpoint requires this marker. */
  manual?: boolean;
}

export interface ExecutionOrderResponse {
  ok: boolean;
  outcome: ExecutionOutcome;
  reason: string;
  orderId: string | null;
  signalId: string | null;
  instrument: Instrument | null;
  side: ExecutionSide | null;
  volume: number | null;
  dryRun: boolean | null;
  status: string | null;
  retcode: number | null;
  comment: string | null;
  executionPrice: number | null;
  ticket: number | null;
  guard: SignalValidationResult | null;
  createdAtIso: string;
}

export interface ExecutionSignalRequest {
  signalId?: string;
  instrument: Instrument;
  side: ExecutionSide;
  stopLoss: number | null;
  takeProfit: number | null;
  takeProfit2?: number | null;
  timeframe?: string;
  entry?: number | null;
  eventUtcIso?: string | null;
  /** True only for a live ENTRY_TRIGGERED signal (not a pending setup). */
  active?: boolean;
  /** D1 structural bias (Trend Barometer 1D). Signal must agree with it. */
  d1Bias?: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'UNAVAILABLE' | null;
}
