export type Instrument = 'XAUUSD' | 'BTCUSDT';

export type Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'M45' | 'H1' | 'H2' | 'H4' | 'D1';

export type GoldPrimarySource = 'COMEX_PRIMARY' | 'MT5_PRIMARY';
export type BtcPrimarySource = 'BINANCE_SPOT_PERP' | 'MT5_PRIMARY' | 'MULTI_EXCHANGE_MT5';

export type FeedHealthStatus = 'LIVE' | 'STALE' | 'DISCONNECTED' | 'MARKET_CLOSED';

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVolume?: number;
  takerSellVolume?: number;
  delta?: number;
  isClosed?: boolean;
}

export interface SupplyDemandZone {
  id: string;
  kind: 'SUPPLY' | 'DEMAND';
  status: 'FRESH' | 'TESTED';
  testCount: number;
  top: number;
  bottom: number;
  startIndex: number;
  label: string;
  shortLabel: string;
  isRelevant: boolean;
}

export interface ChartMarker {
  id: string;
  index: number;
  time: number;
  price: number;
  type: 'BUY_BOS_WATCH' | 'SELL_BOS' | 'BULL_BOS' | 'CHOCH_BULL' | 'CHOCH_BEAR' | 'SWEEP';
  label: string;
}

export interface MtfConditionRow {
  timeframe: 'D1' | 'H4' | 'H1' | 'M15' | 'M5';
  bias: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  rsi14: number;
  sourceLabel: string;
}

export type MtfScanTimeframe = 'D1' | 'H4' | 'H2' | 'H1' | 'M45' | 'M30' | 'M15' | 'M5';

export interface MtfScanRow {
  timeframe: MtfScanTimeframe;
  direction: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'DATA_UNAVAILABLE';
  strength: number | null; // 0-100 directional strength (NOT probability)
  momentum: 'STRONG' | 'MODERATE' | 'WEAK' | 'UNAVAILABLE';
  confirmation: 'CONFIRMED' | 'PENDING' | 'CONFLICT' | 'COUNTER_TREND' | 'UNAVAILABLE';
  available: boolean;
  basisNote: string;
}

export interface StrengthComponentBreakdown {
  id: 'structure' | 'momentum' | 'volume' | 'alignment';
  label: string;
  weightPct: number;
  score0to100: number | null;
  contributionPts: number;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  available: boolean;
  detail: string;
}

export interface SignalAlignmentContext {
  mainDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'DATA_UNAVAILABLE';
  shortTermDirection: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'DATA_UNAVAILABLE';
  currentPriceBehavior: string;
  signalCondition: 'ACTIVE' | 'PULLBACK' | 'COUNTER-TREND' | 'INVALIDATED' | 'WAIT';
  invalidationLevel: number | null;
  isInvalidated: boolean;
  biasReason: string;
}

export interface MarketDirectionSummary {
  instrument: Instrument;
  dominantDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'DATA_UNAVAILABLE';
  netStrength: number; // 0-100 strength score (strictly NOT profit probability)
  buyPressurePct: number | null; // null when executed buy/sell volume unavailable
  sellPressurePct: number | null;
  orderFlowAvailable: boolean;
  mtfAlignment:
    | 'ALIGNED_BULLISH'
    | 'ALIGNED_BEARISH'
    | 'HTF_CONFLICT'
    | 'MTF_CONFLICT'
    | 'NEUTRAL'
    | 'DATA_UNAVAILABLE';
  aiExplanation: string;
  dataBasisNote: string;
  components: StrengthComponentBreakdown[];
  signalContext: SignalAlignmentContext;
  rows: MtfScanRow[];
}

export interface SmcSignalResult {
  instrument: Instrument;
  timeframe: Timeframe;
  signal: 'BUY' | 'SELL' | 'WAIT';
  headline: string;
  reason: string;
  gateStatus: string;
  dataFreshness: 'FRESH' | 'DELAYED' | 'STALE' | 'MARKET_CLOSED';
  entry: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  riskReward: string | null;
  confidence: number | null;
  r1Level: number;
  s1Level: number;
  liveBid: number;
  liveAsk: number;
  spread: number;
  zones: SupplyDemandZone[];
  markers: ChartMarker[];
  chartMarkers: ChartMarker[];
  mtfRows: MtfConditionRow[];
  summaryText: string;
  swingHigh20: number;
  swingLow20: number;
  sentimentBullPct: number;
  ema20: number[];
  ema50: number[];
  ema200: number[];
  rsi14: number[];
  macdLine: number[];
  macdSignal: number[];
  macdHist: number[];
}

export interface MtfDeltaBucket {
  timeframe: 'M5' | 'M15' | 'M30' | 'M45' | 'H1' | 'H2' | 'H4';
  intervalNote: string;
  buyVolume: number;
  sellVolume: number;
  netDelta: number;
  deltaRatioPct: number;
  priceChangePct: number;
  priceResponse:
    | 'BUY_PRESSURE_SUCCEEDED'
    | 'BUY_ABSORPTION'
    | 'SELL_PRESSURE_SUCCEEDED'
    | 'SELL_ABSORPTION'
    | 'BALANCED'
    | 'UNAVAILABLE';
  available: boolean;
}

export interface OrderBookSnapshot {
  available: boolean;
  source: string;
  totalBidQty: number;
  totalAskQty: number;
  imbalancePct: number; // positive = bid dominant, negative = ask dominant
  topBidPrice: number;
  topAskPrice: number;
  bidWallPrice: number | null;
  askWallPrice: number | null;
  absorptionSignal: 'BUY_SIDE_ABSORPTION' | 'SELL_SIDE_ABSORPTION' | 'NONE' | 'UNAVAILABLE';
}

export interface LargeTradeActivity {
  available: boolean;
  label: string; // Strictly "Large Trade Activity / Institutional Proxy"
  thresholdUsd: number;
  largeBuyCount: number;
  largeSellCount: number;
  largeBuyNotionalUsd: number;
  largeSellNotionalUsd: number;
  netLargeDeltaUsd: number;
  staggeredExecutionDetected: boolean;
  dominantSide: 'BUY_EVIDENCE' | 'SELL_EVIDENCE' | 'NEUTRAL' | 'UNAVAILABLE';
}

export interface ExternalFactorItem {
  id: string;
  name: string;
  subtitle: string;
  valueDisplay: string;
  changeDisplay: string;
  impactOnInstrument: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'TANPA_BOBOT';
  trendLabel: string;
  status: 'LIVE' | 'DELAYED' | 'UNAVAILABLE';
  weightNote?: string;
}

export interface HistoricalFlowContext {
  available: boolean;
  prevDayHigh: number;
  prevDayLow: number;
  prevDayClose: number;
  prevDayReturnPct: number;
  threeDayHigh: number;
  threeDayLow: number;
  fiveDayHigh: number;
  fiveDayLow: number;
  historicalBias: 'BUY_DOMINANT' | 'SELL_DOMINANT' | 'NEUTRAL' | 'UNAVAILABLE';
  cvd3dTrend: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
  atr14Daily: number;
}

export interface FeedAuditItem {
  id: string;
  category: 'CORE' | 'GOLD_SPECIFIC' | 'BTC_SPECIFIC';
  name: string;
  source: string;
  status: 'LIVE' | 'DELAYED' | 'UNAVAILABLE';
  detail: string;
}

export interface EvidenceFactorRow {
  code: 'H' | 'F' | 'O' | 'B' | 'E';
  label: string;
  result: string;
  status: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  score: number; // -1 to +1
}

export type DailyCycleStage =
  | 'HISTORICAL_PREP'
  | 'ASIA_ACCUMULATION'
  | 'PRE_LONDON_CALC'
  | 'LONDON_NY_MONITOR'
  | 'EOD_EVALUATION';

export interface Trade1DPillarRow {
  id: 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8';
  name: string;
  weightPct: number; // w_i (instrument-specific: XAUUSD vs BTCUSDT, sum = 100)
  qualityFactor: number; // q_i in [0, 1]
  weightRationale: string;
  available: boolean;
  score: number | null; // s_i in [-100, +100], null when UNAVAILABLE
  weightedNumerator: number; // w_i * q_i * s_i (0 when unavailable)
  effectiveWeight: number; // w_i * q_i (0 when unavailable)
  contribution: number; // normalized contribution to S_D1 in [-100, +100]
  status: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  source: string;
  timestampIso: string;
  summary: string;
  auditDetail: string;
}

export interface DailyDirectionRevision {
  id: string;
  previousDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  newDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  timestampIso: string;
  triggerRule:
    | 'STRUCTURAL_INVALIDATION_REVERSAL'
    | 'MULTI_PILLAR_CONSENSUS_SHIFT'
    | 'NEUTRAL_BREAKOUT';
  triggerEvidence: string[];
  aiReason: string;
  observedPrice: number;
}

export interface DailyDirectionSessionState {
  instrument: Instrument;
  tradingDate: string;
  sessionBoundary: 'COMEX_NY' | 'UTC_00';
  initialDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  initialClassification:
    | 'BULLISH'
    | 'BULLISH_BIAS'
    | 'NEUTRAL'
    | 'BEARISH_BIAS'
    | 'BEARISH'
    | 'INSUFFICIENT_DATA';
  initialCompositeScore: number; // S_D1 at lock (-100 to +100)
  initialConclusion: string;
  initialStrength: number; // ABS(S_D1) at lock (0 to 100)
  initialDataCoveragePct: number;
  initialAnchorPrice: number;
  initialInvalidationLevel: number | null;
  initialRangeLow: number | null;
  initialRangeHigh: number | null;
  initialEvidence: string[];
  initialTimestampIso: string;
  lockType: 'PRE_LONDON' | 'SESSION_LOCK';
  activeDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  activeClassification:
    | 'BULLISH'
    | 'BULLISH_BIAS'
    | 'NEUTRAL'
    | 'BEARISH_BIAS'
    | 'BEARISH'
    | 'INSUFFICIENT_DATA';
  activeInvalidationLevel: number | null;
  activeRangeLow: number | null;
  activeRangeHigh: number | null;
  revisions: DailyDirectionRevision[];
  lastUpdatedIso: string;
}

export interface CurrentMarketConditionInfo {
  state:
    | 'TREND_ALIGNED'
    | 'COUNTER_TREND_REBOUND'
    | 'PULLBACK'
    | 'ABSORPTION'
    | 'CONSOLIDATION'
    | 'INVALIDATION_BREACHED';
  label: string;
  shortTermTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  explanation: string;
}

export type Trade1DDirectionClassification =
  | 'BULLISH'
  | 'BULLISH_BIAS'
  | 'NEUTRAL'
  | 'BEARISH_BIAS'
  | 'BEARISH'
  | 'INSUFFICIENT_DATA';

export type DataCoverageStatus =
  | 'ANALYSIS_ELIGIBLE'
  | 'ANALYSIS_WITH_WARNING'
  | 'INSUFFICIENT_DATA';

export interface Trade1DSignalResult {
  instrument: Instrument;
  weightModelLabel: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  directionClassification: Trade1DDirectionClassification;
  initialDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  initialClassification: Trade1DDirectionClassification;
  initialCompositeScore: number | null;
  isRevised: boolean;
  lockType: 'PRE_LONDON' | 'SESSION_LOCK' | 'UNLOCKED';
  lockedAtIso: string | null;
  headline: string;
  horizon: string;
  sessionBoundary: 'COMEX_NY' | 'UTC_00';
  cycleStage: DailyCycleStage;
  rangeLow: number | null;
  rangeHigh: number | null;
  invalidationLevel: number | null;
  invalidationCondition: string;
  compositeScore: number; // S_D1 in [-100, +100]
  directionStrength: number; // ABS(S_D1) in [0, 100] (NOT profit probability)
  dataCoveragePct: number; // SUM(w_i * q_i) / 100 * 100%
  dataCoverageStatus: DataCoverageStatus;
  conflictRatio: number; // 0..1
  mtfAlignmentLabel: string;
  calibratedProbability: number | null; // null unless statistically validated (no static sigmoid!)
  probabilityStatus: 'UNVALIDATED' | 'PRELIMINARY_SAMPLE' | 'VALIDATED';
  probabilitySampleCount: number;
  probabilityRequiredSamples: number;
  probabilityNote: string;
  uncalibratedScore: number; // S_D1 alias for backwards compatibility
  aiFinalConclusion: string;
  dominantEvidence: string[];
  contradictingEvidence: string[];
  currentMarketCondition: CurrentMarketConditionInfo;
  pillars: Trade1DPillarRow[];
  formulaExplanation: string;
  revisions: DailyDirectionRevision[];
  dataCompletenessPct: number;
  missingFeeds: string[];
  priceResponseSummary: {
    state:
      | 'BUY_PRESSURE_SUCCEEDED'
      | 'BUY_ABSORPTION'
      | 'SELL_PRESSURE_SUCCEEDED'
      | 'SELL_ABSORPTION'
      | 'BALANCED'
      | 'UNAVAILABLE';
    explanation: string;
  };
  factors: EvidenceFactorRow[];
  historicalFlow: HistoricalFlowContext;
  mtfDeltaBuckets: MtfDeltaBucket[];
  orderBook: OrderBookSnapshot;
  largeTrades: LargeTradeActivity;
  openInterest: {
    available: boolean;
    valueDisplay: string;
    changePct: number | null;
    trend: 'INCREASING' | 'DECREASING' | 'FLAT' | 'UNAVAILABLE';
  };
  fundingRate: {
    available: boolean;
    ratePct: number | null;
    sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'UNAVAILABLE';
  };
  liquidations: {
    available: boolean;
    summary: string;
  };
  longShortRatio: {
    available: boolean;
    ratio: number | null;
  };
  externalFactors: ExternalFactorItem[];
  feedAudit: FeedAuditItem[];
  computedAtIso: string;
}

export interface MarketPayload {
  instrument: Instrument;
  timeframe: Timeframe;
  timeframeUsed?: Timeframe;
  sourceLabel: string;
  spotPrice: number;
  bidPrice: number;
  askPrice: number;
  spread: number;
  changeAbs: number;
  changePct: number;
  candles: Candle[];
  dailyCandles: Candle[];
  h4Candles: Candle[];
  h2Candles: Candle[];
  h1Candles: Candle[];
  m45Candles: Candle[];
  m30Candles: Candle[];
  m15Candles: Candle[];
  m5Candles: Candle[];
  mtfDeltaBuckets: MtfDeltaBucket[];
  orderBook: OrderBookSnapshot;
  largeTrades: LargeTradeActivity;
  openInterest: Trade1DSignalResult['openInterest'];
  fundingRate: Trade1DSignalResult['fundingRate'];
  liquidations: Trade1DSignalResult['liquidations'];
  longShortRatio: Trade1DSignalResult['longShortRatio'];
  externalFactors: ExternalFactorItem[];
  feedAudit: FeedAuditItem[];
  mt5BridgeConnected: boolean;
  marketStatus: 'OPEN' | 'CLOSED';
  lastMarketTimeIso: string;
  fetchedAtIso: string;
}

export interface TickStreamUpdate {
  instrument: Instrument;
  timeframe: Timeframe;
  spotPrice: number;
  bidPrice: number;
  askPrice: number;
  spread: number;
  activeCandle: Candle | null;
  marketStatus: 'OPEN' | 'CLOSED';
  lastMarketTimeIso: string;
  fetchedAtIso: string;
}

export interface MonitoringUpdateItem {
  timestampIso: string;
  sessionPhase: 'LONDON' | 'NEW_YORK';
  observedPrice: number;
  pressureStatus: 'SUPPORTING' | 'CONFLICTING' | 'INVALIDATED';
  note: string;
}

export interface DailyForecastRecord {
  id: string;
  ownerId: string;
  instrument: Instrument;
  tradingDate: string;
  sessionBoundary: 'COMEX_NY' | 'UTC_00';
  preLondonSnapshot: {
    direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
    rangeLow: number;
    rangeHigh: number;
    invalidationLevel: number;
    calibratedProbability: number;
    anchorPrice: number;
    dataCompletenessPct: number;
    priceResponseState: string;
    factorsSummary: string;
    lockedAtIso: string;
  };
  monitoringUpdates: MonitoringUpdateItem[];
  eodEvaluation?: {
    actualClosePrice: number;
    actualHigh: number;
    actualLow: number;
    directionCorrect: boolean;
    rangeHit: boolean;
    invalidated: boolean;
    baselineD1Correct: boolean;
    baselineH4Correct: boolean;
    brierScore: number;
    netPnlAfterCosts: number;
    evaluatedAtIso: string;
  };
  status: 'LOCKED_PRE_LONDON' | 'MONITORING_LDN_NY' | 'EVALUATED_EOD';
}

export interface BridgeConfig {
  userId: string;
  goldPrimarySource: GoldPrimarySource;
  btcPrimarySource: BtcPrimarySource;
  spreadCostBps: number;
  slippageCostBps: number;
}

export interface BacktestTradeRow {
  date: string;
  anchorOpen: number;
  actualClose: number;
  actualHigh: number;
  actualLow: number;
  jiniDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  jiniProb: number;
  jiniCorrect: boolean;
  baselineD1Correct: boolean;
  baselineH4Correct: boolean;
  grossReturnPct: number;
  netReturnPct: number;
}

export interface BacktestSummary {
  instrument: Instrument;
  totalDays: number;
  walkForwardSplitNote: string;
  jiniWinRatePct: number;
  baselineD1WinRatePct: number;
  baselineH4WinRatePct: number;
  coveragePct: number;
  falseReversalCount: number;
  falseReversalRatePct: number;
  predictionStabilityPct: number;
  rangeForecastErrorPct: number;
  invalidationHitRatePct: number;
  avgProbabilityError: number;
  brierScore: number;
  totalNetReturnPct: number;
  maxDrawdownPct: number;
  costAssumptionBps: number;
  beatsBaselines: boolean;
  rows: BacktestTradeRow[];
}
