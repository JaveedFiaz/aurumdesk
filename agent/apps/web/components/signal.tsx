import type { ExtractedEvent, Reason, SignalLevels, SignalStatus, Source } from '@agent/shared';

export const SOURCE_LABEL: Record<Source, string> = { TELEGRAM: 'Telegram', YOUTUBE: 'YouTube', WHATSAPP: 'WhatsApp', REPLAY: 'Test' };

export const Origin = ({ s }: { s: { source: Source; channel: string | null } }) => <span title={s.channel ?? undefined}>{SOURCE_LABEL[s.source]}</span>;

const STATUS: Record<SignalStatus, [string, string]> = {
  PENDING: ['Clear', 'text-up'], NEEDS_APPROVAL: ['Needs approval', 'text-warn'], APPROVED: ['Approved', 'text-up'], REJECTED: ['Rejected', 'text-down'],
  EXECUTED: ['Executed', 'text-up'], CANCELLED: ['Cancelled', 'text-dim'], EXPIRED: ['Expired', 'text-dim'], CLOSED: ['Closed', 'text-dim'],
};
export const statusLabel = (s: SignalStatus) => STATUS[s][0];
export const Status = ({ status }: { status: SignalStatus }) => <span className={`whitespace-nowrap ${STATUS[status][1]}`}>{STATUS[status][0]}</span>;

export const Trade = ({ s }: { s: Pick<SignalLevels, 'instrument' | 'direction'> }) => (
  <span className="whitespace-nowrap">
    <span className={s.direction === 'BUY' ? 'text-up' : s.direction === 'SELL' ? 'text-down' : 'text-warn'}>{s.direction === 'BUY' ? 'Buy' : s.direction === 'SELL' ? 'Sell' : 'Unclear'}</span>{' '}
    <span className="font-medium">{s.instrument ?? 'unknown'}</span>
  </span>
);

const range = (min: number | null, max: number | null) => (min === null ? '' : min === max || max === null ? `${min}` : `${min} to ${max}`);
export function entryText(s: Pick<SignalLevels, 'entryType' | 'entryMin' | 'entryMax'>): string {
  if (!s.entryType) return 'not stated';
  const p = range(s.entryMin, s.entryMax);
  return s.entryType === 'MARKET' ? (p ? `now, ${p}` : 'now') : `${s.entryType === 'LIMIT' ? 'limit order' : 'stop order'} ${p}`;
}

/** What one instruction was understood to say, in words. */
export function eventText(e: ExtractedEvent): string {
  const prices = [e.entry && `entry ${entryText({ entryType: e.entry.type, entryMin: e.entry.min, entryMax: e.entry.max })}`, e.stop_loss !== null && `stop ${e.stop_loss}`, e.take_profit.length > 0 && `target ${e.take_profit.join(', ')}`].filter(Boolean).join(', ');
  const on = e.instrument ? ` for ${e.instrument}` : '';
  switch (e.event_type) {
    case 'NEW_TRADE': return `New trade: ${[e.direction?.toLowerCase() ?? 'direction unclear', e.instrument ?? 'instrument unclear'].join(' ')}${prices && `, ${prices}`}`;
    case 'SL_UPDATE': return `${e.stop_to_breakeven ? 'Move stop to breakeven' : `Move stop to ${e.stop_loss}`}${on}`;
    case 'TP_UPDATE': return `${e.target_reached !== null ? `Target ${e.target_reached} reached` : `Change target to ${e.take_profit.join(', ')}`}${on}`;
    case 'ENTRY_UPDATE': return `Change ${prices}${on}`;
    case 'PARTIAL_CLOSE': return `Close ${e.close_percent === null ? 'part of the trade' : `${e.close_percent}%`}${on}`;
    case 'CLOSE_TRADE': return `Close the trade${on}`;
    case 'CANCEL_SIGNAL': return `Cancel the signal${on}`;
    case 'COMMENTARY': return 'Commentary, no instruction';
    default: return 'Not understood';
  }
}

const TONE = { REJECT: 'text-down', FIX: 'text-warn', CONFIRM: 'text-warn', NOTE: 'text-dim' } as const;
export const Reasons = ({ reasons }: { reasons: Reason[] }) => (
  <ul className="space-y-0.5">{reasons.map((r, i) => <li key={i} className={TONE[r.level]}>{r.message}</li>)}</ul>
);

export const Quote = ({ text }: { text: string }) => text.trim() && <p className="max-w-prose border-l-2 border-line pl-3 break-words whitespace-pre-wrap">{text}</p>;

/** Opens at full size, because the prices on a chart are small. */
export const Picture = ({ of, small }: { of: string; small?: boolean }) => (
  <a href={`/api/messages/${of}/picture`} target="_blank" rel="noreferrer" className="block w-fit">
    <img src={`/api/messages/${of}/picture`} alt="Picture sent with this message. Opens at full size." loading="lazy" className={`${small ? 'max-h-40' : 'max-h-[32rem]'} max-w-full rounded border border-line`} />
  </a>
);
