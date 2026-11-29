import type {
  Candle,
  MarketDirectionSummary,
  MarketPayload,
  MtfScanRow,
  MtfScanTimeframe,
  SignalAlignmentContext,
  StrengthComponentBreakdown,
} from '../../types/market';

function calcEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsiLast(values: number[], period = 14): number {
  if (values.length < period + 1) return 50;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
}

interface RawTfMetrics {
  timeframe: MtfScanTimeframe;
  direction: MtfScanRow['direction'];
  strength: number | null;
  momentum: MtfScanRow['momentum'];
  available: boolean;
  hasRealExecutedDelta: boolean;
  structureScore: number; // -1..+1
  momentumScore: number; // -1..+1
  deltaScore: number; // -1..+1
  composite: number; // -1..+1
}

function measureSingleTimeframe(
  timeframe: MtfScanTimeframe,
  candles: Candle[]
): RawTfMetrics {
  if (!candles || candles.length < 15) {
    return {
      timeframe,
      direction: 'DATA_UNAVAILABLE',
      strength: null,
      momentum: 'UNAVAILABLE',
      available: false,
      hasRealExecutedDelta: false,
      structureScore: 0,
      momentumScore: 0,
      deltaScore: 0,
      composite: 0,
    };
  }

  const closes = candles.map((c) => c.close);
  const ema20 = calcEmaSeries(closes, 20);
  const ema50 = calcEmaSeries(closes, Math.min(50, closes.length));
  const rsi = calcRsiLast(closes, 14);
  const last = closes.length - 1;
  const price = closes[last];
  const e20 = ema20[last];
  const e50 = ema50[last];

  // Price slope over last 5 bars
  const prev5 = closes[Math.max(0, last - 5)];
  const slopePct = prev5 > 0 ? ((price - prev5) / prev5) * 100 : 0;

  // Structure score (-1 to +1) from EMA alignment + recent swing position
  const slice20 = candles.slice(-20);
  const hi20 = Math.max(...slice20.map((c) => c.high));
  const lo20 = Math.min(...slice20.map((c) => c.low));
  const rangePos = hi20 > lo20 ? ((price - lo20) / (hi20 - lo20)) * 2 - 1 : 0;

  let emaAlign = 0;
  if (price > e20 && e20 > e50) emaAlign = 0.85;
  else if (price < e20 && e20 < e50) emaAlign = -0.85;
  else if (price > e20) emaAlign = 0.4;
  else if (price < e20) emaAlign = -0.4;

  const structureScore = Math.max(-1, Math.min(1, emaAlign * 0.7 + rangePos * 0.3));

  // Momentum score (-1 to +1) from RSI(14) and 5-bar slope
  const rsiNorm = Math.max(-1, Math.min(1, (rsi - 50) / 22));
  const slopeNorm = Math.max(-1, Math.min(1, slopePct / 0.8));
  const momentumScore = Math.max(-1, Math.min(1, rsiNorm * 0.65 + slopeNorm * 0.35));

  // Actual executed aggressor delta on this timeframe if takerBuyVolume exists (never tick volume!)
  const recentBars = candles.slice(-3);
  const hasRealExecutedDelta = recentBars.every(
    (c) => typeof c.takerBuyVolume === 'number' && typeof c.takerSellVolume === 'number'
  );
  let deltaScore = 0;
  if (hasRealExecutedDelta) {
    const buySum = recentBars.reduce((a, c) => a + (c.takerBuyVolume ?? 0), 0);
    const sellSum = recentBars.reduce((a, c) => a + (c.takerSellVolume ?? 0), 0);
    const tot = buySum + sellSum;
    if (tot > 0) {
      deltaScore = Math.max(-1, Math.min(1, ((buySum - sellSum) / tot) * 3.5));
    }
  }

  const composite = hasRealExecutedDelta
    ? structureScore * 0.45 + momentumScore * 0.35 + deltaScore * 0.2
    : structureScore * 0.55 + momentumScore * 0.45;

  let direction: MtfScanRow['direction'] = 'SIDEWAYS';
  if (composite >= 0.16) direction = 'BULLISH';
  else if (composite <= -0.16) direction = 'BEARISH';

  // Honest 0..100 directional strength (NO artificial +50 baseline!)
  const strength = Math.min(98, Math.max(5, Math.round(Math.abs(composite) * 100)));

  const momentum: MtfScanRow['momentum'] =
    Math.abs(momentumScore) >= 0.58
      ? 'STRONG'
      : Math.abs(momentumScore) >= 0.28
      ? 'MODERATE'
      : 'WEAK';

  return {
    timeframe,
    direction,
    strength,
    momentum,
    available: true,
    hasRealExecutedDelta,
    structureScore,
    momentumScore,
    deltaScore,
    composite,
  };
}

function resolveRowConfirmation(
  tf: MtfScanTimeframe,
  dir: MtfScanRow['direction'],
  strength: number | null,
  d1Dir: MtfScanRow['direction'],
  h4Dir: MtfScanRow['direction'],
  htfConflict: boolean
): { confirmation: MtfScanRow['confirmation']; basisNote: string } {
  if (dir === 'DATA_UNAVAILABLE' || strength === null) {
    return {
      confirmation: 'UNAVAILABLE',
      basisNote: 'INSUFFICIENT DATA — Candle belum mencukupi (< 15 bar)',
    };
  }
  if (dir === 'SIDEWAYS') {
    return { confirmation: 'PENDING', basisNote: 'SIDEWAYS — Menunggu breakout arah' };
  }

  // Higher-timeframe D1 & H4 evaluation (checked separately, never overwritten!)
  if (tf === 'D1') {
    if (htfConflict) return { confirmation: 'CONFLICT', basisNote: 'HTF CONFLICT (D1 ≠ H4)' };
    if (h4Dir === dir) return { confirmation: 'CONFIRMED', basisNote: 'D1 & H4 selaras' };
    return { confirmation: 'PENDING', basisNote: 'D1 aktif, menunggu konfirmasi H4' };
  }
  if (tf === 'H4') {
    if (htfConflict) return { confirmation: 'CONFLICT', basisNote: 'HTF CONFLICT (D1 ≠ H4)' };
    if (d1Dir === dir) return { confirmation: 'CONFIRMED', basisNote: 'H4 & D1 selaras' };
    if (d1Dir === 'SIDEWAYS' || d1Dir === 'DATA_UNAVAILABLE') {
      return { confirmation: 'PENDING', basisNote: 'D1 sideways/unavailable — tunggu konfirmasi D1' };
    }
    return { confirmation: 'COUNTER_TREND', basisNote: 'H4 berlawanan dengan D1' };
  }

  // Smaller timeframes (H2, H1, M45, M30, M15, M5)
  if (htfConflict) {
    return {
      confirmation: 'CONFLICT',
      basisNote: 'HTF CONFLICT — D1 & H4 bertentangan, TF kecil tidak boleh CONFIRMED',
    };
  }

  if (d1Dir === 'BULLISH' || d1Dir === 'BEARISH') {
    if (dir === d1Dir) {
      if (h4Dir === d1Dir && strength >= 35) {
        return {
          confirmation: 'CONFIRMED',
          basisNote: 'SHORT-TERM CONFIRMATION — Searah D1 & H4',
        };
      }
      return {
        confirmation: 'PENDING',
        basisNote: 'Searah D1 namun H4 belum mengonfirmasi penuh',
      };
    }
    return {
      confirmation: 'COUNTER_TREND',
      basisNote: `SHORT-TERM COUNTER TREND — Melawan tren utama D1 (${d1Dir})`,
    };
  }

  // D1 is SIDEWAYS or DATA_UNAVAILABLE
  if (h4Dir === 'BULLISH' || h4Dir === 'BEARISH') {
    if (dir === h4Dir) {
      return {
        confirmation: 'PENDING',
        basisNote: 'Searah H4 (D1 masih SIDEWAYS)',
      };
    }
    return {
      confirmation: 'COUNTER_TREND',
      basisNote: `SHORT-TERM COUNTER TREND — Melawan H4 (${h4Dir})`,
    };
  }

  return { confirmation: 'PENDING', basisNote: 'HTF netral — menunggu tren D1/H4' };
}

/**
 * Pure informational Multi-Timeframe Scan, Market Direction Strength & Signal Alignment Context.
 * NOT a 3rd trading signal; never alters SMC Signal or Trade 1D Entry/SL/TP decisions.
 */
export function computeMtfDirectionSummary(payload: MarketPayload): MarketDirectionSummary {
  const {
    instrument,
    spotPrice,
    dailyCandles,
    h4Candles,
    h2Candles,
    h1Candles,
    m45Candles,
    m30Candles,
    m15Candles,
    m5Candles,
    mtfDeltaBuckets,
    orderBook,
  } = payload;

  const rawMap: RawTfMetrics[] = [
    measureSingleTimeframe('D1', dailyCandles),
    measureSingleTimeframe('H4', h4Candles),
    measureSingleTimeframe('H2', h2Candles),
    measureSingleTimeframe('H1', h1Candles),
    measureSingleTimeframe('M45', m45Candles),
    measureSingleTimeframe('M30', m30Candles),
    measureSingleTimeframe('M15', m15Candles),
    measureSingleTimeframe('M5', m5Candles),
  ];

  const d1Raw = rawMap[0];
  const h4Raw = rawMap[1];
  const d1Dir = d1Raw.direction;
  const h4Dir = h4Raw.direction;

  // Check D1 and H4 separately — never overwrite D1 with H4!
  const htfConflict =
    (d1Dir === 'BULLISH' && h4Dir === 'BEARISH') ||
    (d1Dir === 'BEARISH' && h4Dir === 'BULLISH');

  const rows: MtfScanRow[] = rawMap.map((m) => {
    const { confirmation, basisNote } = resolveRowConfirmation(
      m.timeframe,
      m.direction,
      m.strength,
      d1Dir,
      h4Dir,
      htfConflict
    );
    return {
      timeframe: m.timeframe,
      direction: m.direction,
      strength: m.strength,
      momentum: m.momentum,
      confirmation,
      available: m.available,
      basisNote,
    };
  });

  const availableRaw = rawMap.filter((r) => r.available);
  const availableRows = rows.filter((r) => r.available && r.strength !== null);

  // Normalized BUY vs SELL Pressure across timeframes (balanced TF weights so H4 raw volume doesn't drown out M5..H1)
  const flowBuckets = mtfDeltaBuckets.filter((b) => b.available && b.buyVolume + b.sellVolume > 0);
  const orderFlowAvailable = flowBuckets.length > 0;
  let buyPressurePct: number | null = null;
  let sellPressurePct: number | null = null;

  const bucketWeights: Record<string, number> = {
    M5: 0.14,
    M15: 0.16,
    M30: 0.14,
    M45: 0.12,
    H1: 0.16,
    H2: 0.14,
    H4: 0.14,
  };

  if (orderFlowAvailable) {
    let weightedBuy = 0;
    let totalBucketW = 0;
    for (const b of flowBuckets) {
      const tot = b.buyVolume + b.sellVolume;
      if (tot > 0) {
        const w = bucketWeights[b.timeframe] ?? 0.14;
        weightedBuy += (b.buyVolume / tot) * 100 * w;
        totalBucketW += w;
      }
    }
    if (totalBucketW > 0) {
      let rawBuy = weightedBuy / totalBucketW;
      if (orderBook.available) {
        rawBuy = rawBuy * 0.9 + (50 + orderBook.imbalancePct * 0.4) * 0.1;
      }
      buyPressurePct = Math.round(Math.min(95, Math.max(5, rawBuy)));
      sellPressurePct = 100 - buyPressurePct;
    }
  }

  if (availableRows.length === 0) {
    return {
      instrument,
      dominantDirection: 'DATA_UNAVAILABLE',
      netStrength: 0,
      buyPressurePct,
      sellPressurePct,
      orderFlowAvailable,
      mtfAlignment: 'DATA_UNAVAILABLE',
      aiExplanation:
        'INSUFFICIENT DATA — Data candle multi-timeframe belum mencukupi (< 15 bar) untuk menyimpulkan arah pasar.',
      dataBasisNote: 'INSUFFICIENT DATA',
      components: [],
      signalContext: {
        mainDirection: 'DATA_UNAVAILABLE',
        shortTermDirection: 'DATA_UNAVAILABLE',
        currentPriceBehavior: 'DATA TIDAK CUKUP',
        signalCondition: 'WAIT',
        invalidationLevel: null,
        isInvalidated: false,
        biasReason: 'Candle historis belum mencukupi untuk membaca struktur dan level invalidasi.',
      },
      rows,
    };
  }

  // Timeframe importance weights for structure & momentum aggregation
  const tfWeights: Record<MtfScanTimeframe, number> = {
    D1: 0.22,
    H4: 0.18,
    H2: 0.13,
    H1: 0.13,
    M45: 0.1,
    M30: 0.09,
    M15: 0.08,
    M5: 0.07,
  };

  let structWeighted = 0;
  let momWeighted = 0;
  let alignWeighted = 0;
  let tfWeightSum = 0;

  for (const r of availableRaw) {
    const w = tfWeights[r.timeframe];
    structWeighted += r.structureScore * w;
    momWeighted += r.momentumScore * w;
    const dirSign = r.direction === 'BULLISH' ? 1 : r.direction === 'BEARISH' ? -1 : 0;
    alignWeighted += dirSign * w;
    tfWeightSum += w;
  }

  const structSigned = tfWeightSum > 0 ? structWeighted / tfWeightSum : 0;
  const momSigned = tfWeightSum > 0 ? momWeighted / tfWeightSum : 0;
  const alignSignedRaw = tfWeightSum > 0 ? alignWeighted / tfWeightSum : 0;
  // Penalize alignment score if HTF D1 vs H4 conflicts
  const alignSigned = htfConflict ? alignSignedRaw * 0.4 : alignSignedRaw;

  const volumeSigned =
    orderFlowAvailable && buyPressurePct !== null
      ? Math.max(-1, Math.min(1, (buyPressurePct - 50) / 35))
      : 0;

  // Component weights (normalized to 100% across available components)
  const wStruct = orderFlowAvailable ? 35 : 45;
  const wMom = orderFlowAvailable ? 25 : 35;
  const wVol = orderFlowAvailable ? 20 : 0;
  const wAlign = 20;
  const totalCompW = wStruct + wMom + wVol + wAlign; // 100

  const signedNet =
    (structSigned * wStruct +
      momSigned * wMom +
      volumeSigned * wVol +
      alignSigned * wAlign) /
    totalCompW;

  // Honest 0..100 overall strength (NO artificial +50 baseline!)
  const netStrength = Math.min(98, Math.max(0, Math.round(Math.abs(signedNet) * 100)));

  let dominantDirection: MarketDirectionSummary['dominantDirection'] = 'NEUTRAL';
  if (signedNet >= 0.12) dominantDirection = 'BULLISH';
  else if (signedNet <= -0.12) dominantDirection = 'BEARISH';

  const domSign = dominantDirection === 'BEARISH' ? -1 : 1;

  const dirFromSigned = (v: number): StrengthComponentBreakdown['direction'] =>
    v >= 0.12 ? 'BULLISH' : v <= -0.12 ? 'BEARISH' : 'NEUTRAL';

  const components: StrengthComponentBreakdown[] = [
    {
      id: 'structure',
      label: 'Price Structure',
      weightPct: wStruct,
      score0to100: Math.round(Math.abs(structSigned) * 100),
      contributionPts: Math.round(structSigned * domSign * wStruct),
      direction: dirFromSigned(structSigned),
      available: true,
      detail: 'EMA 20/50 & posisi swing 20-bar multi-TF',
    },
    {
      id: 'momentum',
      label: 'Momentum (RSI & Slope)',
      weightPct: wMom,
      score0to100: Math.round(Math.abs(momSigned) * 100),
      contributionPts: Math.round(momSigned * domSign * wMom),
      direction: dirFromSigned(momSigned),
      available: true,
      detail: 'RSI(14) & kemiringan 5-bar multi-TF',
    },
    {
      id: 'volume',
      label: 'Executed Volume / Delta',
      weightPct: wVol,
      score0to100: orderFlowAvailable ? Math.round(Math.abs(volumeSigned) * 100) : null,
      contributionPts: orderFlowAvailable ? Math.round(volumeSigned * domSign * wVol) : 0,
      direction: orderFlowAvailable ? dirFromSigned(volumeSigned) : 'UNAVAILABLE',
      available: orderFlowAvailable,
      detail:
        orderFlowAvailable && buyPressurePct !== null && sellPressurePct !== null
          ? `Normalized BUY ${buyPressurePct}% vs SELL ${sellPressurePct}%`
          : 'DATA UNAVAILABLE — Executed aggressor volume tidak tersedia',
    },
    {
      id: 'alignment',
      label: 'MTF Alignment',
      weightPct: wAlign,
      score0to100: Math.round(Math.abs(alignSigned) * 100),
      contributionPts: Math.round(alignSigned * domSign * wAlign),
      direction: dirFromSigned(alignSigned),
      available: true,
      detail: htfConflict
        ? 'Terpotong penalti HTF Conflict (D1 ≠ H4)'
        : `${rows.filter((r) => r.confirmation === 'CONFIRMED').length}/${availableRows.length} TF terkonfirmasi`,
    },
  ];

  // Alignment classification
  const ltfRows = rows.filter(
    (r) =>
      r.available &&
      (r.timeframe === 'H1' ||
        r.timeframe === 'M45' ||
        r.timeframe === 'M30' ||
        r.timeframe === 'M15' ||
        r.timeframe === 'M5')
  );
  const bullLtf = ltfRows.filter((r) => r.direction === 'BULLISH').map((r) => r.timeframe);
  const bearLtf = ltfRows.filter((r) => r.direction === 'BEARISH').map((r) => r.timeframe);

  let mtfAlignment: MarketDirectionSummary['mtfAlignment'] = 'NEUTRAL';
  if (htfConflict) {
    mtfAlignment = 'HTF_CONFLICT';
  } else if (d1Dir === 'BULLISH' && (h4Dir === 'BULLISH' || h4Dir === 'SIDEWAYS') && bullLtf.length >= 3 && bearLtf.length <= 1) {
    mtfAlignment = 'ALIGNED_BULLISH';
  } else if (d1Dir === 'BEARISH' && (h4Dir === 'BEARISH' || h4Dir === 'SIDEWAYS') && bearLtf.length >= 3 && bullLtf.length <= 1) {
    mtfAlignment = 'ALIGNED_BEARISH';
  } else if (rows.some((r) => r.confirmation === 'COUNTER_TREND' || r.confirmation === 'CONFLICT')) {
    mtfAlignment = 'MTF_CONFLICT';
  }

  // Signal Alignment Context (Main Direction vs Short-Term Price Action + Invalidation)
  const mainDirection: SignalAlignmentContext['mainDirection'] =
    d1Dir === 'BULLISH' || d1Dir === 'BEARISH'
      ? d1Dir
      : h4Dir === 'BULLISH' || h4Dir === 'BEARISH'
      ? h4Dir
      : dominantDirection;

  const m5Row = rows.find((r) => r.timeframe === 'M5');
  const m15Row = rows.find((r) => r.timeframe === 'M15');
  const m5Dir = m5Row?.direction ?? 'DATA_UNAVAILABLE';
  const m15Dir = m15Row?.direction ?? 'DATA_UNAVAILABLE';

  let shortTermDirection: SignalAlignmentContext['shortTermDirection'] = 'SIDEWAYS';
  if (m5Dir === 'DATA_UNAVAILABLE' && m15Dir === 'DATA_UNAVAILABLE') {
    shortTermDirection = 'DATA_UNAVAILABLE';
  } else if (m5Dir === m15Dir && (m5Dir === 'BULLISH' || m5Dir === 'BEARISH')) {
    shortTermDirection = m5Dir;
  } else if (m5Dir === 'BULLISH' || m5Dir === 'BEARISH') {
    shortTermDirection = m5Dir;
  } else if (m15Dir === 'BULLISH' || m15Dir === 'BEARISH') {
    shortTermDirection = m15Dir;
  }

  // Structural invalidation level from H4 (fallback D1) 20-bar swing
  const refCandles = h4Candles.length >= 10 ? h4Candles : dailyCandles;
  const refSlice = refCandles.slice(-20);
  const dec = instrument === 'XAUUSD' ? 2 : 1;
  let invalidationLevel: number | null = null;
  let isInvalidated = false;

  if (refSlice.length > 0 && (mainDirection === 'BULLISH' || mainDirection === 'BEARISH')) {
    if (mainDirection === 'BEARISH') {
      invalidationLevel = Number(Math.max(...refSlice.map((c) => c.high)).toFixed(dec));
      isInvalidated = spotPrice > 0 && spotPrice > invalidationLevel;
    } else {
      invalidationLevel = Number(Math.min(...refSlice.map((c) => c.low)).toFixed(dec));
      isInvalidated = spotPrice > 0 && spotPrice < invalidationLevel;
    }
  }

  let currentPriceBehavior = 'KONSOLIDASI / MENUNGGU KONFIRMASI';
  let signalCondition: SignalAlignmentContext['signalCondition'] = 'WAIT';
  let biasReason = '';

  if (isInvalidated && invalidationLevel !== null) {
    currentPriceBehavior = 'STRUKTUR UTAMA TERTEMBUS';
    signalCondition = 'INVALIDATED';
    biasReason = `Harga (${spotPrice.toFixed(dec)}) telah menembus level invalidasi struktur (${invalidationLevel.toFixed(dec)}). Bias ${mainDirection} sebelumnya batal sampai struktur baru terbentuk.`;
  } else if (htfConflict) {
    currentPriceBehavior = 'KONFLIK HTF (D1 ≠ H4)';
    signalCondition = 'WAIT';
    biasReason = `D1 (${d1Dir}) dan H4 (${h4Dir}) saling bertentangan. Timeframe kecil tidak boleh dianggap terkonfirmasi sebelum HTF kembali searah.`;
  } else if (
    (mainDirection === 'BEARISH' && shortTermDirection === 'BULLISH') ||
    (mainDirection === 'BULLISH' && shortTermDirection === 'BEARISH')
  ) {
    const bothFlipped = m5Dir === shortTermDirection && m15Dir === shortTermDirection;
    currentPriceBehavior =
      mainDirection === 'BEARISH' ? 'COUNTER-TREND RECOVERY' : 'COUNTER-TREND PULLBACK';
    signalCondition = bothFlipped ? 'COUNTER-TREND' : 'PULLBACK';
    const invText =
      invalidationLevel !== null
        ? ` selama harga masih bertahan di ${mainDirection === 'BEARISH' ? 'bawah' : 'atas'} level invalidasi ${invalidationLevel.toFixed(dec)}`
        : '';
    biasReason = `Rebound/pullback jangka pendek (${m5Dir === shortTermDirection ? 'M5' : ''}${m15Dir === shortTermDirection ? (m5Dir === shortTermDirection ? '+M15' : 'M15') : ''}) sedang melawan tren utama ${mainDirection} (D1/H4). Bias utama tetap ${mainDirection}${invText}.`;
  } else if (
    (mainDirection === 'BULLISH' || mainDirection === 'BEARISH') &&
    shortTermDirection === mainDirection
  ) {
    currentPriceBehavior = 'SELARAS TREN UTAMA';
    signalCondition = 'ACTIVE';
    biasReason = `Struktur D1/H4 (${mainDirection}) selaras dengan momentum jangka pendek M5/M15${
      invalidationLevel !== null ? `, invalidasi di ${invalidationLevel.toFixed(dec)}` : ''
    }.`;
  } else {
    currentPriceBehavior = 'KONSOLIDASI / MENUNGGU';
    signalCondition = 'WAIT';
    biasReason = `Belum ada keselarasan kuat antara HTF (${d1Dir}/${h4Dir}) dan LTF (${shortTermDirection}).`;
  }

  // Dynamic beginner-friendly Indonesian AI summary
  const flowNote =
    orderFlowAvailable && buyPressurePct !== null && sellPressurePct !== null
      ? `Tekanan order flow ternormalisasi: BUY ${buyPressurePct}% vs SELL ${sellPressurePct}%.`
      : 'Volume agresor BUY/SELL aktual belum tersedia (hanya struktur & momentum harga yang dibaca).';

  let aiExplanation = '';
  if (mtfAlignment === 'HTF_CONFLICT') {
    aiExplanation = `KONFLIK HTF — D1 (${d1Dir}) bertentangan dengan H4 (${h4Dir}). Sinyal konfirmasi ditahan sementara sampai timeframe besar selaras. ${flowNote}`;
  } else if (mtfAlignment === 'ALIGNED_BULLISH') {
    aiExplanation = `SHORT-TERM CONFIRMATION — Tekanan BUY selaras dari D1/H4 hingga timeframe intraday (${bullLtf.join(', ')}). ${flowNote}`;
  } else if (mtfAlignment === 'ALIGNED_BEARISH') {
    aiExplanation = `SHORT-TERM CONFIRMATION — Tekanan SELL selaras dari D1/H4 hingga timeframe intraday (${bearLtf.join(', ')}). ${flowNote}`;
  } else if (mtfAlignment === 'MTF_CONFLICT') {
    aiExplanation = `SHORT-TERM COUNTER TREND — Pergerakan jangka pendek (${
      shortTermDirection === 'BULLISH' ? bullLtf.join(', ') || 'M5' : bearLtf.join(', ') || 'M5'
    }) bergerak melawan tren utama ${mainDirection} (${d1Dir}). ${biasReason} ${flowNote}`;
  } else {
    aiExplanation = `Pasar bergerak konsolidasi/sideways pada sebagian besar timeframe. ${flowNote}`;
  }

  return {
    instrument,
    dominantDirection,
    netStrength,
    buyPressurePct,
    sellPressurePct,
    orderFlowAvailable,
    mtfAlignment,
    aiExplanation,
    dataBasisNote: orderFlowAvailable
      ? 'Komponen terkalibrasi: Structure + Momentum + Normalized Executed Delta + MTF Alignment'
      : 'Komponen terkalibrasi: Structure + Momentum + MTF Alignment (Executed Delta unavailable)',
    components,
    signalContext: {
      mainDirection,
      shortTermDirection,
      currentPriceBehavior,
      signalCondition,
      invalidationLevel,
      isInvalidated,
      biasReason,
    },
    rows,
  };
}
