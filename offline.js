import {
  dataCacheName,
  legacyQuickTranslationAssets,
  modelAssets,
  naturalVoiceAssets,
  offlineAssets,
  runtime,
  translationAssets,
  voiceModels,
} from './assets.js';

let cachedUrls = new Set();

export function hasNaturalVoice(language) {
  const model = voiceModels[language];
  return [model, model + '.json', runtime.espeak, runtime.espeakData].every(url => cachedUrls.has(url));
}

export function hasQuickTranslation(source, target) {
  return translationAssets[source + target].every(url => cachedUrls.has(url));
}

export function hasLegacyQuickTranslation(source, target) {
  return legacyQuickTranslationAssets[source + target].every(url => cachedUrls.has(url));
}

export function hasLegacyTranslation(source, target) {
  return modelAssets['Xenova/opus-mt-' + source + '-' + target].every(url => cachedUrls.has(url));
}

export function setupOffline() {
  const serviceWorker = navigator.serviceWorker;
  const packs = [
    { id: 'offline', assets: offlineAssets, size: 'One-time download · about 200 MB',
      ready: 'Ready to use offline on this device.' },
    { id: 'natural-voice', assets: naturalVoiceAssets, size: 'Optional · about 125–150 MB',
      ready: 'Natural English and Spanish voices are ready.' },
  ].map(pack => ({
    ...pack,
    button: document.querySelector('#' + pack.id + '-download'),
    status: document.querySelector('#' + pack.id + '-status'),
    progress: document.querySelector('#' + pack.id + '-progress'),
  }));
  if (!serviceWorker || !window.caches) {
    packs[0].status.textContent = 'Offline setup is unavailable here. Open the app directly in Safari.';
    return;
  }

  let downloading = false;
  for (const pack of packs) showAvailable(pack);
  const registration = serviceWorker.register('./sw.js', { type: 'module', updateViaCache: 'none' });
  registration.catch(error => {
    console.warn('Offline registration failed', error);
    for (const pack of packs) {
      pack.button.hidden = true;
      pack.status.textContent = '';
    }
    packs[0].status.textContent = 'Offline setup is unavailable. You can still translate online.';
  });

  serviceWorker.addEventListener('controllerchange', refresh);
  window.addEventListener('pageshow', refresh);
  refresh();
  for (const pack of packs) {
    pack.button.addEventListener('click', () => download(pack));
  }

  async function refresh() {
    if (downloading || !serviceWorker.controller) return;
    try {
      await readCache();
      for (const pack of packs) {
        if (pack.assets.every(url => cachedUrls.has(url))) showReady(pack);
        else if (pack.button.hidden) showAvailable(pack);
      }
    } catch (error) {
      console.warn('Offline storage unavailable', error);
    }
  }

  async function download(pack) {
    if (downloading) return;
    downloading = true;
    packs.forEach(item => { item.button.disabled = true; });
    pack.status.textContent = 'Preparing download…';
    try {
      navigator.storage?.persist?.().catch(() => {});
      await registration;
      await waitForController(serviceWorker);
      const cache = await readCache();
      const missing = pack.assets.filter(url => !cachedUrls.has(url));
      pack.progress.max = pack.assets.length;
      pack.progress.value = pack.assets.length - missing.length;
      pack.progress.hidden = false;
      pack.status.textContent = 'Downloading. Keep this page open.';
      for (const url of missing) {
        await cache.add(new Request(url, { mode: 'cors', credentials: 'omit' }));
        cachedUrls.add(url);
        pack.progress.value++;
      }
      showReady(pack);
    } catch (error) {
      console.warn('Offline download failed', error);
      pack.status.textContent = error.name === 'QuotaExceededError'
        ? 'Not enough device storage. Free some space and try again.'
        : 'Download stopped. Connect to Wi-Fi and try again.';
    } finally {
      pack.progress.hidden = true;
      downloading = false;
      packs.forEach(item => { item.button.disabled = false; });
      refresh();
    }
  }
}

function showAvailable(pack) {
  pack.button.hidden = false;
  pack.status.textContent = pack.size;
}

function showReady(pack) {
  pack.button.hidden = true;
  pack.status.textContent = pack.ready;
}

async function readCache() {
  const cache = await caches.open(dataCacheName);
  cachedUrls = new Set((await cache.keys()).map(request => request.url));
  return cache;
}

function waitForController(serviceWorker) {
  if (serviceWorker.controller) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      serviceWorker.removeEventListener('controllerchange', controlled);
      reject(new Error('Offline service did not start'));
    }, 12000);
    function controlled() {
      if (!serviceWorker.controller) return;
      clearTimeout(timeout);
      serviceWorker.removeEventListener('controllerchange', controlled);
      resolve();
    }
    serviceWorker.addEventListener('controllerchange', controlled);
  });
}
