import { dataCacheName } from './assets.js';
import { collapseRepeatedPhrases } from './echo-guard.js';
import { runEngine } from './engine.js';
import { hasLegacyQuickTranslation, hasLegacyTranslation, hasQuickTranslation } from './offline.js';
import {
  cleanSpokenDisfluencies,
  counterPhrasebookOverride,
  postprocessPragmatics,
  preprocessForNmt,
} from './pragmatics.js';

export { counterPhrasebookOverride as retailOverride };
const retailOverride = counterPhrasebookOverride;

const MAX_CACHE = 512;
const translationCache = new Map();
let translator;
let legacyTranslator;

const SPANISH_QUESTION_START = /^(?:(?:hola|disculp[ae]|perd[oó]n|buenos\s+d[ií]as|buen\s+d[ií]a|buenas\s+tardes|buenas\s+noches|oye|oiga)[,\s]+)?(?:¿|(?:a|de|hacia|hasta)?\s*d[oó]nde\b|cu[aá]nto(?:s|as)?\b|cu[aá]ndo\b|(?:por|para)\s+qu[eé]\b|(?:a|hasta)\s+qu[eé]\s+hora\b|(?:con|para|de)\s+qui[eé]n\b|c[oó]mo\s+(?:est[aá]s?|est[aá]n|puedo|se|llego|funciona|le)|qu[eé]\s+(?:hora|precio|talla|tama[ñn]o|es|son|hay|pas[oó]|recomienda|significa|tipo|desea|necesita|quiere)|cu[aá]l(?:es)?\s+(?:es|son)|qui[eé]n\b|puedo\b|puede(?:s|n)?\b|podr[ií]a(?:s|n)?\b|tiene(?:s|n)?\b|necesita(?:s|n)?\b|quiere(?:s|n)?\b|desea(?:s|n)?\b|hay\s+(?:un|una|alg[uú]n|alguna|ba[ñn]o|mesa|descuento|talla|cambio|estacionamiento|parqueo)|acepta(?:n|s)?\b|habla(?:s|n)?\s+(?:ingl[eé]s|espa[ñn]ol)|alguien\s+habla\b|(?:le|te)\s+puedo\s+ayudar\b|me\s+(?:puede(?:s)?|podr[ií]a(?:s)?|da(?:s)?|regala(?:s)?|trae(?:s)?|cobra(?:s)?|ayuda(?:s)?|entiende(?:s)?|permite(?:s)?)|algo\s+m[aá]s\b|(?:para\s+(?:comer\s+)?aqu[ií]|aqu[ií])\s+o\s+para\s+llevar\b|(?:efectivo|cash)\s+o\s+tarjeta\b|d[eé]bito\s+o\s+cr[eé]dito\b)\b/iu;
const ENGLISH_QUESTION_START = /^(?:(?:hi|hello|hey|excuse\s+me|sorry|pardon\s+me)[,\s]+)?(?:where(?:'s|\s+(?:is|are|can|do|did))|how(?:'s|\s+(?:much|many|do|does|did|can|could|long|far|are\s+you|about))|what(?:'s|\s+(?:is|are|time|size|price|kind|name|do|does|can|about))|when(?:'s|\s+(?:is|are|do|does|can|will))|which\s+(?:one|way|size)|who(?:'s|\s+(?:is|are|can))|why\s+(?:is|are|do|does|did|can't)|can\s+(?:i|you|we|they)|could\s+(?:i|you|we)|would\s+you\b|will\s+(?:that|this|you)\b|do\s+(?:you|we|they)\b|does\s+(?:this|that|it|anyone)|is\s+(?:this|that|there|it)|are\s+(?:there|these|those|you)|may\s+i\b|have\s+you\s+got\b|anything\s+else\b|any\s+allergies\b|for\s+here\s+or\s+to\s+go\b|cash\s+or\s+card\b|debit\s+or\s+credit\b|need\s+a\s+bag\b|want\s+(?:a|your)\s+(?:bag|receipt)\b)/iu;
const DANGLING_QUESTION_TAIL = /\b(?:el|la|los|las|un|una|unos|unas|del|al|mi|tu|su|the|a|an|my|your|our)$/iu;

function createTranslator(registryPath) {
  return import('./vendor/bergamot/translator.js').then(({ LatencyOptimisedTranslator }) =>
    new LatencyOptimisedTranslator({
      registryUrl: new URL(registryPath, import.meta.url).href,
      modelCacheName: dataCacheName,
      downloadTimeout: 25000,
      cacheSize: 8192,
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

export function normalizeSourceText(text, source) {
  let out = cleanSpokenDisfluencies(text, source);
  if (!out) return '';
  out = out.replace(/^([¿¡]?)(\p{L})/u, (_, p, ch) => p + ch.toUpperCase());
  const hasEndPunct = /[.!?:;…]$/u.test(out);
  const words = out.split(/\s+/u);
  const questionStart = source === 'es' ? SPANISH_QUESTION_START : ENGLISH_QUESTION_START;
  const singleWordQuestion = source === 'es'
    ? /^(?:d[oó]nde|cu[aá]nto(?:s|as)?|cu[aá]ndo|c[oó]mo|cu[aá]l(?:es)?|qui[eé]n(?:es)?|qu[eé])$/iu
    : /^(?:where|when|why|what|who|which|how)$/iu;
  if (!hasEndPunct && (
    (words.length >= 2 && questionStart.test(out) && !DANGLING_QUESTION_TAIL.test(out))
    || (words.length === 1 && singleWordQuestion.test(out))
  )) {
    out = out.replace(/[,—–-]+$/u, '') + '?';
  }
  if (source === 'es' && out.endsWith('?')) {
    if (!out.includes('¿')) {
      const vocative = out.match(/^((?:Hola|Disculp[ae]|Perd[oó]n|Buenos\s+d[ií]as|Buen\s+d[ií]a|Buenas\s+tardes|Buenas\s+noches|Oye|Oiga),\s+)(.+)$/iu);
      if (vocative) {
        const rest = vocative[2].replace(/^\p{L}/u, ch => ch.toLowerCase());
        out = `${vocative[1]}¿${rest}`;
      } else {
        out = '¿' + out;
      }
    }
    const accentWord = (_m, prep, lead, maybeSuffix) => {
      const prefix = typeof prep === 'string' ? prep : '';
      const suffix = typeof maybeSuffix === 'string' ? maybeSuffix : '';
      const map = { donde: 'dónde', cuanto: 'cuánto', cuando: 'cuándo', como: 'cómo', cual: 'cuál', quien: 'quién', que: 'qué' };
      const base = map[lead.toLowerCase()] ?? lead;
      const cased = lead[0] === lead[0].toUpperCase() ? base[0].toUpperCase() + base.slice(1) : base;
      return '¿' + prefix + cased + suffix;
    };
    out = out
      .replace(/¿((?:(?:a|de|hacia|hasta)\s+)?)(donde)\b/iu, accentWord)
      .replace(/¿()(cuanto)(s|as)?\b/iu, accentWord)
      .replace(/¿()(cuando)\b/iu, accentWord)
      .replace(/¿()(como)\b/iu, accentWord)
      .replace(/¿()(cual)(es)?\b/iu, accentWord)
      .replace(/¿((?:(?:con|para|de)\s+)?)(quien)(es)?\b/iu, accentWord)
      .replace(/¿((?:(?:por|para|a|hasta)\s+)?)(que)\b/iu, accentWord);
  }
  return out;
}

function cleanTranslation(translated, sourceText, source, target) {
  let out = translated.trim();
  if (!out) return '';
  if (!/^[-–—]\s*/u.test(sourceText)) {
    out = out.replace(/^[-–—]\s+/u, '');
  }
  out = out.replace(/\$\s+(\d)/gu, '$$$1');
  if (sourceText.includes('$')) {
    out = out.replace(/(\d+(?:[.,]\d+)?)\s*\$(?!\d)/gu, '$$$1');
  }
  if (source === 'es' && target === 'en') {
    if (/\bprobadores\b/iu.test(sourceText)) {
      out = out.replace(/\btesters\b/giu, m => m[0] === 'T' ? 'Fitting rooms' : 'fitting rooms');
    } else if (/\bprobador\b/iu.test(sourceText)) {
      out = out.replace(/\btester\b/giu, m => m[0] === 'T' ? 'Fitting room' : 'fitting room');
    }
    if (/\btalla\s+mediana\b/iu.test(sourceText)) {
      out = out.replace(/\baverage\s+size\b/giu, m => m[0] === 'A' ? 'Medium size' : 'medium size');
    }
    if (/\b(?:devolver|cambiar|compra|pagar|caja|tienda)\b/iu.test(sourceText) && /\bticket\b/iu.test(sourceText)) {
      out = out.replace(/\bticket\b/giu, m => m[0] === 'T' ? 'Receipt' : 'receipt');
    }
  } else if (target === 'es') {
    if (/\bthe\s+check\b/iu.test(sourceText) && !/\b(?:bank|cashier|paycheck|account)\b/iu.test(sourceText)) {
      out = out.replace(/\bel\s+cheque\b/giu, m => m[0] === 'E' ? 'La cuenta' : 'la cuenta');
    }
    if (out.startsWith('¿') && !out.includes('?')) out = out.slice(1).trim();
    if (out.startsWith('¡') && !out.includes('!')) out = out.slice(1).trim();
    if (out.endsWith('?') && !out.includes('¿')) out = '¿' + out;
  }
  out = postprocessPragmatics(out, sourceText, source, target);
  // Collapse accidental duplicate sentences or clauses when source did not repeat.
  if (collapseRepeatedPhrases(sourceText) === sourceText.replace(/\s+/gu, ' ').trim()) {
    out = collapseRepeatedPhrases(out);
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

function adaptPeriod(value, wantsTrailingPeriod) {
  if (!value) return value;
  if (wantsTrailingPeriod && !/[.!?…]$/u.test(value)) return value + '.';
  return value;
}

/**
 * Looks up a cached translation while tolerating trailing declarative-period differences
 * between streaming Whisper partials ("Quiero cambiar esto") and final EOS output ("Quiero cambiar esto.").
 */
export function lookupCachedTranslation(source, target, prepared) {
  const exact = cacheGet(`${source}:${target}:${prepared}`);
  if (exact) return exact;
  if (prepared.endsWith('.') && !prepared.endsWith('..')) {
    const bare = prepared.slice(0, -1).trim();
    const hit = cacheGet(`${source}:${target}:${bare}`);
    if (hit) return adaptPeriod(hit, true);
  } else if (!/[.!?…]$/u.test(prepared)) {
    const withDot = cacheGet(`${source}:${target}:${prepared}.`);
    if (withDot) return withDot;
  }
  return undefined;
}

export function seedTranslationCache(source, target, prepared, translated) {
  cacheSet(`${source}:${target}:${prepared}`, translated);
}

function lookupInFlight(source, target, prepared) {
  const exact = inFlightTranslations.get(`${source}:${target}:${prepared}`);
  if (exact) return { promise: exact, addDot: false };
  if (prepared.endsWith('.') && !prepared.endsWith('..')) {
    const bare = inFlightTranslations.get(`${source}:${target}:${prepared.slice(0, -1).trim()}`);
    if (bare) return { promise: bare, addDot: true };
  }
  return undefined;
}

function isBenignCancel(error) {
  return error?.constructor?.name === 'SupersededError'
    || error?.constructor?.name === 'CancelledError'
    || error?.name === 'AbortError';
}

const inFlightTranslations = new Map();
const sentenceSegmenters = new Map();

export function splitSentences(text, language) {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return [];
  if (typeof Intl.Segmenter === 'function') {
    let seg = sentenceSegmenters.get(language);
    if (!seg) {
      seg = new Intl.Segmenter(language, { granularity: 'sentence' });
      sentenceSegmenters.set(language, seg);
    }
    const parts = [];
    for (const item of seg.segment(trimmed)) {
      const s = item.segment.trim();
      if (s) parts.push(s);
    }
    if (parts.length) return parts;
  }
  return [trimmed];
}

async function runBergamot(getEngine, clearEngine, text, source, target, signal) {
  let engine;
  const nmtInput = preprocessForNmt(text, source);
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const timeout = setTimeout(stop, 32000);
  try {
    engine = await getEngine();
    if (controller.signal.aborted) throw new Error('Translation stopped');
    const translated = await engine.translate({ from: source, to: target, text: nmtInput }, { signal: controller.signal });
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

async function runBergamotBatch(getEngine, clearEngine, texts, source, target, signal) {
  if (texts.length === 1) {
    return [await runBergamot(getEngine, clearEngine, texts[0], source, target, signal)];
  }
  let engine;
  const nmtInputs = texts.map(t => preprocessForNmt(t, source));
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const timeout = setTimeout(stop, 32000);
  try {
    engine = await getEngine();
    if (controller.signal.aborted) throw new Error('Translation stopped');
    const res = await engine.translateBatch({ from: source, to: target, texts: nmtInputs }, { signal: controller.signal });
    return res.targets.map(t => t.trim());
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

async function translateSegmentLive(segment, source, target, signal) {
  const prepared = normalizeSourceText(segment, source);
  if (!prepared) return '';
  const override = retailOverride(prepared, source, target);
  if (override) return override;

  const cached = lookupCachedTranslation(source, target, prepared);
  if (cached) return cached;

  if (!navigator.onLine && !hasQuickTranslation(source, target) && !hasLegacyQuickTranslation(source, target)) {
    return undefined;
  }

  const inflight = lookupInFlight(source, target, prepared);
  if (inflight) {
    const reused = await inflight.promise.catch(() => undefined);
    if (reused) return adaptPeriod(reused, inflight.addDot);
  }

  const cacheKey = `${source}:${target}:${prepared}`;
  const useLegacy = !navigator.onLine && !hasQuickTranslation(source, target) && hasLegacyQuickTranslation(source, target);
  const promise = runBergamot(
    useLegacy ? getLegacyTranslator : getTranslator,
    useLegacy ? () => { legacyTranslator = undefined; } : () => { translator = undefined; },
    prepared, source, target, signal,
  ).then(raw => {
    const cleaned = cleanTranslation(raw, prepared, source, target);
    cacheSet(cacheKey, cleaned);
    return cleaned;
  }).finally(() => {
    if (inFlightTranslations.get(cacheKey) === promise) {
      inFlightTranslations.delete(cacheKey);
    }
  });

  inFlightTranslations.set(cacheKey, promise);
  return promise;
}

export async function translateLive(text, source, target, signal) {
  const prepared = normalizeSourceText(text, source);
  if (!prepared) return undefined;
  const override = retailOverride(prepared, source, target);
  if (override) return override;

  const fullCached = lookupCachedTranslation(source, target, prepared);
  if (fullCached) return fullCached;

  try {
    const clauses = splitSentences(prepared, source);
    if (clauses.length <= 1) {
      return await translateSegmentLive(prepared, source, target, signal);
    }

    // Resolve cached / phrasebook clauses in ~0 ms and batch all remaining uncached clauses into ONE Marian call!
    const slots = new Array(clauses.length);
    const missingIdx = [];
    const missingTexts = [];

    for (let i = 0; i < clauses.length; i++) {
      const cPrep = normalizeSourceText(clauses[i], source);
      if (!cPrep) { slots[i] = ''; continue; }
      const ov = retailOverride(cPrep, source, target) ?? lookupCachedTranslation(source, target, cPrep);
      if (ov) {
        slots[i] = ov;
      } else {
        missingIdx.push(i);
        missingTexts.push(cPrep);
      }
    }

    if (missingTexts.length === 1) {
      const single = await translateSegmentLive(missingTexts[0], source, target, signal);
      if (!single) return undefined;
      slots[missingIdx[0]] = single;
    } else if (missingTexts.length > 1) {
      if (!navigator.onLine && !hasQuickTranslation(source, target) && !hasLegacyQuickTranslation(source, target)) {
        return undefined;
      }
      const useLegacy = !navigator.onLine && !hasQuickTranslation(source, target) && hasLegacyQuickTranslation(source, target);
      const raws = await runBergamotBatch(
        useLegacy ? getLegacyTranslator : getTranslator,
        useLegacy ? () => { legacyTranslator = undefined; } : () => { translator = undefined; },
        missingTexts, source, target, signal,
      );
      for (let j = 0; j < missingTexts.length; j++) {
        const cleaned = cleanTranslation(raws[j] ?? '', missingTexts[j], source, target);
        if (!cleaned) return undefined;
        cacheSet(`${source}:${target}:${missingTexts[j]}`, cleaned);
        slots[missingIdx[j]] = cleaned;
      }
    }

    const combined = slots.filter(Boolean).join(' ').trim();
    cacheSet(`${source}:${target}:${prepared}`, combined);
    return combined;
  } catch (error) {
    if (signal.aborted || isBenignCancel(error)) return undefined;
    console.debug('Live translation skipped', error);
    return undefined;
  }
}

async function translateSingleTurn(prepared, source, target, signal) {
  const override = retailOverride(prepared, source, target);
  if (override) return override;

  const cached = lookupCachedTranslation(source, target, prepared);
  if (cached) return cached;

  // Reuse an identical or period-variant in-flight live translation if already finishing in Bergamot worker.
  const inFlight = lookupInFlight(source, target, prepared);
  if (inFlight) {
    const shared = await inFlight.promise.catch(() => undefined);
    if (shared) {
      const adapted = adaptPeriod(shared, inFlight.addDot);
      cacheSet(`${source}:${target}:${prepared}`, adapted);
      return adapted;
    }
  }

  const cacheKey = `${source}:${target}:${prepared}`;
  const legacyOpus = () => runEngine('translate', { text: preprocessForNmt(prepared, source), source, target });
  const tryLegacyBergamot = () => runBergamot(
    getLegacyTranslator,
    () => { legacyTranslator = undefined; },
    prepared, source, target, signal,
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
        prepared, source, target, signal,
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

  const cleaned = cleanTranslation(raw, prepared, source, target);
  cacheSet(cacheKey, cleaned);
  return cleaned;
}

export async function translateTurn(text, source, target, signal) {
  const prepared = normalizeSourceText(text, source);
  if (!prepared) return '';
  const override = retailOverride(prepared, source, target);
  if (override) return override;

  const fullCached = lookupCachedTranslation(source, target, prepared);
  if (fullCached) return fullCached;

  const clauses = splitSentences(prepared, source);
  if (clauses.length <= 1) {
    return translateSingleTurn(prepared, source, target, signal);
  }

  // Resolve cached / phrasebook clauses instantly and vector-batch uncached clauses into a single Marian pass.
  const slots = new Array(clauses.length);
  const missingIdx = [];
  const missingTexts = [];

  for (let i = 0; i < clauses.length; i++) {
    if (signal.aborted) throw new Error('Translation stopped');
    const cPrep = normalizeSourceText(clauses[i], source);
    if (!cPrep) { slots[i] = ''; continue; }
    const ov = retailOverride(cPrep, source, target) ?? lookupCachedTranslation(source, target, cPrep);
    if (ov) {
      slots[i] = ov;
    } else {
      missingIdx.push(i);
      missingTexts.push(cPrep);
    }
  }

  if (missingTexts.length === 1) {
    slots[missingIdx[0]] = await translateSingleTurn(missingTexts[0], source, target, signal);
  } else if (missingTexts.length > 1) {
    try {
      const useLegacy = !navigator.onLine && !hasQuickTranslation(source, target) && hasLegacyQuickTranslation(source, target);
      if (!navigator.onLine && !hasQuickTranslation(source, target) && !useLegacy && hasLegacyTranslation(source, target)) {
        throw new Error('Use legacy Opus fallback');
      }
      const raws = await runBergamotBatch(
        useLegacy ? getLegacyTranslator : getTranslator,
        useLegacy ? () => { legacyTranslator = undefined; } : () => { translator = undefined; },
        missingTexts, source, target, signal,
      );
      for (let j = 0; j < missingTexts.length; j++) {
        const cleaned = cleanTranslation(raws[j] ?? '', missingTexts[j], source, target);
        cacheSet(`${source}:${target}:${missingTexts[j]}`, cleaned);
        slots[missingIdx[j]] = cleaned;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      for (let j = 0; j < missingTexts.length; j++) {
        slots[missingIdx[j]] = await translateSingleTurn(missingTexts[j], source, target, signal);
      }
    }
  }

  const combined = slots.filter(Boolean).join(' ').trim();
  cacheSet(`${source}:${target}:${prepared}`, combined);
  return combined;
}
