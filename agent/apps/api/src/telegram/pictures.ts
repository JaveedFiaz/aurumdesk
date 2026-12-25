import { MAX_PICTURE_BYTES } from '../chart/read.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import type { FetchPicture, Media } from '../signals/engine.js';
import { TelegramApi } from './api.js';
import { openToken, readConnection } from './store.js';

export const telegramPictures = (db: Db, config: Config, fromAccount?: (channelId: string, media: Media) => Promise<Buffer>): FetchPicture => async (source, media, channelId) => {
  if (source === 'TELEGRAM' && media.messageId && fromAccount) return fromAccount(channelId, media);
  if (source !== 'TELEGRAM' || !media.fileId) throw new Error('The picture is not available.');
  const c = await readConnection(db);
  if (!c.secret) throw new Error('No Telegram bot is connected.');
  return new TelegramApi(openToken(c, config), config.TELEGRAM_API_URL).download(media.fileId, MAX_PICTURE_BYTES);
};
