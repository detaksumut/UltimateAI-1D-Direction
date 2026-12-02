import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { LogIn, LogOut, RefreshCw, Copy, Check } from 'lucide-react';
import { signInWithGoogle, signOutUser, subscribeAuth } from './lib/firebase';
import {
  appendMonitoringUpdate,
  finalizeEodEvaluation,
  loadBridgeConfig,
  lockPreLondonForecast,
  saveBridgeConfig,
  subscribeUserForecasts,
  testLocalStoreConnection,
} from './lib/localStore';
import { computeSmcSignal } from './lib/engines/smcEngine';
import {
  advancePositions,
  fetchDeletedPaperKeys,
  fetchPaperPositions,
  filterOutDeleted,
  loadPaperPositions,
  mergePaperPositions,
  positionsEqual,
  savePaperPositions,
  syncPaperPositions,
  tryOpenFromSignal,
  type PaperPosition,
} from './lib/paperTrading';
import {
  getInstrumentTradingDayContext,
  loadDailyDirectionSession,
  reconcileTrade1DWithSession,
  saveDailyDirectionSession,
} from './lib/engines/trade1dEngine';
import { computeMtfDirectionSummary } from './lib/engines/mtfDirectionEngine';
import type {
  BridgeConfig,
  Candle,
  DailyDirectionSessionState,
  DailyForecastRecord,
  FeedHealthStatus,
  Instrument,
  MarketPayload,
  MonitoringUpdateItem,
  TickStreamUpdate,
  Timeframe,
} from './types/market';
import { CandlestickChart } from './components/CandlestickChart';
import { AccountPositionsPanel } from './components/AccountPositionsPanel';
import { PaperPositionsPanel } from './components/PaperPositionsPanel';
import { LeftSidebar } from './components/LeftSidebar';
import { RightSignalPanel } from './components/RightSignalPanel';
import {
  BottomWorkspaceTabs,
  type WorkspaceTabId,
} from './components/BottomWorkspaceTabs';
import { ErrorBoundary } from './components/ErrorBoundary';

function mergeActiveCandleList(list: Candle[], incoming: Candle): Candle[] {
  if (!list || list.length === 0) return [incoming];
  const last = list[list.length - 1];
  if (last.time === incoming.time) {
    const next = list.slice();
    next[next.length - 1] = {
      ...last,
      ...incoming,
      open: last.open,
      high: Math.max(last.high, incoming.high),
      low: Math.min(last.low, incoming.low),
    };
    return next;
  }
  if (incoming.time > last.time) {
    const next = list.length >= 260 ? list.slice(1) : list.slice();
    next.push(incoming);
    return next;
  }
  return list;
}

function patchLatestBarPrice(list: Candle[], price: number): Candle[] {
  if (!list || list.length === 0 || price <= 0) return list;
  const last = list[list.length - 1];
  if (last.isClosed === true) return list;
  const next = list.slice();
  next[next.length - 1] = {
    ...last,
    close: price,
    high: Math.max(last.high, price),
    low: Math.min(last.low, price),
  };
  return next;
}

function TerminalWorkspace() {
  const [instrument, setInstrument] = useState<Instrument>('BTCUSDT');
  const [timeframe, setTimeframe] = useState<Timeframe>('M5');
  const [activeTab, setActiveTab] = useState<WorkspaceTabId>('TRADE_1D_FLOW');

  const [payload, setPayload] = useState<MarketPayload | null>(null);
  const payloadRef = useRef<MarketPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [feedIssue, setFeedIssue] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [lastTickAtMs, setLastTickAtMs] = useState<number>(0);
  const [nowClockMs, setNowClockMs] = useState<number>(() => Date.now());

  const [user, setUser] = useState<User | null>(null);
  const [forecasts, setForecasts] = useState<DailyForecastRecord[]>([]);
  const [paperPositions, setPaperPositions] = useState<PaperPosition[]>([]);
  const [isLocking, setIsLocking] = useState(false);
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const [copiedLevel, setCopiedLevel] = useState<string | null>(null);
  const [dailySessions, setDailySessions] = useState<Record<string, DailyDirectionSessionState>>({});
  const loggedRevisionIdsRef = useRef<Set<string>>(new Set());

  const [bridgeConfig, setBridgeConfig] = useState<Omit<BridgeConfig, 'userId'>>({
    goldPrimarySource: 'MT5_PRIMARY',
    btcPrimarySource: 'MT5_PRIMARY',
    spreadCostBps: 4,
    slippageCostBps: 3,
    goldPriceOffset: 0,
  });

  useEffect(() => {
    testLocalStoreConnection();
    const unsub = subscribeAuth((u) => {
      setUser(u);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    const ownerId = user?.uid ?? 'local-user';
    loadBridgeConfig(ownerId)
      .then((cfg) => {
        if (cfg) {
          setBridgeConfig({
            goldPrimarySource: 'MT5_PRIMARY',
            btcPrimarySource: 'MT5_PRIMARY',
            spreadCostBps: cfg.spreadCostBps,
            slippageCostBps: cfg.slippageCostBps,
            goldPriceOffset: cfg.goldPriceOffset ?? 0,
          });
        }
      })
      .catch(() => {});

    const unsub = subscribeUserForecasts(
      ownerId,
      instrument,
      (records) => setForecasts(records),
      (err) => setLockMessage(err.message)
    );
    return () => unsub();
  }, [user, instrument]);

  useEffect(() => {
    payloadRef.current = payload;
  }, [payload]);

  useEffect(() => {
    const clock = setInterval(() => setNowClockMs(Date.now()), 2000);
    return () => clearInterval(clock);
  }, []);

  const fetchMarketData = useCallback(async () => {
    setLoading((prev) => (payloadRef.current === null ? true : prev));
    setFetchError(null);
    try {
      // Single source of truth: XM MT5 via LocalRouter 20200. No PAXG/Yahoo
      // fallback is requested for GOLD or BTC prices.
      const endpoint = `/api/market/xm?instrument=${instrument}&tf=${timeframe}`;
      const res = await fetch(endpoint, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Gagal memuat data pasar (${res.status})`);
      const data: MarketPayload = await res.json();
      setPayload(data);
      if (data.feedValidity && !data.feedValidity.valid) {
        setFeedIssue(`${data.feedValidity.status}: ${data.feedValidity.reason}`);
        setLastTickAtMs(0);
      } else {
        setFeedIssue(null);
        setLastTickAtMs(Date.now());
      }
    } catch (err) {
      setFeedIssue(null);
      setFetchError(err instanceof Error ? err.message : 'Gagal mengambil feed pasar.');
    } finally {
      setLoading(false);
    }
  }, [instrument, timeframe]);

  useEffect(() => {
    setPayload(null);
    payloadRef.current = null;
    setLoading(true);
    setSseConnected(false);
    setLastTickAtMs(0);
    fetchMarketData();
    // Periodic full resync (20s) for MTF buckets, order book depth, derivatives & zones
    const timer = setInterval(fetchMarketData, 20000);
    return () => clearInterval(timer);
  }, [fetchMarketData]);

  // Continuous live tick stream via SSE (/api/stream/tick) for smooth active-candle updates
  useEffect(() => {
    const url = `/api/stream/tick?instrument=${instrument}&tf=${timeframe}&feed=XM`;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      es = new EventSource(url);
      es.onopen = () => {
        if (!unmounted) setSseConnected(true);
      };
      es.addEventListener('tick', (evt) => {
        if (unmounted) return;
        try {
          const tick: TickStreamUpdate = JSON.parse((evt as MessageEvent).data);
          setSseConnected(true);
          setLastTickAtMs(Date.now());
          setFetchError(null);
          setFeedIssue(null);

          setPayload((prev) => {
            if (!prev || prev.instrument !== tick.instrument) return prev;
            let nextCandles = prev.candles;
            if (tick.activeCandle && prev.timeframe === tick.timeframe) {
              nextCandles = mergeActiveCandleList(prev.candles, tick.activeCandle);
            } else if (tick.marketStatus === 'OPEN' && tick.spotPrice > 0) {
              nextCandles = patchLatestBarPrice(prev.candles, tick.spotPrice);
            }

            const lastBar = nextCandles[nextCandles.length - 1];
            const prevBar = nextCandles[nextCandles.length - 2] ?? lastBar;
            const dec = tick.instrument === 'XAUUSD' ? 2 : 1;
            const changeAbs =
              lastBar && prevBar
                ? Number((tick.spotPrice - prevBar.open).toFixed(dec))
                : prev.changeAbs;
            const changePct =
              prevBar && prevBar.open > 0
                ? Number(((changeAbs / prevBar.open) * 100).toFixed(2))
                : prev.changePct;

            return {
              ...prev,
              spotPrice: tick.spotPrice,
              bidPrice: tick.bidPrice,
              askPrice: tick.askPrice,
              spread: tick.spread,
              changeAbs,
              changePct,
              candles: nextCandles,
              m5Candles:
                tick.timeframe === 'M5' && tick.activeCandle
                  ? mergeActiveCandleList(prev.m5Candles, tick.activeCandle)
                  : tick.marketStatus === 'OPEN'
                  ? patchLatestBarPrice(prev.m5Candles, tick.spotPrice)
                  : prev.m5Candles,
              m15Candles:
                tick.timeframe === 'M15' && tick.activeCandle
                  ? mergeActiveCandleList(prev.m15Candles, tick.activeCandle)
                  : tick.marketStatus === 'OPEN'
                  ? patchLatestBarPrice(prev.m15Candles, tick.spotPrice)
                  : prev.m15Candles,
              h1Candles:
                tick.timeframe === 'H1' && tick.activeCandle
                  ? mergeActiveCandleList(prev.h1Candles, tick.activeCandle)
                  : tick.marketStatus === 'OPEN'
                  ? patchLatestBarPrice(prev.h1Candles, tick.spotPrice)
                  : prev.h1Candles,
              h4Candles:
                tick.timeframe === 'H4' && tick.activeCandle
                  ? mergeActiveCandleList(prev.h4Candles, tick.activeCandle)
                  : tick.marketStatus === 'OPEN'
                  ? patchLatestBarPrice(prev.h4Candles, tick.spotPrice)
                  : prev.h4Candles,
              dailyCandles:
                tick.timeframe === 'D1' && tick.activeCandle
                  ? mergeActiveCandleList(prev.dailyCandles, tick.activeCandle)
                  : tick.marketStatus === 'OPEN'
                  ? patchLatestBarPrice(prev.dailyCandles, tick.spotPrice)
                  : prev.dailyCandles,
              marketStatus: tick.marketStatus,
              lastMarketTimeIso: tick.lastMarketTimeIso,
              fetchedAtIso: tick.fetchedAtIso,
            };
          });
        } catch {
          // Ignore malformed tick
        }
      });

      es.onerror = () => {
        if (unmounted) return;
        setSseConnected(false);
        if (es && es.readyState === EventSource.CLOSED) {
          es.close();
          reconnectTimer = setTimeout(connect, 3000);
        }
      };
    };

    connect();
    return () => {
      unmounted = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [instrument, timeframe]);

  const feedHealth: FeedHealthStatus = useMemo(() => {
    if (payload?.feedValidity && !payload.feedValidity.valid) {
      return payload.feedValidity.status === 'STALE' ||
        payload.feedValidity.status === 'MARKET_CLOSED'
        ? 'STALE'
        : 'DISCONNECTED';
    }
    if (fetchError && !sseConnected) return 'DISCONNECTED';
    if (!payload) return 'STALE';
    if (payload.marketStatus === 'CLOSED') return 'MARKET_CLOSED';
    if (!sseConnected && lastTickAtMs > 0 && nowClockMs - lastTickAtMs > 12000) {
      return 'DISCONNECTED';
    }
    const tickAgeSec = lastTickAtMs > 0 ? (nowClockMs - lastTickAtMs) / 1000 : 0;
    const mktAgeSec = payload.lastMarketTimeIso
      ? (nowClockMs - Date.parse(payload.lastMarketTimeIso)) / 1000
      : 0;
    if (tickAgeSec > 10 && mktAgeSec > 90) return 'STALE';
    return 'LIVE';
  }, [fetchError, sseConnected, payload, lastTickAtMs, nowClockMs]);

  const todayKey = useMemo(() => {
    if (!payload) return new Date().toISOString().slice(0, 10);
    return getInstrumentTradingDayContext(
      instrument,
      payload.dailyCandles,
      payload.m15Candles.length > 0 ? payload.m15Candles : payload.h1Candles,
      nowClockMs,
      {
        marketStatus: payload.marketStatus,
        lastMarketTimeIso: payload.lastMarketTimeIso,
        sourceLabel: payload.sourceLabel,
      }
    ).tradingDate;
  }, [instrument, payload, nowClockMs]);
  const sessionStorageKey = `${instrument}_${todayKey}`;

  useEffect(() => {
    const stored = loadDailyDirectionSession(instrument, todayKey);
    if (stored) {
      setDailySessions((prev) => {
        const cur = prev[sessionStorageKey];
        if (
          cur &&
          cur.initialDirection === stored.initialDirection &&
          cur.activeDirection === stored.activeDirection &&
          cur.revisions.length === stored.revisions.length &&
          cur.lockType === stored.lockType
        ) {
          return prev;
        }
        return { ...prev, [sessionStorageKey]: stored };
      });
    }
  }, [instrument, todayKey, sessionStorageKey]);

  const todayLockedRecord = useMemo(
    () => forecasts.find((f) => f.tradingDate === todayKey && f.instrument === instrument) ?? null,
    [forecasts, todayKey, instrument]
  );

  const forwardValidationStats = useMemo(() => {
    const evaluated = forecasts.filter((f) => f.status === 'EVALUATED_EOD' && f.eodEvaluation);
    if (evaluated.length === 0) {
      return { count: 0, avgBrier: null as number | null, winRatePct: null as number | null };
    }
    const wins = evaluated.filter((f) => f.eodEvaluation!.directionCorrect).length;
    const avgBrier =
      evaluated.reduce((acc, f) => acc + f.eodEvaluation!.brierScore, 0) / evaluated.length;
    return {
      count: evaluated.length,
      avgBrier,
      winRatePct: Number(((wins / evaluated.length) * 100).toFixed(1)),
    };
  }, [forecasts]);

  // 1. Independent JINI Trade 1D Engine (Dual-Instrument Session Synthesis + Strict Session Lock)
  const trade1dReconciled = useMemo(() => {
    if (!payload) return null;
    const sessionState =
      dailySessions[sessionStorageKey] ?? loadDailyDirectionSession(instrument, todayKey);
    return reconcileTrade1DWithSession(payload, {
      tradingDate: todayKey,
      sessionState,
      lockedRecord: todayLockedRecord,
      validatedForwardDays: forwardValidationStats.count,
      forwardBrierScore: forwardValidationStats.avgBrier,
      forwardDirectionWinRatePct: forwardValidationStats.winRatePct,
    });
  }, [
    payload,
    dailySessions,
    sessionStorageKey,
    instrument,
    todayKey,
    todayLockedRecord,
    forwardValidationStats,
  ]);

  const trade1d = trade1dReconciled?.result ?? null;

  // 2. Session-Based SMC Intelligence Engine (decoupled from Trade 1D; uses dailyDirection only for WITH-TREND/COUNTERTREND label)
  const smc = useMemo(() => {
    if (!payload) return null;
    return computeSmcSignal({
      instrument: payload.instrument,
      timeframe: payload.timeframe,
      candles: payload.candles,
      dailyCandles: payload.dailyCandles,
      h4Candles: payload.h4Candles,
      h1Candles: payload.h1Candles,
      m15Candles: payload.m15Candles,
      m5Candles: payload.m5Candles,
      liveBid: payload.bidPrice,
      liveAsk: payload.askPrice,
      spread: payload.spread,
      sourceLabel: payload.sourceLabel,
      feedHealth,
      mtfDeltaBuckets: payload.mtfDeltaBuckets,
      orderBook: payload.orderBook,
      largeTrades: payload.largeTrades,
      openInterest: payload.openInterest,
      fundingRate: payload.fundingRate,
      externalFactors: payload.externalFactors,
      dailyDirection: trade1d?.direction ?? null,
      nowMs: nowClockMs,
      marketStatus: payload.marketStatus,
      lastMarketTimeIso: payload.lastMarketTimeIso,
    });
  }, [payload, feedHealth, trade1d?.direction, nowClockMs]);

  // Auto paper-trade: open one position per confirmed SMC BUY/SELL signal using exactly
  // the signal's entry/SL/TP levels, then advance TP1/TP2/SL against the live price.
  //
  // Storage model: the backend is the shared source of truth (so localhost Chrome/Edge
  // and the OBS browser source show the same history). localStorage stays as an offline
  // mirror/fallback. Loading never deletes anything â€” local and server sets are unioned.
  useEffect(() => {
    const local = loadPaperPositions(instrument);
    setPaperPositions(local);
    let cancelled = false;
    const seed = local.length > 0 ? syncPaperPositions(instrument, local) : fetchPaperPositions(instrument);
    Promise.all([seed, fetchDeletedPaperKeys(instrument).catch(() => [] as string[])])
      .then(([server, deletedKeys]) => {
        if (cancelled || !Array.isArray(server)) return;
        setPaperPositions((prev) => {
          const merged = mergePaperPositions(prev, server);
          const pruned = filterOutDeleted(merged, deletedKeys);
          savePaperPositions(instrument, pruned);
          return pruned;
        });
      })
      .catch(() => {
        // Server unreachable: keep the localStorage mirror working.
      });
    return () => {
      cancelled = true;
    };
  }, [instrument]);

  useEffect(() => {
    if (
      !smc ||
      !payload ||
      smc.instrument !== instrument ||
      payload.instrument !== instrument
    ) {
      return;
    }
    const bid = payload.bidPrice;
    const ask = payload.askPrice;
    setPaperPositions((prev) => {
      const advanced = advancePositions(prev, bid, ask);
      const opened = tryOpenFromSignal(smc, advanced);
      if (!opened && advanced === prev) return prev;
      const next = opened ? [opened, ...advanced] : advanced;
      savePaperPositions(instrument, next);
      void syncPaperPositions(instrument, next)
        .then((server) => {
          setPaperPositions((cur) => {
            const merged = mergePaperPositions(cur, server);
            if (positionsEqual(merged, cur)) return cur;
            savePaperPositions(instrument, merged);
            return merged;
          });
        })
        .catch(() => {
          // Keep local advance; server sync retried on next tick / poll.
        });
      return next;
    });
  }, [smc, payload, instrument]);

  // Stage C2: forward each newly opened paper signal to the backend demo
  // executor. The backend is the safety gate (execution flag, auto flag,
  // fresh-signal guard, demo-only, lot cap, position cap). This effect only
  // reports; it never decides to trade. Positions that existed before this
  // page load are never replayed.
  const clientBootIsoRef = useRef(new Date().toISOString());
  const sentExecutionKeysRef = useRef<Set<string>>(new Set());
  const inflightExecutionKeysRef = useRef<Set<string>>(new Set());
  const paperPositionsRef = useRef<PaperPosition[]>([]);
  const instrumentRef = useRef<Instrument>(instrument);
  const d1BiasRef = useRef<'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'UNAVAILABLE'>(
    'UNAVAILABLE'
  );
  const [executionRetryTick, setExecutionRetryTick] = useState(0);
  const [executionNotice, setExecutionNotice] = useState<{
    tone: 'ok' | 'warn' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    paperPositionsRef.current = paperPositions;
  }, [paperPositions]);

  useEffect(() => {
    instrumentRef.current = instrument;
  }, [instrument]);

  // Trend Barometer 1D: the D1 structural bias the executor must respect.
  useEffect(() => {
    d1BiasRef.current =
      smc?.mtfRows.find((row) => row.timeframe === 'D1')?.bias ?? 'UNAVAILABLE';
  }, [smc]);

  useEffect(() => {
    let cancelled = false;

    const forward = async (position: PaperPosition) => {
      const key = position.signalKey;
      if (sentExecutionKeysRef.current.has(key)) return;
      if (inflightExecutionKeysRef.current.has(key)) return;
      inflightExecutionKeysRef.current.add(key);
      const d1Bias = d1BiasRef.current;
      const isContra =
        (d1Bias === 'BULLISH' && position.direction === 'SELL') ||
        (d1Bias === 'BEARISH' && position.direction === 'BUY');
      try {
        const response = await fetch('/api/execution/signal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signalId: `SMC-${key}`,
            instrument: position.instrument,
            side: position.direction,
            stopLoss: position.stopLoss,
            takeProfit: position.takeProfit1,
            takeProfit2: position.takeProfit2,
            timeframe: position.timeframe,
            entry: position.entry,
            eventUtcIso: position.openedAtIso,
            active: true,
            d1Bias,
            confidence: position.confidence,
          }),
        });
        const body = (await response.json().catch(() => null)) as
          | { outcome?: string; reason?: string }
          | null;

        if (!response.ok && response.status !== 409) {
          if (!cancelled) {
            setExecutionNotice({
              tone: 'error',
              text: `Gagal mengirim sinyal ${position.instrument} ${position.direction} (HTTP ${response.status}). Akan dicoba lagi.`,
            });
          }
          return;
        }

        // Terminal for this signal key: never resend after the executor
        // accepted it (or explicitly reported execution disabled).
        sentExecutionKeysRef.current.add(key);
        if (cancelled) return;

        const outcome = body?.outcome ?? (response.ok ? 'ORDER_SENT' : 'DISABLED');
        if (outcome === 'ORDER_FILLED' || outcome === 'ORDER_CHECKED') {
          setExecutionNotice({
            tone: 'ok',
            text: `Order ${isContra ? 'CONTRA ' : ''}${position.instrument} ${position.direction} tereksekusi (${outcome}).`,
          });
        } else if (outcome === 'DISABLED' || outcome === 'NOT_AUTO') {
          setExecutionNotice({
            tone: 'warn',
            text: `Sinyal ${position.instrument} ${position.direction} tidak dieksekusi: ${outcome}.`,
          });
        } else {
          setExecutionNotice({
            tone: 'warn',
            text: `${position.instrument} ${position.direction}: ${outcome}${
              body?.reason ? ` — ${body.reason}` : ''
            }`,
          });
        }
      } catch {
        if (!cancelled) {
          setExecutionNotice({
            tone: 'error',
            text: `Gagal menghubungi executor untuk ${position.instrument}. Akan dicoba lagi.`,
          });
        }
      } finally {
        inflightExecutionKeysRef.current.delete(key);
      }
    };

    for (const position of paperPositions) {
      if (
        position.status !== 'OPEN' ||
        position.instrument !== instrument ||
        position.signalKey.length === 0 ||
        position.openedAtIso < clientBootIsoRef.current
      ) {
        continue;
      }
      void forward(position);
    }

    return () => {
      cancelled = true;
    };
  }, [paperPositions, instrument, executionRetryTick]);

  // Retry pending forwards (network error / executor restart) without spamming:
  // only bump the tick when an eligible signal is still unsent.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const pending = paperPositionsRef.current.some(
        (p) =>
          p.status === 'OPEN' &&
          p.instrument === instrumentRef.current &&
          p.signalKey.length > 0 &&
          p.openedAtIso >= clientBootIsoRef.current &&
          !sentExecutionKeysRef.current.has(p.signalKey) &&
          !inflightExecutionKeysRef.current.has(p.signalKey)
      );
      if (pending) setExecutionRetryTick((t) => t + 1);
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  // Periodic pull so a trade opened/closed in one client (e.g. OBS) appears in the
  // other clients without waiting for a local price tick.
  useEffect(() => {
    let cancelled = false;
    const pull = () => {
      Promise.all([
        fetchPaperPositions(instrument),
        fetchDeletedPaperKeys(instrument).catch(() => [] as string[]),
      ])
        .then(([server, deletedKeys]) => {
          if (cancelled || !Array.isArray(server)) return;
          setPaperPositions((cur) => {
            const merged = mergePaperPositions(cur, server);
            const pruned = filterOutDeleted(merged, deletedKeys);
            if (positionsEqual(pruned, cur)) return cur;
            savePaperPositions(instrument, pruned);
            return pruned;
          });
        })
        .catch(() => {
          // ignore transient pull failures
        });
    };
    const timer = window.setInterval(pull, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [instrument]);

  useEffect(() => {
    if (!trade1dReconciled?.nextSessionState) return;
    const nextState = trade1dReconciled.nextSessionState;
    const curState = dailySessions[sessionStorageKey];
    const changed =
      !curState ||
      curState.initialDirection !== nextState.initialDirection ||
      curState.activeDirection !== nextState.activeDirection ||
      curState.revisions.length !== nextState.revisions.length ||
      curState.lockType !== nextState.lockType;

    if (changed) {
      saveDailyDirectionSession(nextState);
      setDailySessions((prev) => ({ ...prev, [sessionStorageKey]: nextState }));
    }

    const rev = trade1dReconciled.newRevision;
    if (
      rev &&
      todayLockedRecord &&
      todayLockedRecord.status !== 'EVALUATED_EOD' &&
      !loggedRevisionIdsRef.current.has(rev.id)
    ) {
      loggedRevisionIdsRef.current.add(rev.id);
      const alreadyInMonitoring = todayLockedRecord.monitoringUpdates.some((m) =>
        m.note.includes(rev.id)
      );
      if (!alreadyInMonitoring) {
        appendMonitoringUpdate(todayLockedRecord.id, todayLockedRecord.monitoringUpdates, {
          timestampIso: rev.timestampIso,
          sessionPhase: new Date(rev.timestampIso).getUTCHours() >= 13 ? 'NEW_YORK' : 'LONDON',
          observedPrice: rev.observedPrice,
          pressureStatus: rev.newDirection === 'NEUTRAL' ? 'INVALIDATED' : 'CONFLICTING',
          note: `[REVISI ${rev.previousDirection}â†’${rev.newDirection} Â· ${rev.id}] ${rev.aiReason}`,
        }).catch(() => {});
      }
    }
  }, [trade1dReconciled, dailySessions, sessionStorageKey, user, todayLockedRecord]);

  // 3. Informational 8-TF MTF Direction Scan & Strength (NOT a 3rd trading signal)
  const mtfDirection = useMemo(() => {
    if (!payload) return null;
    return computeMtfDirectionSummary(payload);
  }, [payload]);

  const handleLockPreLondon = async () => {
    if (!trade1d || !payload) return;
    setIsLocking(true);
    setLockMessage(null);
    try {
      const factorsSummary =
        `S_Daily=${trade1d.initialCompositeScore ?? trade1d.compositeScore} | Class=${trade1d.initialStrengthClass} | R1D=${trade1d.realizedDaily.dailyReturnPct}% | ` +
        trade1d.sessionComponents
          .map((c) => `${c.id}(w=${c.weightPct},q=${c.qualityFactor}):${c.score ?? 'NA'}`)
          .join(' | ')
          .slice(0, 380);
      await lockPreLondonForecast(user?.uid ?? 'local-user', {
        instrument,
        tradingDate: todayKey,
        sessionBoundary: trade1d.sessionBoundary,
        preLondonSnapshot: {
          direction: trade1d.initialDirection,
          rangeLow: trade1d.rangeLow ?? payload.spotPrice,
          rangeHigh: trade1d.rangeHigh ?? payload.spotPrice,
          invalidationLevel: trade1d.invalidationLevel ?? payload.spotPrice,
          calibratedProbability: trade1d.calibratedProbability ?? 0,
          anchorPrice: payload.spotPrice,
          dataCompletenessPct: trade1d.dataCoveragePct,
          priceResponseState: trade1d.priceResponseSummary.state,
          factorsSummary: factorsSummary.slice(0, 500),
          lockedAtIso: new Date().toISOString(),
        },
      });
      setLockMessage(
        `Initial Assessment ${instrument} (${todayKey}) terkunci permanen (${trade1d.initialStrengthClass}).`
      );
    } catch (err) {
      setLockMessage(err instanceof Error ? err.message : 'Gagal menyimpan snapshot.');
    } finally {
      setIsLocking(false);
    }
  };

  const handleAppendMonitoring = async (
    rec: DailyForecastRecord,
    item: MonitoringUpdateItem
  ) => {
    setLockMessage(null);
    try {
      await appendMonitoringUpdate(rec.id, rec.monitoringUpdates, item);
    } catch (err) {
      setLockMessage(err instanceof Error ? err.message : 'Gagal menambah log monitoring.');
    }
  };

  const handleFinalizeEod = async (rec: DailyForecastRecord) => {
    if (!payload) return;
    setLockMessage(null);
    try {
      const dToday = payload.dailyCandles[payload.dailyCandles.length - 1];
      const dPrev1 = payload.dailyCandles[payload.dailyCandles.length - 2];
      const dPrev2 = payload.dailyCandles[payload.dailyCandles.length - 3];

      const actualClosePrice = dToday ? dToday.close : payload.spotPrice;
      const actualHigh = dToday ? dToday.high : payload.spotPrice;
      const actualLow = dToday ? dToday.low : payload.spotPrice;
      const anchor = rec.preLondonSnapshot.anchorPrice;
      const actualUp = actualClosePrice >= anchor;
      const dir = rec.preLondonSnapshot.direction;

      const directionCorrect =
        dir === 'BULLISH'
          ? actualUp
          : dir === 'BEARISH'
          ? !actualUp
          : Math.abs((actualClosePrice - anchor) / anchor) < 0.004;

      const rangeHit =
        actualHigh <= rec.preLondonSnapshot.rangeHigh * 1.003 &&
        actualLow >= rec.preLondonSnapshot.rangeLow * 0.997;

      const invalidated =
        dir === 'BULLISH'
          ? actualLow <= rec.preLondonSnapshot.invalidationLevel
          : dir === 'BEARISH'
          ? actualHigh >= rec.preLondonSnapshot.invalidationLevel
          : false;

      const d1Ret = dPrev1 && dPrev2 ? dPrev1.close - dPrev2.close : 0;
      const baselineD1Correct = (d1Ret >= 0 && actualUp) || (d1Ret < 0 && !actualUp);
      const baselineH4Correct = smc
        ? (smc.mtfRows[1]?.bias === 'BULLISH' && actualUp) ||
          (smc.mtfRows[1]?.bias === 'BEARISH' && !actualUp)
        : false;

      const p = (rec.preLondonSnapshot.calibratedProbability || 50) / 100;
      const brierScore = Number(Math.pow(p - (directionCorrect ? 1 : 0), 2).toFixed(3));
      const grossPct =
        dir === 'BULLISH'
          ? ((actualClosePrice - anchor) / anchor) * 100
          : dir === 'BEARISH'
          ? ((anchor - actualClosePrice) / anchor) * 100
          : 0;
      const costPct = (bridgeConfig.spreadCostBps + bridgeConfig.slippageCostBps) / 100;
      const netPnlAfterCosts = Number((grossPct - costPct).toFixed(2));

      await finalizeEodEvaluation(rec.id, {
        actualClosePrice,
        actualHigh,
        actualLow,
        directionCorrect,
        rangeHit,
        invalidated,
        baselineD1Correct,
        baselineH4Correct,
        brierScore,
        netPnlAfterCosts,
        evaluatedAtIso: new Date().toISOString(),
      });
    } catch (err) {
      setLockMessage(err instanceof Error ? err.message : 'Gagal menyimpan evaluasi EOD.');
    }
  };

  const handleUpdateBridgeConfig = async (next: Omit<BridgeConfig, 'userId'>) => {
    setBridgeConfig(next);
    await saveBridgeConfig(user?.uid ?? 'local-user', next).catch(() => {});
  };

  const copyLevel = (lbl: string, val: number) => {
    navigator.clipboard?.writeText(val.toFixed(instrument === 'XAUUSD' ? 2 : 1));
    setCopiedLevel(lbl);
    setTimeout(() => setCopiedLevel(null), 1500);
  };

  const dec = instrument === 'XAUUSD' ? 2 : 1;

  return (
    <div className="min-h-screen bg-[#070B12] text-slate-100 flex flex-col">
      {/* Top Bar Contract: [Brand] â€” [2-Instrument Selector & Live Price] â€” [Auth / Refresh] */}
      <header className="border-b border-[#1B2538] bg-[#0B111C] px-4 py-2.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <span className="text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            UltimateAI â€” JINI
          </span>

          {/* Strictly 2 Instruments Only: XAUUSD & BTCUSDT */}
          <div className="flex items-center gap-1 bg-[#070B12] p-1 rounded border border-[#1B2538]">
            <button
              type="button"
              onClick={() => setInstrument('XAUUSD')}
              className={`px-3 py-1 text-xs font-mono font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                instrument === 'XAUUSD'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              XAUUSD Â· Gold
            </button>
            <button
              type="button"
              onClick={() => setInstrument('BTCUSDT')}
              className={`px-3 py-1 text-xs font-mono font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                instrument === 'BTCUSDT'
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              BTCUSDT Â· Bitcoin
            </button>
          </div>

          {payload && (
            <div className="hidden md:flex items-center gap-3 font-mono tabular-nums text-xs">
              <span className="text-lg font-bold text-white">
                {payload.spotPrice.toLocaleString('en-US', {
                  minimumFractionDigits: dec,
                  maximumFractionDigits: dec,
                })}
              </span>
              <span className={payload.changeAbs >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {payload.changeAbs >= 0 ? '+' : ''}
                {payload.changeAbs.toFixed(dec)} ({payload.changePct >= 0 ? '+' : ''}
                {payload.changePct.toFixed(2)}%)
              </span>
              <span className="text-slate-400">Spread {payload.spread.toFixed(2)}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={fetchMarketData}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#080D16] hover:bg-[#121C2E] border border-[#1B2538] rounded text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Segarkan Feed
          </button>

          {user ? (
            <button
              type="button"
              onClick={() => signOutUser()}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              Keluar ({user.displayName?.split(' ')[0] || 'Akun'})
            </button>
          ) : (
            <button
              type="button"
              onClick={() => signInWithGoogle()}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white rounded transition-colors whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              Masuk Google
            </button>
          )}
        </div>
      </header>

      {/* Main 3-Column Terminal Workspace */}
      <main className="flex-1 p-3 lg:p-4 max-w-[1680px] w-full mx-auto">
        {fetchError && (
          <div className="mb-3 p-3 rounded border border-rose-500/40 bg-rose-950/25 text-xs text-rose-300 flex items-center justify-between">
            <span>{fetchError}</span>
            <button
              type="button"
              onClick={fetchMarketData}
              className="px-2.5 py-1 bg-rose-600 text-white rounded text-[11px]"
            >
              Coba Lagi
            </button>
          </div>
        )}

        {feedIssue && (
          <div className="mb-3 p-3 rounded border border-amber-500/40 bg-amber-950/25 text-xs text-amber-200">
            <span className="font-semibold">WAIT - XM MT5 feed tidak valid.</span>{' '}
            <span className="font-mono">{feedIssue}</span>
            <span className="block mt-1 text-amber-300/80">
              Tidak ada harga proxy/PAXG/Yahoo yang dipakai. Sinyal ditahan sampai feed broker
              kembali LIVE dan fresh.
            </span>
          </div>
        )}

        {executionNotice && (
          <div
            className={`mb-3 p-3 rounded border text-xs flex items-center justify-between gap-2 ${
              executionNotice.tone === 'ok'
                ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-200'
                : executionNotice.tone === 'error'
                ? 'border-rose-500/40 bg-rose-950/25 text-rose-200'
                : 'border-amber-500/40 bg-amber-950/25 text-amber-200'
            }`}
          >
            <span>{executionNotice.text}</span>
            <button
              type="button"
              onClick={() => setExecutionNotice(null)}
              className="px-2 py-0.5 rounded border border-current text-[11px]"
            >
              Tutup
            </button>
          </div>
        )}

        {!payload || !smc || !trade1d || !mtfDirection ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            <div className="lg:col-span-2 h-[540px] bg-[#0B111C] border border-[#1B2538] rounded-md animate-pulse" />
            <div className="lg:col-span-7 h-[540px] bg-[#0B111C] border border-[#1B2538] rounded-md animate-pulse" />
            <div className="lg:col-span-3 h-[540px] bg-[#0B111C] border border-[#1B2538] rounded-md animate-pulse" />
          </div>
        ) : (
          <div className="flex flex-col xl:flex-row items-start gap-3">
            {/* Left Sidebar: External Factors + Existing SMC Setup */}
            <LeftSidebar
              instrument={instrument}
              externalFactors={payload.externalFactors}
              smc={smc}
              trade1d={trade1d}
              mtfDirection={mtfDirection}
              paperPositions={paperPositions}
              onOpenAuditTab={() => setActiveTab('BACKTEST_AUDIT')}
              onOpenBacktestTab={() => setActiveTab('FORECAST_LOG')}
            />

            {/* Center Area: S&R Bar + Unchanged Chart Signals + Workspace Tabs */}
            <div className="flex-1 min-w-0 w-full space-y-3">
              {/* S&R LEVEL (AI) Bar */}
              <div className="bg-[#0B111C] border border-[#1B2538] rounded-md px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-[11px] font-sans font-semibold text-slate-400">
                    S&R LEVEL (SMC)
                  </span>
                  <button
                    type="button"
                    onClick={() => copyLevel('R1', smc.r1Level)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-rose-950/35 border border-rose-500/35 text-rose-300 hover:border-rose-400 transition-colors"
                  >
                    <span>R1 (Jual) {smc.r1Level.toFixed(dec)}</span>
                    {copiedLevel === 'R1' ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Copy className="w-3 h-3 opacity-60" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => copyLevel('LIVE', smc.liveBid)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-sky-950/35 border border-sky-500/35 text-sky-300 hover:border-sky-400 transition-colors"
                  >
                    <span>LIVE {smc.liveBid.toFixed(dec)}</span>
                    {copiedLevel === 'LIVE' ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Copy className="w-3 h-3 opacity-60" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => copyLevel('S1', smc.s1Level)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-emerald-950/35 border border-emerald-500/35 text-emerald-300 hover:border-emerald-400 transition-colors"
                  >
                    <span>S1 (Beli) {smc.s1Level.toFixed(dec)}</span>
                    {copiedLevel === 'S1' ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Copy className="w-3 h-3 opacity-60" />
                    )}
                  </button>
                </div>

                <span className="text-[11px] text-slate-400 font-sans">
                  Klik level untuk salin Â· Sinyal chart tidak berubah
                </span>
              </div>

              {/* Unchanged Main Chart Signals (Candles, EMA 20/50/200, S&D Zones, BOS/Sweep Markers) */}
              <CandlestickChart
                instrument={instrument}
                timeframe={timeframe}
                timeframeUsed={payload.timeframeUsed}
                onTimeframeChange={setTimeframe}
                candles={payload.candles}
                smc={smc}
                sourceLabel={payload.sourceLabel}
                changeAbs={payload.changeAbs}
                changePct={payload.changePct}
                feedHealth={feedHealth}
                lastMarketTimeIso={payload.lastMarketTimeIso}
                paperPositions={paperPositions}
              />

              <AccountPositionsPanel instrument={instrument} />

              <PaperPositionsPanel
                instrument={instrument}
                positions={paperPositions}
                bid={payload.bidPrice}
                ask={payload.askPrice}
              />

              {/* Bottom Tabs */}
              <BottomWorkspaceTabs
                activeTab={activeTab}
                onTabChange={setActiveTab}
                instrument={instrument}
                payload={payload}
                smc={smc}
                trade1d={trade1d}
                forecasts={forecasts}
                bridgeConfig={bridgeConfig}
                onUpdateBridgeConfig={handleUpdateBridgeConfig}
                onAppendMonitoring={handleAppendMonitoring}
                onFinalizeEod={handleFinalizeEod}
                onRefreshMarket={fetchMarketData}
              />
            </div>

            {/* Right Panel: STRICTLY ONLY 2 SIGNALS (1. SMC SIGNAL, 2. TRADE 1D SIGNAL) */}
            <RightSignalPanel
              instrument={instrument}
              smc={smc}
              trade1d={trade1d}
              mtfDirection={mtfDirection}
              todayLockedRecord={todayLockedRecord}
              isSignedIn={true}
              isLocking={isLocking}
              lockMessage={lockMessage}
              onLockPreLondon={handleLockPreLondon}
              onSignIn={() => signInWithGoogle()}
            />
          </div>
        )}
      </main>

      <footer className="border-t border-[#162032] bg-[#090E17] px-4 py-2 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
        <span>
          UltimateAI â€” JINI Daily Market Direction
          <span className="text-slate-600"> Â· </span>
          Instrumen Terkunci: XAUUSD &amp; BTCUSDT
        </span>
        <span>
          Alat riset pasar kuantitatif, bukan saran keuangan. Semua keluaran hanya berdasarkan data aktual
          yang tersedia; data yang tidak tersedia ditandai jelas, bukan disimulasikan.
        </span>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <TerminalWorkspace />
    </ErrorBoundary>
  );
}
