/**
 * JINI Stage C1 — XM MT5 account & position read model.
 *
 * These types describe data received verbatim from the MT5 EA/bridge. The
 * server never invents prices, volumes, commission or ownership: values that
 * the broker does not provide stay `null`, and ownership is derived only from
 * the configured JINI magic-number set.
 */

import type { Instrument } from './market';

export type Mt5TradeMode = 'DEMO' | 'CONTEST' | 'REAL' | 'UNKNOWN';

export type Mt5PositionSide = 'BUY' | 'SELL';

export type Mt5PositionOwnership = 'JINI' | 'MANUAL' | 'FOREIGN' | 'UNKNOWN';

export type Mt5AccountDataStatus =
  | 'LIVE'
  | 'STALE'
  | 'UNAVAILABLE'
  | 'REAL_ACCOUNT_BLOCKED'
  | 'ACCOUNT_MISMATCH';

export type Mt5AccountDataMode = 'MT5_LIVE' | 'MT5_STALE' | 'UNAVAILABLE';

export interface Mt5AccountInfo {
  /** MT5 login / account number. */
  login: number;
  /** Broker trade server, e.g. "XMGlobal-MT5 4". */
  server: string;
  company: string | null;
  isDemo: boolean;
  tradeMode: Mt5TradeMode;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  /** Broker margin level percentage; null when the broker does not provide it. */
  marginLevelPct: number | null;
  leverage: number;
  /** ACCOUNT_TRADE_ALLOWED. */
  tradeAllowed: boolean;
  /** ACCOUNT_TRADE_EXPERT. */
  expertTradingAllowed: boolean;
}

/**
 * A position exactly as read from MT5, before JINI ownership is annotated.
 * `stopLoss` / `takeProfit` keep the broker value (0 means "not set").
 */
export interface Mt5RawPosition {
  accountLogin: number;
  accountServer: string;
  ticket: number;
  identifier: number | null;
  symbol: string;
  instrument: Instrument | null;
  side: Mt5PositionSide;
  volume: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  floatingProfit: number;
  swap: number | null;
  commission: number | null;
  openTimeBrokerSec: number | null;
  openTimeUtcIso: string | null;
  magicNumber: number | null;
  comment: string;
}

export interface Mt5PositionInfo extends Mt5RawPosition {
  ownership: Mt5PositionOwnership;
  ownershipReason: string;
  /** True only when ownership === 'JINI'. Manual/foreign positions are never managed. */
  jiniManaged: boolean;
}

export interface Mt5AccountReadResponse {
  ok: boolean;
  valid: boolean;
  status: Mt5AccountDataStatus;
  reason: string;
  source: 'XM_MT5_BRIDGE';
  sourceName: string;
  dataMode: Mt5AccountDataMode;
  account: Mt5AccountInfo | null;
  ageSec: number | null;
  staleThresholdSec: number;
  capturedAtIso: string | null;
  serverTimeUtcIso: string | null;
  lastError: string | null;
}

export interface Mt5PositionSummary {
  total: number;
  jini: number;
  manual: number;
  foreign: number;
  unknown: number;
  buy: number;
  sell: number;
  floatingProfit: number;
  swap: number;
  /** Null when at least one position has no commission value (never invented). */
  commission: number | null;
}

export interface Mt5PositionsReadResponse {
  ok: boolean;
  valid: boolean;
  status: Mt5AccountDataStatus;
  reason: string;
  source: 'XM_MT5_BRIDGE';
  sourceName: string;
  dataMode: Mt5AccountDataMode;
  accountLogin: number | null;
  accountServer: string | null;
  positions: Mt5PositionInfo[];
  summary: Mt5PositionSummary;
  ageSec: number | null;
  staleThresholdSec: number;
  capturedAtIso: string | null;
  serverTimeUtcIso: string | null;
  lastError: string | null;
}

export interface Mt5AccountSnapshotResponse extends Mt5PositionsReadResponse {
  account: Mt5AccountInfo | null;
}
