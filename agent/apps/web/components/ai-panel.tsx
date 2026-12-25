'use client';
import { AI_MODELS, type AiModel, type AiSettings } from '@agent/shared';
import { useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { useAgent } from './session';

export function AiPanel() {
  const { user } = useAgent();
  const [saved, setSaved] = useState<AiSettings | null>(null);
  const [model, setModel] = useState<AiModel>(AI_MODELS[0].id);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const apply = (s: AiSettings) => { setSaved(s); setModel(s.model); };
  useEffect(() => { api<AiSettings>('GET', '/settings/ai').then(apply, (e) => setMessage({ bad: true, text: errorText(e) })); }, []);

  async function save(enabled: boolean, apiKey: string | null | undefined, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      apply(await api<AiSettings>('PUT', '/settings/ai', { enabled, model, ...(apiKey === undefined ? {} : { apiKey }) }));
      setKey('');
      setMessage({ bad: false, text: done });
    } catch (e) { setMessage({ bad: true, text: errorText(e) }); }
    setBusy(false);
  }

  return (
    <section className="panel mt-4 max-w-3xl">
      <h2 className="panel-title">AI reader <span className="font-normal text-dim">{saved ? (saved.enabled ? 'On' : 'Off') : ''}</span></h2>
      <form className="space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void save(true, key || undefined, 'The key works. The AI reader is on.'); }}>
        <p className="max-w-prose text-dim">Built-in rules read ordinary signals. The AI reads only what the rules cannot, such as other languages or a chart whose prices were not all found. Those messages and pictures are then sent to Anthropic, which charges your API account for each one. The AI never places orders.</p>
        <fieldset disabled={user.role !== 'OWNER' || busy || !saved} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label>API key
              <input className="field mt-1" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved?.hasKey ? 'Saved. Enter a new key to replace it' : 'From platform.claude.com'} />
            </label>
            <label>Model
              <select className="field mt-1" value={model} onChange={(e) => setModel(e.target.value as AiModel)}>
                {AI_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn" disabled={!key && !saved?.hasKey}>{busy ? 'Checking…' : saved?.enabled ? 'Check and save' : 'Check and turn on'}</button>
            {saved?.enabled && <button type="button" className="btn" onClick={() => save(false, undefined, 'The AI reader is off.')}>Turn off</button>}
            {saved?.hasKey && <button type="button" className="btn" onClick={() => save(false, null, 'The key was deleted and the AI reader is off.')}>Delete key</button>}
          </div>
        </fieldset>
        {message && <p role={message.bad ? 'alert' : 'status'} className={message.bad ? 'text-down' : 'text-up'}>{message.text}</p>}
      </form>
    </section>
  );
}
