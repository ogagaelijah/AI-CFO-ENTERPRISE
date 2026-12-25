// frontend/vite.config.js
// v1.6.0 — Adds navigateFallback so offline refresh/navigation to /sales, /inventory etc.
//          serves cached index.html instead of hitting the network.
//          Raises maximumFileSizeToCacheInBytes to 5 MiB: default 2 MiB silently
//          excluded large route/vendor chunks from precache, breaking offline lazy loads.
//          Adds explicit injectRegister: 'auto'.
// v1.5.1 — Adds clientsClaim, skipWaiting, cleanupOutdatedCaches so autoUpdate SW takes over immediately.
// v1.5.0 — Adds VitePWA plugin, autoUpdate service worker, and runtime caching for fonts/images.
// v1.4.0 — Removes catch-all vendor rule to allow Vite to naturally split chunks by route.
// v1.3.0 — Removes manual vendor-pdf chunk to allow proper lazy-loading.
// v1.2.0 — Adds explicit chunks for @sentry, @supabase, date-fns.
// v1.1.0 — Adds manual chunk configuration for route-level code splitting.
// v1.0.0 — Initial.

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['favicon.ico', 'apple-touch-icon-180x180.png', 'favicon.svg'],
      manifest: false, // We already created our own manifest.json in the public folder
      workbox: {
        clientsClaim: true,
        skipWaiting: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],

        // ★ FIXED v1.6.0: SPA offline navigation/refresh — serve cached
        // index.html for all navigations, except API calls.
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],

        // ★ FIXED v1.6.0: Default limit is 2 MiB. Chunks larger than that
        // were silently excluded from precache, so their lazy route
        // import failed offline.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,

        runtimeCaching: [
          {
            // Cache Google Fonts CSS
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365 // <== 365 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            // Cache Google Fonts Files (.woff2)
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gstatic-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365 // <== 365 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            // Cache images
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'images-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 30 // <== 30 days
              }
            }
          }
        ]
      }
    })
  ],
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep the generated preload helper out of application vendor chunks.
          if (id.includes('vite/preload-helper')) {
            return 'vendor-runtime';
          }

          // React runtime + router
          if (id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/') ||
              id.includes('node_modules/react-router')) {
            return 'vendor-react';
          }

          // Charts
          if (id.includes('node_modules/recharts') ||
              id.includes('node_modules/d3-')) {
            return 'vendor-charts';
          }

          // Sentry
          if (id.includes('node_modules/@sentry')) {
            return 'vendor-sentry';
          }

          // Supabase
          if (id.includes('node_modules/@supabase')) {
            return 'vendor-supabase';
          }

          // Date utilities
          if (id.includes('node_modules/date-fns')) {
            return 'vendor-dates';
          }

          // Icons
          if (id.includes('node_modules/lucide-react')) {
            return 'vendor-ui';
          }
        },
      },
    },
  },
});