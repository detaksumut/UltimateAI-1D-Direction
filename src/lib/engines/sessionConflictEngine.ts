import type {
  Candle,
  ExternalFactorItem,
  Instrument,
  LargeTradeActivity,
  MtfDeltaBucket,
  OrderBookSnapshot,
  SessionScheduleConfig,
  SmcOrderFlowEvidence,
  SmcSessionHandoverContext,
  Trade1DSignalResult,
} from '../../types/market';
import {
  collectThreeSessionData,
  getDefaultSessionSchedule,
  getZonedParts,
  type ConfigurableSessionSchedule,
  type ThreeSessionDataCollection,
} from './trade1dEngine';

export interface SessionConflictAnalysis {
  collection: ThreeSessionDataCollection;
  sessionContext: SmcSessionHandoverContext;
  orderFlowEvidence: SmcOrderFlowEvidence;
  /** Direction hinted by effort-vs-result absorption if detected */
  absorptionBias: 'BULLISH' | 'BEARISH' | 'NONE';
  /** Direction hinted by active aggressor dominance when confirmed by price */
  flowDirectionBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  /** True if NY/London handover shows active reversal pressure against prior session */
  handoverReversalBias: 'BULLISH' | 'BEARISH' | 'NONE';
}

function filterClosedBars(bars: Candle[]): Candle[] {
  return bars.filter((c) => c.isClosed !== false);
}

function calcAtr(bars: Candle[], period = 14): number {
  if (bars.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const pc = bars[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const slice = trs.slice(-period);
  return slice.length > 0 ? slice.reduce((a, b) => a + b, 0) / slice.length : 0;
}

function resolveDstActiveNote(nowMs: number, boundaryTz: string): string {
  const janParts = getZonedParts(Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 15, 12, 0, 0), 'Europe/London');
  const nowLon = getZonedParts(nowMs, 'Europe/London');
  const nowNy = getZonedParts(nowMs, 'America/New_York');
  const lonJanUtc = Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 15, 12, 0, 0);
  const lonOffsetNow = Math.round(
    (Date.UTC(nowLon.year, nowLon.month - 1, nowLon.day, nowLon.hour, nowLon.minute) - nowMs) / 3600000
  );
  const lonOffsetJan = Math.round(
    (Date.UTC(janParts.year, janParts.month - 1, janParts.day, janParts.hour, janParts.minute) - lonJanUtc) / 3600000
  );
  const londonDst = lonOffsetNow > lonOffsetJan ? 'BST (UTC+1)' : 'GMT (UTC+0)';
  const nyDst =
    Math.round(
      (Date.UTC(nowNy.year, nowNy.month - 1, nowNy.day, nowNy.hour, nowNy.minute) - nowMs) / 3600000
    ) === -4
      ? 'EDT (UTC-4)'
      : 'EST (UTC-5)';
  return `IANA DST-aware · Boundary ${boundaryTz} · London ${londonDst} · NY ${nyDst}`;
}

export function analyzeSessionConflict(params: {
  instrument: Instrument;
  dailyCandles: Candle[];
  h1Candles: Candle[];
  m15Candles: Candle[];
  m5Candles?: Candle[];
  spotPrice: number;
  nowMs?: number;
  marketStatus?: 'OPEN' | 'CLOSED';
  lastMarketTimeIso?: string;
  sourceLabel?: string;
  scheduleConfig?: SessionScheduleConfig | ConfigurableSessionSchedule;
  mtfDeltaBuckets?: MtfDeltaBucket[];
  orderBook?: OrderBookSnapshot;
  largeTrades?: LargeTradeActivity;
  openInterest?: Trade1DSignalResult['openInterest'];
  fundingRate?: Trade1DSignalResult['fundingRate'];
  externalFactors?: ExternalFactorItem[];
}): SessionConflictAnalysis {
  const {
    instrument,
    dailyCandles,
    h1Candles,
    m15Candles,
    m5Candles = [],
    spotPrice,
    nowMs = Date.now(),
    marketStatus,
    lastMarketTimeIso,
    sourceLabel,
    scheduleConfig,
    mtfDeltaBuckets = [],
    orderBook,
    largeTrades,
    openInterest,
    fundingRate,
    externalFactors = [],
  } = params;

  const resolvedSchedule = scheduleConfig ?? getDefaultSessionSchedule(instrument);

  // Use closed intraday candles for session volume/conflict integrity (fallback to raw if legacy series lacks isClosed)
  const closedM15 = filterClosedBars(m15Candles);
  const closedH1 = filterClosedBars(h1Candles);
  const closedM5 = filterClosedBars(m5Candles);
  const analysisM15 = closedM15.length >= 4 ? closedM15 : m15Candles;
  const analysisH1 = closedH1.length >= 2 ? closedH1 : h1Candles;
  const analysisM5 = closedM5.length >= 4 ? closedM5 : m5Candles;

  // Disjoint 3-Session Collection guarantees ZERO volume double counting in London-NY overlap
  const collection = collectThreeSessionData({
    instrument,
    dailyCandles,
    h1Candles: analysisH1,
    m15Candles: analysisM15,
    spotPrice,
    nowMs,
    marketStatus,
    lastMarketTimeIso,
    sourceLabel,
    scheduleConfig: resolvedSchedule,
  });

  const { dayContext, asiaPacific, london, newYork, volumeAudit, asiaBars, londonBars, nyBars } =
    collection;

  const asiaHigh = asiaPacific.highPrice;
  const asiaLow = asiaPacific.lowPrice;
  const nyPrevClose = dayContext.previousDailyClose > 0 ? dayContext.previousDailyClose : null;
  const asiaRangePct =
    asiaHigh !== null && asiaLow !== null && asiaLow > 0
      ? Number((((asiaHigh - asiaLow) / asiaLow) * 100).toFixed(3))
      : null;

  const asiaDominantSide: SmcSessionHandoverContext['asiaDominantSide'] = !asiaPacific.available
    ? 'PRICE_ONLY'
    : asiaPacific.executedFlowAvailable && asiaPacific.deltaRatioPct !== null
    ? asiaPacific.deltaRatioPct >= 5
      ? 'BUY'
      : asiaPacific.deltaRatioPct <= -5
      ? 'SELL'
      : 'BALANCED'
    : 'PRICE_ONLY';

  // Active session classification (explicit overlap tracking via DST-aware IANA clock window,
  // while bar/volume ownership remains strictly disjoint via collectThreeSessionData!)
  const nowSec = Math.floor(nowMs / 1000);
  const inLondonNyOverlap =
    nowSec >= dayContext.nyOpenSec && nowSec < dayContext.londonCloseSec;
  let activeSession: SmcSessionHandoverContext['activeSession'] = 'TRANSITION';
  if (inLondonNyOverlap) {
    activeSession = 'LONDON_NY_OVERLAP';
  } else if (london.isActiveNow) {
    activeSession = 'LONDON';
  } else if (newYork.isActiveNow) {
    activeSession = 'NEW_YORK';
  } else if (asiaPacific.isActiveNow) {
    activeSession = 'ASIA_PACIFIC';
  }

  // London vs Asia behavior
  let londonVsAsiaBehaviour: SmcSessionHandoverContext['londonVsAsiaBehaviour'] = 'PENDING';
  if (london.available) {
    if (london.breakoutState === 'BROKE_ASIA_HIGH_REJECTED') {
      londonVsAsiaBehaviour = 'REJECTED_ASIA_HIGH';
    } else if (london.breakoutState === 'BROKE_ASIA_LOW_REJECTED') {
      londonVsAsiaBehaviour = 'REJECTED_ASIA_LOW';
    } else if (
      london.breakoutState === 'BROKE_ASIA_HIGH_ACCEPTED' ||
      london.breakoutState === 'BROKE_ASIA_LOW_ACCEPTED'
    ) {
      londonVsAsiaBehaviour = 'CONTINUED_ASIA';
    } else {
      londonVsAsiaBehaviour = 'INSIDE_RANGE';
    }
  }

  // New York vs London behavior
  let nyVsLondonBehaviour: SmcSessionHandoverContext['nyVsLondonBehaviour'] = 'PENDING';
  let handoverReversalBias: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  if (newYork.available && london.available && london.highPrice !== null && london.lowPrice !== null) {
    const nyHigh = newYork.highPrice ?? spotPrice;
    const nyLow = newYork.lowPrice ?? spotPrice;
    const nyClose = newYork.closePrice ?? spotPrice;
    const londonMid = (london.highPrice + london.lowPrice) / 2;
    const lRet = london.returnFromSessionOpenPct ?? 0;
    const nyRet = newYork.returnFromSessionOpenPct ?? 0;

    // Reversal cases: swept London High and closed back below, or swept London Low and closed back above,
    // or flipped against London direction beyond London midpoint
    if (nyHigh > london.highPrice && nyClose < london.highPrice && (lRet > 0.05 || nyRet < -0.05)) {
      nyVsLondonBehaviour = 'REVERSED_LONDON';
      handoverReversalBias = 'BEARISH';
    } else if (nyLow < london.lowPrice && nyClose > london.lowPrice && (lRet < -0.05 || nyRet > 0.05)) {
      nyVsLondonBehaviour = 'REVERSED_LONDON';
      handoverReversalBias = 'BULLISH';
    } else if (
      (lRet > 0.08 && nyClose < londonMid && nyRet < -0.1) ||
      (lRet < -0.08 && nyClose > londonMid && nyRet > 0.1)
    ) {
      nyVsLondonBehaviour = 'REVERSED_LONDON';
      handoverReversalBias = lRet > 0 ? 'BEARISH' : 'BULLISH';
    } else if (
      (nyClose > london.highPrice && lRet >= 0) ||
      (nyClose < london.lowPrice && lRet <= 0) ||
      (Math.sign(nyRet) === Math.sign(lRet) && Math.abs(nyRet) >= 0.08)
    ) {
      nyVsLondonBehaviour = 'CONTINUED_LONDON';
    } else {
      nyVsLondonBehaviour = 'INSIDE_RANGE';
    }
  } else if (london.available) {
    if (londonVsAsiaBehaviour === 'REJECTED_ASIA_HIGH') handoverReversalBias = 'BEARISH';
    else if (londonVsAsiaBehaviour === 'REJECTED_ASIA_LOW') handoverReversalBias = 'BULLISH';
  }

  // US economic factors / macro news impact
  const activeUsMacro = externalFactors.filter(
    (f) =>
      f.status !== 'UNAVAILABLE' &&
      f.impactOnInstrument !== 'TANPA_BOBOT' &&
      /dxy|us10y|tips|usd|fed|cpi|nfp|fomc|yield|treasury|us\b/i.test(`${f.id} ${f.name} ${f.subtitle}`)
  );
  const usNewsImpact = {
    active: activeUsMacro.length > 0,
    summary:
      activeUsMacro.length > 0
        ? activeUsMacro
            .slice(0, 2)
            .map((m) => `${m.name}: ${m.impactOnInstrument} (${m.changeDisplay})`)
            .join(' · ')
        : 'Tidak ada rilis/faktor makro AS berbobot aktif pada feed eksternal saat ini.',
  };

  // =========================================================================
  // Institutional Conflict Detection — STRICT 3-LAYER SEPARATION
  // =========================================================================
  // 1. OBSERVED DATA (Zero fabrication!)
  const validBuckets = mtfDeltaBuckets.filter((b) => b.available);
  const shortBuckets = validBuckets.filter((b) => b.timeframe === 'M5' || b.timeframe === 'M15');
  const activeBucket = shortBuckets[0] ?? validBuckets[0] ?? null;

  const sessionFlowBars = [...asiaBars, ...londonBars, ...nyBars].filter(
    (b) => typeof b.takerBuyVolume === 'number' && typeof b.takerSellVolume === 'number'
  );
  const m5FlowBars = analysisM5
    .slice(-12)
    .filter((b) => typeof b.takerBuyVolume === 'number' && typeof b.takerSellVolume === 'number');
  const activeFlowSource = m5FlowBars.length >= 4 ? m5FlowBars : sessionFlowBars;

  const executedFlowAvailable = activeBucket !== null || activeFlowSource.length >= 3;
  let buyVolume: number | null = null;
  let sellVolume: number | null = null;
  let netDelta: number | null = null;
  let deltaRatioPct: number | null = null;
  let cvdTrend: SmcOrderFlowEvidence['observedData']['cvdTrend'] = 'UNAVAILABLE';

  if (activeBucket) {
    buyVolume = Number(activeBucket.buyVolume.toFixed(2));
    sellVolume = Number(activeBucket.sellVolume.toFixed(2));
    netDelta = Number(activeBucket.netDelta.toFixed(2));
    deltaRatioPct = Number(activeBucket.deltaRatioPct.toFixed(2));
    const mid = Math.floor(activeFlowSource.length / 2);
    if (activeFlowSource.length >= 4) {
      const half1 = activeFlowSource
        .slice(0, mid)
        .reduce((a, b) => a + ((b.takerBuyVolume ?? 0) - (b.takerSellVolume ?? 0)), 0);
      const half2 = activeFlowSource
        .slice(mid)
        .reduce((a, b) => a + ((b.takerBuyVolume ?? 0) - (b.takerSellVolume ?? 0)), 0);
      cvdTrend =
        half1 + half2 > 0 && half2 >= 0
          ? 'RISING'
          : half1 + half2 < 0 && half2 <= 0
          ? 'FALLING'
          : 'FLAT';
    } else {
      cvdTrend = netDelta > 0 ? 'RISING' : netDelta < 0 ? 'FALLING' : 'FLAT';
    }
  } else if (activeFlowSource.length >= 3) {
    const bv = activeFlowSource.reduce((a, b) => a + (b.takerBuyVolume ?? 0), 0);
    const sv = activeFlowSource.reduce((a, b) => a + (b.takerSellVolume ?? 0), 0);
    const tot = bv + sv;
    buyVolume = Number(bv.toFixed(2));
    sellVolume = Number(sv.toFixed(2));
    netDelta = Number((bv - sv).toFixed(2));
    deltaRatioPct = tot > 0 ? Number(((netDelta / tot) * 100).toFixed(2)) : 0;
    const mid = Math.floor(activeFlowSource.length / 2);
    const half2 = activeFlowSource
      .slice(mid)
      .reduce((a, b) => a + ((b.takerBuyVolume ?? 0) - (b.takerSellVolume ?? 0)), 0);
    cvdTrend =
      netDelta > 0 && half2 >= 0
        ? 'RISING'
        : netDelta < 0 && half2 <= 0
        ? 'FALLING'
        : 'FLAT';
  }

  const orderBookAvailable = Boolean(orderBook?.available);
  const orderBookImbalancePct = orderBookAvailable ? orderBook!.imbalancePct : null;
  const largeTradesAvailable = Boolean(largeTrades?.available);
  const netLargeDeltaUsd = largeTradesAvailable ? largeTrades!.netLargeDeltaUsd : null;
  const openInterestAvailable = Boolean(openInterest?.available);
  const openInterestTrend: SmcOrderFlowEvidence['observedData']['openInterestTrend'] = openInterestAvailable
    ? openInterest!.trend
    : 'UNAVAILABLE';
  const fundingAvailable = Boolean(fundingRate?.available);
  const liquidityWithdrawalDetected = orderBookAvailable
    ? orderBook!.absorptionSignal !== 'NONE' && orderBook!.absorptionSignal !== 'UNAVAILABLE'
    : null;

  const missingList: string[] = [];
  if (!executedFlowAvailable) missingList.push('Executed BUY/SELL Volume');
  if (!orderBookAvailable) missingList.push('Order Book L2');
  if (!largeTradesAvailable) missingList.push('Time & Sales / Large Trades');
  if (!openInterestAvailable && instrument === 'BTCUSDT') missingList.push('Open Interest');

  const dataAvailabilityNote =
    missingList.length === 0
      ? 'Executed Volume, Order Book, Large Trades, dan OI tersedia langsung dari feed.'
      : `Feed tidak tersedia: ${missingList.join(', ')} (tidak disimulasikan; analisis mengandalkan OHLCV tertutup${executedFlowAvailable ? ' + Executed Delta' : ''}).`;

  // 2. DERIVED METRICS (Effort vs Result)
  const priceSeries = analysisM5.length >= 20 ? analysisM5 : analysisM15;
  let volumeSpikeMultiple: number | null = null;
  let effortVsResultRatio: number | null = null;
  let ohlcvAbsorptionBias: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  let deltaPriceDivergence = false;
  let absorptionDetected = false;

  if (priceSeries.length >= 16) {
    const recentBars = priceSeries.slice(-3);
    const baselineBars = priceSeries.slice(-23, -3);
    const avgBaseVol =
      baselineBars.reduce((a, b) => a + (b.volume || 0), 0) / Math.max(1, baselineBars.length);
    const maxRecentVol = Math.max(...recentBars.map((b) => b.volume || 0));
    const avgRecentVol = recentBars.reduce((a, b) => a + (b.volume || 0), 0) / recentBars.length;
    const atr = calcAtr(priceSeries, 14);
    const netRecentMove = recentBars[recentBars.length - 1].close - recentBars[0].open;
    const absNetMove = Math.abs(netRecentMove);

    if (avgBaseVol > 0 && maxRecentVol > 0) {
      volumeSpikeMultiple = Number((maxRecentVol / avgBaseVol).toFixed(2));
      const avgMult = avgRecentVol / avgBaseVol;
      const normalizedProgress = atr > 0 ? absNetMove / (atr * 1.5) : 0;
      effortVsResultRatio =
        normalizedProgress > 0.05
          ? Number((avgMult / normalizedProgress).toFixed(2))
          : avgMult >= 1.35
          ? Number((avgMult * 4).toFixed(2))
          : 1;

      // Effort vs Result check on OHLCV even if order book / T&S is absent:
      // High volume spike (>= 1.6x avg) with tiny net close progress (<= 0.35 * ATR) -> absorption / stall
      const lastBar = recentBars[recentBars.length - 1];
      const lastRange = Math.max(lastBar.high - lastBar.low, 0.0001);
      const upperWickRatio = (lastBar.high - Math.max(lastBar.open, lastBar.close)) / lastRange;
      const lowerWickRatio = (Math.min(lastBar.open, lastBar.close) - lastBar.low) / lastRange;

      if (volumeSpikeMultiple >= 1.6 && atr > 0 && absNetMove <= atr * 0.42) {
        absorptionDetected = true;
        deltaPriceDivergence = true;
        if (upperWickRatio >= 0.35 || lastBar.close < lastBar.open) {
          ohlcvAbsorptionBias = 'BEARISH';
        } else if (lowerWickRatio >= 0.35 || lastBar.close > lastBar.open) {
          ohlcvAbsorptionBias = 'BULLISH';
        }
      }
    }
  }

  let priceResponseState: string = activeBucket?.priceResponse ?? 'UNAVAILABLE';
  let dominantAggressor: SmcOrderFlowEvidence['derivedMetrics']['dominantAggressor'] = 'UNAVAILABLE';

  if (executedFlowAvailable && deltaRatioPct !== null) {
    const recentPriceChgPct =
      activeBucket?.priceChangePct ??
      (priceSeries.length >= 4
        ? ((priceSeries[priceSeries.length - 1].close - priceSeries[priceSeries.length - 4].open) /
            Math.max(0.0001, priceSeries[priceSeries.length - 4].open)) *
          100
        : 0);

    dominantAggressor =
      deltaRatioPct >= 6
        ? 'AGGRESSIVE_BUYER'
        : deltaRatioPct <= -6
        ? 'AGGRESSIVE_SELLER'
        : 'BALANCED';

    if (deltaRatioPct >= 8 && recentPriceChgPct <= 0.02) {
      absorptionDetected = true;
      deltaPriceDivergence = true;
      priceResponseState = 'BUY_ABSORPTION';
      ohlcvAbsorptionBias = 'BEARISH';
    } else if (deltaRatioPct <= -8 && recentPriceChgPct >= -0.02) {
      absorptionDetected = true;
      deltaPriceDivergence = true;
      priceResponseState = 'SELL_ABSORPTION';
      ohlcvAbsorptionBias = 'BULLISH';
    } else if (priceResponseState === 'UNAVAILABLE') {
      priceResponseState =
        deltaRatioPct >= 6 && recentPriceChgPct > 0.03
          ? 'BUY_PRESSURE_SUCCEEDED'
          : deltaRatioPct <= -6 && recentPriceChgPct < -0.03
          ? 'SELL_PRESSURE_SUCCEEDED'
          : 'BALANCED';
    }
  } else if (absorptionDetected) {
    priceResponseState =
      ohlcvAbsorptionBias === 'BEARISH'
        ? 'VOLUME_EFFORT_NO_UPWARD_RESULT'
        : ohlcvAbsorptionBias === 'BULLISH'
        ? 'VOLUME_EFFORT_NO_DOWNWARD_RESULT'
        : 'HIGH_EFFORT_LOW_PROGRESS';
  }

  // Profit-taking likelihood: extended Asia/London move followed by stall or opposing delta
  let profitTakingLikelihood: SmcOrderFlowEvidence['derivedMetrics']['profitTakingLikelihood'] =
    'UNAVAILABLE';
  const priorMove = Math.abs(asiaPacific.returnFromPrevClosePct ?? 0);
  const londonMove = Math.abs(london.returnFromSessionOpenPct ?? 0);
  if (asiaPacific.available || london.available) {
    const extendedMove = priorMove >= (instrument === 'XAUUSD' ? 0.45 : 1.0) || londonMove >= (instrument === 'XAUUSD' ? 0.45 : 1.0);
    if (
      extendedMove &&
      (absorptionDetected ||
        handoverReversalBias !== 'NONE' ||
        (asiaPacific.deltaRatioPct !== null &&
          london.deltaRatioPct !== null &&
          Math.sign(asiaPacific.deltaRatioPct) !== Math.sign(london.deltaRatioPct)))
    ) {
      profitTakingLikelihood = 'HIGH';
    } else if (extendedMove || absorptionDetected) {
      profitTakingLikelihood = 'MODERATE';
    } else {
      profitTakingLikelihood = 'LOW';
    }
  }

  // 3. MODEL INTERPRETATION (Explicitly non-institutional-proof disclaimer!)
  let conflictLevel: SmcOrderFlowEvidence['modelInterpretation']['conflictLevel'] = 'NONE';
  if (!executedFlowAvailable && volumeSpikeMultiple === null && handoverReversalBias === 'NONE') {
    conflictLevel = 'UNAVAILABLE';
  } else if (
    (absorptionDetected && handoverReversalBias !== 'NONE') ||
    nyVsLondonBehaviour === 'REVERSED_LONDON' ||
    londonVsAsiaBehaviour === 'REJECTED_ASIA_HIGH' ||
    londonVsAsiaBehaviour === 'REJECTED_ASIA_LOW'
  ) {
    conflictLevel = 'HIGH';
  } else if (absorptionDetected || deltaPriceDivergence || profitTakingLikelihood === 'MODERATE') {
    conflictLevel = 'MODERATE';
  }

  let institutionalConflictSummary =
    'Tidak terdeteksi konflik order flow ekstrem antar-sesi pada data yang tersedia.';
  if (conflictLevel === 'HIGH') {
    if (absorptionDetected && ohlcvAbsorptionBias === 'BEARISH') {
      institutionalConflictSummary =
        'Indikasi Effort-vs-Result BEARISH: tekanan beli/volume besar tidak menghasilkan kelanjutan naik dan tertahan di area likuiditas (potensi absorption/profit-taking).';
    } else if (absorptionDetected && ohlcvAbsorptionBias === 'BULLISH') {
      institutionalConflictSummary =
        'Indikasi Effort-vs-Result BULLISH: tekanan jual/volume besar gagal menekan harga lebih rendah (potensi absorption demand/profit-taking short).';
    } else if (handoverReversalBias !== 'NONE') {
      institutionalConflictSummary = `Terdeteksi konflik pergantian sesi (${activeSession}): sesi aktif menolak ekstrem sesi sebelumnya ke arah ${handoverReversalBias}.`;
    }
  } else if (conflictLevel === 'MODERATE') {
    institutionalConflictSummary =
      'Terdapat perlambatan respons harga terhadap volume atau indikasi profit-taking parsial; tunggu konfirmasi struktur sebelum entry.';
  } else if (conflictLevel === 'UNAVAILABLE') {
    institutionalConflictSummary =
      'Data konflik order flow tidak lengkap (hanya OHLC dasar); tidak ada klaim absorption dibuat.';
  }

  const flowDirectionBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    ohlcvAbsorptionBias !== 'NONE'
      ? ohlcvAbsorptionBias
      : deltaRatioPct !== null && deltaRatioPct >= 8
      ? 'BULLISH'
      : deltaRatioPct !== null && deltaRatioPct <= -8
      ? 'BEARISH'
      : 'NEUTRAL';

  const sessionSummaryParts: string[] = [
    `Sesi aktif: ${activeSession.replace(/_/g, ' ')}`,
    asiaHigh !== null && asiaLow !== null
      ? `Asia [${asiaLow.toFixed(instrument === 'XAUUSD' ? 2 : 1)}–${asiaHigh.toFixed(instrument === 'XAUUSD' ? 2 : 1)}]`
      : 'Asia belum lengkap',
    london.available
      ? `London: ${londonVsAsiaBehaviour.replace(/_/g, ' ')}`
      : 'London belum terbuka',
    newYork.available ? `NY: ${nyVsLondonBehaviour.replace(/_/g, ' ')}` : 'NY pending',
  ];

  const sessionContext: SmcSessionHandoverContext = {
    tradingDate: dayContext.tradingDate,
    timezoneBoundary: dayContext.tradingDayBoundaryRule,
    dstActiveNote: resolveDstActiveNote(nowMs, dayContext.boundaryTimezone),
    activeSession,
    nyPrevCloseReference: nyPrevClose,
    asiaHigh,
    asiaLow,
    asiaRangePct,
    asiaDominantSide,
    londonHigh: london.highPrice,
    londonLow: london.lowPrice,
    londonVsAsiaBehaviour,
    nyVsLondonBehaviour,
    usNewsImpact,
    overlapVolumeAudit: {
      zeroDoubleCountVerified: volumeAudit.zeroDoubleCountVerified,
      asiaBars: volumeAudit.asiaBarCount,
      londonBars: volumeAudit.londonBarCount,
      nyBars: volumeAudit.nyBarCount,
    },
    summary: sessionSummaryParts.join(' · '),
  };

  const orderFlowEvidence: SmcOrderFlowEvidence = {
    observedData: {
      executedFlowAvailable,
      buyVolume,
      sellVolume,
      netDelta,
      deltaRatioPct,
      cvdTrend,
      orderBookAvailable,
      orderBookImbalancePct,
      largeTradesAvailable,
      netLargeDeltaUsd,
      openInterestAvailable,
      openInterestTrend,
      fundingAvailable,
      liquidityWithdrawalDetected,
      dataAvailabilityNote,
    },
    derivedMetrics: {
      effortVsResultRatio,
      priceResponseState,
      volumeSpikeMultiple,
      deltaPriceDivergence,
      absorptionDetected,
      profitTakingLikelihood,
      dominantAggressor,
    },
    modelInterpretation: {
      conflictLevel,
      institutionalConflictSummary,
      nonClaimDisclaimer:
        'Catatan Epistemik: Effort-vs-Result, delta, dan spike volume adalah indikasi perilaku pasar yang diturunkan dari data teramati, BUKAN bukti pasti identitas atau niat institusi.',
    },
  };

  return {
    collection,
    sessionContext,
    orderFlowEvidence,
    absorptionBias: ohlcvAbsorptionBias,
    flowDirectionBias,
    handoverReversalBias,
  };
}
