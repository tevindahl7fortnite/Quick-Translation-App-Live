import { dataCacheName, legacyQuickTranslationAssets, naturalVoiceAssets, offlineAssets } from './assets.js';

const shellCache = 'easy-translater-shell-v20';
const shellFiles = [
  './', './index.html', './style.css', './app.js', './echo-guard.js', './pragmatics.js', './capture.js', './engine-worker.js',
  './engine.js', './models.js', './mel-extractor.js', './assets.js', './offline.js', './manifest.webmanifest',
  './icon-180.png', './icon-192.png', './icon-512.png',
  './translate-turn.js', './self-repair.js', './vendor/bergamot/translator.js', './vendor/bergamot/models.json',
  './vendor/bergamot/models-legacy.json',
  './vendor/bergamot/worker/translator-worker.js', './vendor/bergamot/worker/bergamot-translator-worker.js',
  './vendor/bergamot/worker/bergamot-translator-worker.wasm',
  './whisper-encoder.js', './natural-voice.js', './speech-detector.js', './vendor/fvad/fvad.js', './vendor/fvad/fvad.wasm',
].map(path => new URL(path, self.registration.scope).href);
const shell = new Set(shellFiles);
const data = new Set([
  ...offlineAssets,
  ...Object.values(legacyQuickTranslationAssets).flat(),
  ...naturalVoiceAssets,
]);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shellCache);
    await cache.addAll(shellFiles.map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('easy-translater-shell-') && name !== shellCache)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  if (data.has(request.url)) {
    event.respondWith((async () => {
      const cache = await caches.open(dataCacheName);
      return await cache.match(request.url, { ignoreVary: true }) ?? fetch(request);
    })());
    return;
  }

  const url = new URL(request.url);
  const isHome = request.mode === 'navigate'
    && (url.origin + url.pathname === shellFiles[0] || url.origin + url.pathname === shellFiles[1]);
  if (isHome || shell.has(request.url)) {
    event.respondWith((async () => {
      const cache = await caches.open(shellCache);
      return await cache.match(isHome ? shellFiles[0] : request) ?? fetch(request);
    })());
  }
});
