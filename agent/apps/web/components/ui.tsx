import type { ComponentState } from '@agent/shared';
import type { ReactNode } from 'react';

export const TONES = {
  up: 'bg-up/15 text-up', down: 'bg-down/15 text-down', warn: 'bg-warn/15 text-warn', info: 'bg-sky/15 text-sky', dim: 'bg-white/8 text-dim',
} as const;
export type Tone = keyof typeof TONES;
export const Badge = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={`badge ${TONES[tone]}`}>{children}</span>;

export const STATE: Record<ComponentState, [string, Tone]> = { UP: ['Up', 'up'], DOWN: ['Down', 'down'], NOT_CONFIGURED: ['Not set up', 'dim'], PAUSED: ['Paused', 'warn'] };
const DOT: Record<Tone, string> = { up: 'bg-up shadow-[0_0_10px] shadow-up/70', down: 'bg-down shadow-[0_0_10px] shadow-down/70', warn: 'bg-warn', info: 'bg-sky', dim: 'bg-dim/60' };
export const Dot = ({ tone }: { tone: Tone }) => <span aria-hidden className={`inline-block size-2.5 shrink-0 rounded-full ${DOT[tone]}`} />;

export const PageHead = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="flex flex-wrap items-end justify-between gap-3">
    <div><h1 className="page-title">{title}</h1>{children && <p className="mt-1 max-w-prose text-dim">{children}</p>}</div>
    {action}
  </div>
);

/** A missing value is shown as missing, never as zero. */
export const NoData = () => <><span aria-hidden>–</span><span className="sr-only">No data</span></>;

export const amount = (n: number, currency: string | null, sign = false) => n.toLocaleString(undefined, {
  ...(currency ? { style: 'currency', currency } : { minimumFractionDigits: 2, maximumFractionDigits: 2 }), ...(sign && { signDisplay: 'exceptZero' }),
});
export const pnlTone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : '');
