'use client';
import { ChartCandlestick, ChartSpline, Expand, TrendingUp } from 'lucide-react';
import { useRef, useState } from 'react';

const MARKETS = [
  { id: 'XAUUSD', label: 'Gold', symbol: 'OANDA:XAUUSD' },
  { id: 'BTCUSD', label: 'Bitcoin', symbol: 'BITSTAMP:BTCUSD' },
  { id: 'XAGUSD', label: 'Silver', symbol: 'OANDA:XAGUSD' },
  { id: 'EURUSD', label: 'Euro', symbol: 'OANDA:EURUSD' },
] as const;
const TIMES = [['1', '1m'], ['5', '5m'], ['15', '15m'], ['60', '1h'], ['240', '4h'], ['D', '1D']] as const;

/**
 * TradingView's official chart. It runs in its own frame, so its prices cannot be read here and are never used for a trade.
 * Everything after # stays in the browser and holds only the display settings.
 */
function address(symbol: string, interval: string, line: boolean, average: boolean): string {
  const settings = {
    symbol, interval, style: line ? '3' : '1', theme: 'dark', autosize: true, width: '100%', height: '100%',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, backgroundColor: '#090f14', gridColor: 'rgba(120, 190, 210, 0.07)',
    hide_top_toolbar: true, hide_side_toolbar: true, allow_symbol_change: false, save_image: false, calendar: false,
    studies: average ? ['STD;EMA'] : [],
  };
  return `https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=en#${encodeURIComponent(JSON.stringify(settings))}`;
}

export function MarketChart() {
  const [id, setId] = useState<(typeof MARKETS)[number]['id']>('XAUUSD');
  const [interval, setInterval] = useState('15');
  const [line, setLine] = useState(false);
  const [average, setAverage] = useState(true);
  const box = useRef<HTMLElement>(null);
  const market = MARKETS.find((m) => m.id === id)!;
  const src = address(market.symbol, interval, line, average);
  const [provider] = market.symbol.split(':');

  return (
    <section ref={box} className="panel flex min-w-0 flex-col overflow-hidden" aria-label="Market chart">
      <div className="flex flex-wrap items-center gap-2.5 p-3">
        <div className="segments" role="group" aria-label="Instrument">
          {MARKETS.map((m) => <button key={m.id} aria-pressed={m.id === id} onClick={() => setId(m.id)}>{m.label}</button>)}
        </div>
        <div className="segments sm:ml-auto" role="group" aria-label="Candle length">
          {TIMES.map(([v, t]) => <button key={v} aria-pressed={v === interval} onClick={() => setInterval(v)}>{t}</button>)}
        </div>
        <div className="flex gap-2">
          <button className="icon-btn" aria-label={line ? 'Show candles' : 'Show a line'} title={line ? 'Show candles' : 'Show a line'} onClick={() => setLine(!line)}>{line ? <ChartCandlestick aria-hidden className="size-5" /> : <ChartSpline aria-hidden className="size-5" />}</button>
          <button className="icon-btn" aria-label="Moving average" title="Moving average" aria-pressed={average} onClick={() => setAverage(!average)}><TrendingUp aria-hidden className="size-5" /></button>
          <button className="icon-btn" aria-label="Full screen" title="Full screen" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void box.current?.requestFullscreen?.().catch(() => {}); }}><Expand aria-hidden className="size-5" /></button>
        </div>
      </div>
      <div className="relative min-h-[21rem] flex-1 bg-[#090f14] lg:min-h-[27rem]">
        <p className="absolute inset-0 grid place-items-center p-6 text-center text-dim">Loading the chart. If it stays empty, TradingView cannot be reached.</p>
        {/* The key makes a new frame: changing only the part after # would not reload it. */}
        <iframe key={src} src={src} title={`${market.label} price chart from TradingView`} className="absolute inset-0 size-full" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" />
      </div>
      <p className="border-t border-line/60 px-4 py-2 text-xs text-dim">
        {provider === 'OANDA' ? 'OANDA' : 'Bitstamp'} prices, <a className="underline hover:text-ink" href={`https://www.tradingview.com/symbols/${id}/?exchange=${provider}`} target="_blank" rel="noopener noreferrer">chart by TradingView</a>. Exness prices can differ slightly.
      </p>
    </section>
  );
}
