/** `kind` decides what happens next: AUTH and CONFLICT need the owner, the others are retried. */
export class TelegramError extends Error {
  constructor(readonly kind: 'AUTH' | 'CONFLICT' | 'LIMIT' | 'NETWORK' | 'OTHER', message: string, readonly retryAfterMs?: number) { super(message); }
}

export interface Bot { id: number; username: string }

/** Minimal client for the official Bot API. The token is part of the address, so no address or raw error ever leaves this file. */
export class TelegramApi {
  constructor(private readonly token: string, private readonly baseUrl: string) {}

  getMe(): Promise<Bot> { return this.call('getMe'); }
  getWebhookInfo(): Promise<{ url: string }> { return this.call('getWebhookInfo'); }
  getChatMember(chatId: string, userId: number): Promise<{ status: string }> { return this.call('getChatMember', { chat_id: chatId, user_id: userId }); }

  /** Waits up to `seconds` for something new. Sending `offset` tells Telegram that everything before it was stored. */
  getUpdates(offset: number | null, seconds: number, signal: AbortSignal): Promise<unknown[]> {
    return this.call('getUpdates', {
      timeout: seconds, ...(offset !== null && { offset }),
      allowed_updates: ['message', 'edited_message', 'channel_post', 'edited_channel_post', 'my_chat_member'],
    }, seconds * 1000 + 15_000, signal);
  }

  private async call<T>(method: string, body: object = {}, timeoutMs = 15_000, signal?: AbortSignal): Promise<T> {
    const limit = AbortSignal.timeout(timeoutMs);
    let status: number;
    let data: { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } };
    try {
      const res = await fetch(`${this.baseUrl}/bot${this.token}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error',
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      status = res.status;
      data = await res.json() as typeof data;
    } catch {
      throw new TelegramError('NETWORK', 'Telegram could not be reached.');
    }
    if (data.ok && data.result !== undefined) return data.result;
    if (status === 401 || status === 404) throw new TelegramError('AUTH', 'Telegram did not accept the bot token.');
    if (status === 409) throw new TelegramError('CONFLICT', 'Another program is already reading this bot.');
    if (status === 429) throw new TelegramError('LIMIT', 'Telegram asked the agent to slow down.', (data.parameters?.retry_after ?? 30) * 1000);
    if (status >= 500) throw new TelegramError('NETWORK', 'Telegram has a temporary problem.');
    throw new TelegramError('OTHER', `Telegram refused the request (${String(data.description ?? status).replaceAll(this.token, '[token]')}).`);
  }
}
