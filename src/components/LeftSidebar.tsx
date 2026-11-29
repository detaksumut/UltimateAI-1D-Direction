import React from 'react';
import { Database, LineChart } from 'lucide-react';
import type { ExternalFactorItem, Instrument, SmcSignalResult } from '../types/market';

interface Props {
  instrument: Instrument;
  externalFactors: ExternalFactorItem[];
  smc: SmcSignalResult;
  onOpenAuditTab: () => void;
  onOpenBacktestTab: () => void;
}

export const LeftSidebar: React.FC<Props> = ({
  instrument,
  externalFactors,
  smc,
  onOpenAuditTab,
  onOpenBacktestTab,
}) => {
  const dec = instrument === 'XAUUSD' ? 2 : 1;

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
            <span className="text-slate-400">Entry</span>
            <span className="text-slate-100">
              {smc.entry !== null ? smc.entry.toFixed(dec) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-rose-400">Stop Loss</span>
            <span className="text-rose-300">
              {smc.stopLoss !== null ? smc.stopLoss.toFixed(dec) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-emerald-400">Take Profit 1</span>
            <span className="text-emerald-300">
              {smc.takeProfit1 !== null ? smc.takeProfit1.toFixed(dec) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between py-1 border-b border-[#141E30]">
            <span className="text-emerald-400">Take Profit 2</span>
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
    </aside>
  );
};
