import { nineRouterGet } from './client';
import { NINE_ROUTER_ENDPOINTS, getNineRouterBaseUrl } from './config';
import {
  createUnavailableFeed,
  normalizeDecision,
  normalizeIntermarket,
  normalizeMacro,
  normalizeOhlc,
  normalizeOhlcStatus,
  normalizeOrderFlow,
} from './normalizer';
import type {
  DecisionFeed,
  FeedAuditResult,
  FeedCategory,
  FeedStatus,
  IntermarketFeed,
  NineRouterInstrument,
  NineRouterTimeframe,
  OhlcFeed,
  OrderFlowFeed,
} from './types';

const CATEGORY_WEIGHT: Record<FeedCategory, number> = {
  OHLC: 30,
  ORDER_FLOW: 15,
  ORDER_BOOK: 10,
  LARGE_TRADES: 10,
  DERIVATIVES: 15,
  INTERMARKET: 10,
  MACRO: 5,
  DECISION: 5,
  POSITIONING: 0,
};

function errorFeed(
  feedId: string,
  category: FeedCategory,
  instrument: NineRouterInstrument,
  endpoint: string,
  fetchedAtIso: string,
  error: string
): FeedStatus {
  return {
    feedId,
    category,
    instrument,
    source: '9ROUTER_ERROR',
    venue: 'LOCAL_ROUTER',
    endpoint,
    timestampIso: null,
    fetchedAtIso,
    freshness: 'ERROR',
    availabilityStatus: 'ERROR',
    dataQuality: 'UNKNOWN',
    provenance: 'REAL',
    limitations: [error],
    detail: error,
  };
}

export async function getOhlcFeed(
  instrument: NineRouterInstrument,
  timeframe: NineRouterTimeframe,
  limit = 300
): Promise<OhlcFeed> {
  const endpoint = `${NINE_ROUTER_ENDPOINTS.ohlc}?symbol=${encodeURIComponent(
    instrument
  )}&timeframe=${encodeURIComponent(timeframe)}&limit=${Math.max(1, Math.min(500, limit))}`;
  const res = await nineRouterGet<any>(endpoint);
  return normalizeOhlc(res.data, {
    instrument,
    timeframe,
    endpoint,
    fetchedAtIso: res.fetchedAtIso,
  });
}

export async function getDecisionFeed(
  instrument: NineRouterInstrument
): Promise<DecisionFeed> {
  const endpoint = `${NINE_ROUTER_ENDPOINTS.decision}?symbol=${encodeURIComponent(instrument)}`;
  const res = await nineRouterGet<any>(endpoint);
  return normalizeDecision(res.data, {
    instrument,
    endpoint,
    fetchedAtIso: res.fetchedAtIso,
  });
}

export async function getOrderFlowFeed(
  instrument: NineRouterInstrument
): Promise<OrderFlowFeed> {
  const endpoint = NINE_ROUTER_ENDPOINTS.orderFlow;
  const res = await nineRouterGet<any>(endpoint);
  return normalizeOrderFlow(res.data, {
    instrument,
    endpoint,
    fetchedAtIso: res.fetchedAtIso,
  });
}

export async function getIntermarketFeed(): Promise<IntermarketFeed> {
  const endpoint = NINE_ROUTER_ENDPOINTS.intermarketFactors;
  const res = await nineRouterGet<any>(endpoint);
  return normalizeIntermarket(res.data, {
    endpoint,
    fetchedAtIso: res.fetchedAtIso,
  });
}

function unavailablePlatformFeeds(
  instrument: NineRouterInstrument,
  fetchedAtIso: string
): FeedStatus[] {
  const reasonOrderBook =
    '9Router tidak mengekspos endpoint order book untuk XAUUSD/BTCUSDT. Endpoint depth yang ada hanya untuk IDX (saham Indonesia).';
  const reasonLargeTrades =
    '9Router tidak mengekspos agregasi large trades per ambang notional untuk XAUUSD/BTCUSDT.';
  const reasonDerivatives =
    '9Router memiliki modul Binance futures internal tetapi tidak mengekspos endpoint HTTP open interest/funding/likuidasi/long-short.';
  const reasonCot =
    'COT adalah data mingguan tertunda dan tidak diekspos oleh 9Router; tidak diisi data simulasi.';

  return [
    createUnavailableFeed({
      feedId: 'ORDER_BOOK',
      category: 'ORDER_BOOK',
      instrument,
      endpoint: 'N/A',
      fetchedAtIso,
      limitation: reasonOrderBook,
    }),
    createUnavailableFeed({
      feedId: 'LARGE_TRADES',
      category: 'LARGE_TRADES',
      instrument,
      endpoint: 'N/A',
      fetchedAtIso,
      limitation: reasonLargeTrades,
    }),
    createUnavailableFeed({
      feedId: 'OPEN_INTEREST',
      category: 'DERIVATIVES',
      instrument,
      endpoint: 'N/A',
      fetchedAtIso,
      limitation: reasonDerivatives,
    }),
    createUnavailableFeed({
      feedId: 'FUNDING_RATE',
      category: 'DERIVATIVES',
      instrument,
      endpoint: 'N/A',
      fetchedAtIso,
      limitation: reasonDerivatives,
    }),
    createUnavailableFeed({
      feedId: 'LIQUIDATIONS',
      category: 'DERIVATIVES',
      instrument,
      endpoint: 'N/A',
      fetchedAtIso,
      limitation: reasonDerivatives,
    }),
    createUnavailableFeed({
      feedId: 'LONG_SHORT_RATIO',
      category: 'POSITIONING',
      instrument,
      endpoint: 'N/A',
      fetchedAtIso,
      limitation: reasonDerivatives,
    }),
    createUnavailableFeed({
      feedId: 'COT_POSITIONING',
      category: 'POSITIONING',
      instrument,
      endpoint: 'N/A',
      fetchedAtIso,
      limitation: reasonCot,
    }),
  ];
}

function computeCoverage(feeds: FeedStatus[]): FeedAuditResult['coverage'] {
  const counts = { LIVE: 0, STALE: 0, UNAVAILABLE: 0, ERROR: 0, ESTIMATED: 0 };
  const categoryCounts = new Map<FeedCategory, number>();
  for (const feed of feeds) {
    counts[feed.availabilityStatus] += 1;
    categoryCounts.set(feed.category, (categoryCounts.get(feed.category) || 0) + 1);
  }

  let totalWeight = 0;
  let availableWeight = 0;
  for (const feed of feeds) {
    const perFeedWeight =
      (CATEGORY_WEIGHT[feed.category] || 0) / (categoryCounts.get(feed.category) || 1);
    totalWeight += perFeedWeight;
    if (feed.availabilityStatus === 'LIVE' || feed.availabilityStatus === 'STALE') {
      availableWeight += perFeedWeight;
    }
  }

  return {
    totalFeeds: feeds.length,
    live: counts.LIVE,
    stale: counts.STALE,
    unavailable: counts.UNAVAILABLE,
    error: counts.ERROR,
    estimated: counts.ESTIMATED,
    liveWeightedCoveragePct:
      totalWeight > 0 ? Number(((availableWeight / totalWeight) * 100).toFixed(1)) : 0,
  };
}

export async function buildFeedAudit(
  instrument: NineRouterInstrument
): Promise<FeedAuditResult> {
  const fetchedAtIso = new Date().toISOString();
  const warnings: string[] = [];

  const [ohlcStatusRes, orderFlowRes, intermarketRes, decisionRes, macroRes] =
    await Promise.allSettled([
      nineRouterGet<any>(
        `${NINE_ROUTER_ENDPOINTS.ohlcStatus}?symbol=${encodeURIComponent(instrument)}`
      ),
      nineRouterGet<any>(NINE_ROUTER_ENDPOINTS.orderFlow),
      nineRouterGet<any>(NINE_ROUTER_ENDPOINTS.intermarketFactors),
      nineRouterGet<any>(
        `${NINE_ROUTER_ENDPOINTS.decision}?symbol=${encodeURIComponent(instrument)}`
      ),
      nineRouterGet<any>(NINE_ROUTER_ENDPOINTS.macro),
    ]);

  const feeds: FeedStatus[] = [];

  if (ohlcStatusRes.status === 'fulfilled') {
    feeds.push(
      ...normalizeOhlcStatus(ohlcStatusRes.value.data, {
        instrument,
        endpoint: NINE_ROUTER_ENDPOINTS.ohlcStatus,
        fetchedAtIso: ohlcStatusRes.value.fetchedAtIso,
      })
    );
  } else {
    feeds.push(
      errorFeed(
        'OHLC_STATUS',
        'OHLC',
        instrument,
        NINE_ROUTER_ENDPOINTS.ohlcStatus,
        fetchedAtIso,
        ohlcStatusRes.reason instanceof Error ? ohlcStatusRes.reason.message : String(ohlcStatusRes.reason)
      )
    );
  }

  if (orderFlowRes.status === 'fulfilled') {
    feeds.push(
      normalizeOrderFlow(orderFlowRes.value.data, {
        instrument,
        endpoint: NINE_ROUTER_ENDPOINTS.orderFlow,
        fetchedAtIso: orderFlowRes.value.fetchedAtIso,
      })
    );
  } else {
    feeds.push(
      errorFeed(
        'ORDER_FLOW',
        'ORDER_FLOW',
        instrument,
        NINE_ROUTER_ENDPOINTS.orderFlow,
        fetchedAtIso,
        orderFlowRes.reason instanceof Error ? orderFlowRes.reason.message : String(orderFlowRes.reason)
      )
    );
  }

  if (intermarketRes.status === 'fulfilled') {
    feeds.push(
      normalizeIntermarket(intermarketRes.value.data, {
        endpoint: NINE_ROUTER_ENDPOINTS.intermarketFactors,
        fetchedAtIso: intermarketRes.value.fetchedAtIso,
      })
    );
  } else {
    feeds.push(
      errorFeed(
        'INTERMARKET',
        'INTERMARKET',
        instrument,
        NINE_ROUTER_ENDPOINTS.intermarketFactors,
        fetchedAtIso,
        intermarketRes.reason instanceof Error
          ? intermarketRes.reason.message
          : String(intermarketRes.reason)
      )
    );
  }

  if (decisionRes.status === 'fulfilled') {
    feeds.push(
      normalizeDecision(decisionRes.value.data, {
        instrument,
        endpoint: NINE_ROUTER_ENDPOINTS.decision,
        fetchedAtIso: decisionRes.value.fetchedAtIso,
      })
    );
  } else {
    feeds.push(
      errorFeed(
        'DECISION',
        'DECISION',
        instrument,
        NINE_ROUTER_ENDPOINTS.decision,
        fetchedAtIso,
        decisionRes.reason instanceof Error ? decisionRes.reason.message : String(decisionRes.reason)
      )
    );
  }

  if (macroRes.status === 'fulfilled') {
    feeds.push(
      normalizeMacro(macroRes.value.data, {
        endpoint: NINE_ROUTER_ENDPOINTS.macro,
        fetchedAtIso: macroRes.value.fetchedAtIso,
      })
    );
  } else {
    feeds.push(
      errorFeed(
        'MACRO',
        'MACRO',
        instrument,
        NINE_ROUTER_ENDPOINTS.macro,
        fetchedAtIso,
        macroRes.reason instanceof Error ? macroRes.reason.message : String(macroRes.reason)
      )
    );
  }

  feeds.push(...unavailablePlatformFeeds(instrument, fetchedAtIso));

  for (const feed of feeds) {
    if (feed.availabilityStatus === 'ERROR') {
      warnings.push(`${feed.feedId}: ${feed.detail}`);
    }
    if (feed.feedId === 'DECISION' && feed.availabilityStatus === 'UNAVAILABLE') {
      warnings.push(`DECISION: ${feed.detail}`);
    }
  }
  if (feeds.some((f) => f.feedId === 'ORDER_FLOW' && f.provenance === 'PROXY')) {
    warnings.push('ORDER_FLOW memakai proxy PAXG/USDT, bukan COMEX GC atau XM XAUUSD.');
  }

  const coverage = computeCoverage(feeds);
  return {
    instrument,
    generatedAtIso: fetchedAtIso,
    baseUrl: getNineRouterBaseUrl(),
    feeds,
    coverage,
    unavailableFeedIds: feeds
      .filter((f) => f.availabilityStatus === 'UNAVAILABLE' || f.availabilityStatus === 'ERROR')
      .map((f) => f.feedId),
    warnings,
  };
}
