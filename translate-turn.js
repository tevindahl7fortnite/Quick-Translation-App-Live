import { runEngine } from './engine.js';
import { hasLegacyQuickTranslation, hasLegacyTranslation, hasQuickTranslation } from './offline.js';

const MAX_CACHE = 256;
const translationCache = new Map();
let translator;
let legacyTranslator;

function createTranslator(registryPath) {
  return import('./vendor/bergamot/translator.js').then(({ LatencyOptimisedTranslator }) =>
    new LatencyOptimisedTranslator({
      registryUrl: new URL(registryPath, import.meta.url).href,
      downloadTimeout: 25000,
      cacheSize: 4096,
    }),
  );
}

async function getTranslator() {
  if (!translator) {
    translator = createTranslator('./vendor/bergamot/models.json').catch(error => {
      translator = undefined;
      throw error;
    });
  }
  return translator;
}

async function getLegacyTranslator() {
  if (!legacyTranslator) {
    legacyTranslator = createTranslator('./vendor/bergamot/models-legacy.json').catch(error => {
      legacyTranslator = undefined;
      throw error;
    });
  }
  return legacyTranslator;
}

export async function prepareTranslator() {
  const engine = await getTranslator();
  try {
    await engine.worker;
  } catch (error) {
    if (engine === await translator) translator = undefined;
    throw error;
  }
}

export async function preloadTranslator(signal) {
  const pairs = [['es', 'en'], ['en', 'es']];
  for (const [from, to] of pairs) {
    if (signal?.aborted) return;
    if (!navigator.onLine && !hasQuickTranslation(from, to)) continue;
    try {
      const engine = await getTranslator();
      await engine.preload(from, to, { signal });
    } catch (error) {
      if (signal?.aborted) return;
      console.debug(`Preload ${from}->${to} skipped`, error);
    }
  }
}

function normalizePhrase(text) {
  return text.toLowerCase().normalize('NFD').replace(/[¿?!.,¡…\p{M}]/gu, '').replace(/\s+/gu, ' ').trim();
}

function retailOverride(text, source, target) {
  const phrase = normalizePhrase(text);
  if (source === 'es' && target === 'en') {
    if (phrase === 'entiendes') return 'Do you understand?';
    if (phrase === 'me entiendes') return 'Do you understand me?';
    if (phrase === 'de nada') return "You're welcome.";
    if (/^donde (?:esta|queda) el probador$/u.test(phrase)) return 'Where is the fitting room?';
    if (/^donde (?:estan|quedan) los probadores$/u.test(phrase)) return 'Where are the fitting rooms?';
  } else if (source === 'en' && target === 'es') {
    if (phrase === 'yes') return 'Sí.';
    if (phrase === 'no') return 'No.';
    if (phrase === 'thank you' || phrase === 'thanks') return 'Gracias.';
    if (phrase === 'thank you very much' || phrase === 'thanks a lot') return 'Muchas gracias.';
    if (phrase === "you're welcome" || phrase === 'you are welcome') return 'De nada.';
    if (phrase === 'do you understand') return '¿Entiendes?';
    if (phrase === 'do you understand me') return '¿Me entiendes?';
    if (phrase === 'intended') return 'intencionado';
  }
  return undefined;
}

function cleanTranslation(translated, sourceText, source, target) {
  let out = translated.trim();
  if (!out) return '';
  if (!/^[-–—]\s*/u.test(sourceText)) {
    out = out.replace(/^[-–—]\s+/u, '');
  }
  out = out.replace(/\$\s+(\d)/gu, '$$$1');
  if (source === 'es' && target === 'en') {
    if (/\bprobadores\b/iu.test(sourceText)) {
      out = out.replace(/\btesters\b/giu, m => m[0] === 'T' ? 'Fitting rooms' : 'fitting rooms');
    } else if (/\bprobador\b/iu.test(sourceText)) {
      out = out.replace(/\btester\b/giu, m => m[0] === 'T' ? 'Fitting room' : 'fitting room');
    }
  } else if (target === 'es') {
    if (out.startsWith('¿') && !out.includes('?')) out = out.slice(1).trim();
    if (out.startsWith('¡') && !out.includes('!')) out = out.slice(1).trim();
  }
  // Collapse accidental duplicate short sentences (e.g. "Gracias. Gracias.") when source does not repeat.
  const dup = out.match(/^([^.!?]{1,40}[.!?])\s+\1$/iu);
  if (dup && !/^([^.!?]{1,40}[.!?])\s+\1$/iu.test(sourceText.trim())) {
    out = dup[1];
  }
  return out;
}

function cacheGet(key) {
  if (!translationCache.has(key)) return undefined;
  const value = translationCache.get(key);
  translationCache.delete(key);
  translationCache.set(key, value);
  return value;
}

function cacheSet(key, value) {
  if (!value) return;
  if (translationCache.has(key)) translationCache.delete(key);
  translationCache.set(key, value);
  if (translationCache.size > MAX_CACHE) {
    translationCache.delete(translationCache.keys().next().value);
  }
}

function isBenignCancel(error) {
  return error?.constructor?.name === 'SupersededError'
    || error?.constructor?.name === 'CancelledError'
    || error?.name === 'AbortError';
}

async function runBergamot(getEngine, clearEngine, text, source, target, signal) {
  let engine;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const timeout = setTimeout(stop, 32000);
  try {
    engine = await getEngine();
    if (controller.signal.aborted) throw new Error('Translation stopped');
    const translated = await engine.translate({ from: source, to: target, text }, { signal: controller.signal });
    return translated.target.text.trim();
  } catch (error) {
    if (signal.aborted || isBenignCancel(error)) throw error;
    clearEngine();
    void engine?.delete().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}

export async function translateLive(text, source, target, signal) {
  const override = retailOverride(text, source, target);
  if (override) return override;

  const cacheKey = `${source}:${target}:${text}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  if (!navigator.onLine && !hasQuickTranslation(source, target) && !hasLegacyQuickTranslation(source, target)) {
    return undefined;
  }

  try {
    const useLegacy = !navigator.onLine && !hasQuickTranslation(source, target) && hasLegacyQuickTranslation(source, target);
    const raw = await runBergamot(
      useLegacy ? getLegacyTranslator : getTranslator,
      useLegacy ? () => { legacyTranslator = undefined; } : () => { translator = undefined; },
      text, source, target, signal,
    );
    const cleaned = cleanTranslation(raw, text, source, target);
    cacheSet(cacheKey, cleaned);
    return cleaned;
  } catch (error) {
    if (signal.aborted || isBenignCancel(error)) return undefined;
    console.debug('Live translation skipped', error);
    return undefined;
  }
}

export async function translateTurn(text, source, target, signal) {
  const override = retailOverride(text, source, target);
  if (override) return override;

  const cacheKey = `${source}:${target}:${text}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const legacyOpus = () => runEngine('translate', { text, source, target });
  const tryLegacyBergamot = () => runBergamot(
    getLegacyTranslator,
    () => { legacyTranslator = undefined; },
    text, source, target, signal,
  );

  let raw;
  if (!navigator.onLine && !hasQuickTranslation(source, target)) {
    if (hasLegacyQuickTranslation(source, target)) {
      raw = await tryLegacyBergamot();
    } else if (hasLegacyTranslation(source, target)) {
      raw = await legacyOpus();
    }
  }

  if (raw === undefined) {
    try {
      raw = await runBergamot(
        getTranslator,
        () => { translator = undefined; },
        text, source, target, signal,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      if (hasLegacyQuickTranslation(source, target)) {
        raw = await tryLegacyBergamot();
      } else if (hasLegacyTranslation(source, target)) {
        raw = await legacyOpus();
      } else {
        throw error;
      }
    }
  }

  const cleaned = cleanTranslation(raw, text, source, target);
  cacheSet(cacheKey, cleaned);
  return cleaned;
}
