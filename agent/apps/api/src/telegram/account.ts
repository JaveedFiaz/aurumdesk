import { readFile } from 'node:fs/promises';
import type { AccountChat } from '@agent/shared';
import { Long, MemoryStorage, MtArgumentError, tl, type Message } from '@mtcute/core';
import { TelegramClient } from '@mtcute/core/client.js';
import { BaseTelegramClient, WebCryptoProvider, WebSocketTransport } from '@mtcute/web';
import type { Media } from '../signals/engine.js';
import { TelegramError } from './api.js';
import { richText, type Content } from './message.js';

const TIMEOUT_MS = 25_000;
const MAX_CHATS = 300;

export interface ApiKeys { apiId: number; apiHash: string }
/** How Telegram addresses the chosen chat. */
export interface Peer { kind: 'channel' | 'user' | 'chat' | 'self'; id: number; accessHash: string }
export interface FoundChat extends AccountChat { peer: Peer; lastId: number }
export interface Post { id: number; at: Date; edited: number; content: Content | null; replyTo?: number; senderId: number }

/**
 * Everything the agent can do with the owner's Telegram account: sign in, list chats, and read one chat.
 * There is deliberately no way to send, change, delete or join anything.
 */
export interface Account {
  sendCode(phone: string): Promise<{ hash: string; sentTo: string }>;
  signIn(phone: string, hash: string, code: string): Promise<'DONE' | 'PASSWORD'>;
  checkPassword(password: string): Promise<void>;
  name(): Promise<string>;
  /** The sign-in itself. Whoever has it can use the account, so it is only ever stored encrypted. */
  session(): Promise<string>;
  chats(): Promise<FoundChat[]>;
  /** Newest first. `before` continues an earlier answer. */
  posts(peer: Peer, before?: { id: number; date: number }): Promise<Post[]>;
  admins(peer: Peer): Promise<number[]>;
  picture(peer: Peer, messageId: number, maxBytes: number): Promise<Buffer>;
  signOut(): Promise<void>;
  close(): Promise<void>;
}
export type OpenAccount = (keys: ApiKeys, session?: string) => Promise<Account>;

let wasm: Promise<Uint8Array<ArrayBuffer>> | undefined;
/** The library would fetch this file by address, which Node cannot do for a local one. */
const loadWasm = async () => new Response(await (wasm ??= readFile(new URL(import.meta.resolve('@mtcute/wasm/mtcute.wasm'))).then((b) => new Uint8Array(b))), { headers: { 'content-type': 'application/wasm' } });

const PROBLEMS: Record<string, string> = {
  API_ID_INVALID: 'Telegram did not accept the API ID and hash. Copy both again from my.telegram.org.',
  API_ID_PUBLISHED_FLOOD: 'Telegram has blocked this API ID. Create your own at my.telegram.org.',
  PHONE_NUMBER_INVALID: 'Telegram does not know this phone number. Include the country code, for example +44.',
  PHONE_NUMBER_UNOCCUPIED: 'There is no Telegram account with this phone number.',
  PHONE_NUMBER_BANNED: 'Telegram has blocked this phone number.',
  PHONE_NUMBER_FLOOD: 'Too many codes were requested for this number. Try again tomorrow.',
  PHONE_CODE_INVALID: 'The code is not correct.',
  PHONE_CODE_EMPTY: 'The code is not correct.',
  PHONE_CODE_EXPIRED: 'The code has expired. Start again.',
  PASSWORD_HASH_INVALID: 'The password is not correct.',
  CHANNEL_PRIVATE: 'Your account can no longer read this chat.',
  CHANNEL_INVALID: 'Your account can no longer read this chat.',
  CHAT_FORBIDDEN: 'Your account can no longer read this chat.',
  PEER_ID_INVALID: 'Your account can no longer read this chat.',
};
const SIGNED_OUT = 'Telegram has signed the agent out. Sign in again.';

/** Raw errors never leave this file: only known texts do. */
export function readable(e: unknown): TelegramError {
  if (e instanceof TelegramError) return e;
  if (e instanceof TypeError || e instanceof RangeError || e instanceof MtArgumentError) {
    console.error('[telegram account]', e);
    return new TelegramError('OTHER', 'The Telegram reader has a fault. See the log of the background worker.');
  }
  if (!tl.RpcError.is(e)) return new TelegramError('NETWORK', 'Telegram could not be reached.');
  if (e.code === 420 || e.text.startsWith('FLOOD')) {
    const seconds = Number((e as { seconds?: unknown }).seconds) || 60;
    return new TelegramError('LIMIT', `Telegram asked the agent to wait ${seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`}.`, seconds * 1000);
  }
  if (PROBLEMS[e.text]) return new TelegramError('OTHER', PROBLEMS[e.text]!);
  if (e.code === 401 || e.text === 'AUTH_KEY_DUPLICATED') return new TelegramError('AUTH', SIGNED_OUT);
  if (e.code >= 500 || e.code < 0) return new TelegramError('NETWORK', 'Telegram has a temporary problem.');
  return new TelegramError('OTHER', `Telegram refused the request (${e.text}).`);
}

/** The library waits for a connection as long as it takes. The agent wants to know when it is missing. */
async function within<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TelegramError('NETWORK', 'Telegram could not be reached.')), TIMEOUT_MS); });
  try { return await Promise.race([work, limit]); } catch (e) { throw readable(e); } finally { clearTimeout(timer); }
}

const SENT_TO: Partial<Record<string, string>> = { app: 'to your Telegram app', sms: 'by SMS', sms_word: 'by SMS', sms_phrase: 'by SMS', email: 'to your email', call: 'by a phone call', fragment: 'to your Fragment account' };

export const openAccount: OpenAccount = async (keys, session) => {
  const client = new TelegramClient({
    client: new BaseTelegramClient({
      ...keys,
      storage: new MemoryStorage(),
      crypto: new WebCryptoProvider({ wasmInput: await loadWasm() }),
      transport: new WebSocketTransport(),
      // The library's own log could show message contents.
      platform: { beforeExit: () => () => {}, log: () => {}, getDefaultLogLevel: () => 0, getDeviceModel: () => 'AurumDesk Agent' },
      logLevel: 0,
      // Telegram then sends nothing by itself, so messages from other chats never arrive here.
      disableUpdates: true,
      initConnectionOptions: { deviceModel: 'AurumDesk Agent', systemVersion: 'Local PC', appVersion: '1.0' },
    }),
    disableUpdates: true,
  });
  // Repeats every few seconds while Telegram is away. Each request reports the problem itself.
  client.onError.add(() => {});
  if (session) await client.importSession(session).catch(() => { throw new TelegramError('AUTH', SIGNED_OUT); });

  return {
    sendCode: (phone) => within((async () => {
      const sent = await client.sendCode({ phone });
      const sentTo = 'phoneCodeHash' in sent ? SENT_TO[sent.type] : undefined;
      if (!('phoneCodeHash' in sent) || !sentTo) throw new TelegramError('OTHER', 'Telegram wants to confirm this number in a way the agent does not support. Sign in to the Telegram app first, then try again.');
      return { hash: sent.phoneCodeHash, sentTo };
    })()),
    signIn: (phone, phoneCodeHash, phoneCode) => within((async () => {
      try {
        await client.signIn({ phone, phoneCodeHash, phoneCode });
        return 'DONE' as const;
      } catch (e) {
        if (tl.RpcError.is(e, 'SESSION_PASSWORD_NEEDED')) return 'PASSWORD' as const;
        throw e;
      }
    })()),
    checkPassword: (password) => within(client.checkPassword(password).then(() => {})),
    name: () => within(client.getMe().then((u) => u.displayName)),
    session: () => within(client.exportSession()),
    chats: () => within((async () => {
      const found: FoundChat[] = [];
      for await (const d of client.iterDialogs({ limit: MAX_CHATS, archived: 'keep' })) {
        const p = d.peer;
        const lastId = d.lastMessage?.id ?? 0;
        if (p.type === 'user') {
          found.push({ id: String(p.id), type: 'PRIVATE', title: p.isSelf ? 'Saved Messages' : p.displayName, lastId, peer: p.isSelf ? { kind: 'self', id: p.id, accessHash: '0' } : { kind: 'user', id: p.id, accessHash: String(p.raw.accessHash ?? 0) } });
        } else if (['channel', 'group', 'supergroup', 'gigagroup'].includes(p.chatType) && p.isMember && !p.isBanned) {
          const raw = p.raw as tl.RawChannel | tl.RawChat;
          found.push({ id: String(p.id), type: p.chatType === 'channel' ? 'CHANNEL' : 'GROUP', title: p.title, lastId, peer: { kind: raw._ === 'channel' ? 'channel' : 'chat', id: raw.id, accessHash: raw._ === 'channel' ? String(raw.accessHash ?? 0) : '0' } });
        }
      }
      return found;
    })()),
    posts: (peer, before) => within(client.getHistory(address(peer), { limit: 50, ...(before && { offset: before }) }).then((page) => page.map(postOf))),
    admins: (peer) => within(client.getChatMembers(address(peer), { type: 'admins' }).then((all) => all.filter((m) => m.status === 'admin' || m.status === 'creator').map((m) => m.user.id))),
    async picture(peer, messageId, maxBytes) {
      // Addresses of files expire, so the message is asked for again.
      const [message] = await within(client.getMessages(address(peer), messageId));
      const media = message?.media;
      if (media?.type !== 'photo' && media?.type !== 'document') throw new TelegramError('OTHER', 'The picture is no longer in the message.');
      if ((media.fileSize ?? 0) > maxBytes) throw new TelegramError('OTHER', 'The file is too large.');
      const bytes = await within(client.downloadAsBuffer(media));
      if (bytes.length > maxBytes) throw new TelegramError('OTHER', 'The file is too large.');
      return Buffer.from(bytes);
    },
    signOut: () => within(client.logOut().then(() => {})),
    close: () => client.destroy().catch(() => {}),
  };
};

function address(p: Peer): tl.TypeInputPeer {
  const accessHash = Long.fromString(p.accessHash);
  if (p.kind === 'channel') return { _: 'inputPeerChannel', channelId: p.id, accessHash };
  if (p.kind === 'user') return { _: 'inputPeerUser', userId: p.id, accessHash };
  return p.kind === 'self' ? { _: 'inputPeerSelf' } : { _: 'inputPeerChat', chatId: p.id };
}

export function postOf(m: Message): Post {
  const reply = m.replyToMessage;
  return {
    id: m.id, edited: m.editDate?.getTime() ?? 0, senderId: m.sender.id,
    // In a private chat, a forwarded signal is as old as its original.
    at: m.chat.type === 'user' && m.forward ? m.forward.date : m.date,
    content: m.isService ? null : contentOfPost(m),
    ...(reply?.id && reply.origin === 'same_chat' && { replyTo: reply.id }),
  };
}

/** The same rules as for a bot's messages, in the shape the account sees them. */
function contentOfPost(m: Message): Content | null {
  const rich = m.richMessage ? richText(m.richMessage.blocks) : null;
  const media = mediaOf(m);
  const text = m.text || rich?.text || (m.media?.type === 'todo' ? [m.media.title.text, ...m.media.items.map((i) => i.text.text)].join('\n') : '');
  if (!text.trim() && !media) return null;
  const struck = rich?.struck || m.entities.some((e) => e.kind === 'strikethrough');
  return { text, doubts: struck ? ['Part of the message is crossed out.'] : [], ...(media && { media }) };
}

function mediaOf(m: Message): Media | undefined {
  const x = m.media;
  const group = m.groupedId ? { group: String(m.groupedId) } : {};
  switch (x?.type) {
    case 'photo': return { type: 'photo', messageId: m.id, fileKey: x.uniqueFileId, ...group };
    case 'document': return { type: x.mimeType.startsWith('image/') ? 'photo' : 'file', messageId: m.id, fileKey: x.uniqueFileId, mimeType: x.mimeType, ...group };
    case 'voice': case 'audio': return { type: 'voice message', messageId: m.id, fileKey: x.uniqueFileId, mimeType: x.mimeType, ...group };
    case 'video': return { type: 'video', messageId: m.id, fileKey: x.uniqueFileId, mimeType: x.mimeType, ...group };
    case 'poll': case 'story': return { type: x.type };
    case 'paid': return { type: 'paid media' };
    default: return undefined;
  }
}
