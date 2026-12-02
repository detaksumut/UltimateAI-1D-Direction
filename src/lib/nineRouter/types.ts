export type NineRouterInstrument = 'XAUUSD' | 'BTCUSDT';

export type NineRouterTimeframe = 'M1' | 'M5' | 'M15' | 'H1' | 'H4' | 'D1';

export type FeedAvailability = 'LIVE' | 'STALE' | 'UNAVAILABLE' | 'ERROR' | 'ESTIMATED';

export type FeedProvenanceKind = 'REAL' | 'PROXY' | 'DELAYED' | 'ESTIMATED';

export type FeedDataQuality = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

export type FeedCategory =
  | 'OHLC'
  | 'ORDER_FLOW'
  | 'ORDER_BOOK'
  | 'LARGE_TRADES'
  | 'DERIVATIVES'
  | 'INTERMARKET'
  | 'MACRO'
  | 'DECISION'
  | 'POSITIONING';

export interface NormalizedCandle {
  time: number;
  timestampIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isClosed?: boolean;
}

export interface FeedStatus {
  feedId: string;
  category: FeedCategory;
  instrument: NineRouterInstrument | 'UNKNOWN';
  source: string;
  venue: string;
  endpoint: string;
  timestampIso: string | null;
  fetchedAtIso: string;
  freshness: FeedAvailability;
  availabilityStatus: FeedAvailability;
  dataQuality: FeedDataQuality;
  provenance: FeedProvenanceKind;
  limitations: string[];
  detail: string;
}

export interface NormalizedTick {
  bid: number;
  ask: number;
  spread: number;
  timestampIso: string | null;
  source: string;
}

export interface OhlcFeed extends FeedStatus {
  category: 'OHLC';
  timeframe: NineRouterTimeframe;
  candles: NormalizedCandle[];
  tick: NormalizedTick | null;
  isProxy: boolean;
  dataMode: string;
  requestedTimeframe: string;
}

export interface OrderFlowFeed extends FeedStatus {
  category: 'ORDER_FLOW';
  providerSymbol: string;
  venue: string;
  classification: string;
  buyPercent: number | null;
  sellPercent: number | null;
  delta: number | null;
  cvd: number | null;
  imbalance: number | null;
  bias: string | null;
  tradesCount: number | null;
  windowFirstIso: string | null;
  windowLastIso: string | null;
  absorption: string | null;
}

export interface IntermarketFeed extends FeedStatus {
  category: 'INTERMARKET';
  instruments: Array<{
    symbol: string;
    price: number | null;
    changePercent: number | null;
    delayed: boolean;
    source: string;
  }>;
  missingInstruments: string[];
}

export interface DecisionFeed extends FeedStatus {
  category: 'DECISION';
  engineVersion: string | null;
  reportedInstrument: string | null;
  preliminaryDecision: string | null;
  finalDecision: string | null;
  calibratedConfidence: number | null;
  isSignal: boolean;
  entryPermission: boolean;
  executionAllowed: boolean;
  sourceStatus: Record<string, unknown> | null;
}

export interface FeedAuditResult {
  instrument: NineRouterInstrument;
  generatedAtIso: string;
  baseUrl: string;
  feeds: FeedStatus[];
  coverage: {
    totalFeeds: number;
    live: number;
    stale: number;
    unavailable: number;
    error: number;
    estimated: number;
    liveWeightedCoveragePct: number;
  };
  unavailableFeedIds: string[];
  warnings: string[];
}
