import path from 'node:path';
import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV === 'development';

const config: NextConfig = {
  // Production is a static export served by the API, so there is one address and no cross-origin traffic.
  ...(dev
    ? { rewrites: async () => [{ source: '/api/:path*', destination: 'http://localhost:4000/api/:path*' }], skipTrailingSlashRedirect: true }
    : { output: 'export' as const }),
  trailingSlash: true,
  turbopack: { root: path.resolve(import.meta.dirname, '../..') },
};
export default config;
