/**
 * JINI Stage C2 — demo execution orchestration.
 *
 * A signal may reach MT5 only when ALL of these hold:
 *  - JINI_EXECUTION_ENABLED=true and JINI_AUTO_EXECUTE=true (for signals),
 *  - the account snapshot is LIVE, Demo and (if pinned) matches,
 *  - the XM feed is LIVE/non-proxy,
 *  - the Startup Execution Guard accepts a brand-new signal,
 *  - the open JINI-position cap is not exceeded,
 *  - the order is within the lot cap and instrument allowlist.
 *
 * Manual proof orders (`manual: true`) still require enabled + Demo + LIVE feed.
 * There is no close/modify path here.
 */

import type { ExecutionOrderResponse, ExecutionOutcome, ExecutionSide, ExecutionSignalRequest } from '../../src/types/executionOrder';
import type { Instrument } from '../../src/types/market';
import type { SignalValidationResult } from '../../src/types/executionGuard';
import { fetchLocalRouterSnapshot } from '../mt5Account/localRouter';
import { buildAccountSnapshotRead } from '../mt5Account/read';
import { getExpectedAccount, getExpectedServer } from '../mt5Account/validate';
import type { StoredAccountSnapshot } from '../mt5Account/store';
import { brokerSymbolFor, getExecutionConfig, lotFor, maxLotFor } from './config';
import {
  evaluateSignalForExecution,
} from './guard';
import {
  getBridgeOrderStatus,
  submitBridgeOrder,
  waitForBridgeOrderResult,
  type BridgeOrderResult,
} from './mt5Order';
import {
  forgetSignalValidation,
  getActiveExecutionSession,
  getExecutedSignalIds,
  getSeenSignalIds,
  recordSignalValidation,
} from './store';
import {
  getExecutionOrder,
  listExecutionOrders,
  markSignalExecuted,
  saveExecutionOrder,
  type ExecutionOrderRecord,
} from './orders';
import {
  cancelSignalReservation,
  isEmergencyStopActive,
} from './emergency';

const INSTRUMENTS: Instrument[] = ['XAUUSD', 'BTCUSDT'];

function nowIso(): string {
  return new Date().toISOString();
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isInstrument(value: unknown): value is Instrument {
  return typeof value === 'string' && (INSTRUMENTS as string[]).includes(value.toUpperCase());
}

function normalizeSide(value: unknown): ExecutionSide | null {
  const raw = String(value ?? '').trim().toUpperCase();
  if (raw === 'BUY') return 'BUY';
  if (raw === 'SELL') return 'SELL';
  return null;
}

type D1TrendBias = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'UNAVAILABLE';

function normalizeD1Bias(value: unknown): D1TrendBias | null {
  const raw = String(value ?? '').trim().toUpperCase();
  if (raw === 'BULLISH') return 'BULLISH';
  if (raw === 'BEARISH') return 'BEARISH';
  if (raw === 'SIDEWAYS' || raw === 'NEUTRAL') return 'SIDEWAYS';
  if (raw === 'UNAVAILABLE' || raw === 'INSUFFICIENT_DATA') return 'UNAVAILABLE';
  return null;
}

function emptyResponse(
  outcome: ExecutionOutcome,
  reason: string,
  patch: Partial<ExecutionOrderResponse> = {}
): ExecutionOrderResponse {
  return {
    ok: outcome === 'ORDER_FILLED' || outcome === 'ORDER_CHECKED' || outcome === 'READY',
    outcome,
    reason,
    orderId: null,
    signalId: null,
    instrument: null,
    side: null,
    volume: null,
    dryRun: null,
    status: null,
    retcode: null,
    comment: null,
    executionPrice: null,
    ticket: null,
    guard: null,
    createdAtIso: nowIso(),
    ...patch,
  };
}

async function fetchFeedStatus(baseUrl: string): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_500);
  try {
    const response = await fetch(`${baseUrl}/api/trading/ohlc/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as unknown;
    return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function isFeedLive(baseUrl: string): Promise<boolean> {
  const status = await fetchFeedStatus(baseUrl);
  if (!status || status.ok !== true) return false;
  if (String(status.dataMode ?? '').toUpperCase() !== 'MT5_LIVE') return false;
  if (String(status.source ?? '').toUpperCase() !== 'MT5_LOCAL_BRIDGE') return false;
  if (status.isProxy === true) return false;

  const timeframes = status.timeframes;
  const m1 =
    timeframes && typeof timeframes === 'object'
      ? (timeframes as Record<string, unknown>).M1
      : null;
  const receivedAt =
    m1 && typeof m1 === 'object'
      ? text((m1 as Record<string, unknown>).lastReceivedAt)
      : null;
  if (receivedAt) {
    const ms = Date.parse(receivedAt);
    if (Number.isFinite(ms) && Date.now() - ms > 15_000) return false;
  }
  return true;
}

interface LiveAccount {
  snapshot: StoredAccountSnapshot;
  readStatus: string;
  reason: string;
}

async function loadLiveAccount(): Promise<LiveAccount | { reason: string }> {
  const snapshot = await fetchLocalRouterSnapshot({ timeoutMs: 3_000 });
  if (!snapshot) {
    return { reason: 'Snapshot akun XM MT5 (LocalRouter) tidak tersedia.' };
  }
  const read = buildAccountSnapshotRead(snapshot, {
    expectedAccount: getExpectedAccount(),
    expectedServer: getExpectedServer(),
  });
  if (read.status !== 'LIVE') {
    return { reason: `Akun tidak siap eksekusi (${read.status}): ${read.reason}` };
  }
  return { snapshot, readStatus: read.status, reason: read.reason };
}

function resolveVolume(requested: number | null, configLot: number, maxLot: number): number {
  const base = requested !== null && requested > 0 ? requested : configLot;
  const clamped = Math.min(base, maxLot);
  return Math.max(0.01, Math.round(clamped * 100) / 100);
}

const MAX_MT5_COMMENT = 31;

function shortSignalRef(signalId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < signalId.length; i += 1) {
    hash ^= signalId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().slice(-5).padStart(5, '0');
}

/**
 * MT5/LocalRouter rejects comments containing unsupported characters (for
 * example the `|` separators used inside our signalId). Keep the broker
 * comment to a short, safe token so order_check does not fail with
 * `Invalid "comment" argument`.
 */
function buildOrderComment(
  side: ExecutionSide,
  instrument: Instrument,
  signalId: string | null
): string {
  const ref = signalId ? shortSignalRef(signalId) : '';
  const raw = `JINAI ${side} ${instrument}${ref ? ` ${ref}` : ''}`;
  const cleaned = raw
    .replace(/[^A-Za-z0-9 _-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, MAX_MT5_COMMENT).trim();
}

function countJiniPositions(
  snapshot: StoredAccountSnapshot,
  magic: number,
  instrument: Instrument
): number {
  return snapshot.positions.filter(
    (p) => p.magicNumber === magic && p.instrument === instrument
  ).length;
}

function validateLevels(
  side: ExecutionSide,
  entry: number | null,
  stopLoss: number | null,
  takeProfit: number | null
): string | null {
  if (stopLoss === null || stopLoss <= 0) return 'Stop loss wajib > 0.';
  if (takeProfit === null || takeProfit <= 0) return 'Take profit wajib > 0.';
  if (side === 'BUY' && stopLoss >= takeProfit) {
    return 'BUY: stop loss harus lebih rendah dari take profit.';
  }
  if (side === 'SELL' && stopLoss <= takeProfit) {
    return 'SELL: stop loss harus lebih tinggi dari take profit.';
  }
  if (entry !== null) {
    if (side === 'BUY' && !(stopLoss < entry && entry < takeProfit)) {
      return 'BUY: SL < entry < TP tidak terpenuhi.';
    }
    if (side === 'SELL' && !(stopLoss > entry && entry > takeProfit)) {
      return 'SELL: SL > entry > TP tidak terpenuhi.';
    }
  }
  return null;
}

function outcomeFromBridge(result: BridgeOrderResult): {
  outcome: ExecutionOutcome;
  ok: boolean;
} {
  switch (result.status) {
    case 'ORDER_FILLED':
      return { outcome: 'ORDER_FILLED', ok: true };
    case 'ORDER_CHECKED':
      return { outcome: 'ORDER_CHECKED', ok: true };
    case 'ORDER_REJECTED':
      return { outcome: 'ORDER_REJECTED', ok: false };
    case 'ORDER_EXPIRED':
      return { outcome: 'ORDER_EXPIRED', ok: false };
    case 'ORDER_TIMEOUT':
      return { outcome: 'ORDER_TIMEOUT', ok: false };
    default:
      return { outcome: 'ORDER_ERROR', ok: false };
  }
}

function toResponse(
  base: ExecutionOrderResponse,
  bridge: BridgeOrderResult
): ExecutionOrderResponse {
  const mapped = outcomeFromBridge(bridge);
  return {
    ...base,
    ok: mapped.ok,
    outcome: mapped.outcome,
    orderId: bridge.orderId,
    status: bridge.status,
    retcode: bridge.retcode,
    comment: bridge.comment,
    executionPrice: bridge.executionPrice,
    ticket: bridge.ticket,
    dryRun: bridge.dryRun,
  };
}

function persist(
  bridge: BridgeOrderResult,
  meta: {
    signalId: string | null;
    sessionId: string | null;
    instrument: Instrument;
    brokerSymbol: string;
    side: ExecutionSide;
    volume: number;
    dryRun: boolean;
    requestJson: string;
  }
): void {
  const createdAtIso = nowIso();
  saveExecutionOrder({
    orderId: bridge.orderId ?? `LOCAL-${createdAtIso}`,
    signalId: meta.signalId,
    sessionId: meta.sessionId,
    instrument: meta.instrument,
    brokerSymbol: meta.brokerSymbol,
    side: meta.side,
    volume: meta.volume,
    dryRun: meta.dryRun,
    status: bridge.status,
    retcode: bridge.retcode,
    comment: bridge.comment,
    executionPrice: bridge.executionPrice,
    ticket: bridge.ticket,
    requestJson: meta.requestJson,
    resultJson: bridge.raw ? JSON.stringify(bridge.raw) : null,
    createdAtIso,
    updatedAtIso: createdAtIso,
  });
}

async function submitAndWait(
  args: {
    baseUrl: string;
    idempotencyKey: string;
    instrument: Instrument;
    brokerSymbol: string;
    side: ExecutionSide;
    volume: number;
    stopLoss: number | null;
    takeProfit: number | null;
    comment: string;
    dryRun: boolean;
  }
): Promise<BridgeOrderResult> {
  const submitted = await submitBridgeOrder({
    baseUrl: args.baseUrl,
    idempotencyKey: args.idempotencyKey,
    instrument: args.instrument,
    brokerSymbol: args.brokerSymbol,
    side: args.side,
    volume: args.volume,
    stopLoss: args.stopLoss,
    takeProfit: args.takeProfit,
    comment: args.comment,
    dryRun: args.dryRun,
  });
  if (!submitted.orderId) return submitted;
  return waitForBridgeOrderResult(args.baseUrl, submitted.orderId, { timeoutMs: 9_000 });
}

export async function executeSignal(
  raw: Partial<ExecutionSignalRequest> & Record<string, unknown>
): Promise<ExecutionOrderResponse> {
  const config = getExecutionConfig();

  if (isEmergencyStopActive()) {
    return emptyResponse(
      'EMERGENCY_STOPPED',
      'EMERGENCY STOP aktif — order baru dihentikan dan antrean belum dieksekusi dibatalkan. Posisi terbuka tidak ditutup.'
    );
  }
  if (!config.enabled) {
    return emptyResponse(
      'DISABLED',
      'Eksekusi MT5 dimatikan. Set JINI_EXECUTION_ENABLED=1 untuk mengaktifkan (demo-only).'
    );
  }
  if (!config.autoExecute) {
    return emptyResponse(
      'NOT_AUTO',
      'JINI_AUTO_EXECUTE=false — sinyal divalidasi tetapi tidak dikirim ke MT5.'
    );
  }

  const instrumentRaw = String(raw.instrument ?? '').toUpperCase();
  if (!isInstrument(instrumentRaw)) {
    return emptyResponse('ORDER_REJECTED', `Instrument tidak dikenal: ${instrumentRaw}`);
  }
  const instrument = instrumentRaw as Instrument;
  if (!config.allowedInstruments.includes(instrument)) {
    return emptyResponse(
      'ORDER_REJECTED',
      `Instrument ${instrument} tidak ada di allowlist eksekusi.`
    );
  }

  const side = normalizeSide(raw.side ?? raw.direction);
  if (!side) return emptyResponse('ORDER_REJECTED', 'Side harus BUY atau SELL.');

  // Lock: Trend Barometer 1D. With-trend always passes; countertrend only when
  // the SMC confidence is strong enough ("Contra"); Sideways is ignored.
  const d1Bias = normalizeD1Bias(raw.d1Bias);
  if (d1Bias !== null) {
    if (raw.active !== true) {
      return emptyResponse(
        'GUARD_REJECTED',
        `Sinyal ${side} ${instrument} tidak aktif (bukan ENTRY_TRIGGERED); tidak dikirim.`,
        { instrument, side }
      );
    }
    if (d1Bias === 'SIDEWAYS' || d1Bias === 'UNAVAILABLE') {
      return emptyResponse(
        'GUARD_REJECTED',
        `Sinyal ${side} ${instrument} diabaikan: Trend Barometer 1D ${d1Bias} (abu-abu).`,
        { instrument, side }
      );
    }
    const aligned =
      (d1Bias === 'BULLISH' && side === 'BUY') ||
      (d1Bias === 'BEARISH' && side === 'SELL');
    if (!aligned) {
      const confidence = num(raw.confidence);
      const strong = confidence !== null && confidence >= config.contraMinConfidence;
      if (!strong) {
        return emptyResponse(
          'GUARD_REJECTED',
          `Contra-trend ${side} ${instrument} lemah (conf ${confidence ?? 'N/A'} < ${config.contraMinConfidence}); diabaikan.`,
          { instrument, side }
        );
      }
    }
  }

  const stopLoss = num(raw.stopLoss ?? raw.sl);
  const takeProfit = num(raw.takeProfit ?? raw.tp1 ?? raw.takeProfit1);
  const entry = num(raw.entry);
  const levelError = validateLevels(side, entry, stopLoss, takeProfit);
  if (levelError) return emptyResponse('ORDER_REJECTED', levelError);

  const brokerSymbol = brokerSymbolFor(instrument, config);
  if (!brokerSymbol) {
    return emptyResponse('ORDER_REJECTED', `Broker symbol untuk ${instrument} tidak dikonfigurasi.`);
  }

  const live = await loadLiveAccount();
  if (!('snapshot' in live)) {
    return emptyResponse('GUARD_REJECTED', live.reason);
  }
  const account = live.snapshot;

  const feedLive = await isFeedLive(config.baseUrl);
  if (!feedLive) {
    return emptyResponse('GUARD_REJECTED', 'Feed XM MT5 tidak LIVE/non-proxy; eksekusi diblokir.');
  }

  const session = getActiveExecutionSession();
  const signalId =
    text(raw.signalId) ??
    `SMC-${instrument}-${text(raw.timeframe) ?? 'NA'}-${side}-${stopLoss}-${takeProfit}`;
  const eventUtcIso = text(raw.eventUtcIso) ?? nowIso();

  const guardInput = {
    signalId,
    instrument,
    direction: side,
    eventUtcIso,
    basis: 'TICK' as const,
    feedLive,
    accountDemo: account.account.isDemo,
  };

  const guard = evaluateSignalForExecution(guardInput, session, {
    nowUtcIso: nowIso(),
    seenSignalIds: getSeenSignalIds(),
    executedSignalIds: getExecutedSignalIds(),
  });

  if (!guard.valid) {
    recordSignalValidation(guardInput, guard);
    return emptyResponse('GUARD_REJECTED', guard.reason, {
      signalId,
      instrument,
      side,
      guard,
    });
  }

  if (!config.signalIgnoreCap) {
    const openJini = countJiniPositions(account, config.magic, instrument);
    if (openJini >= config.maxOpenPositions) {
      return emptyResponse(
        'GUARD_REJECTED',
        `Batas posisi JINI terbuka untuk ${instrument} tercapai (${openJini}/${config.maxOpenPositions}); sinyal tidak dikirim.`,
        { signalId, instrument, side, guard }
      );
    }
  }

  const volume = resolveVolume(num(raw.volume), lotFor(instrument, config), maxLotFor(instrument, config));
  const idempotencyKey = `signal:${signalId}:${instrument}:${side}:${volume}`;

  // Reserve the signal before talking to the bridge, so a double-click or a
  // second browser tab cannot submit the same signal twice.
  if (!recordSignalValidation(guardInput, guard)) {
    return emptyResponse('GUARD_REJECTED', `Signal ID ${signalId} sudah diproses.`, {
      signalId,
      instrument,
      side,
      guard,
    });
  }

  // Close the race window: EMERGENCY STOP may have been pressed while this
  // signal was being validated. Cancel the reservation before it reaches MT5.
  if (isEmergencyStopActive()) {
    cancelSignalReservation(
      signalId,
      'Dibatalkan oleh EMERGENCY STOP sebelum dikirim ke MT5.'
    );
    return emptyResponse(
      'EMERGENCY_STOPPED',
      'EMERGENCY STOP aktif — sinyal dibatalkan sebelum dikirim ke MT5.',
      { signalId, instrument, side, guard }
    );
  }

  const comment = buildOrderComment(side, instrument, signalId);
  const requestJson = JSON.stringify({
    signalId,
    instrument,
    brokerSymbol,
    side,
    volume,
    stopLoss,
    takeProfit,
    dryRun: config.dryRun,
  });

  const bridge = await submitAndWait({
    baseUrl: config.baseUrl,
    idempotencyKey,
    instrument,
    brokerSymbol,
    side,
    volume,
    stopLoss,
    takeProfit,
    comment,
    dryRun: config.dryRun,
  });

  if (!bridge.orderId) {
    // The order never reached the router; allow the same fresh signal to retry.
    forgetSignalValidation(signalId);
    return toResponse(
      emptyResponse('ORDER_ERROR', bridge.comment ?? 'Order tidak sampai ke LocalRouter.', {
        signalId,
        instrument,
        side,
        volume,
        guard,
      }),
      bridge
    );
  }

  persist(bridge, {
    signalId,
    sessionId: guard.sessionId,
    instrument,
    brokerSymbol,
    side,
    volume,
    dryRun: config.dryRun,
    requestJson,
  });

  markSignalExecuted(
    signalId,
    bridge.status,
    `Order ${bridge.orderId ?? '-'} → ${bridge.status}: ${bridge.comment ?? ''}`.slice(0, 500)
  );

  return toResponse(
    emptyResponse('ORDER_ERROR', bridge.comment ?? '', {
      signalId,
      instrument,
      side,
      volume,
      guard,
    }),
    bridge
  );
}

export async function executeManual(
  raw: Partial<Record<string, unknown>>
): Promise<ExecutionOrderResponse> {
  const config = getExecutionConfig();
  if (isEmergencyStopActive()) {
    return emptyResponse(
      'EMERGENCY_STOPPED',
      'EMERGENCY STOP aktif — order manual baru dihentikan. Posisi terbuka tidak ditutup.'
    );
  }
  if (!config.enabled) {
    return emptyResponse(
      'DISABLED',
      'Eksekusi MT5 dimatikan. Set JINI_EXECUTION_ENABLED=1 untuk mengaktifkan (demo-only).'
    );
  }
  if (raw.manual !== true) {
    return emptyResponse('ORDER_REJECTED', 'Order manual wajib menyertakan { "manual": true }.');
  }

  const instrumentRaw = String(raw.instrument ?? '').toUpperCase();
  if (!isInstrument(instrumentRaw)) {
    return emptyResponse('ORDER_REJECTED', `Instrument tidak dikenal: ${instrumentRaw}`);
  }
  const instrument = instrumentRaw as Instrument;
  if (!config.allowedInstruments.includes(instrument)) {
    return emptyResponse('ORDER_REJECTED', `Instrument ${instrument} tidak ada di allowlist.`);
  }

  const side = normalizeSide(raw.side);
  if (!side) return emptyResponse('ORDER_REJECTED', 'Side harus BUY atau SELL.');

  const stopLoss = num(raw.stopLoss ?? raw.sl);
  const takeProfit = num(raw.takeProfit ?? raw.tp);
  const levelError = validateLevels(side, null, stopLoss, takeProfit);
  if (levelError) return emptyResponse('ORDER_REJECTED', levelError);

  const brokerSymbol = brokerSymbolFor(instrument, config);
  if (!brokerSymbol) {
    return emptyResponse('ORDER_REJECTED', `Broker symbol untuk ${instrument} tidak dikonfigurasi.`);
  }

  const live = await loadLiveAccount();
  if (!('snapshot' in live)) return emptyResponse('GUARD_REJECTED', live.reason);

  const feedLive = await isFeedLive(config.baseUrl);
  if (!feedLive) {
    return emptyResponse('GUARD_REJECTED', 'Feed XM MT5 tidak LIVE/non-proxy; eksekusi diblokir.');
  }

  const volume = resolveVolume(num(raw.volume), lotFor(instrument, config), maxLotFor(instrument, config));
  const stamp = Date.now();
  const signalId = text(raw.signalId) ?? `MANUAL-${stamp}`;
  const idempotencyKey = `manual:${instrument}:${side}:${volume}:${stamp}`;
  const comment = buildOrderComment(side, instrument, signalId);

  const bridge = await submitAndWait({
    baseUrl: config.baseUrl,
    idempotencyKey,
    instrument,
    brokerSymbol,
    side,
    volume,
    stopLoss,
    takeProfit,
    comment,
    dryRun: config.dryRun,
  });

  if (bridge.orderId) {
    persist(bridge, {
      signalId,
      sessionId: null,
      instrument,
      brokerSymbol,
      side,
      volume,
      dryRun: config.dryRun,
      requestJson: JSON.stringify({ instrument, brokerSymbol, side, volume, stopLoss, takeProfit }),
    });
  }

  return toResponse(
    emptyResponse('ORDER_ERROR', bridge.comment ?? '', {
      signalId,
      instrument,
      side,
      volume,
    }),
    bridge
  );
}

export function getExecutionConfigView() {
  return getExecutionConfig();
}

export function getRecentExecutionOrders(limit = 10): ExecutionOrderRecord[] {
  return listExecutionOrders(limit);
}

export function getExecutionOrderById(orderId: string): ExecutionOrderRecord | null {
  return getExecutionOrder(orderId);
}

export async function refreshExecutionOrder(orderId: string): Promise<BridgeOrderResult | null> {
  const config = getExecutionConfig();
  if (!orderId) return null;
  return getBridgeOrderStatus(config.baseUrl, orderId);
}

export function guardView(result: SignalValidationResult | null): SignalValidationResult | null {
  return result;
}
