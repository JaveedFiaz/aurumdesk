'use client';
import { chartArea, findBoxes, type StreamAnswer, type StreamChannel } from '@agent/shared';
import { Ear, Eye, ScreenShare, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from '../lib/api';
import { ChartReader, rgb } from '../lib/chart-reader';
import { Badge, type Tone } from './ui';

interface Heard { isFinal: boolean; 0: { transcript: string; confidence: number } }
interface Recogniser {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<Heard> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
  start(track: MediaStreamTrack): void; abort(): void;
}
type SpeechWindow = { SpeechRecognition?: new () => Recogniser; webkitSpeechRecognition?: new () => Recogniser };

const LANGUAGES = { auto: 'All three, automatic', 'ur-PK': 'Urdu', 'hi-IN': 'Hindi', 'en-US': 'English' } as const;
type Language = keyof typeof LANGUAGES;
const ORDER = ['ur-PK', 'hi-IN', 'en-US'] as const;
/** How often the picture is checked, how often the words on it are read again, and how long an unreadable chart rests. */
const LOOK_SECONDS = 2, TEXT_MS = 6000, AGAIN_MS = 30_000, PAUSE_MS = 1500, LONGEST = 350;
const LOOK: Record<Look['state'], [string, Tone]> = { NOTHING: ['Watching', 'up'], READING: ['Reading the prices', 'warn'], BUSY: ['Reading the prices', 'warn'], MOVING: ['Trade is being drawn', 'warn'], DRAWN: ['Box read, no entry yet', 'info'], WAITING: ['Entry announced', 'warn'], KNOWN: ['Trade already sent', 'up'], UNREADABLE: ['Cannot read the chart', 'warn'], SIGNAL: ['New trade found', 'up'] };

type Look = { state: StreamAnswer['state'] | 'MOVING' | 'READING'; text: string };

/** Only this version of Chrome can listen to a shared tab. An earlier one would open the microphone instead. */
function hearing(): (new () => Recogniser) | null {
  const w = window as unknown as SpeechWindow, brands = (navigator as { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands ?? [];
  return brands.some((b) => b.brand === 'Google Chrome' && Number(b.version) >= 135) ? w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null : null;
}

/** Where the drawn boxes stand, or null without any. Only a chart with boxes is worth reading. */
function boxesIn(source: HTMLCanvasElement): number[] | null {
  const img = rgb(source), found = findBoxes(img, chartArea(img)), { height } = source;
  return found.length ? found.flatMap((b) => [b.direction === 'BUY' ? 0 : 9, b.entry / height, b.stop / height, b.target / height]) : null;
}
const alike = (a: number[] | null, b: number[] | null) => !!a && !!b && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < 0.006);

interface Line { id: number; text: string; english: string; found: boolean; note: string }

/**
 * Reads what the owner shares from their own screen: a picture of the chart when a trade is drawn on it, and the speech as text.
 * The sound itself never goes to the agent.
 */
export function StreamReader({ channels }: { channels: StreamChannel[] }) {
  const [picked, setPicked] = useState<string | null>(null), channel = channels.find((c) => c.id === picked) ?? channels.find((c) => c.live) ?? channels[0] ?? null, channelId = channel?.id ?? null;
  const [on, setOn] = useState(false), [problem, setProblem] = useState(''), [look, setLook] = useState<Look | null>(null);
  const [language, setLanguage] = useState<Language>('auto'), [speech, setSpeech] = useState(''), [now, setNow] = useState(''), [lines, setLines] = useState<Line[]>([]), [current, setCurrent] = useState<string>('ur-PK');
  const video = useRef<HTMLVideoElement>(null), stopAll = useRef<() => void>(() => {}), chosen = useRef<Language>('auto'), restart = useRef<() => void>(() => {});

  const stop = useCallback(() => { stopAll.current(); stopAll.current = () => {}; restart.current = () => {}; setOn(false); setNow(''); }, []);
  useEffect(() => stop, [stop]);
  // Leaving by mistake would end the reading without a word.
  useEffect(() => { if (!on) return; const ask = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', ask); return () => removeEventListener('beforeunload', ask); }, [on]);

  async function start() {
    setProblem(''); setSpeech(''); setLook(null);
    let media: MediaStream;
    try { media = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: true }); }
    catch (e) { return setProblem((e as Error).name === 'NotAllowedError' ? 'Nothing was shared.' : 'This browser cannot share a tab. Use Google Chrome on a computer.'); }
    let alive = true, sending = false, beat = 0;
    const picture = media.getVideoTracks()[0]!, sound = media.getAudioTracks()[0], el = video.current!;
    el.srcObject = media;
    await el.play().catch(() => {});
    picture.addEventListener('ended', stop);
    setOn(true);

    const canvas = document.createElement('canvas'), c = canvas.getContext('2d', { willReadFrequently: true })!, reader = new ChartReader();
    let before: number[] | null = null, last: { boxes: number[]; at: number; read: boolean } | null = null;
    const known = (boxes: number[]) => alike(boxes, last?.boxes ?? null);
    const see = async () => {
      if (sending || !el.videoWidth) return;
      sending = true;
      const say = (l: Look) => { if (alive) setLook(l); };
      try {
        const small = Math.min(1, 1920 / el.videoWidth);
        canvas.width = Math.round(el.videoWidth * small); canvas.height = Math.round(el.videoHeight * small);
        c.drawImage(el, 0, 0, canvas.width, canvas.height);
        const boxes = boxesIn(canvas), steady = alike(boxes, before);
        before = boxes;
        if (!boxes) say({ state: 'NOTHING', text: '' });
        // A box is often still being drawn. It is read once it stands still.
        else if (!known(boxes) && !steady) say({ state: 'MOVING', text: '' });
        else if (!known(boxes) || (!last!.read && Date.now() - last!.at > AGAIN_MS)) {
          say({ state: 'READING', text: '' });
          const { problem: why, ...chart } = await reader.prices(canvas);
          if (alive && why) say({ state: 'UNREADABLE', text: why });
          else if (alive) say(await api<StreamAnswer>('POST', '/stream/chart', { channelId, ...chart, picture: canvas.toDataURL('image/jpeg', 0.9).split(',')[1] }, 30));
          last = { boxes, at: Date.now(), read: !why };
          if (alive) setProblem('');
        } else if (last!.read && Date.now() - last!.at > TEXT_MS) {
          // "WAIT FOR ACTIVE" may have become "TRADE ACTIVE" on the same box.
          const text = await reader.text(canvas);
          if (alive) say(await api<StreamAnswer>('POST', '/stream/text', { channelId, text }));
          last!.at = Date.now();
        }
      } catch (e) { if (alive) setProblem(errorText(e)); }
      sending = false;
    };
    const ticker = new Worker('/ticker.js');
    ticker.onmessage = () => { if (beat++ % LOOK_SECONDS === 0) void see(); };

    let passage = '', timer: ReturnType<typeof setTimeout> | undefined, count = 0;
    const send = async () => {
      clearTimeout(timer);
      const text = passage.trim();
      passage = '';
      if (!text) return;
      const id = ++count;
      try {
        const answer = await api<StreamAnswer & { english: string }>('POST', '/stream/speech', { channelId, text: text.slice(0, 2000), drawn: !before ? 'NO' : known(before) ? (last!.read ? 'READ' : 'NO') : 'NEW' });
        if (alive) setLines((all) => [{ id, text, english: answer.english, found: answer.state === 'SIGNAL', note: answer.state === 'WAITING' || (answer.state === 'SIGNAL' && answer.text.startsWith('No stop')) ? answer.text : '' }, ...all].slice(0, 30));
      } catch (e) { if (alive) setProblem(errorText(e)); }
    };
    const Recognition = hearing();
    let ear: Recogniser | null = null, spoken = 0, weak = 0, failures = 0, again: ReturnType<typeof setTimeout> | undefined;
    if (!sound) setSpeech('No sound was shared, so only the chart is read. Stop, share the tab again and switch on “Also share tab audio”.');
    else if (!Recognition) setSpeech('Listening needs Google Chrome 135 or later on a computer. The chart is still read.');
    else {
      const listen = () => {
        if (!alive || sound.readyState !== 'live') return;
        const lang = chosen.current === 'auto' ? ORDER[spoken % ORDER.length]! : chosen.current, r = new Recognition();
        ear = r; setCurrent(lang);
        r.lang = lang; r.continuous = true; r.interimResults = true;
        r.onresult = (e) => {
          failures = 0;
          let open = '';
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const { isFinal, 0: best } = e.results[i]!;
            if (!isFinal) { open += best.transcript; continue; }
            passage += ` ${best.transcript}`;
            // Another language fits better when Chrome is often unsure of the words. Zero means it gave no figure.
            weak = best.confidence > 0 && best.confidence < 0.6 ? weak + 1 : 0;
          }
          setNow(open); setSpeech('');
          clearTimeout(timer);
          if (passage.length > LONGEST) void send(); else timer = setTimeout(() => void send(), PAUSE_MS);
          if (chosen.current === 'auto' && weak >= 3) { weak = 0; spoken++; r.abort(); }
        };
        r.onerror = ({ error }) => {
          if (error === 'no-speech' || error === 'aborted') return;
          failures++;
          setSpeech(error === 'not-allowed' || error === 'service-not-allowed' ? 'Chrome did not allow listening. Allow the microphone for this page in its site settings. The microphone itself is not used.' : error === 'language-not-supported' ? `Chrome does not know ${LANGUAGES[lang]} here. Choose another language.` : `Listening was interrupted (${error}). Trying again.`);
          if (error === 'language-not-supported' && chosen.current === 'auto') spoken++;
        };
        // Chrome ends a session every minute or so.
        r.onend = () => { if (ear === r && alive) again = setTimeout(listen, Math.min(15_000, 200 * 2 ** failures)); };
        try { r.start(sound); } catch (e) { failures++; setSpeech(errorText(e)); again = setTimeout(listen, 5000); }
      };
      restart.current = () => ear?.abort();
      listen();
    }
    stopAll.current = () => { alive = false; clearTimeout(timer); clearTimeout(again); ear?.abort(); ticker.terminate(); reader.close(); media.getTracks().forEach((t) => t.stop()); el.srcObject = null; };
  }

  const [text, tone] = look ? LOOK[look.state] : ['Starting', 'dim' as Tone];
  return (
    <section className="panel mt-4 overflow-hidden" aria-label="Read the stream">
      <h2 className="panel-title"><ScreenShare aria-hidden className="size-5 text-sky" />Read the stream {on && <Badge tone="up">On</Badge>}</h2>
      <div className="space-y-4 px-5 py-4">
        {!on && <ol className="list-decimal space-y-1 pl-5">
          <li>On your computer, open the stream in another tab of Google Chrome.</li>
          <li>Press the button, choose that tab and switch on “Also share tab audio”.</li>
          <li>Keep the stream and this page open. Show the video large, so the prices are readable.</li>
        </ol>}
        <div className="flex flex-wrap items-end gap-3">
          {channels.length > 0 && <label>Whose stream<select className="field mt-1" value={channelId ?? ''} disabled={on} onChange={(e) => setPicked(e.target.value)}>{channels.map((x) => <option key={x.id} value={x.id}>{x.title}{x.live ? ' (live)' : ''}</option>)}</select></label>}
          {on ? <button className="btn btn-bad" onClick={stop}><Square aria-hidden className="size-4" />Stop reading</button> : <button className="btn btn-primary" onClick={start}><ScreenShare aria-hidden className="size-4" />Share the stream</button>}
          <label>Language<select className="field mt-1" value={language} onChange={(e) => { const v = e.target.value as Language; setLanguage(v); chosen.current = v; restart.current(); }}>{Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        </div>
        {problem && <p role="alert" className="text-down">{problem}</p>}
        <div className={on ? 'grid gap-4 lg:grid-cols-2' : 'hidden'}>
          <div>
            <p className="mb-2 flex items-center gap-2 font-semibold"><Eye aria-hidden className="size-4 text-sky" />Chart <Badge tone={tone}>{text}</Badge></p>
            <video ref={video} muted playsInline className="aspect-video w-full rounded-xl border border-line bg-black object-contain" aria-label="The shared stream" />
            {look?.text && <p role="status" className="mt-2 text-dim">{look.text}</p>}
          </div>
          <div>
            <p className="mb-2 flex items-center gap-2 font-semibold"><Ear aria-hidden className="size-4 text-sky" />Speech {!speech && on && <Badge tone="up">{LANGUAGES[current as Language]}</Badge>}</p>
            {speech && <p role="status" className="text-warn">{speech}</p>}
            <p className="min-h-6 text-dim" dir="auto">{now}</p>
            <ul className="max-h-72 space-y-2 overflow-y-auto" aria-label="What was said">
              {lines.map((l) => <li key={l.id} className={`rounded-lg border px-3 py-2 ${l.found ? 'border-up/50 bg-up/10' : 'border-line'}`}><span dir="auto" className="block">{l.text}</span>{l.english.toLowerCase() !== l.text.toLowerCase() && l.english && <span className="block text-xs text-dim">Trading words: {l.english}</span>}{l.note && <span className="block text-warn">{l.note}</span>}{l.found && <span className="block text-up">Sent as a signal</span>}</li>)}
            </ul>
          </div>
        </div>
        <p className="text-dim">A box on the chart is never a trade by itself. It starts when the speaker says that they enter, such as “I’m buying now” or “entry le li”, or writes “trade active” on the chart. “Wait for active” means wait. The box then gives the entry, stop and target. {channel?.auto ? 'If the words and the box agree, it starts without asking. Everything else asks you first.' : 'Every trade asks you first.'}</p>
        <p className="text-dim">This browser reads the chart. Your agent keeps a picture only when there is a trade. Chrome sends the sound to Google to turn it into text. Ask the streamer before you copy their trades: YouTube and the streamer may not allow it.</p>
      </div>
    </section>
  );
}
