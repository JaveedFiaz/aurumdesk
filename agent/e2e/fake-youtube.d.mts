export const KEY: string;
export const PAT: string;
export const MASTER: string;
export function startFakeYouTube(port?: number): Promise<{ state: { live: { id: string; title: string } | null; master: { id: string; title: string } | null; listed: boolean; fail: string | null; calls: string[] }; url: string; close(): void }>;
