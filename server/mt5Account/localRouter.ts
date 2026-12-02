/**
 * JINI Stage C1 — LocalRouter account/position adapter (READ-ONLY).
 *
 * The live XM MT5 publisher posts candles, ticks, account and positions to the
 * local router on :20200. This adapter converts that already-normalized payload
 * into the same `StoredAccountSnapshot` shape the SQLite bridge path produces,
 * so the `/api/xm/*` read-model, UI and execution guard stay identical.
 *
 * It never sends orders, never mutates positions and never invents broker
 * values: missing commission/offset/timestamps stay `null`.
 */

import type {
  Mt5AccountInfo,
  Mt5RawPosition,
  Mt5TradeMode,
} from '../../src/types/mt5Account';
import { getNineRouterBaseUrl } from '../../src/lib/nineRouter/config';
import { normalizeOffsetSeconds, parseEpochSeconds } from '../mt5Bridge/time';
import { mapBrokerSymbol } from '../mt5Bridge/validate';
import type { StoredAccountSnapshot } from './store';

const ACCOUNT_PATH = '/api/trading/account';
const POSITIONS_PATH = '/api/trading/positions';

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function finiteInt(value: unknown): number | null {
  const n = finiteNumber(value);
  return n === null ? null : Math.trunc(n);
}

function boolOr(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function isoOrNull(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  return Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : null;
}

/** Broker offsets are whole-clock in practice; round to 15m to absorb tick lag. */
function roundOffset(value: unknown): number | null {
  const sec = normalizeOffsetSeconds(value);
  if (sec === null) return null;
  return Math.round(sec / 900) * 900;
}

function resolveTradeMode(raw: Record<string, unknown>, isDemo: boolean | null): Mt5TradeMode {
  const label = String(raw.tradeMode ?? raw.trade_mode ?? '').trim().toUpperCase();
  if (label === 'DEMO' || label === 'CONTEST' || label === 'REAL') return label;
  const n = finiteNumber(raw.tradeMode ?? raw.trade_mode);
  if (n === 0) return 'DEMO';
  if (n === 1) return 'CONTEST';
  if (n === 2) return 'REAL';
  if (isDemo === true) return 'DEMO';
  if (isDemo === false) return 'REAL';
  return 'UNKNOWN';
}

interface MappedAccount {
  account: Mt5AccountInfo;
  utcTimeSec: number | null;
  receivedAtIso: string | null;
  offsetSec: number | null;
}

export function mapLocalRouterAccount(
  raw: Record<string, unknown> | null | undefined
): MappedAccount | null {
  if (!raw || typeof raw !== 'object') return null;

  const login = finiteInt(raw.login ?? raw.account);
  const server = text(raw.server);
  if (login === null || login <= 0 || !server) return null;

  const explicitDemo = typeof raw.isDemo === 'boolean' ? raw.isDemo : null;
  const tradeMode = resolveTradeMode(raw, explicitDemo);
  const isDemo =
    tradeMode === 'DEMO' ? true : tradeMode === 'REAL' || tradeMode === 'CONTEST' ? false : explicitDemo === true;

  const utcTimeSec =
    parseEpochSeconds(raw.utcTime) ?? parseEpochSeconds(raw.timestamp) ?? null;

  let offsetSec = roundOffset(raw.serverUtcOffsetSec);
  if (offsetSec === null) {
    const serverSec = parseEpochSeconds(raw.serverTime);
    if (serverSec !== null && utcTimeSec !== null) {
      offsetSec = roundOffset(serverSec - utcTimeSec);
    }
  }

  const account: Mt5AccountInfo = {
    login,
    server,
    company: text(raw.company),
    isDemo,
    tradeMode,
    currency: text(raw.currency) ?? 'UNKNOWN',
    balance: finiteNumber(raw.balance) ?? 0,
    equity: finiteNumber(raw.equity) ?? 0,
    margin: finiteNumber(raw.margin) ?? 0,
    freeMargin: finiteNumber(raw.freeMargin ?? raw.marginFree) ?? 0,
    marginLevelPct: finiteNumber(raw.marginLevel ?? raw.marginLevelPct),
    leverage: finiteInt(raw.leverage) ?? 0,
    tradeAllowed: boolOr(raw.tradeAllowed, false),
    expertTradingAllowed: boolOr(raw.tradeExpert ?? raw.expertTradingAllowed, false),
  };

  return {
    account,
    utcTimeSec,
    receivedAtIso: isoOrNull(raw.receivedAt) ?? isoOrNull(raw.timestamp),
    offsetSec,
  };
}

function normalizeSide(value: unknown): 'BUY' | 'SELL' | null {
  const raw = String(value ?? '').trim().toUpperCase();
  if (raw === 'BUY' || raw === 'LONG' || raw === '0') return 'BUY';
  if (raw === 'SELL' || raw === 'SHORT' || raw === '1') return 'SELL';
  return null;
}

function mapPosition(
  raw: Record<string, unknown>,
  account: Mt5AccountInfo,
  offsetSec: number | null
): Mt5RawPosition | null {
  if (!raw || typeof raw !== 'object') return null;

  const ticket = finiteInt(raw.ticket);
  const side = normalizeSide(raw.side ?? raw.type);
  if (ticket === null || ticket <= 0 || side === null) return null;

  const brokerSymbol = text(raw.brokerSymbol) ?? text(raw.symbol);
  if (!brokerSymbol) return null;

  const brokerSymbolUpper = brokerSymbol.toUpperCase();
  // LocalRouter's `symbol` is already canonical; prefer the raw broker symbol
  // for display but fall back to canonical when the bridge omits it.
  const instrument =
    mapBrokerSymbol(brokerSymbol) ?? mapBrokerSymbol(raw.symbol) ?? null;

  const openTimeBrokerSec = parseEpochSeconds(raw.openTime ?? raw.time);
  const openTimeUtcIso =
    openTimeBrokerSec !== null && offsetSec !== null
      ? new Date((openTimeBrokerSec - offsetSec) * 1000).toISOString()
      : null;

  const rawCommission = finiteNumber(raw.commission);

  return {
    accountLogin: account.login,
    accountServer: account.server,
    ticket,
    identifier: finiteInt(raw.identifier) ?? ticket,
    symbol: brokerSymbolUpper,
    instrument,
    side,
    volume: finiteNumber(raw.volume) ?? 0,
    entryPrice: finiteNumber(raw.entryPrice ?? raw.priceOpen) ?? 0,
    currentPrice: finiteNumber(raw.currentPrice ?? raw.priceCurrent) ?? 0,
    stopLoss: finiteNumber(raw.stopLoss ?? raw.sl),
    takeProfit: finiteNumber(raw.takeProfit ?? raw.tp),
    floatingProfit: finiteNumber(raw.floatingProfit ?? raw.profit) ?? 0,
    swap: finiteNumber(raw.swap),
    // MT5 exposes no per-position commission; legacy bridges emit 0. Never
    // report a real 0 as if it were a measured value.
    commission: rawCommission === null || rawCommission === 0 ? null : rawCommission,
    openTimeBrokerSec,
    openTimeUtcIso,
    magicNumber: finiteInt(raw.magic ?? raw.magicNumber) ?? 0,
    comment: text(raw.comment) ?? '',
  };
}

export function mapLocalRouterPositions(
  rawPositions: unknown[] | null | undefined,
  account: Mt5AccountInfo,
  offsetSec: number | null
): Mt5RawPosition[] {
  if (!Array.isArray(rawPositions)) return [];
  const seen = new Set<number>();
  const out: Mt5RawPosition[] = [];
  for (const entry of rawPositions) {
    if (!entry || typeof entry !== 'object') continue;
    const mapped = mapPosition(entry as Record<string, unknown>, account, offsetSec);
    if (!mapped || seen.has(mapped.ticket)) continue;
    seen.add(mapped.ticket);
    out.push(mapped);
  }
  return out;
}

export interface LocalRouterSnapshotInput {
  account: Record<string, unknown> | null | undefined;
  positions: unknown[] | null | undefined;
  positionsReceivedAt?: string | null;
  nowMs?: number;
}

/**
 * Build the canonical snapshot from LocalRouter payloads. Returns null when the
 * account payload is missing/invalid (never fabricates an account).
 */
export function buildLocalRouterSnapshot(
  input: LocalRouterSnapshotInput
): StoredAccountSnapshot | null {
  const mapped = mapLocalRouterAccount(input.account);
  if (!mapped) return null;

  const positions = mapLocalRouterPositions(input.positions, mapped.account, mapped.offsetSec);
  const capturedAtIso =
    isoOrNull(input.positionsReceivedAt) ??
    mapped.receivedAtIso ??
    new Date(input.nowMs ?? Date.now()).toISOString();

  return {
    account: mapped.account,
    positions,
    sourceName: 'XM MT5 LocalRouter (read-only)',
    bridgeVersion: 'jini-localrouter/1.0',
    serverTimeUtcSec: mapped.utcTimeSec,
    serverUtcOffsetSec: mapped.offsetSec,
    capturedAtIso,
    lastError: null,
  };
}

async function fetchJson(
  url: string,
  timeoutMs: number
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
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

export interface FetchLocalRouterOptions {
  baseUrl?: string;
  timeoutMs?: number;
  nowMs?: number;
}

/** Fetch + map the LocalRouter account/positions snapshot. Read-only. */
export async function fetchLocalRouterSnapshot(
  options: FetchLocalRouterOptions = {}
): Promise<StoredAccountSnapshot | null> {
  const baseUrl = (options.baseUrl ?? getNineRouterBaseUrl()).replace(/\/+$/, '');
  if (!baseUrl) return null;
  const timeoutMs = Math.max(500, options.timeoutMs ?? 2500);

  const [accountResult, positionsResult] = await Promise.allSettled([
    fetchJson(`${baseUrl}${ACCOUNT_PATH}`, timeoutMs),
    fetchJson(`${baseUrl}${POSITIONS_PATH}`, timeoutMs),
  ]);

  const accountPayload = accountResult.status === 'fulfilled' ? accountResult.value : null;
  const accountRaw = accountPayload?.account;
  if (!accountRaw || typeof accountRaw !== 'object') return null;

  const positionsPayload = positionsResult.status === 'fulfilled' ? positionsResult.value : null;
  const positionsRaw = Array.isArray(positionsPayload?.positions)
    ? (positionsPayload.positions as unknown[])
    : null;

  return buildLocalRouterSnapshot({
    account: accountRaw as Record<string, unknown>,
    positions: positionsRaw,
    positionsReceivedAt: text(positionsPayload?.receivedAt) ?? text(accountPayload?.receivedAt),
    nowMs: options.nowMs,
  });
}
