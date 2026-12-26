// The whole agent in one process, for a hosting service that runs a single container.
process.env.HOST ??= '0.0.0.0';
process.env.ALLOW_NON_LOOPBACK ??= '1';
// Set by Render. Without an https address the agent refuses to be reachable from outside.
process.env.PUBLIC_URL ??= process.env.RENDER_EXTERNAL_URL ?? '';
if (!process.env.PUBLIC_URL) throw new Error('PUBLIC_URL is missing.');
await import('./server.js');
await import('./worker.js');
export {};
