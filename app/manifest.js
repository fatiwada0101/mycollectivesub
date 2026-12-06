export default function manifest() {
  return {
    name: 'African Network Wi-Fi',
    short_name: 'African Network',
    description: 'Instant Wi-Fi hotspot passes, live session countdown tracker, and wallet manager.',
    start_url: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#F3F6F2',
    theme_color: '#0E533E',
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'maskable any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable any',
      },
    ],
  };
}
