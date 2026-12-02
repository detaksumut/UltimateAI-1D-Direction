export type Instrument = 'XAUUSD' | 'BTCUSDT';

export type Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'M45' | 'H1' | 'H2' | 'H4' | 'D1';

export type GoldPrimarySource = 'COMEX_PRIMARY' | 'MT5_PRIMARY' | 'PAXG_PRIMARY';
export type BtcPrimarySource = 'BINANCE_SPOT_PERP' | 'MT5_PRIMARY' | 'MULTI_EXCHANGE_MT5';

export type FeedHealthStatus = 'LIVE' | 'STALE' | 'DISCONNECTED' | 'MARKET_CLOSED';

export type FeedValidityStatus =
  | 'LIVE'
  | 'STALE'
  | 'UNAVAILABLE'
  | 'INVALID_TIMESTAMP'
  | 'PROXY_REJECTED'
  | 'MARKET_CLOSED';

export interface MarketFeedValidity {
  valid: boolean;
  status: FeedValidityStatus;
  source: string;
  dataMode: string;
  reason: string;
  ageSec: number | null;
  isProxy: boolean;
  checkedAtIso: string;
}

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

export type SmcSetupStage =
  | 'NO_SETUP'
  | 'SETUP_DETECTED'
  | 'SETUP_CONFIRMED'
  | 'ENTRY_TRIGGERED'
  | 'SETUP_INVALIDATED';

export type SmcSetupType =
  | 'LONDON_SWEEP_ASIA_HIGH_REVERSAL'
  | 'LONDON_SWEEP_ASIA_LOW_REVERSAL'
  | 'LONDON_CONTINUATION_OF_ASIA'
  | 'NY_REVERSAL_OF_LONDON'
  | 'NY_CONTINUATION_OF_LONDON'
  | 'PDH_PDL_LIQUIDITY_SWEEP'
  | 'EQUAL_HIGHS_LOWS_SWEEP'
  | 'ABSORPTION_REVERSAL'
  | 'STRUCTURAL_OB_FVG_RETRACEMENT'
  | 'NONE';

export type SmcTrendAlignmentLabel = 'WITH-TREND' | 'COUNTERTREND' | 'INDEPENDENT';

export type SmcLiquidityLevelType =
  | 'ASIA_HIGH'
  | 'ASIA_LOW'
  | 'LONDON_HIGH'
  | 'LONDON_LOW'
  | 'PDH'
  | 'PDL'
  | 'EQH'
  | 'EQL'
  | 'BSL'
  | 'SSL';

export interface SmcLiquidityEvent {
  detected: boolean;
  eventType:
    | 'LIQUIDITY_SWEEP'
    | 'FAILED_BREAKOUT'
    | 'RECLAIM'
    | 'LIQUIDITY_ABSORPTION'
    | 'UNCONFIRMED_PENETRATION'
    | 'NONE';
  side: 'BUY_SIDE_LIQUIDITY' | 'SELL_SIDE_LIQUIDITY' | 'NONE';
  levelType: SmcLiquidityLevelType | 'NONE';
  levelPrice: number | null;
  sweepExtremePrice: number | null;
  confirmed: boolean;
  confirmationEvidence: string[];
  summary: string;
  detectedAtIso: string | null;
}

export interface SmcFairValueGap {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  top: number;
  bottom: number;
  midpoint: number;
  createdAtSec: number;
  mitigated: boolean;
  valid: boolean;
}

export interface SmcOrderBlock {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  top: number;
  bottom: number;
  originTimeSec: number;
  status: 'FRESH' | 'MITIGATED' | 'INVALIDATED';
  hasDisplacement: boolean;
}

export interface SmcMarketStructureInfo {
  htfTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  ltfStructure:
    | 'BULLISH_BOS'
    | 'BEARISH_BOS'
    | 'BULLISH_CHOCH'
    | 'BEARISH_CHOCH'
    | 'BULLISH_MSS'
    | 'BEARISH_MSS'
    | 'RANGING';
  displacementDetected: boolean;
  displacementDirection: 'BULLISH' | 'BEARISH' | 'NONE';
  displacementMagnitudeAtr: number;
  activeFvg: SmcFairValueGap | null;
  activeOrderBlock: SmcOrderBlock | null;
  lastClosedCandleTimeIso: string | null;
  swingHigh: number | null;
  swingLow: number | null;
  summary: string;
}

export interface SmcSessionHandoverContext {
  tradingDate: string;
  timezoneBoundary: string;
  dstActiveNote: string;
  activeSession:
    | 'ASIA_PACIFIC'
    | 'LONDON'
    | 'LONDON_NY_OVERLAP'
    | 'NEW_YORK'
    | 'TRANSITION';
  nyPrevCloseReference: number | null;
  asiaHigh: number | null;
  asiaLow: number | null;
  asiaRangePct: number | null;
  asiaDominantSide: 'BUY' | 'SELL' | 'BALANCED' | 'PRICE_ONLY';
  londonHigh: number | null;
  londonLow: number | null;
  londonVsAsiaBehaviour:
    | 'CONTINUED_ASIA'
    | 'REJECTED_ASIA_HIGH'
    | 'REJECTED_ASIA_LOW'
    | 'INSIDE_RANGE'
    | 'PENDING';
  nyVsLondonBehaviour:
    | 'CONTINUED_LONDON'
    | 'REVERSED_LONDON'
    | 'INSIDE_RANGE'
    | 'PENDING';
  usNewsImpact: {
    active: boolean;
    summary: string;
  };
  overlapVolumeAudit: {
    zeroDoubleCountVerified: boolean;
    asiaBars: number;
    londonBars: number;
    nyBars: number;
  };
  summary: string;
}

export interface SmcOrderFlowEvidence {
  observedData: {
    executedFlowAvailable: boolean;
    buyVolume: number | null;
    sellVolume: number | null;
    netDelta: number | null;
    deltaRatioPct: number | null;
    cvdTrend: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
    orderBookAvailable: boolean;
    orderBookImbalancePct: number | null;
    largeTradesAvailable: boolean;
    netLargeDeltaUsd: number | null;
    openInterestAvailable: boolean;
    openInterestTrend: 'INCREASING' | 'DECREASING' | 'FLAT' | 'UNAVAILABLE';
    fundingAvailable: boolean;
    liquidityWithdrawalDetected: boolean | null;
    dataAvailabilityNote: string;
  };
  derivedMetrics: {
    effortVsResultRatio: number | null;
    priceResponseState: string;
    volumeSpikeMultiple: number | null;
    deltaPriceDivergence: boolean;
    absorptionDetected: boolean;
    profitTakingLikelihood: 'LOW' | 'MODERATE' | 'HIGH' | 'UNAVAILABLE';
    dominantAggressor:
      | 'AGGRESSIVE_BUYER'
      | 'AGGRESSIVE_SELLER'
      | 'BALANCED'
      | 'UNAVAILABLE';
  };
  modelInterpretation: {
    conflictLevel: 'NONE' | 'MODERATE' | 'HIGH' | 'UNAVAILABLE';
    institutionalConflictSummary: string;
    nonClaimDisclaimer: string;
  };
}

export interface SmcDataQuality {
  status: 'COMPLETE' | 'PARTIAL_OHLCV_ONLY' | 'STALE_OR_CLOSED' | 'INSUFFICIENT';
  scorePct: number;
  orderFlowAvailable: boolean;
  orderBookAvailable: boolean;
  closedCandleEnforced: boolean;
  missingFeeds: string[];
}

export type SmcConservativeTargetSource =
  | 'INTERNAL_SWING'
  | 'DEFAULT_1R'
  | 'CLAMPED_MIN'
  | 'CLAMPED_MAX';

export interface SmcSignalResult {
  instrument: Instrument;
  timeframe: Timeframe;
  signal: 'BUY' | 'SELL' | 'WAIT';
  plannedDirection?: 'BUY' | 'SELL' | 'NONE';
  setupType?: SmcSetupType;
  setupStage?: SmcSetupStage;
  trendAlignment?: SmcTrendAlignmentLabel;
  dailyDirectionContext?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA' | null;
  headline: string;
  reason: string;
  gateStatus: string;
  dataFreshness: 'FRESH' | 'DELAYED' | 'STALE' | 'MARKET_CLOSED';
  entry: number | null;
  plannedEntry?: number | null;
  actualEntry?: number | null;
  entryZone?: {
    low: number;
    high: number;
    midpoint: number;
    source: 'ORDER_BLOCK' | 'FVG' | 'OB_FVG_CONFLUENCE' | 'SWING_RECLAIM';
  } | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  takeProfitConservative?: number | null;
  takeProfitConservativeSource?: SmcConservativeTargetSource | null;
  riskReward: string | null;
  confidence: number | null;
  confidenceReasons?: string[];
  confidenceDisclaimer?: string;
  sessionContext?: SmcSessionHandoverContext;
  liquidityEvent?: SmcLiquidityEvent;
  marketStructure?: SmcMarketStructureInfo;
  orderFlowEvidence?: SmcOrderFlowEvidence;
  dataQuality?: SmcDataQuality;
  evidenceTimestampIso?: string | null;
  historicalSignalLocked?: boolean;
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

export type SessionId = 'ASIA_PACIFIC' | 'LONDON' | 'NEW_YORK';

export type SessionComponentId =
  | 'ASIA_PACIFIC'
  | 'LONDON'
  | 'HISTORICAL_EXTERNAL'
  | 'CROSS_SESSION';

export interface SessionScheduleConfig {
  asiaContextTz: string; // e.g. 'Australia/Sydney' or 'Asia/Singapore'
  asiaContextLabel: string;
  londonTz: 'Europe/London';
  londonOpenHourLocal: number; // 8
  londonAssessmentDelayMinutes: number; // configurable 30-60 min (default 45)
  londonCloseHourLocal: number; // 16
  londonCloseMinuteLocal: number; // 30
  nyTz: 'America/New_York';
  nyOpenHourLocal: number; // 8
  nyCloseHourLocal: number; // 17
}

export interface HistoricalTrendContext {
  available: boolean;
  d1Direction: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'UNAVAILABLE';
  h4Direction: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'UNAVAILABLE';
  d1Score: number;
  h4Score: number;
  summary: string;
  note: string; // Strictly background context only
}

export interface RealizedDailyStats {
  available: boolean;
  tradingDate: string;
  tradingDayBoundaryRule: string;
  tradingDayBoundaryVerified: boolean;
  previousDailyClose: number;
  currentPrice: number;
  absChange: number;
  dailyReturnPct: number;
  intradayHigh: number;
  intradayLow: number;
  rangePositionPct: number; // 0-100 within today's High-Low range
  realizedDirection: 'UP' | 'DOWN' | 'NEUTRAL';
}

export interface SessionWindowStats {
  sessionId: SessionId;
  label: string;
  timezone: string;
  windowStartIso: string | null;
  windowEndIso: string | null;
  isActiveNow: boolean;
  isCompleted: boolean;
  hasOverlapWithNy: boolean;
  barCount: number;
  available: boolean;
  openPrice: number | null;
  highPrice: number | null;
  lowPrice: number | null;
  closePrice: number | null;
  returnFromSessionOpenPct: number | null;
  returnFromPrevClosePct: number | null;
  executedFlowAvailable: boolean;
  buyVolume: number;
  sellVolume: number;
  netDelta: number;
  deltaRatioPct: number | null;
  cvdTrend: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
  breakoutState:
    | 'NOT_APPLICABLE'
    | 'INSIDE_ASIA_RANGE'
    | 'BROKE_ASIA_HIGH_ACCEPTED'
    | 'BROKE_ASIA_HIGH_REJECTED'
    | 'BROKE_ASIA_LOW_ACCEPTED'
    | 'BROKE_ASIA_LOW_REJECTED';
  summary: string;
}

export interface SessionCompositeComponent {
  id: SessionComponentId;
  label: string;
  weightPct: number; // Gold: 20/40/15/25, BTC: 25/35/15/25
  qualityFactor: number; // q_i in [0, 1]
  effectiveWeight: number; // w_i * q_i
  score: number | null; // s_i in [-100, +100]
  contribution: number; // normalized contribution to S_Daily
  status: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  available: boolean;
  summary: string;
  antiDoubleCountNote: string;
}

export interface Trade1DPillarRow {
  id: 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8';
  name: string;
  sessionOwner: SessionComponentId;
  weightPct: number; // Informational transparency allocation inside session hierarchy
  qualityFactor: number; // q_i in [0, 1]
  weightRationale: string;
  available: boolean;
  score: number | null; // s_i in [-100, +100], null when UNAVAILABLE
  weightedNumerator: number;
  effectiveWeight: number;
  contribution: number;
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
  initialStrengthClass: Trade1DDirectionClassification;
  initialClassification: Trade1DDirectionClassification;
  initialCompositeScore: number; // S_Daily at London assessment (-100 to +100)
  initialConclusion: string;
  initialStrength: number; // ABS(S_Daily) at assessment (0 to 100)
  initialDataCoveragePct: number;
  initialAnchorPrice: number;
  initialInvalidationLevel: number | null;
  initialRangeLow: number | null;
  initialRangeHigh: number | null;
  initialEvidence: string[];
  initialTimestampIso: string;
  lockType: 'LONDON_ASSESSMENT' | 'PRE_LONDON' | 'SESSION_LOCK';
  activeDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  activeStrengthClass: Trade1DDirectionClassification;
  activeClassification: Trade1DDirectionClassification;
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
  // Firestore-compatible enum ONLY ('BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA')
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  // Detailed classification ('BULLISH_BIAS' / 'BEARISH_BIAS' separated from Firestore enum)
  directionStrengthClass: Trade1DDirectionClassification;
  directionClassification: Trade1DDirectionClassification;
  initialDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA';
  initialStrengthClass: Trade1DDirectionClassification;
  initialClassification: Trade1DDirectionClassification;
  initialCompositeScore: number | null;
  londonAssessmentReady: boolean;
  londonAssessmentReason: string;
  londonAssessmentDelayMinutes: number;
  isRevised: boolean;
  lockType: 'LONDON_ASSESSMENT' | 'PRE_LONDON' | 'SESSION_LOCK' | 'UNLOCKED';
  lockedAtIso: string | null;
  headline: string;
  horizon: string;
  sessionBoundary: 'COMEX_NY' | 'UTC_00';
  cycleStage: DailyCycleStage;
  historicalTrend: HistoricalTrendContext;
  realizedDaily: RealizedDailyStats;
  sessions: {
    asiaPacific: SessionWindowStats;
    london: SessionWindowStats;
    newYork: SessionWindowStats;
  };
  sessionComponents: SessionCompositeComponent[];
  rangeLow: number | null;
  rangeHigh: number | null;
  invalidationLevel: number | null;
  invalidationCondition: string;
  compositeScore: number; // S_Daily in [-100, +100]
  directionStrength: number; // ABS(S_Daily) in [0, 100] (NOT profit probability)
  dataCoveragePct: number; // SUM(w_i * q_i) / 100 * 100%
  dataCoverageStatus: DataCoverageStatus;
  conflictRatio: number; // 0..1
  mtfAlignmentLabel: string;
  calibratedProbability: number | null; // null unless statistically validated (no static sigmoid!)
  probabilityStatus: 'UNVALIDATED' | 'PRELIMINARY_SAMPLE' | 'VALIDATED';
  probabilitySampleCount: number;
  probabilityRequiredSamples: number;
  probabilityNote: string;
  uncalibratedScore: number;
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
  feedValidity?: MarketFeedValidity;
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
  goldPriceOffset: number;
}

export interface BacktestTradeRow {
  date: string;
  anchorOpen: number;
  actualClose: number;
  actualHigh: number;
  actualLow: number;
  jiniDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  asiaOnlyDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  asiaLondonDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  jiniProb: number;
  jiniCorrect: boolean;
  asiaOnlyCorrect?: boolean;
  asiaLondonCorrect?: boolean;
  baselineD1Correct: boolean;
  baselineH4Correct: boolean;
  falseBreakout?: boolean;
  nyReversed?: boolean;
  postLondonMovePct?: number;
  grossReturnPct: number;
  netReturnPct: number;
}

export interface BacktestSummary {
  instrument: Instrument;
  totalDays: number;
  walkForwardSplitNote: string;
  ablationAvailable: boolean;
  ablationNote: string;
  sessionTargetNote: string;
  asiaOnlyWinRatePct: number | null;
  asiaLondonWinRatePct: number | null;
  asiaLondonNyWinRatePct: number | null;
  londonLiftVsAsiaPct: number | null;
  londonAssessmentWinRatePct: number | null;
  postLondonAvgMovePct: number | null;
  falseBreakoutCount: number;
  falseBreakoutRatePct: number | null;
  nyReversalCount: number;
  nyReversalRatePct: number | null;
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
