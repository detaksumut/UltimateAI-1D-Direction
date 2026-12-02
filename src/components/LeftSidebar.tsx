import React from 'react';
import { Database, History, LineChart } from 'lucide-react';
import type {
  ExternalFactorItem,
  Instrument,
  MarketDirectionSummary,
  SmcSignalResult,
  Trade1DSignalResult,
} from '../types/market';
import { summarizePaper, type PaperPosition } from '../lib/paperTrading';

interface Props {
  instrument: Instrument;
  externalFactors: ExternalFactorItem[];
  smc: SmcSignalResult;
  trade1d: Trade1DSignalResult;
  mtfDirection: MarketDirectionSummary;
  paperPositions: PaperPosition[];
  onOpenAuditTab: () => void;
  onOpenBacktestTab: () => void;
}

export const LeftSidebar: React.FC<Props> = ({
  instrument,
  externalFactors,
  smc,
  trade1d,
  mtfDirection,
  paperPositions,
  onOpenAuditTab,
  onOpenBacktestTab,
}) => {
  const dec = instrument === 'XAUUSD' ? 2 : 1;
  const paperSummary = summarizePaper(paperPositions);
  const recentClosed = paperPositions.filter((p) => p.status !== 'OPEN').slice(0, 4);

  const impactLabel = (item: ExternalFactorItem) => {
    if (item.impactOnInstrument === 'TANPA_BOBOT') return 'TANPA BOBOT';
    if (item.impactOnInstrument === 'BULLISH') {
      return instrument === 'XAUUSD' ? 'GOLD UP' : 'BTC BULL';
    }
    if (item.impactOnInstrument === 'BEARISH') {
      return instrument === 'XAUUSD' ? 'GOLD DOWN' : 'BTC BEAR';
    }
    return 'NETRAL';
  };

  const dirColor = (dir: string) => {
    if (dir === 'BULLISH') return 'text-emerald-400';
    if (dir === 'BEARISH') return 'text-rose-400';
    if (dir === 'DATA_UNAVAILABLE') return 'text-slate-500';
    return 'text-amber-300';
  };

  const conditionBadgeClass = (
    cond: MarketDirectionSummary['signalContext']['signalCondition']
  ) => {
    if (cond === 'ACTIVE') return 'border-emerald-500/40 bg-emerald-950/35 text-emerald-300';
    if (cond === 'PULLBACK') return 'border-amber-500/40 bg-amber-950/30 text-amber-300';
    if (cond === 'COUNTER-TREND') return 'border-sky-500/40 bg-sky-950/35 text-sky-300';
    if (cond === 'INVALIDATED') return 'border-rose-500/40 bg-rose-950/35 text-rose-300';
    return 'border-slate-600/50 bg-slate-900/70 text-slate-300';
  };

  const impactColor = (item: ExternalFactorItem) => {
    if (item.impactOnInstrument === 'TANPA_BOBOT') return 'text-slate-400';
    if (item.impactOnInstrument === 'BULLISH') return 'text-emerald-400';
    if (item.impactOnInstrument === 'BEARISH') return 'text-rose-400';
    return 'text-amber-300';
  };

  const smcBadgeColor =
    smc.signal === 'BUY'
      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
      : smc.signal === 'SELL'
      ? 'border-rose-500/40 bg-rose-950/30 text-rose-300'
      : 'border-amber-500/40 bg-amber-950/25 text-amber-300';

  return (
    <aside className="w-full lg:w-[270px] shrink-0 flex flex-col gap-3">
      {/* Live Inverse / External Market Factors */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#162032]">
          <h2 className="text-[11px] font-semibold tracking-wider text-slate-300">
            {instrument === 'XAUUSD' ? 'FAKTOR MAKRO GOLD' : 'DERIVATIF & FLOW BTC'}
          </h2>
          <span className="text-[11px] font-mono text-slate-500">
            {externalFactors.filter((f) => f.status === 'LIVE').length}/{externalFactors.length} Live
          </span>
        </div>

        <div className="divide-y divide-[#141E30]">
          {externalFactors.map((item) => (
            <div key={item.id} className="py-2.5 first:pt-1 last:pb-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-sky-400">{item.name}</span>
                <span className={`text-[11px] font-mono font-semibold ${impactColor(item)}`}>
                  {impactLabel(item)}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2 mt-1">
                <span className="text-[11px] text-slate-400 truncate">{item.subtitle}</span>
                <span className="text-sm font-mono tabular-nums font-semibold text-white">
                  {item.valueDisplay}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 mt-1 text-[10px] font-mono tabular-nums">
                <span className="text-slate-500 truncate">{item.trendLabel}</span>
                <span
                  className={
                    item.status === 'UNAVAILABLE'
                      ? 'text-slate-500'
                      : item.changeDisplay.startsWith('+')
                      ? 'text-emerald-400'
                      : item.changeDisplay.startsWith('-')
                      ? 'text-rose-400'
                      : 'text-slate-400'
                  }
                >
                  {item.changeDisplay}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Untouched SMC Trade Setup Parameters */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
        <div className={`px-2.5 py-2 rounded border text-center mb-3 ${smcBadgeColor}`}>
          <div className="text-xs font-bold tracking-wide">
            {smc.signal === 'WAIT'
              ? 'WAIT (MENUNGGU KONFIRMASI VALID)'
              : `${smc.signal} SETUP AKTIF`}
          </div>
        </div>

        <div className="space-y-1.5 text-xs font-mono tabular-nums">
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-slate-400">Entry (Model)</span>
            <span className="text-slate-100">
              {smc.entry !== null ? smc.entry.toFixed(dec) : '—'}
            </span>
          </div>
          {smc.actualEntry !== null && smc.actualEntry !== undefined && (
            <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
              <span className="text-slate-500">Entry (Live)</span>
              <span className="text-slate-300">
                {smc.actualEntry.toFixed(dec)}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-rose-400">Stop Loss</span>
            <span className="text-rose-300">
              {smc.stopLoss !== null ? smc.stopLoss.toFixed(dec) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-amber-400">TP Konservatif</span>
            <span className="text-amber-300">
              {smc.takeProfitConservative !== null && smc.takeProfitConservative !== undefined
                ? smc.takeProfitConservative.toFixed(dec)
                : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-emerald-400">TP N (Normal)</span>
            <span className="text-emerald-300">
              {smc.takeProfit1 !== null ? smc.takeProfit1.toFixed(dec) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-emerald-400">TP E (Ekstrem)</span>
            <span className="text-emerald-300">
              {smc.takeProfit2 !== null ? smc.takeProfit2.toFixed(dec) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-slate-400">Risk/Reward</span>
            <span className="text-slate-100">{smc.riskReward ?? '—'}</span>
          </div>
          <div className="flex items-center justify-between py-1">
            <span className="text-slate-400">Confidence</span>
            <span className="text-slate-100">
              {smc.confidence !== null ? `${smc.confidence}%` : '—'}
            </span>
          </div>
        </div>

        <p className="mt-3 text-[11px] leading-relaxed text-slate-400 border-t border-[#141E30] pt-2.5">
          {smc.reason}
        </p>
      </section>

      {/* Signal Alignment Context: Main Trend vs Short-Term Price Action */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
        <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-[#162032]">
          <span className="text-[11px] font-semibold tracking-wider text-slate-300">
            KONTEKS PERGERAKAN &amp; SINYAL
          </span>
          <span
            className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border whitespace-nowrap ${conditionBadgeClass(
              mtfDirection.signalContext.signalCondition
            )}`}
          >
            {mtfDirection.signalContext.signalCondition}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
          <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1">
            <div className="text-[10px] text-slate-500">Arah Utama (D1/H4)</div>
            <div className={`font-semibold ${dirColor(mtfDirection.signalContext.mainDirection)}`}>
              {mtfDirection.signalContext.mainDirection}
            </div>
          </div>
          <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1">
            <div className="text-[10px] text-slate-500">Jangka Pendek (M5/M15)</div>
            <div className={`font-semibold ${dirColor(mtfDirection.signalContext.shortTermDirection)}`}>
              {mtfDirection.signalContext.shortTermDirection}
            </div>
          </div>
          <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1 col-span-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-400">Perilaku Harga</span>
            <span className="text-slate-100 font-semibold text-right">
              {mtfDirection.signalContext.currentPriceBehavior}
            </span>
          </div>
          <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1 col-span-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-400">Invalidasi Struktur</span>
            <span
              className={
                mtfDirection.signalContext.isInvalidated
                  ? 'text-rose-400 font-bold'
                  : 'text-rose-300 font-semibold'
              }
            >
              {mtfDirection.signalContext.invalidationLevel !== null
                ? `${mtfDirection.signalContext.invalidationLevel.toFixed(dec)}${
                    mtfDirection.signalContext.isInvalidated ? ' (TERTEMBUS)' : ''
                  }`
                : '—'}
            </span>
          </div>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-slate-300">
          {mtfDirection.signalContext.biasReason}
        </p>
      </section>

      {/* Auto Paper Trade History */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#162032]">
          <h2 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-300">
            <History className="w-3.5 h-3.5 text-sky-400" />
            RIWAYAT PAPER TRADE
          </h2>
          <span className="text-[11px] font-mono text-slate-500">
            OPEN {paperSummary.openCount}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-center">
          <div className="rounded border border-emerald-500/30 bg-emerald-950/20 py-1.5">
            <div className="text-[10px] font-mono text-emerald-400">WIN</div>
            <div className="text-base font-mono font-bold tabular-nums text-emerald-300">
              {paperSummary.wins}
            </div>
          </div>
          <div className="rounded border border-rose-500/30 bg-rose-950/20 py-1.5">
            <div className="text-[10px] font-mono text-rose-400">LOSE</div>
            <div className="text-base font-mono font-bold tabular-nums text-rose-300">
              {paperSummary.losses}
            </div>
          </div>
          <div className="rounded border border-sky-500/30 bg-sky-950/20 py-1.5">
            <div className="text-[10px] font-mono text-sky-400">WIN RATE</div>
            <div className="text-base font-mono font-bold tabular-nums text-sky-300">
              {paperSummary.winRatePct === null ? '—' : `${paperSummary.winRatePct}%`}
            </div>
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between text-[11px] font-mono tabular-nums">
          <span className="text-slate-400">Total R</span>
          <span className={paperSummary.totalR >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
            {paperSummary.totalR >= 0 ? '+' : ''}
            {paperSummary.totalR.toFixed(2)}R
          </span>
        </div>

        <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums">
          <span className="text-amber-400">TP-K hit rate</span>
          <span className="text-amber-300">
            {paperSummary.tpConservativeHitRatePct === null
              ? '—'
              : `${paperSummary.tpConservativeHitRatePct}% (${paperSummary.tpConservativeHits}/${paperSummary.tpConservativeEligible})`}
          </span>
        </div>

        {recentClosed.length > 0 ? (
          <div className="mt-2 pt-2 border-t border-[#141E30] space-y-1">
            {recentClosed.map((p) => {
              const r = p.realizedR ?? 0;
              return (
                <div
                  key={p.id}
                  className="flex items-center justify-between text-[10px] font-mono tabular-nums"
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className={
                        p.status === 'TP2'
                          ? 'px-1 rounded bg-emerald-950/40 border border-emerald-500/30 text-emerald-300'
                          : 'px-1 rounded bg-rose-950/40 border border-rose-500/30 text-rose-300'
                      }
                    >
                      {p.status === 'TP2' ? 'TP E' : p.status}
                    </span>
                    <span className={p.direction === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}>
                      {p.direction}
                    </span>
                    {p.tpConservativeHit && <span className="text-amber-400">TP-K✓</span>}
                  </span>
                  <span className={r >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {r >= 0 ? '+' : ''}
                    {r.toFixed(2)}R
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mt-2 pt-2 border-t border-[#141E30] text-[10px] font-mono text-slate-500">
            Belum ada transaksi tertutup.
          </p>
        )}
      </section>

      {/* Order Book / Market Depth */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#162032]">
          <h2 className="text-[11px] font-semibold tracking-wider text-slate-300">
            Order Book / Market Depth
          </h2>
          <span className="text-[11px] font-mono text-sky-400">
            {trade1d.orderBook.available ? 'LIVE' : 'UNAVAILABLE'}
          </span>
        </div>
        {trade1d.orderBook.available ? (
          <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">Antrean Bid</span>
              <span className="text-emerald-400">
                {trade1d.orderBook.totalBidQty.toLocaleString('en-US')}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Antrean Ask</span>
              <span className="text-rose-400">
                {trade1d.orderBook.totalAskQty.toLocaleString('en-US')}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Imbalance</span>
              <span className="text-white">{trade1d.orderBook.imbalancePct}%</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Bid / Ask Wall</span>
              <span className="text-slate-200">
                {trade1d.orderBook.bidWallPrice?.toFixed(dec)} /{' '}
                {trade1d.orderBook.askWallPrice?.toFixed(dec)}
              </span>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-400">{trade1d.orderBook.source}</p>
        )}
      </section>

      {/* Large Trade Activity */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#162032]">
          <h2 className="text-[11px] font-semibold tracking-wider text-slate-300">
            Large Trade Activity
          </h2>
          <span className="text-[11px] font-mono text-sky-400">
            {trade1d.largeTrades.available ? 'LIVE' : 'UNAVAILABLE'}
          </span>
        </div>
        {trade1d.largeTrades.available ? (
          <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">Label Proxy</span>
              <span className="text-slate-200">Institutional Proxy</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Large BUY Prints</span>
              <span className="text-emerald-400">
                {trade1d.largeTrades.largeBuyCount} ($
                {(trade1d.largeTrades.largeBuyNotionalUsd / 1000).toFixed(0)}k)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Large SELL Prints</span>
              <span className="text-rose-400">
                {trade1d.largeTrades.largeSellCount} ($
                {(trade1d.largeTrades.largeSellNotionalUsd / 1000).toFixed(0)}k)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Eksekusi Bertahap</span>
              <span className="text-white">
                {trade1d.largeTrades.staggeredExecutionDetected ? 'Terdeteksi' : 'Minimal'}
              </span>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-400">
            Feed transaksi ukuran besar belum terhubung. JINI tidak mengarang klasifikasi pelaku.
          </p>
        )}
      </section>

      {/* Historical Market Memory */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#162032]">
          <h2 className="text-[11px] font-semibold tracking-wider text-slate-300">
            Historical Market Memory
          </h2>
          <span className="text-[11px] font-mono text-sky-400">D-1 · 3D · 5D</span>
        </div>
        {trade1d.historicalFlow.available ? (
          <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">Prev Day H / L</span>
              <span className="text-white">
                {trade1d.historicalFlow.prevDayHigh.toFixed(dec)} /{' '}
                {trade1d.historicalFlow.prevDayLow.toFixed(dec)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">3D Range</span>
              <span className="text-slate-200">
                {trade1d.historicalFlow.threeDayLow.toFixed(dec)} –{' '}
                {trade1d.historicalFlow.threeDayHigh.toFixed(dec)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">5D Range</span>
              <span className="text-slate-200">
                {trade1d.historicalFlow.fiveDayLow.toFixed(dec)} –{' '}
                {trade1d.historicalFlow.fiveDayHigh.toFixed(dec)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">ATR(14) D1</span>
              <span className="text-sky-300">
                {trade1d.historicalFlow.atr14Daily.toFixed(dec)}
              </span>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-400">Data historis D1 sedang dimuat.</p>
        )}
      </section>

      {/* Workspace Action Links */}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={onOpenAuditTab}
          className="flex items-center justify-between px-3 py-2.5 bg-[#0B111C] hover:bg-[#111A2B] border border-[#1B2538] rounded-md text-xs font-medium text-slate-200 transition-colors"
        >
          <span className="flex items-center gap-2">
            <Database className="w-3.5 h-3.5 text-sky-400" />
            Audit Data & MT5 Bridge
          </span>
          <span className="text-[11px] font-mono text-slate-400">Buka</span>
        </button>

        <button
          type="button"
          onClick={onOpenBacktestTab}
          className="flex items-center justify-between px-3 py-2.5 bg-[#0B111C] hover:bg-[#111A2B] border border-[#1B2538] rounded-md text-xs font-medium text-slate-200 transition-colors"
        >
          <span className="flex items-center gap-2">
            <LineChart className="w-3.5 h-3.5 text-emerald-400" />
            Backtest & Evaluasi EOD
          </span>
          <span className="text-[11px] font-mono text-slate-400">Buka</span>
        </button>
      </div>

      {/* Genie Background Artwork */}
      <div className="mt-auto pt-1">
        <img
          src="/assets/genie-bg.png"
          alt="Genie"
          className="w-full rounded-md border border-[#1B2538]"
        />
      </div>
    </aside>
  );
};
