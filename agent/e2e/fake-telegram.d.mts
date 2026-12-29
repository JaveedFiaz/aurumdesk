export const TOKEN: string;
export function startFakeTelegram(port?: number): Promise<{
  state: { updates: object[]; nextId: number; webhook: string; members: Record<string, string>; fail: number; files: Record<string, Buffer>; calls: { method: string; body: Record<string, unknown> }[]; push(update: object): { update_id: number } };
  url: string;
  close(): void;
}>;
