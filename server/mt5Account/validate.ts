/**
 * JINI Stage C1 — validation and normalization for XM MT5 account/position
 * snapshots.
 *
 * This module is read-only. It never creates, modifies or closes positions.
 * Broker values are preserved; only timestamps are normalized to UTC and
 * ownership labels are derived from the configured JINI magic numbers.
 */

import {
  mapBrokerSymbol,
} from '../mt5Bridge/validate';
import { normalizeOffsetSeconds, parseEpochSeconds, toUtcFromBroker } from '../mt5Bridge/time';
import type {
  Mt5AccountDataStatus,
  Mt5AccountInfo,
  Mt5PositionInfo,
  Mt5PositionOwnership,
  Mt5PositionSummary,
  Mt5RawPosition,
  Mt5TradeMode,
} from '../../src/types/mt5Account';

export interface AccountValidationOptions {
  nowUtcSec?: number;
  demoOnly?: boolean;
  expectedAccount?: number | null;
  expectedServer?: string | null;
}

export type AccountBlockedReason = 'REAL_ACCOUNT_BLOCKED' | 'ACCOUNT_MISMATCH' | null;

export interface NormalizedAccountPush {
  account: Mt5AccountInfo;
  positions: Mt5RawPosition[];
  sourceName: string;
  bridgeVersion: string;
  serverTimeUtcSec: number | null;
  serverUtcOffsetSec: number | null;
  warnings: string[];
}

export interface AccountValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  value: NormalizedAccountPush | null;
  blockedReason: AccountBlockedReason;
}

const finite = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const finiteInt = (value: unknown): number | null => {
  const n = finite(value);
  return n === null ? null : Math.trunc(n);
};

const bool = (value: unknown, fallback = false): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true' || v === '1' || v === 'yes') return true;
    if (v === 'false' || v === '0' || v === 'no' || v === '') return false;
  }
  return fallback;
};

function parseTradeMode(raw: any, isDemoField: unknown): Mt5TradeMode {
  const value = raw?.tradeMode ?? raw?.accountMode ?? raw?.mode;
  if (typeof value === 'number') {
    if (value === 0) return 'DEMO';
    if (value === 1) return 'CONTEST';
    if (value === 2) return 'REAL';
  }
  const text = String(value ?? '').trim().toUpperCase();
  if (text === 'DEMO' || text === '0') return 'DEMO';
  if (text === 'CONTEST' || text === '1') return 'CONTEST';
  if (text === 'REAL' || text === 'LIVE' || text === '2') return 'REAL';
  if (bool(isDemoField, false)) return 'DEMO';
  if (isDemoField === false) return 'REAL';
  return 'UNKNOWN';
}

function parseSide(raw: any): 'BUY' | 'SELL' | null {
  const value = raw?.side ?? raw?.type ?? raw?.positionType;
  if (typeof value === 'number') {
    if (value === 0) return 'BUY';
    if (value === 1) return 'SELL';
  }
  const text = String(value ?? '').trim().toUpperCase();
  if (text === 'BUY' || text === 'LONG' || text === '0') return 'BUY';
  if (text === 'SELL' || text === 'SHORT' || text === '1') return 'SELL';
  return null;
}

function readOpenTimeUtc(
  raw: any,
  offsetSec: number
): { brokerSec: number | null; utcIso: string | null; error: string | null } {
  const value = raw?.openTime ?? raw?.time ?? raw?.openTimeBrokerSec;
  if (value === null || value === undefined || value === '') {
    return { brokerSec: null, utcIso: null, error: null };
  }
  const asNumber = typeof value === 'number' || /^\d+$/.test(String(value).trim());
  const epoch = parseEpochSeconds(value);
  if (epoch === null) {
    return { brokerSec: null, utcIso: null, error: 'openTime tidak valid.' };
  }
  const utcSec = asNumber ? toUtcFromBroker(epoch, offsetSec) : epoch;
  return {
    brokerSec: asNumber ? epoch : null,
    utcIso: new Date(utcSec * 1000).toISOString(),
    error: null,
  };
}

export function getAccountStaleThresholdSec(): number {
  const raw = Number(process.env.JINI_MT5_ACCOUNT_STALE_SEC);
  return Number.isFinite(raw) && raw >= 5 ? Math.trunc(raw) : 30;
}

/** Stage C1 is permanently Demo-only; this cannot be disabled by env. */
export function getAccountDemoOnly(): boolean {
  return true;
}

export function getExpectedAccount(): number | null {
  const n = finiteInt(process.env.JINI_MT5_EXPECTED_ACCOUNT);
  return n !== null && n > 0 ? n : null;
}

export function getExpectedServer(): string | null {
  const value = String(process.env.JINI_MT5_EXPECTED_SERVER ?? '').trim();
  return value ? value : null;
}

/** Comma-separated magic numbers. Empty by default => NO position is JINI-owned. */
export function getJiniMagicNumbers(): number[] {
  const raw = String(process.env.JINI_MT5_JINI_MAGICS ?? '').trim();
  if (!raw) return [];
  const out = new Set<number>();
  for (const token of raw.split(',')) {
    const n = finiteInt(token.trim());
    if (n !== null && n > 0) out.add(n);
  }
  return Array.from(out);
}

export function classifyPositionOwnership(
  magicNumber: number | null,
  jiniMagics: number[] = getJiniMagicNumbers()
): { ownership: Mt5PositionOwnership; ownershipReason: string; jiniManaged: boolean } {
  if (magicNumber === null || !Number.isFinite(magicNumber)) {
    return {
      ownership: 'UNKNOWN',
      ownershipReason: 'MAGIC_UNAVAILABLE',
      jiniManaged: false,
    };
  }
  if (jiniMagics.includes(magicNumber)) {
    return {
      ownership: 'JINI',
      ownershipReason: 'MAGIC_IN_JINI_SET',
      jiniManaged: true,
    };
  }
  if (magicNumber === 0) {
    return {
      ownership: 'MANUAL',
      ownershipReason: 'MAGIC_ZERO_MANUAL',
      jiniManaged: false,
    };
  }
  return {
    ownership: 'FOREIGN',
    ownershipReason: 'MAGIC_NOT_JINI',
    jiniManaged: false,
  };
}

export function annotatePositions(
  positions: Mt5RawPosition[],
  jiniMagics: number[] = getJiniMagicNumbers()
): Mt5PositionInfo[] {
  return positions.map((position) => {
    const ownership = classifyPositionOwnership(position.magicNumber, jiniMagics);
    return {
      ...position,
      ...ownership,
    };
  });
}

export function summarizePositions(positions: Mt5PositionInfo[]): Mt5PositionSummary {
  const summary: Mt5PositionSummary = {
    total: positions.length,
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
  let commissionTotal = 0;
  let commissionComplete = positions.length > 0;
  for (const position of positions) {
    if (position.ownership === 'JINI') summary.jini += 1;
    else if (position.ownership === 'MANUAL') summary.manual += 1;
    else if (position.ownership === 'FOREIGN') summary.foreign += 1;
    else summary.unknown += 1;

    if (position.side === 'BUY') summary.buy += 1;
    else summary.sell += 1;

    summary.floatingProfit += position.floatingProfit;
    summary.swap += position.swap ?? 0;
    if (position.commission === null) {
      commissionComplete = false;
    } else {
      commissionTotal += position.commission;
    }
  }
  summary.floatingProfit = Number(summary.floatingProfit.toFixed(2));
  summary.swap = Number(summary.swap.toFixed(2));
  summary.commission = commissionComplete ? Number(commissionTotal.toFixed(2)) : null;
  return summary;
}

export function checkAccountIdentity(
  snapshot: { accountLogin: number; accountServer: string },
  expectedAccount: number | null = getExpectedAccount(),
  expectedServer: string | null = getExpectedServer()
): string | null {
  if (expectedAccount !== null && snapshot.accountLogin !== expectedAccount) {
    return `Account mismatch: diterima ${snapshot.accountLogin}, diharapkan ${expectedAccount}.`;
  }
  if (
    expectedServer !== null &&
    snapshot.accountServer.trim().toLowerCase() !== expectedServer.trim().toLowerCase()
  ) {
    return `Server mismatch: diterima "${snapshot.accountServer}", diharapkan "${expectedServer}".`;
  }
  return null;
}

export function validateAccountPush(
  body: unknown,
  options: AccountValidationOptions = {}
): AccountValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const demoOnly = options.demoOnly ?? getAccountDemoOnly();
  const expectedAccount = options.expectedAccount ?? getExpectedAccount();
  const expectedServer = options.expectedServer ?? getExpectedServer();

  if (!body || typeof body !== 'object') {
    return {
      ok: false,
      errors: ['Payload account bukan objek JSON.'],
      warnings,
      value: null,
      blockedReason: null,
    };
  }
  const b = body as Record<string, any>;
  const rawAccount = b.account && typeof b.account === 'object' ? b.account : b;

  const login = finiteInt(
    rawAccount.login ?? rawAccount.account ?? rawAccount.accountNumber ?? b.accountNumber
  );
  if (login === null || login <= 0) {
    errors.push('Login/account number tidak valid.');
  }
  const server = String(
    rawAccount.server ?? rawAccount.serverName ?? rawAccount.tradeServer ?? b.server ?? ''
  ).trim();
  if (!server) errors.push('Server broker wajib diisi.');

  const isDemoField = rawAccount.isDemo ?? rawAccount.demo ?? b.isDemo;
  const tradeMode = parseTradeMode(rawAccount, isDemoField);
  const isDemo = tradeMode === 'DEMO' && isDemoField !== false;

  const companyRaw = rawAccount.company ?? rawAccount.broker ?? rawAccount.companyName;
  const company = companyRaw === undefined || companyRaw === null ? null : String(companyRaw);

  const currency = String(rawAccount.currency ?? rawAccount.currencyName ?? '')
    .trim()
    .toUpperCase();
  if (!currency) {
    warnings.push('Currency tidak dikirim broker.');
  } else if (!/^[A-Z]{3,8}$/.test(currency)) {
    warnings.push(`Currency tidak lazim: ${currency}.`);
  }

  const balance = finite(rawAccount.balance);
  const equity = finite(rawAccount.equity);
  const margin = finite(rawAccount.margin);
  const freeMargin = finite(rawAccount.freeMargin ?? rawAccount.free_margin);
  const marginLevelPct = finite(rawAccount.marginLevelPct ?? rawAccount.marginLevel ?? rawAccount.margin_level);
  const leverage = finiteInt(rawAccount.leverage);
  if (balance === null) errors.push('Balance tidak valid.');
  if (equity === null) errors.push('Equity tidak valid.');
  if (margin === null) errors.push('Margin tidak valid.');
  if (freeMargin === null) errors.push('Free margin tidak valid.');
  if (leverage === null || leverage <= 0) errors.push('Leverage tidak valid.');

  const tradeAllowed = bool(rawAccount.tradeAllowed ?? rawAccount.trade_allowed, false);
  const expertTradingAllowed = bool(
    rawAccount.expertTradingAllowed ?? rawAccount.expert_allowed ?? rawAccount.tradeExpert,
    false
  );

  const offsetProvided = b.serverUtcOffsetSec !== undefined && b.serverUtcOffsetSec !== null;
  const offsetSec = normalizeOffsetSeconds(b.serverUtcOffsetSec);
  if (offsetProvided && offsetSec === null) {
    warnings.push('serverUtcOffsetSec tidak valid; asumsi UTC (offset 0).');
  }
  const effectiveOffset = offsetSec ?? 0;

  const utcTimeRaw = parseEpochSeconds(b.utcTime);
  const brokerTimeRaw = parseEpochSeconds(b.serverTime ?? rawAccount.serverTime);
  const serverTimeUtcSec =
    utcTimeRaw !== null
      ? utcTimeRaw
      : brokerTimeRaw !== null
      ? toUtcFromBroker(brokerTimeRaw, effectiveOffset)
      : null;

  const rawPositions = b.positions;
  if (!Array.isArray(rawPositions)) {
    errors.push('positions wajib berupa array (boleh kosong jika tidak ada posisi).');
  }

  const positions: Mt5RawPosition[] = [];
  const seenTickets = new Set<number>();
  if (Array.isArray(rawPositions)) {
    for (let index = 0; index < rawPositions.length; index += 1) {
      const p = rawPositions[index];
      const label = `Posisi #${index + 1}`;
      if (!p || typeof p !== 'object') {
        errors.push(`${label} bukan objek.`);
        continue;
      }
      const pos = p as Record<string, any>;
      const ticket = finiteInt(pos.ticket ?? pos.positionTicket ?? pos.positionId ?? pos.id);
      if (ticket === null || ticket <= 0) {
        errors.push(`${label}: ticket tidak valid.`);
        continue;
      }
      if (seenTickets.has(ticket)) {
        errors.push(`${label}: ticket duplikat ${ticket}.`);
        continue;
      }
      seenTickets.add(ticket);

      const posAccount = finiteInt(
        pos.accountLogin ?? pos.account ?? pos.accountNumber
      );
      if (posAccount !== null && login !== null && posAccount !== login) {
        errors.push(`${label}: account position (${posAccount}) tidak cocok dengan account (${login}).`);
      }
      const posServer = String(pos.accountServer ?? pos.server ?? '').trim();
      if (posServer && server && posServer.toLowerCase() !== server.toLowerCase()) {
        errors.push(`${label}: server position tidak cocok dengan account.`);
      }

      const symbol = String(pos.symbol ?? pos.brokerSymbol ?? '').trim();
      if (!symbol) {
        errors.push(`${label}: symbol wajib diisi.`);
        continue;
      }
      const side = parseSide(pos);
      if (!side) {
        errors.push(`${label}: side harus BUY/SELL.`);
        continue;
      }
      const volume = finite(pos.volume ?? pos.lots);
      if (volume === null || volume <= 0) {
        errors.push(`${label}: volume harus > 0.`);
      }
      const entryPrice = finite(pos.entryPrice ?? pos.priceOpen ?? pos.openPrice);
      if (entryPrice === null || entryPrice <= 0) {
        errors.push(`${label}: entry price harus > 0.`);
      }
      const currentPrice = finite(pos.currentPrice ?? pos.priceCurrent ?? pos.marketPrice);
      if (currentPrice === null || currentPrice <= 0) {
        errors.push(`${label}: current price harus > 0.`);
      }
      const floatingProfit = finite(pos.floatingProfit ?? pos.profit ?? pos.pnl);
      if (floatingProfit === null) {
        errors.push(`${label}: floating profit tidak valid.`);
      }
      const stopLoss = finite(pos.stopLoss ?? pos.sl);
      const takeProfit = finite(pos.takeProfit ?? pos.tp);
      const swap = finite(pos.swap);
      const commission = finite(pos.commission ?? pos.commissionRaw);
      const magicNumber = finiteInt(pos.magicNumber ?? pos.magic);

      const openTime = readOpenTimeUtc(pos, effectiveOffset);
      if (openTime.error) errors.push(`${label}: ${openTime.error}.`);

      if (
        volume === null ||
        volume <= 0 ||
        entryPrice === null ||
        entryPrice <= 0 ||
        currentPrice === null ||
        currentPrice <= 0 ||
        floatingProfit === null
      ) {
        continue;
      }

      positions.push({
        accountLogin: login ?? 0,
        accountServer: server,
        ticket,
        identifier: finiteInt(pos.identifier ?? pos.positionIdentifier),
        symbol,
        instrument: mapBrokerSymbol(symbol),
        side,
        volume,
        entryPrice,
        currentPrice,
        stopLoss,
        takeProfit,
        floatingProfit,
        swap,
        commission,
        openTimeBrokerSec: openTime.brokerSec,
        openTimeUtcIso: openTime.utcIso,
        magicNumber,
        comment: String(pos.comment ?? ''),
      });
    }
  }

  let blockedReason: AccountBlockedReason = null;
  if (errors.length > 0) {
    return { ok: false, errors, warnings, value: null, blockedReason: null };
  }

  if (demoOnly && !isDemo) {
    errors.push(
      `Akun non-Demo ditolak (tradeMode=${tradeMode}). C1 hanya mengizinkan akun Demo XM.`
    );
    blockedReason = 'REAL_ACCOUNT_BLOCKED';
  }

  if (login !== null && server) {
    const mismatch = checkAccountIdentity(
      { accountLogin: login, accountServer: server },
      expectedAccount,
      expectedServer
    );
    if (mismatch) {
      errors.push(mismatch);
      blockedReason = 'ACCOUNT_MISMATCH';
    }
  }

  if (errors.length > 0 || blockedReason) {
    return { ok: false, errors, warnings, value: null, blockedReason };
  }

  const account: Mt5AccountInfo = {
    login: login as number,
    server,
    company,
    isDemo,
    tradeMode,
    currency: currency || 'UNKNOWN',
    balance: balance as number,
    equity: equity as number,
    margin: margin as number,
    freeMargin: freeMargin as number,
    marginLevelPct,
    leverage: leverage as number,
    tradeAllowed,
    expertTradingAllowed,
  };

  return {
    ok: true,
    errors,
    warnings,
    blockedReason: null,
    value: {
      account,
      positions,
      sourceName: String(b.sourceName || 'XM MT5 Local Bridge'),
      bridgeVersion: String(b.bridgeVersion || 'unknown'),
      serverTimeUtcSec: serverTimeUtcSec ?? null,
      serverUtcOffsetSec: offsetProvided ? effectiveOffset : null,
      warnings,
    },
  };
}

export interface AccountStatusInput {
  accountLogin: number;
  accountServer: string;
  isDemo: boolean;
  capturedAtIso: string;
  account?: Mt5AccountInfo | null;
}

export interface AccountStatusResult {
  status: Mt5AccountDataStatus;
  valid: boolean;
  reason: string;
  ageSec: number | null;
  dataMode: 'MT5_LIVE' | 'MT5_STALE' | 'UNAVAILABLE';
}

export function computeAccountDataStatus(
  snapshot: AccountStatusInput | null,
  opts: {
    nowMs?: number;
    staleThresholdSec?: number;
    expectedAccount?: number | null;
    expectedServer?: string | null;
  } = {}
): AccountStatusResult {
  const staleThresholdSec = opts.staleThresholdSec ?? getAccountStaleThresholdSec();
  if (!snapshot) {
    return {
      status: 'UNAVAILABLE',
      valid: false,
      reason: 'Belum ada snapshot account XM MT5.',
      ageSec: null,
      dataMode: 'UNAVAILABLE',
    };
  }

  const expectedAccount = opts.expectedAccount ?? getExpectedAccount();
  const expectedServer = opts.expectedServer ?? getExpectedServer();
  const mismatch = checkAccountIdentity(snapshot, expectedAccount, expectedServer);
  if (mismatch) {
    return {
      status: 'ACCOUNT_MISMATCH',
      valid: false,
      reason: mismatch,
      ageSec: null,
      dataMode: 'UNAVAILABLE',
    };
  }

  if (!snapshot.isDemo) {
    return {
      status: 'REAL_ACCOUNT_BLOCKED',
      valid: false,
      reason: 'Snapshot akun non-Demo ditolak; C1 hanya untuk akun Demo XM.',
      ageSec: null,
      dataMode: 'UNAVAILABLE',
    };
  }

  const nowMs = opts.nowMs ?? Date.now();
  const capturedMs = Date.parse(snapshot.capturedAtIso);
  if (!Number.isFinite(capturedMs)) {
    return {
      status: 'UNAVAILABLE',
      valid: false,
      reason: 'Timestamp snapshot account tidak valid.',
      ageSec: null,
      dataMode: 'UNAVAILABLE',
    };
  }
  const ageSec = Math.max(0, Math.round((nowMs - capturedMs) / 1000));
  if (ageSec > staleThresholdSec) {
    return {
      status: 'STALE',
      valid: false,
      reason: `Snapshot account ${ageSec}s lebih lama dari batas ${staleThresholdSec}s.`,
      ageSec,
      dataMode: 'MT5_STALE',
    };
  }
  return {
    status: 'LIVE',
    valid: true,
    reason: `XM MT5 account fresh; snapshot age ${ageSec}s.`,
    ageSec,
    dataMode: 'MT5_LIVE',
  };
}
