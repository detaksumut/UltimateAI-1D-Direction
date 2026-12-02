import type {
  DecisionFeed,
  FeedAvailability,
  FeedDataQuality,
  FeedProvenanceKind,
  FeedStatus,
  IntermarketFeed,
  NineRouterInstrument,
  NineRouterTimeframe,
  NormalizedCandle,
  NormalizedTick,
  OhlcFeed,
  OrderFlowFeed,
} from './types';

const finite = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const isoOrNull = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  return null;
};

export function mapFreshness(raw: unknown): FeedAvailability {
  const value = String(raw ?? '').toUpperCase();
  if (value === 'FRESH' || value === 'LIVE' || value === 'READY') return 'LIVE';
  if (value === 'STALE' || value === 'DELAYED' || value === 'DEGRADED') return 'STALE';
  if (value === 'INVALID_TIMESTAMP') return 'ERROR';
  if (value === 'NO_DATA' || value === 'UNAVAILABLE' || value === 'INSUFFICIENT_DATA') {
    return 'UNAVAILABLE';
  }
  if (value === 'ESTIMATED') return 'ESTIMATED';
  return 'UNAVAILABLE';
}

function qualityFor(freshness: FeedAvailability, provenance: FeedProvenanceKind): FeedDataQuality {
  if (freshness === 'LIVE' && provenance === 'REAL') return 'HIGH';
  if (freshness === 'LIVE' && provenance === 'DELAYED') return 'MEDIUM';
  if (freshness === 'LIVE' && provenance === 'PROXY') return 'MEDIUM';
  if (freshness === 'STALE') return 'LOW';
  if (freshness === 'ESTIMATED') return 'LOW';
  return 'UNKNOWN';
}

function normalizeCandles(rawCandles: unknown): NormalizedCandle[] {
  if (!Array.isArray(rawCandles)) return [];
  const out: NormalizedCandle[] = [];
  for (const row of rawCandles) {
    if (!row || typeof row !== 'object') continue;
    const c = row as Record<string, unknown>;
    const ts = isoOrNull(c.timestamp);
    const open = finite(c.open);
    const high = finite(c.high);
    const low = finite(c.low);
    const close = finite(c.close);
    if (!ts || open === null || high === null || low === null || close === null) continue;
    const rawState = String(c.candle_state ?? c.candleState ?? '').toUpperCase();
    const isClosed =
      c.is_closed === true || c.isClosed === true || rawState === 'CLOSED'
        ? true
        : c.is_closed === false || c.isClosed === false || rawState === 'OPEN'
        ? false
        : undefined;
    out.push({
      time: Math.floor(Date.parse(ts) / 1000),
      timestampIso: ts,
      open,
      high,
      low,
      close,
      volume: finite(c.volume) ?? 0,
      ...(isClosed === undefined ? {} : { isClosed }),
    });
  }
  return out.sort((a, b) => a.time - b.time);
}

function normalizeTick(raw: unknown): NormalizedTick | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  const bid = finite(t.bid);
  const ask = finite(t.ask);
  if (bid === null || ask === null) return null;
  return {
    bid,
    ask,
    spread: finite(t.spread) ?? Math.max(0, ask - bid),
    timestampIso: isoOrNull(t.timestamp),
    source: String(t.source || 'UNKNOWN'),
  };
}

export interface OhlcNormalizeOptions {
  instrument: NineRouterInstrument;
  timeframe: NineRouterTimeframe;
  endpoint: string;
  fetchedAtIso: string;
}

export function normalizeOhlc(raw: any, opts: OhlcNormalizeOptions): OhlcFeed {
  const candles = normalizeCandles(raw?.candles);
  const rawFreshness = mapFreshness(raw?.freshness);
  const source = String(raw?.source || 'UNAVAILABLE');
  const dataMode = String(raw?.dataMode || 'NO_DATA');
  const isProxy = raw?.isProxy === true;
  const provenance: FeedProvenanceKind = isProxy ? 'PROXY' : 'REAL';
  const freshness: FeedAvailability =
    candles.length === 0 && rawFreshness === 'LIVE' ? 'UNAVAILABLE' : rawFreshness;
  const last = candles.at(-1) ?? null;
  const limitations: string[] = [];
  if (isProxy) {
    limitations.push(String(raw?.delayNote || 'Data proxy, bukan feed broker langsung.'));
  }
  if (rawFreshness === 'ERROR') {
    limitations.push(
      String(raw?.sessionNote || 'Timestamp candle tidak valid relatif terhadap jam server.')
    );
  }
  if (dataMode === 'MT5_STALE') limitations.push('MT5 bridge stale; candle tidak dianggap live.');

  return {
    feedId: `OHLC_${opts.timeframe}`,
    category: 'OHLC',
    instrument: opts.instrument,
    source,
    venue: isProxy ? 'Yahoo Finance' : 'XM/MT5 Broker',
    endpoint: opts.endpoint,
    timestampIso: isoOrNull(raw?.lastCandleAt) ?? last?.timestampIso ?? null,
    fetchedAtIso: opts.fetchedAtIso,
    freshness,
    availabilityStatus: freshness,
    dataQuality: qualityFor(freshness, provenance),
    provenance,
    limitations,
    detail: `${candles.length} candle ${opts.timeframe}; dataMode=${dataMode}.`,
    timeframe: opts.timeframe,
    candles,
    tick: normalizeTick(raw?.tick),
    isProxy,
    dataMode,
    requestedTimeframe: String(raw?.requestedTimeframe || opts.timeframe),
  };
}

export interface OhlcStatusNormalizeOptions {
  instrument: NineRouterInstrument;
  endpoint: string;
  fetchedAtIso: string;
}

export function normalizeOhlcStatus(raw: any, opts: OhlcStatusNormalizeOptions): FeedStatus[] {
  const timeframes = raw?.timeframes && typeof raw.timeframes === 'object' ? raw.timeframes : {};
  const order: NineRouterTimeframe[] = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'];
  return order.map((tf) => {
    const entry = (timeframes as Record<string, any>)[tf] || {};
    const freshness = mapFreshness(entry.freshness);
    const limitations: string[] = [];
    if (freshness === 'ERROR') {
      limitations.push('Timestamp candle tidak valid (mis. berada di masa depan relatif UTC).');
    }
    if (freshness === 'UNAVAILABLE') limitations.push('Tidak ada candle untuk timeframe ini.');
    return {
      feedId: `OHLC_${tf}`,
      category: 'OHLC' as const,
      instrument: opts.instrument,
      source: String(raw?.source || 'UNAVAILABLE'),
      venue: raw?.isProxy ? 'Yahoo Finance' : 'XM/MT5 Broker',
      endpoint: opts.endpoint,
      timestampIso: isoOrNull(entry.lastCandleAt),
      fetchedAtIso: opts.fetchedAtIso,
      freshness,
      availabilityStatus: freshness,
      dataQuality: qualityFor(freshness, raw?.isProxy ? 'PROXY' : 'REAL'),
      provenance: raw?.isProxy ? 'PROXY' : 'REAL',
      limitations,
      detail: `count=${Number(entry.count) || 0}; lastReceivedAt=${entry.lastReceivedAt || 'n/a'}.`,
    };
  });
}

export interface OrderFlowNormalizeOptions {
  instrument: NineRouterInstrument;
  endpoint: string;
  fetchedAtIso: string;
}

export function normalizeOrderFlow(raw: any, opts: OrderFlowNormalizeOptions): OrderFlowFeed {
  const providerSymbol = String(raw?.instrument?.symbol || raw?.source?.symbol || 'UNKNOWN');
  const venue = String(raw?.instrument?.venue || raw?.source?.provider || 'UNKNOWN');
  const isProxy = raw?.instrument?.isProxy === true;
  const isGoldProxy = providerSymbol.toUpperCase() === 'PAXGUSDT';

  const limitations: string[] = [];
  if (isProxy) {
    limitations.push(
      String(raw?.instrument?.proxyFor || 'Proxy instrument, bukan instrumen utama.')
    );
  }
  if (isGoldProxy) {
    limitations.push(
      'PAXG/USDT adalah token emas Binance, bukan COMEX GC dan bukan XM XAUUSD spot.'
    );
  }
  limitations.push('Tick volume MT5 tidak dipakai sebagai executed aggressor flow.');

  const baseFreshness = mapFreshness(raw?.status);
  let availability: FeedAvailability = baseFreshness;
  let detail = `Agresor ${providerSymbol} (${venue}); trades=${Number(raw?.window?.trades) || 0}.`;

  if (opts.instrument === 'BTCUSDT' && isGoldProxy) {
    availability = 'UNAVAILABLE';
    detail = 'Order flow yang tersedia adalah proxy emas (PAXGUSDT), bukan BTCUSDT.';
    limitations.push('Tidak ada feed executed order flow BTCUSDT yang diekspos oleh 9Router.');
  }

  const provenance: FeedProvenanceKind = isProxy ? 'PROXY' : 'REAL';
  return {
    feedId: 'ORDER_FLOW',
    category: 'ORDER_FLOW',
    instrument: opts.instrument,
    source: String(raw?.source?.provider || 'Binance Spot'),
    venue,
    endpoint: opts.endpoint,
    timestampIso: isoOrNull(raw?.window?.lastTradeAt),
    fetchedAtIso: opts.fetchedAtIso,
    freshness: availability,
    availabilityStatus: availability,
    dataQuality: qualityFor(availability, provenance),
    provenance,
    limitations,
    detail,
    providerSymbol,
    classification: String(raw?.classification || 'UNKNOWN'),
    buyPercent: finite(raw?.percentages?.buy),
    sellPercent: finite(raw?.percentages?.sell),
    delta: finite(raw?.delta),
    cvd: finite(raw?.cvd),
    imbalance: finite(raw?.imbalance),
    bias: raw?.bias ? String(raw.bias) : null,
    tradesCount: finite(raw?.window?.trades),
    windowFirstIso: isoOrNull(raw?.window?.firstTradeAt),
    windowLastIso: isoOrNull(raw?.window?.lastTradeAt),
    absorption: raw?.absorption?.status ? String(raw.absorption.status) : null,
  };
}

export interface IntermarketNormalizeOptions {
  endpoint: string;
  fetchedAtIso: string;
}

export function normalizeIntermarket(raw: any, opts: IntermarketNormalizeOptions): IntermarketFeed {
  const instrumentsRaw = Array.isArray(raw?.instruments) ? raw.instruments : [];
  const instruments = instrumentsRaw.map((item: any) => ({
    symbol: String(item?.symbol || item?.id || 'UNKNOWN'),
    price: finite(item?.latest),
    changePercent: finite(item?.changePercent),
    delayed: String(item?.status || '').toUpperCase() !== 'LIVE',
    source: String(item?.provider || 'UNKNOWN'),
  }));

  const freshness = raw?.analysis?.freshness || {};
  const live = Number(freshness.live) || 0;
  const delayed = Number(freshness.delayed) || 0;
  const stale = Number(freshness.stale) || 0;
  const unavailable = Number(freshness.unavailable) || 0;
  const total = Number(freshness.total) || instruments.length;

  let availability: FeedAvailability = 'UNAVAILABLE';
  if (total > 0 && live === total) availability = 'LIVE';
  else if (live + delayed > 0) availability = 'STALE';
  else if (stale > 0) availability = 'STALE';
  else if (unavailable > 0) availability = 'UNAVAILABLE';

  const limitations = [
    'Sumber intermarket adalah Yahoo Finance/FRED; data dapat tertunda dan bukan feed exchange real-time.',
    'Data STALE tidak diberi bobot oleh engine intermarket 9Router.',
  ];
  if (raw?.analysis?.status) {
    limitations.push(`Engine intermarket: ${raw.analysis.status}.`);
  }

  const required = ['DXY', 'US10Y', 'WTI'];
  const missingInstruments = required.filter(
    (sym) => !instruments.some((i: { symbol: string; price: number | null }) => i.symbol === sym && i.price !== null)
  );

  return {
    feedId: 'INTERMARKET',
    category: 'INTERMARKET',
    instrument: 'UNKNOWN',
    source: String(raw?.providerSummary?.priceSeries || 'Yahoo Finance/FRED'),
    venue: 'PUBLIC_PROVIDER',
    endpoint: opts.endpoint,
    timestampIso: isoOrNull(raw?.generatedAt),
    fetchedAtIso: opts.fetchedAtIso,
    freshness: availability,
    availabilityStatus: availability,
    dataQuality: qualityFor(availability, 'DELAYED'),
    provenance: 'DELAYED',
    limitations,
    detail: `live=${live}, delayed=${delayed}, stale=${stale}, unavailable=${unavailable}, total=${total}.`,
    instruments,
    missingInstruments,
  };
}

export interface DecisionNormalizeOptions {
  instrument: NineRouterInstrument;
  endpoint: string;
  fetchedAtIso: string;
}

export function normalizeDecision(raw: any, opts: DecisionNormalizeOptions): DecisionFeed {
  const reportedInstrument = raw?.decision?.instrument
    ? String(raw.decision.instrument)
    : raw?.instrument
    ? String(raw.instrument)
    : null;

  const limitations = [
    'Keputusan 9Router adalah penilaian bukti, bukan sinyal eksekusi dan bukan probabilitas terkalibrasi.',
  ];
  let availability: FeedAvailability = raw?.ok === false ? 'UNAVAILABLE' : 'LIVE';

  if (reportedInstrument && reportedInstrument.toUpperCase() !== opts.instrument) {
    availability = 'UNAVAILABLE';
    limitations.push(
      `Mismatch instrumen: diminta ${opts.instrument} tetapi engine melaporkan ${reportedInstrument}. Jangan dipakai.`
    );
  }
  if (raw?.decision?.calibratedConfidence == null) {
    limitations.push('calibratedConfidence=null (UNVALIDATED).');
  }

  return {
    feedId: 'DECISION',
    category: 'DECISION',
    instrument: opts.instrument,
    source: '9Router JINI Decision Engine',
    venue: 'LOCAL_ROUTER',
    endpoint: opts.endpoint,
    timestampIso: isoOrNull(raw?.decision?.evaluatedAt) ?? isoOrNull(raw?.generatedAt),
    fetchedAtIso: opts.fetchedAtIso,
    freshness: availability,
    availabilityStatus: availability,
    dataQuality: qualityFor(availability, 'REAL'),
    provenance: 'REAL',
    limitations,
    detail:
      availability === 'UNAVAILABLE'
        ? 'Engine decision tidak dapat dipakai untuk instrumen yang diminta.'
        : `preliminary=${raw?.decision?.preliminaryDecision || 'n/a'}; final=${raw?.finalDecision || 'n/a'}.`,
    engineVersion: raw?.decision?.engineVersion ? String(raw.decision.engineVersion) : null,
    reportedInstrument,
    preliminaryDecision: raw?.decision?.preliminaryDecision
      ? String(raw.decision.preliminaryDecision)
      : null,
    finalDecision: raw?.finalDecision ? String(raw.finalDecision) : null,
    calibratedConfidence: finite(raw?.calibratedConfidence),
    isSignal: raw?.isSignal === true,
    entryPermission: raw?.entryPermission === true,
    executionAllowed: raw?.executionAllowed === true,
    sourceStatus: raw?.sources && typeof raw.sources === 'object' ? raw.sources : null,
  };
}

export function normalizeMacro(raw: any, opts: { endpoint: string; fetchedAtIso: string }): FeedStatus {
  const allNull =
    raw == null ||
    ((raw?.pce?.actual == null || raw?.pce?.actual === undefined) &&
      (raw?.nfp?.actual == null || raw?.nfp?.actual === undefined) &&
      (raw?.foreignFlow?.valueRpMiliar == null || raw?.foreignFlow?.valueRpMiliar === undefined));

  const availability: FeedAvailability = allNull ? 'UNAVAILABLE' : 'LIVE';
  return {
    feedId: 'MACRO',
    category: 'MACRO',
    instrument: 'UNKNOWN',
    source: '9Router Macro Snapshot',
    venue: 'LOCAL_ROUTER',
    endpoint: opts.endpoint,
    timestampIso: isoOrNull(raw?.updatedAt),
    fetchedAtIso: opts.fetchedAtIso,
    freshness: availability,
    availabilityStatus: availability,
    dataQuality: allNull ? 'UNKNOWN' : 'MEDIUM',
    provenance: allNull ? 'ESTIMATED' : 'REAL',
    limitations: allNull
      ? ['Snapshot makro 9Router kosong (PCE/NFP/foreign flow null). Tidak diisi data simulasi.']
      : ['Snapshot makro bergantung pada pengisian manual/sumber 9Router.'],
    detail: allNull ? 'Tidak ada angka makro aktual.' : 'Snapshot makro tersedia.',
  };
}

export interface UnavailableFeedInput {
  feedId: string;
  category: FeedStatus['category'];
  instrument: NineRouterInstrument | 'UNKNOWN';
  endpoint: string;
  fetchedAtIso: string;
  limitation: string;
  source?: string;
  venue?: string;
}

export function createUnavailableFeed(input: UnavailableFeedInput): FeedStatus {
  return {
    feedId: input.feedId,
    category: input.category,
    instrument: input.instrument,
    source: input.source || 'NOT_EXPOSED_BY_9ROUTER',
    venue: input.venue || 'UNKNOWN',
    endpoint: input.endpoint,
    timestampIso: null,
    fetchedAtIso: input.fetchedAtIso,
    freshness: 'UNAVAILABLE',
    availabilityStatus: 'UNAVAILABLE',
    dataQuality: 'UNKNOWN',
    provenance: 'REAL',
    limitations: [input.limitation],
    detail: input.limitation,
  };
}
