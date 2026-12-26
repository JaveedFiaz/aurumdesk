import { z } from 'zod';
import type { Media } from '../signals/engine.js';

const chat = z.looseObject({ id: z.number(), type: z.string(), title: z.string().optional(), username: z.string().optional(), first_name: z.string().optional(), last_name: z.string().optional() });
export type Chat = z.infer<typeof chat>;
const file = z.looseObject({ file_id: z.string(), file_unique_id: z.string(), mime_type: z.string().optional() });
const entities = z.array(z.looseObject({ type: z.string() })).optional();

const message = z.looseObject({
  message_id: z.number(), date: z.number(), chat,
  text: z.string().optional(), caption: z.string().optional(), entities, caption_entities: entities,
  rich_message: z.looseObject({ blocks: z.array(z.unknown()) }).optional(),
  checklist: z.looseObject({ title: z.string(), tasks: z.array(z.looseObject({ text: z.string() })) }).optional(),
  photo: z.array(file).optional(), document: file.optional(), voice: file.optional(), audio: file.optional(), video: file.optional(), video_note: file.optional(),
  poll: z.unknown().optional(), story: z.unknown().optional(), paid_media: z.unknown().optional(),
  media_group_id: z.string().optional(),
  reply_to_message: z.looseObject({ message_id: z.number() }).optional(),
  forward_origin: z.looseObject({ type: z.string(), date: z.number(), chat: chat.optional(), message_id: z.number().optional() }).optional(),
});
export type TelegramMessage = z.infer<typeof message>;

export const updateSchema = z.looseObject({
  update_id: z.number(),
  message: message.optional(), edited_message: message.optional(), channel_post: message.optional(), edited_channel_post: message.optional(),
  my_chat_member: z.looseObject({ chat, new_chat_member: z.looseObject({ status: z.string() }) }).optional(),
});

export interface Content { text: string; doubts: string[]; media?: Media }

/** The readable part of a message, or null when there is nothing a signal could be in, such as a sticker. */
export function contentOf(m: TelegramMessage): Content | null {
  const rich = m.rich_message ? richText(m.rich_message.blocks) : null;
  const text = m.text ?? m.caption ?? rich?.text ?? (m.checklist ? [m.checklist.title, ...m.checklist.tasks.map((t) => t.text)].join('\n') : '');
  const struck = rich?.struck || [...(m.entities ?? []), ...(m.caption_entities ?? [])].some((e) => e.type === 'strikethrough');
  const media = mediaOf(m);
  if (!text.trim() && !media) return null;
  return { text, doubts: struck ? ['Part of the message is crossed out.'] : [], ...(media && { media }) };
}

function mediaOf(m: TelegramMessage): Media | undefined {
  const of = (type: Media['type'], f?: z.infer<typeof file>): Media | undefined =>
    f && { type, fileId: f.file_id, fileKey: f.file_unique_id, ...(f.mime_type && { mimeType: f.mime_type }), ...(m.media_group_id && { group: m.media_group_id }) };
  return of('photo', m.photo?.at(-1)) ?? of('voice message', m.voice ?? m.audio) ?? of('video', m.video ?? m.video_note)
    ?? of(m.document?.mime_type?.startsWith('image/') ? 'photo' : 'file', m.document)
    ?? (m.poll ? { type: 'poll' } : m.story ? { type: 'story' } : m.paid_media ? { type: 'paid media' } : undefined);
}

/** Reads both shapes: the one bots get, and the one an account gets. Plain text of Telegram's "rich messages", whose text is spread over nested blocks. */
export function richText(blocks: unknown[]): { text: string; struck: boolean } {
  let struck = false;
  type Node = Record<string, unknown>;
  const inline = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map(inline).join('');
    if (!v || typeof v !== 'object') return '';
    const n = v as Node;
    if (n.type === 'strikethrough' || n._ === 'textStrike') struck = true;
    return inline(n.text ?? n.texts ?? n.expression ?? n.alternative_text ?? n.button);
  };
  const block = (v: unknown): string[] => {
    if (!v || typeof v !== 'object') return [];
    const n = v as Node;
    const list = (x: unknown) => (Array.isArray(x) ? x.flatMap(block) : []);
    const rows = Array.isArray(n.rows) ? n.rows.map((r) => inline(((r as Node).cells as Node[] | undefined)?.flatMap((c) => [c, ' ']))) : Array.isArray(n.cells) ? n.cells.map((row) => (Array.isArray(row) ? row.map(inline).join(' ') : '')) : [];
    return [inline(n.summary), inline(n.text ?? n.expression), ...list(n.items), ...list(n.blocks), ...rows, inline(n.caption), inline(n.credit)].filter((s) => s.trim());
  };
  return { text: blocks.flatMap(block).join('\n'), struck };
}

export const titleOf = (c: Chat): string => (c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || (c.username ? `@${c.username}` : '') || String(c.id));
