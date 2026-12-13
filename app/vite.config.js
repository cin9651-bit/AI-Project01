import { defineConfig } from 'vite'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    basicSsl(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/icon-192.png', 'icons/icon-512.png'],
      manifest: {
        name: '歌神爭霸賽',
        short_name: '歌神爭霸賽',
        description: '自訂歌單派對猜歌遊戲',
        theme_color: '#1e1b4b',
        background_color: '#1e1b4b',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        ],
      },
      workbox: {
        // songs/** is intentionally excluded from the build-time precache manifest:
        // mp3s are unknown at build time and would blow past Workbox's default
        // 2MB per-file precache limit. They're cached at runtime instead (below).
        globPatterns: ['**/*.{js,css,html,svg,png,json}'],
        globIgnores: ['songs/**'],
        runtimeCaching: [
          {
            urlPattern: /\/songs\/.*\.mp3$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'song-audio',
              matchOptions: { ignoreVary: true },
              cacheableResponse: { statuses: [0, 200] },
              expiration: { maxEntries: 200 },
              // Cache Storage doesn't natively serve partial-content responses,
              // and <audio> issues Range requests when seeking — without this,
              // offline seeking within an already-cached clip silently breaks.
              rangeRequests: true,
            },
          },
        ],
      },
    }),
  ],
  server: {
    host: true,
  },
})
