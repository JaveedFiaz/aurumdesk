import type { MetadataRoute } from 'next';

export const dynamic = 'force-static';

/** Lets a phone add the dashboard to its home screen and open it like an app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'AurumDesk Agent', short_name: 'AurumDesk', start_url: '/', display: 'standalone',
    background_color: '#04080b', theme_color: '#04080b',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
