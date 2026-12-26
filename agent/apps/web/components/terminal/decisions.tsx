'use client';
import type { Signal } from '@agent/shared';
import { Pause, Play, RadioTower } from 'lucide-react';
import Link from 'next/link';
import { time } from '../../lib/api';
import { entryText, Origin, statusLabel, StopText, Trade } from '../signal';
import { answers, CHECKS, MOOD, moodOf, why, type Answer } from './data';

const BOX: Record<Answer, string> = { yes: 'border-up/25 bg-up/8 text-up', ask: 'border-warn/60 bg-warn/12 text-warn', no: 'border-down/70 bg-down/15 text-down' };

export function Verdict({ signal: s }: { signal: Signal | null }) {
  const mood = s && moodOf(s), votes = s && answers(s);
  return (
    <section className="panel overflow-hidden" aria-label="Verdict">
      <div className="panel-title"><h2>Verdict</h2>{s && <span className="ml-auto font-mono text-xs font-normal text-dim">{time(s.signalledAt)}</span>}</div>
      <div className="p-4">
        <p key={s?.id} className={`verdict grid h-14 place-items-center rounded-md text-xl font-bold tracking-wide ${mood ? MOOD[mood].block : 'bg-white/6 text-dim'}`}>{mood ? MOOD[mood].text : 'WAITING'}</p>
        {s ? (
          <>
            <div className="mt-3 flex items-center justify-between gap-3"><Trade s={s} /><span className="font-mono text-xs text-dim"><Origin s={s} /></span></div>
            <dl className="mt-2 grid grid-cols-3 gap-2 font-mono text-xs">{[['entry', entryText(s)], ['stop', <StopText key="stop" s={s} />], ['target', s.takeProfit.join(', ') || 'none']].map(([k, v]) => <div key={String(k)}><dt className="text-dim">{k}</dt><dd className="font-semibold break-words">{v}</dd></div>)}</dl>
            <p className="mt-3 border-t border-line pt-3 font-mono text-xs text-dim">checks on this signal <b className="float-right text-ink">{votes!.filter((v) => v === 'yes').length} of 12 passed</b></p>
          </>
        ) : <p className="mt-3 text-dim">These checks run on every signal.</p>}
        <ul className="mt-2 grid grid-cols-2 gap-1.5 font-mono text-xs">
          {CHECKS.map((c, i) => <li key={c.name} className={`flex justify-between rounded border px-2.5 py-1.5 transition-colors duration-500 ${votes ? BOX[votes[i]!] : 'border-line text-dim'}`}><span className="text-ink">{c.name}</span>{votes && <b>{votes[i]}</b>}</li>)}
        </ul>
      </div>
    </section>
  );
}

export function Journal({ signals, shown, onShow, playing, onPlay, error }: { signals: Signal[] | null; shown: Signal | null; onShow: (id: string) => void; playing: boolean; onPlay: () => void; error: string }) {
  return (
    <section className="panel flex flex-col overflow-hidden" aria-label="Decision journal">
      <div className="panel-title"><h2>Decision journal</h2>
        <span className="ml-auto flex items-center gap-3">
          {!!signals && signals.length > 1 && <button className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-dim hover:text-ink" onClick={onPlay}>{playing ? <Pause aria-hidden className="size-4" /> : <Play aria-hidden className="size-4" />}{playing ? 'Pause' : 'Play'}</button>}
          <Link href="/signals/" className="text-sm font-medium text-sky hover:text-ink">All signals</Link>
        </span>
      </div>
      {error && <p role="alert" className="px-4 pt-3 text-down">{error}</p>}
      {signals?.length === 0 && <div className="empty"><RadioTower aria-hidden className="mx-auto mb-2 size-7" />No signals yet. <Link href="/sources/" className="text-sky underline">Connect Telegram</Link></div>}
      <ul>
        {signals?.map((s) => {
          const mood = moodOf(s);
          return (
            <li key={s.id} className="journal border-b border-line">
              <button aria-pressed={s.id === shown?.id} onClick={() => onShow(s.id)} className="grid w-full grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2.5 text-left transition-colors duration-300 hover:bg-white/5 aria-pressed:bg-up/10">
                <span className={`rounded px-1.5 py-1 text-center font-mono text-[11px] font-bold ${MOOD[mood].block} border-1!`}>{MOOD[mood].text}</span>
                <span className="min-w-0"><span className="font-semibold">{s.direction === 'BUY' ? 'Buy' : s.direction === 'SELL' ? 'Sell' : 'Unclear'} {s.instrument ?? 'unknown'}</span><span className="block truncate font-mono text-xs text-dim">{why(s)}</span></span>
                <span className="text-right font-mono text-xs text-dim">{statusLabel(s.status)}<span className="block"><Origin s={s} /></span></span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
