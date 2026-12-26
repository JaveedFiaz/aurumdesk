export function startFakeMarket(port?: number): Promise<{ url: string; state: { requests: string[]; broken: boolean }; close: () => void }>;
