/**
 * JINI Stage C1 — read-model builders used by the HTTP layer and the UI.
 */

import type {
  Mt5AccountDataMode,
  Mt5AccountReadResponse,
  Mt5AccountSnapshotResponse,
  Mt5PositionsReadResponse,
  Mt5PositionSummary,
} from '../../src/types/mt5Account';
import {
  annotatePositions,
  computeAccountDataStatus,
  getAccountStaleThresholdSec,
  getExpectedAccount,
  getExpectedServer,
  getJiniMagicNumbers,
  summarizePositions,
  type AccountStatusResult,
} from './validate';
import type { StoredAccountSnapshot } from './store';

export interface ReadModelOptions {
  nowMs?: number;
  staleThresholdSec?: number;
  expectedAccount?: number | null;
  expectedServer?: string | null;
  jiniMagics?: number[];
}

const EMPTY_SUMMARY: Mt5PositionSummary = {
  total: 0,
  jini: 0,
  manual: 0,
  foreign: 0,
  unknown: 0,
  buy: 0,
  sell: 0,
  floatingProfit: 0,
  swap: 0,
  commission: null,
};

function dataModeFor(status: AccountStatusResult): Mt5AccountDataMode {
  return status.dataMode;
}

function toStatusInput(snapshot: StoredAccountSnapshot | null) {
  if (!snapshot) return null;
  return {
    accountLogin: snapshot.account.login,
    accountServer: snapshot.account.server,
    isDemo: snapshot.account.isDemo,
    capturedAtIso: snapshot.capturedAtIso,
    account: snapshot.account,
  };
}

function baseFields(snapshot: StoredAccountSnapshot | null, result: AccountStatusResult) {
  return {
    ok: result.status === 'LIVE',
    valid: result.valid,
    status: result.status,
    reason: result.reason,
    source: 'XM_MT5_BRIDGE' as const,
    sourceName: snapshot?.sourceName ?? 'XM MT5 Local Bridge',
    dataMode: dataModeFor(result),
    ageSec: result.ageSec,
    staleThresholdSec: getAccountStaleThresholdSec(),
    capturedAtIso: snapshot?.capturedAtIso ?? null,
    serverTimeUtcIso:
      snapshot?.serverTimeUtcSec !== null &&
      snapshot?.serverTimeUtcSec !== undefined &&
      Number.isFinite(snapshot.serverTimeUtcSec)
        ? new Date(snapshot.serverTimeUtcSec * 1000).toISOString()
        : null,
    lastError: snapshot?.lastError ?? null,
  };
}

export function buildAccountRead(
  snapshot: StoredAccountSnapshot | null,
  options: ReadModelOptions = {}
): Mt5AccountReadResponse {
  const result = computeAccountDataStatus(toStatusInput(snapshot), options);
  return {
    ...baseFields(snapshot, result),
    account: snapshot?.account ?? null,
  };
}

export function buildPositionsRead(
  snapshot: StoredAccountSnapshot | null,
  options: ReadModelOptions = {}
): Mt5PositionsReadResponse {
  const result = computeAccountDataStatus(toStatusInput(snapshot), options);
  const showPositions =
    snapshot !== null &&
    result.status !== 'UNAVAILABLE' &&
    result.status !== 'ACCOUNT_MISMATCH' &&
    result.status !== 'REAL_ACCOUNT_BLOCKED';
  const magics = options.jiniMagics ?? getJiniMagicNumbers();
  const positions = showPositions
    ? annotatePositions(snapshot!.positions, magics)
    : [];
  const summary = positions.length > 0 ? summarizePositions(positions) : { ...EMPTY_SUMMARY };
  return {
    ...baseFields(snapshot, result),
    accountLogin: snapshot?.account.login ?? null,
    accountServer: snapshot?.account.server ?? null,
    positions,
    summary,
  };
}

export function buildAccountSnapshotRead(
  snapshot: StoredAccountSnapshot | null,
  options: ReadModelOptions = {}
): Mt5AccountSnapshotResponse {
  const positionsRead = buildPositionsRead(snapshot, options);
  return {
    ...positionsRead,
    account: snapshot?.account ?? null,
  };
}

export function buildUnavailableSnapshotRead(
  reason: string,
  options: ReadModelOptions = {}
): Mt5AccountSnapshotResponse {
  const result: AccountStatusResult = {
    status: 'UNAVAILABLE',
    valid: false,
    reason,
    ageSec: null,
    dataMode: 'UNAVAILABLE',
  };
  return {
    ...baseFields(null, result),
    accountLogin: null,
    accountServer: null,
    positions: [],
    summary: { ...EMPTY_SUMMARY },
    account: null,
    staleThresholdSec: options.staleThresholdSec ?? getAccountStaleThresholdSec(),
  };
}

export function resolveExpectedIdentity(): {
  expectedAccount: number | null;
  expectedServer: string | null;
} {
  return { expectedAccount: getExpectedAccount(), expectedServer: getExpectedServer() };
}
