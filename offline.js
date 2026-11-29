import {
  dataCacheName,
  defaultVoiceProfile,
  getVoiceLanguageAssets,
  getVoiceProfileAssets,
  legacyQuickTranslationAssets,
  legacyVoiceModels,
  modelAssets,
  offlineAssets,
  runtime,
  translationAssets,
  voiceProfiles,
} from './assets.js';

const VOICE_STORAGE_KEY = 'easy-translater-voice';
let cachedUrls = new Set();
const listeners = new Set();
let selectedVoiceId = readStoredVoice();
let refreshUiCallback;
let downloadVoicePackCallback;
let backgroundVoiceFetches = new Map();

function readStoredVoice() {
  try {
    const saved = globalThis.localStorage?.getItem(VOICE_STORAGE_KEY);
    if (saved === 'system' || (saved && voiceProfiles[saved])) return saved;
  } catch {}
  return defaultVoiceProfile;
}

function getStateSnapshot() {
  return {
    offlineReady: isOfflineReady(),
    online: navigator.onLine,
    selectedVoice: selectedVoiceId,
    cachedVoices: Object.keys(voiceProfiles).filter(id => hasNaturalVoice('es', id) || isVoiceProfileCached(id)),
  };
}

function notifyListeners() {
  const state = getStateSnapshot();
  for (const fn of listeners) {
    try { fn(state); } catch {}
  }
}

export function getSelectedVoice() {
  return selectedVoiceId;
}

export function setSelectedVoice(voiceId) {
  const valid = (voiceId === 'system' || voiceProfiles[voiceId]) ? voiceId : defaultVoiceProfile;
  selectedVoiceId = valid;
  try {
    globalThis.localStorage?.setItem(VOICE_STORAGE_KEY, valid);
  } catch {}
  refreshUiCallback?.();
  notifyListeners();
}

export function isOfflineReady() {
  return offlineAssets.every(url => cachedUrls.has(url));
}

export function isVoiceProfileCached(profileId = selectedVoiceId) {
  if (!profileId || profileId === 'system' || !voiceProfiles[profileId]) return false;
  return getVoiceProfileAssets(profileId).every(url => cachedUrls.has(url));
}

export function onOfflineStateChange(fn) {
  listeners.add(fn);
  fn(getStateSnapshot());
  return () => listeners.delete(fn);
}

export function hasNaturalVoice(language, voiceId = selectedVoiceId) {
  if (voiceId === 'system') return false;
  if (!cachedUrls.has(runtime.espeak) || !cachedUrls.has(runtime.espeakData)) return false;

  const profile = voiceProfiles[voiceId] ?? voiceProfiles[defaultVoiceProfile];
  const preferredUrl = profile?.[language]?.url;
  if (preferredUrl && cachedUrls.has(preferredUrl) && cachedUrls.has(preferredUrl + '.json')) {
    return true;
  }

  // Fallback to any already-downloaded neural voice when offline so speech stays neural
  if (!navigator.onLine) {
    for (const other of Object.values(voiceProfiles)) {
      const u = other[language]?.url;
      if (u && cachedUrls.has(u) && cachedUrls.has(u + '.json')) return true;
    }
    const legacy = legacyVoiceModels[language];
    if (legacy && cachedUrls.has(legacy) && cachedUrls.has(legacy + '.json')) return true;
  }
  return false;
}

export async function ensureActiveVoiceDownloaded() {
  if (selectedVoiceId === 'system' || isVoiceProfileCached(selectedVoiceId)) return true;
  if (!downloadVoicePackCallback) return false;
  return downloadVoicePackCallback();
}

/**
 * Quietly caches a single language's neural HD voice (e.g. Spanish es_MX-claude-high)
 * in the background when online so natural Spanish works out-of-the-box without manual setup.
 */
export async function ensureVoiceLanguageDownloaded(language = 'es', profileId = selectedVoiceId) {
  if (!profileId || profileId === 'system' || !voiceProfiles[profileId]) return false;
  if (hasNaturalVoice(language, profileId)) return true;
  if (!navigator.onLine || typeof globalThis.caches?.open !== 'function') return false;

  const key = `${profileId}:${language}`;
  if (backgroundVoiceFetches.has(key)) return backgroundVoiceFetches.get(key);

  const job = (async () => {
    try {
      const cache = await readCache();
      const needed = getVoiceLanguageAssets(language, profileId).filter(url => !cachedUrls.has(url));
      let cursor = 0;
      const concurrency = Math.min(2, Math.max(1, needed.length));
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (cursor < needed.length) {
          const url = needed[cursor++];
          await cache.add(new Request(url, { mode: 'cors', credentials: 'omit' }));
          cachedUrls.add(url);
        }
      }));
      refreshUiCallback?.();
      notifyListeners();
      return true;
    } catch (err) {
      console.debug(`Background ${language} HD voice cache skipped`, err);
      return false;
    } finally {
      backgroundVoiceFetches.delete(key);
    }
  })();

  backgroundVoiceFetches.set(key, job);
  return job;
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

export function setupOffline({ canAutoReload = () => false } = {}) {
  const serviceWorker = navigator.serviceWorker;
  const hadInitialController = Boolean(serviceWorker?.controller);
  let reloadScheduled = false;
  const offlinePack = {
    id: 'offline',
    getAssets: () => offlineAssets,
    getButtonLabel: () => 'Download for offline use',
    getSizeLabel: () => 'One-time download · about 200 MB',
    getReadyLabel: () => 'Ready to use offline on this device.',
    button: document.querySelector('#offline-download'),
    status: document.querySelector('#offline-status'),
    progress: document.querySelector('#offline-progress'),
  };

  const voicePack = {
    id: 'natural-voice',
    getAssets: () => selectedVoiceId === 'system' ? [] : getVoiceProfileAssets(selectedVoiceId),
    getButtonLabel: () => {
      const p = voiceProfiles[selectedVoiceId] ?? voiceProfiles[defaultVoiceProfile];
      return `Download ${p.label} HD voice`;
    },
    getSizeLabel: () => {
      const p = voiceProfiles[selectedVoiceId] ?? voiceProfiles[defaultVoiceProfile];
      return p.size;
    },
    getReadyLabel: () => {
      const p = voiceProfiles[selectedVoiceId] ?? voiceProfiles[defaultVoiceProfile];
      return `${p.label} HD natural voices are ready offline.`;
    },
    button: document.querySelector('#natural-voice-download'),
    status: document.querySelector('#natural-voice-status'),
    progress: document.querySelector('#natural-voice-progress'),
  };

  const packs = [offlinePack, voicePack];
  if (!serviceWorker || !window.caches) {
    offlinePack.status.textContent = 'Offline setup is unavailable here. Open the app directly in Safari.';
    return;
  }

  let downloading = false;
  syncPackUi();

  const registration = serviceWorker.register('./sw.js', { type: 'module', updateViaCache: 'none' });
  registration.catch(error => {
    console.warn('Offline registration failed', error);
    for (const pack of packs) {
      pack.button.hidden = true;
      pack.status.textContent = '';
    }
    offlinePack.status.textContent = 'Offline setup is unavailable. You can still translate online.';
  });

  function syncPackUi() {
    if (downloading) return;
    // Offline core pack
    if (offlinePack.getAssets().every(url => cachedUrls.has(url))) {
      showReady(offlinePack);
    } else {
      showAvailable(offlinePack);
    }

    // Voice persona pack
    if (selectedVoiceId === 'system') {
      voicePack.button.hidden = true;
      voicePack.status.textContent = 'Using device Siri / system voice (0 MB download).';
    } else if (isVoiceProfileCached(selectedVoiceId)) {
      showReady(voicePack);
    } else {
      showAvailable(voicePack);
    }
  }

  refreshUiCallback = syncPackUi;
  downloadVoicePackCallback = () => download(voicePack);

  serviceWorker.addEventListener('controllerchange', () => {
    refresh();
    if (hadInitialController && !downloading && !reloadScheduled && canAutoReload()) {
      reloadScheduled = true;
      window.location.reload();
    }
  });
  const checkSwUpdate = () => {
    if (navigator.onLine) {
      registration.then(reg => reg?.update().catch(() => {})).catch(() => {});
    }
  };
  window.addEventListener('pageshow', () => { refresh(); checkSwUpdate(); });
  window.addEventListener('online', () => { notifyListeners(); checkSwUpdate(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkSwUpdate();
  });
  window.addEventListener('offline', notifyListeners);
  refresh();

  offlinePack.button.addEventListener('click', () => download(offlinePack));
  voicePack.button.addEventListener('click', () => download(voicePack));

  async function refresh() {
    if (downloading) return;
    try {
      await readCache();
      if (serviceWorker.controller) {
        syncPackUi();
      }
      notifyListeners();
    } catch (error) {
      console.warn('Offline storage unavailable', error);
    }
  }

  async function download(pack) {
    if (downloading) return false;
    const assets = pack.getAssets();
    if (!assets.length) return true;
    downloading = true;
    packs.forEach(item => { item.button.disabled = true; });
    pack.status.textContent = 'Preparing download…';
    let succeeded = false;
    try {
      navigator.storage?.persist?.().catch(() => {});
      await registration;
      await waitForController(serviceWorker);
      const cache = await readCache();
      const missing = assets.filter(url => !cachedUrls.has(url));
      const total = assets.length;
      let completed = total - missing.length;
      pack.progress.max = total;
      pack.progress.value = completed;
      pack.progress.hidden = false;
      pack.status.textContent = `Downloading (${completed} / ${total})… Keep this page open.`;

      let cursor = 0;
      const concurrency = Math.min(3, Math.max(1, missing.length));
      const workers = Array.from({ length: concurrency }, async () => {
        while (cursor < missing.length) {
          const url = missing[cursor++];
          await cache.add(new Request(url, { mode: 'cors', credentials: 'omit' }));
          cachedUrls.add(url);
          completed++;
          pack.progress.value = completed;
          pack.status.textContent = `Downloading (${completed} / ${total})… Keep this page open.`;
        }
      });
      await Promise.all(workers);
      succeeded = true;
      showReady(pack);
      notifyListeners();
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
    return succeeded;
  }
}

function showAvailable(pack) {
  pack.button.textContent = pack.getButtonLabel();
  pack.button.hidden = false;
  pack.status.textContent = pack.getSizeLabel();
}

function showReady(pack) {
  pack.button.hidden = true;
  pack.status.textContent = pack.getReadyLabel();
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
