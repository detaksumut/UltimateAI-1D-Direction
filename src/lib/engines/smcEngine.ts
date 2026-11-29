import type {
  Candle,
  ChartMarker,
  FeedHealthStatus,
  Instrument,
  MtfConditionRow,
  SmcSignalResult,
  SupplyDemandZone,
  Timeframe,
} from '../../types/market';

function calcEma(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsi(values: number[], period = 14): number[] {
  if (values.length < period + 1) return values.map(() => 50);
  const out: number[] = new Array(values.length).fill(50);
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function calcMacd(values: number[]) {
  const ema12 = calcEma(values, 12);
  const ema26 = calcEma(values, 26);
  const macdLine = values.map((_, i) => ema12[i] - ema26[i]);
  const macdSignal = calcEma(macdLine, 9);
  const macdHist = macdLine.map((v, i) => v - macdSignal[i]);
  return { macdLine, macdSignal, macdHist };
}

function detectBias(candles: Candle[], sourceLabel: string, tf: MtfConditionRow['timeframe']): MtfConditionRow {
  if (candles.length < 25) {
    return { timeframe: tf, bias: 'SIDEWAYS', rsi14: 50, sourceLabel };
  }
  const closes = candles.map((c) => c.close);
  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);
  const rsi = calcRsi(closes, 14);
  const last = closes.length - 1;
  const lastRsi = Number(rsi[last].toFixed(1));
  const c = closes[last];
  const e20 = ema20[last];
  const e50 = ema50[last];

  let bias: MtfConditionRow['bias'] = 'SIDEWAYS';
  if (c > e20 && e20 > e50 && lastRsi > 52) bias = 'BULLISH';
  else if (c < e20 && e20 < e50 && lastRsi < 48) bias = 'BEARISH';
  else if (c < e50 && lastRsi < 46) bias = 'BEARISH';
  else if (c > e50 && lastRsi > 54) bias = 'BULLISH';

  return { timeframe: tf, bias, rsi14: lastRsi, sourceLabel };
}

function detectZonesAndMarkers(candles: Candle[], instrument: Instrument) {
  const zones: SupplyDemandZone[] = [];
  const markers: ChartMarker[] = [];
  const chartMarkers: ChartMarker[] = [];
  if (candles.length < 30) return { zones, markers, chartMarkers };

  const decimals = instrument === 'XAUUSD' ? 2 : 1;
  const recentStart = Math.max(5, candles.length - 95);

  // Detect Supply & Demand impulsive origin candles
  for (let i = recentStart; i < candles.length - 4; i++) {
    const c = candles[i];
    const next1 = candles[i + 1];
    const next2 = candles[i + 2];
    const body = Math.abs(c.close - c.open);
    const range = Math.max(c.high - c.low, 0.0001);
    const avgBody =
      candles
        .slice(Math.max(0, i - 10), i)
        .reduce((acc, x) => acc + Math.abs(x.close - x.open), 0) / 10 || range;

    // Bearish Supply Origin: small/bullish base followed by strong bearish displacement
    if (
      next1.close < next1.open &&
      next2.close < next2.open &&
      Math.abs(next1.close - next1.open) + Math.abs(next2.close - next2.open) > avgBody * 2.6 &&
      next2.close < c.low
    ) {
      const top = c.high;
      const bottom = Math.min(c.open, c.close);
      let tests = 0;
      for (let j = i + 3; j < candles.length; j++) {
        if (candles[j].high >= bottom && candles[j].low <= top) tests++;
      }
      const status = tests === 0 ? 'FRESH' : 'TESTED';
      const shortLabel =
        status === 'FRESH' ? 'FRESH SUPPLY' : `SUPPLY (${tests}x)`;
      const label =
        status === 'FRESH'
          ? `FRESH SUPPLY [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`
          : `TESTED SUPPLY (${tests}x) [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`;
      if (zones.filter((z) => z.kind === 'SUPPLY').length < 3) {
        zones.push({
          id: `sup_${i}`,
          kind: 'SUPPLY',
          status,
          testCount: tests,
          top,
          bottom,
          startIndex: i,
          label,
          shortLabel,
          isRelevant: status === 'FRESH' || tests <= 2,
        });
      }
    }

    // Bullish Demand Origin: base followed by strong bullish displacement
    if (
      next1.close > next1.open &&
      next2.close > next2.open &&
      Math.abs(next1.close - next1.open) + Math.abs(next2.close - next2.open) > avgBody * 2.6 &&
      next2.close > c.high &&
      body <= avgBody * 1.6
    ) {
      const top = Math.max(c.open, c.close);
      const bottom = c.low;
      let tests = 0;
      for (let j = i + 3; j < candles.length; j++) {
        if (candles[j].low <= top && candles[j].high >= bottom) tests++;
      }
      const status = tests === 0 ? 'FRESH' : 'TESTED';
      const shortLabel =
        status === 'FRESH' ? 'FRESH DEMAND' : `DEMAND (${tests}x)`;
      const label =
        status === 'FRESH'
          ? `FRESH DEMAND [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`
          : `TESTED DEMAND (${tests}x) [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`;
      if (zones.filter((z) => z.kind === 'DEMAND').length < 2) {
        zones.push({
          id: `dem_${i}`,
          kind: 'DEMAND',
          status,
          testCount: tests,
          top,
          bottom,
          startIndex: i,
          label,
          shortLabel,
          isRelevant: status === 'FRESH' || tests <= 2,
        });
      }
    }
  }

  // Historical markers preserved for SMC Signal logic
  let lastStructureDir: 'BULL' | 'BEAR' | null = null;
  let lastChartMarkerIndex = -999;

  for (let i = Math.max(20, candles.length - 45); i < candles.length; i++) {
    const prev20High = Math.max(...candles.slice(i - 20, i).map((x) => x.high));
    const prev20Low = Math.min(...candles.slice(i - 20, i).map((x) => x.low));
    const cur = candles[i];
    const prev = candles[i - 1];

    // Confirmed displacement check: body covers >= 45% of candle range so weak wicks don't spam BOS
    const range = Math.max(cur.high - cur.low, 0.0001);
    const bodyRatio = Math.abs(cur.close - cur.open) / range;

    if (cur.close > prev20High && prev.close <= prev20High) {
      markers.push({
        id: `bos_buy_${i}`,
        index: i,
        time: cur.time,
        price: cur.low,
        type: 'BUY_BOS_WATCH',
        label: 'BUY BOS WATCH',
      });

      if (bodyRatio >= 0.45 && i - lastChartMarkerIndex >= 8) {
        const isChoch = lastStructureDir === 'BEAR';
        if (lastStructureDir !== 'BULL' || i - lastChartMarkerIndex >= 16) {
          chartMarkers.push({
            id: `c_bull_${i}`,
            index: i,
            time: cur.time,
            price: cur.low,
            type: isChoch ? 'CHOCH_BULL' : 'BULL_BOS',
            label: isChoch ? 'BULLISH CHoCH' : 'BULLISH BOS',
          });
          lastStructureDir = 'BULL';
          lastChartMarkerIndex = i;
        }
      }
    } else if (cur.close < prev20Low && prev.close >= prev20Low) {
      markers.push({
        id: `bos_sell_${i}`,
        index: i,
        time: cur.time,
        price: cur.high,
        type: 'SELL_BOS',
        label: 'SELL BOS',
      });

      if (bodyRatio >= 0.45 && i - lastChartMarkerIndex >= 8) {
        const isChoch = lastStructureDir === 'BULL';
        if (lastStructureDir !== 'BEAR' || i - lastChartMarkerIndex >= 16) {
          chartMarkers.push({
            id: `c_bear_${i}`,
            index: i,
            time: cur.time,
            price: cur.high,
            type: isChoch ? 'CHOCH_BEAR' : 'SELL_BOS',
            label: isChoch ? 'BEARISH CHoCH' : 'BEARISH BOS',
          });
          lastStructureDir = 'BEAR';
          lastChartMarkerIndex = i;
        }
      }
    } else if (cur.low < prev20Low && cur.close > prev20Low && cur.close > cur.open) {
      markers.push({
        id: `sweep_${i}`,
        index: i,
        time: cur.time,
        price: cur.low,
        type: 'SWEEP',
        label: 'SWEEP',
      });
    }
  }

  return { zones, markers: markers.slice(-4), chartMarkers: chartMarkers.slice(-2) };
}

/**
 * Pure independent SMC v2 + Chart Signal engine.
 * Never reads or depends on Trade 1D / D1 external market flow.
 */
export function computeSmcSignal(params: {
  instrument: Instrument;
  timeframe: Timeframe;
  candles: Candle[];
  dailyCandles: Candle[];
  h4Candles: Candle[];
  h1Candles: Candle[];
  m15Candles: Candle[];
  m5Candles: Candle[];
  liveBid: number;
  liveAsk: number;
  spread: number;
  sourceLabel: string;
  feedHealth?: FeedHealthStatus;
}): SmcSignalResult {
  const {
    instrument,
    timeframe,
    candles,
    dailyCandles,
    h4Candles,
    h1Candles,
    m15Candles,
    m5Candles,
    liveBid,
    liveAsk,
    spread,
    sourceLabel,
    feedHealth,
  } = params;

  const closes = candles.map((c) => c.close);
  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);
  const ema200 = calcEma(closes, 200);
  const rsi14 = calcRsi(closes, 14);
  const { macdLine, macdSignal, macdHist } = calcMacd(closes);

  const mtfRows: MtfConditionRow[] = [
    detectBias(dailyCandles, sourceLabel, 'D1'),
    detectBias(h4Candles, sourceLabel, 'H4'),
    detectBias(h1Candles, sourceLabel, 'H1'),
    detectBias(m15Candles, sourceLabel, 'M15'),
    detectBias(m5Candles, sourceLabel, 'M5'),
  ];

  const d1 = mtfRows[0];
  const h4 = mtfRows[1];
  const h1 = mtfRows[2];
  const m15 = mtfRows[3];

  const { zones, markers, chartMarkers } = detectZonesAndMarkers(candles, instrument);

  const slice20 = candles.slice(-20);
  const swingHigh20 = slice20.length > 0 ? Math.max(...slice20.map((c) => c.high)) : liveAsk;
  const swingLow20 = slice20.length > 0 ? Math.min(...slice20.map((c) => c.low)) : liveBid;

  const nearestSupply = zones
    .filter((z) => z.kind === 'SUPPLY' && z.bottom >= liveBid)
    .sort((a, b) => a.bottom - b.bottom)[0];
  const nearestDemand = zones
    .filter((z) => z.kind === 'DEMAND' && z.top <= liveAsk)
    .sort((a, b) => b.top - a.top)[0];

  const r1Level = nearestSupply ? nearestSupply.bottom : swingHigh20;
  const s1Level = nearestDemand ? nearestDemand.top : swingLow20;

  // SMC Multi-Timeframe Gate Logic (preserved intact)
  let signal: SmcSignalResult['signal'] = 'WAIT';
  let headline = 'WAIT';
  let reason = 'Sweep belum diikuti displacement yang terkonfirmasi.';
  let gateStatus = 'TF belum selaras — Tunggu konfirmasi';
  let entry: number | null = null;
  let stopLoss: number | null = null;
  let takeProfit1: number | null = null;
  let takeProfit2: number | null = null;
  let riskReward: string | null = null;
  let confidence: number | null = null;

  const recentSweepOrBos = markers[markers.length - 1];
  const riskDist = Math.max((swingHigh20 - swingLow20) * 0.45, liveBid * 0.0025);

  if (d1.bias === 'BULLISH' && h4.bias === 'BULLISH' && h1.bias !== 'BEARISH' && m15.bias !== 'BEARISH') {
    if (recentSweepOrBos && (recentSweepOrBos.type === 'BUY_BOS_WATCH' || recentSweepOrBos.type === 'SWEEP')) {
      signal = 'BUY';
      headline = 'BUY';
      reason = 'D1-H4 BULLISH searah dengan BOS/Sweep bullish pada struktur aktif.';
      gateStatus = 'Gate entry aktif: BUY (D1-H4 searah, H1-M15 tidak melawan)';
      entry = liveAsk;
      stopLoss = Number((entry - riskDist).toFixed(instrument === 'XAUUSD' ? 2 : 1));
      takeProfit1 = Number((entry + riskDist * 1.5).toFixed(instrument === 'XAUUSD' ? 2 : 1));
      takeProfit2 = Number((entry + riskDist * 2.5).toFixed(instrument === 'XAUUSD' ? 2 : 1));
      riskReward = '1 : 2.5';
      confidence = 72;
    } else {
      gateStatus = 'Gate entry aktif: BUY (D1-H4 searah, menunggu BOS/displacement)';
    }
  } else if (d1.bias === 'BEARISH' && h4.bias === 'BEARISH' && h1.bias !== 'BULLISH' && m15.bias !== 'BULLISH') {
    if (recentSweepOrBos && recentSweepOrBos.type === 'SELL_BOS') {
      signal = 'SELL';
      headline = 'SELL';
      reason = 'D1-H4 BEARISH searah dengan SELL BOS dan rejection area supply.';
      gateStatus = 'Gate entry aktif: SELL (D1-H4 searah, H1-M15 tidak melawan)';
      entry = liveBid;
      stopLoss = Number((entry + riskDist).toFixed(instrument === 'XAUUSD' ? 2 : 1));
      takeProfit1 = Number((entry - riskDist * 1.5).toFixed(instrument === 'XAUUSD' ? 2 : 1));
      takeProfit2 = Number((entry - riskDist * 2.5).toFixed(instrument === 'XAUUSD' ? 2 : 1));
      riskReward = '1 : 2.5';
      confidence = 71;
    } else {
      gateStatus = 'Gate entry aktif: SELL (D1-H4 searah, H1-M15 tidak melawan)';
      reason = `Tren ${d1.bias} (D1-H4 dominan). Belum ada sinyal SELL BOS yang sejalan.`;
    }
  } else {
    reason = `Struktur D1 (${d1.bias}) & H4 (${h4.bias}) belum selaras dengan konfirmasi displacement.`;
  }

  const lastRsi = rsi14[rsi14.length - 1] ?? 50;
  const lastClose = closes[closes.length - 1] ?? liveBid;
  const lastEma20 = ema20[ema20.length - 1] ?? lastClose;
  const trendStr = lastClose > lastEma20 ? 'BULLISH' : lastClose < lastEma20 ? 'BEARISH' : 'NETRAL';
  const momStr = lastRsi >= 60 ? 'KUAT NAIK' : lastRsi <= 40 ? 'KUAT TURUN' : 'NETRAL';
  const dec = instrument === 'XAUUSD' ? 2 : 1;

  const summaryText = `Struktur ${timeframe}: Tren terhitung ${trendStr}, momentum ${momStr}, RSI(14) bernilai ${lastRsi.toFixed(1)}. Level Swing 20-bar: Resistance terdekat di ${swingHigh20.toFixed(dec)}, Support di ${swingLow20.toFixed(dec)}.`;

  const sentimentBullPct = Math.round(
    Math.min(88, Math.max(12, 50 + (lastRsi - 50) * 0.8 + (lastClose > lastEma20 ? 8 : -8)))
  );

  return {
    instrument,
    timeframe,
    signal,
    headline,
    reason,
    gateStatus,
    dataFreshness:
      candles.length === 0
        ? 'STALE'
        : feedHealth === 'MARKET_CLOSED'
        ? 'MARKET_CLOSED'
        : feedHealth === 'STALE' || feedHealth === 'DISCONNECTED'
        ? 'STALE'
        : 'FRESH',
    entry,
    stopLoss,
    takeProfit1,
    takeProfit2,
    riskReward,
    confidence,
    r1Level,
    s1Level,
    liveBid,
    liveAsk,
    spread,
    zones,
    markers,
    chartMarkers,
    mtfRows,
    summaryText,
    swingHigh20,
    swingLow20,
    sentimentBullPct,
    ema20,
    ema50,
    ema200,
    rsi14,
    macdLine,
    macdSignal,
    macdHist,
  };
}
