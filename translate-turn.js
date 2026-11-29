import { dataCacheName } from './assets.js';
import { collapseRepeatedPhrases } from './echo-guard.js';
import { runEngine } from './engine.js';
import { hasLegacyQuickTranslation, hasLegacyTranslation, hasQuickTranslation } from './offline.js';

const MAX_CACHE = 512;
const translationCache = new Map();
let translator;
let legacyTranslator;

const SPANISH_QUESTION_START = /^(?:(?:hola|disculp[ae]|perd[oó]n|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|oye|oiga)[,\s]+)?(?:¿|(?:a\s+)?d[oó]nde\b|cu[aá]nto(?:s|as)?\b|cu[aá]ndo\b|c[oó]mo\s+(?:est[aá]s?|est[aá]n|puedo|se|llego|funciona)|qu[eé]\s+(?:hora|precio|talla|tama[ñn]o|es|son|hay|pas[oó]|recomienda|significa)|cu[aá]l(?:es)?\s+(?:es|son)|qui[eé]n\b|puedo\b|puede(?:s|n)?\b|podr[ií]a(?:s|n)?\b|tiene(?:s|n)?\b|hay\s+(?:un|una|alg[uú]n|alguna|ba[ñn]o|mesa|descuento|talla|cambio)|acepta(?:n|s)?\b|habla(?:s|n)?\s+(?:ingl[eé]s|espa[ñn]ol)|me\s+(?:puede(?:s)?|podr[ií]a(?:s)?|da(?:s)?|cobra(?:s)?|ayuda(?:s)?|entiende(?:s)?))\b/iu;
const ENGLISH_QUESTION_START = /^(?:(?:hi|hello|excuse\s+me|sorry|pardon\s+me)[,\s]+)?(?:where\s+(?:is|are|can|do|did)|how\s+(?:much|many|do|does|did|can|could|long|far|are\s+you)|what\s+(?:is|are|time|size|price|kind|do|does)|when\s+(?:is|are|do|does|can|will)|which\s+(?:one|way|size)|who\s+(?:is|are|can)|can\s+(?:i|you|we|they)|could\s+(?:i|you|we)|would\s+you\b|do\s+you\b|does\s+(?:this|that|it)|is\s+(?:this|that|there|it)|are\s+(?:there|these|those|you)|may\s+i\b|have\s+you\s+got\b)\b/iu;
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

function normalizePhrase(text) {
  return text.toLowerCase().normalize('NFD').replace(/[¿?!.,¡…\p{M}]/gu, '').replace(/\s+/gu, ' ').trim();
}

export function normalizeSourceText(text, source) {
  let out = text.replace(/\s+/gu, ' ').trim();
  if (!out) return '';
  out = out.replace(/^([¿¡]?)(\p{L})/u, (_, p, ch) => p + ch.toUpperCase());
  const hasEndPunct = /[.!?:;…]$/u.test(out);
  const words = out.split(/\s+/u);
  const questionStart = source === 'es' ? SPANISH_QUESTION_START : ENGLISH_QUESTION_START;
  if (!hasEndPunct && words.length >= 2 && questionStart.test(out) && !DANGLING_QUESTION_TAIL.test(out)) {
    out = out.replace(/[,—–-]+$/u, '') + '?';
  }
  if (source === 'es' && out.endsWith('?')) {
    if (!out.includes('¿')) {
      const vocative = out.match(/^((?:Hola|Disculp[ae]|Perd[oó]n|Buenos\s+d[ií]as|Buenas\s+tardes|Buenas\s+noches|Oye|Oiga),\s+)(.+)$/iu);
      if (vocative) {
        const rest = vocative[2].replace(/^\p{L}/u, ch => ch.toLowerCase());
        out = `${vocative[1]}¿${rest}`;
      } else {
        out = '¿' + out;
      }
    }
    const accentWord = (_m, lead, maybeSuffix) => {
      const suffix = typeof maybeSuffix === 'string' ? maybeSuffix : '';
      const map = { donde: 'dónde', cuanto: 'cuánto', cuando: 'cuándo', como: 'cómo', cual: 'cuál', quien: 'quién', que: 'qué' };
      const base = map[lead.toLowerCase()] ?? lead;
      const cased = lead[0] === lead[0].toUpperCase() ? base[0].toUpperCase() + base.slice(1) : base;
      return '¿' + cased + suffix;
    };
    out = out
      .replace(/¿(donde)\b/iu, accentWord)
      .replace(/¿(cuanto)(s|as)?\b/iu, accentWord)
      .replace(/¿(cuando)\b/iu, accentWord)
      .replace(/¿(como)\b/iu, accentWord)
      .replace(/¿(cual)(es)?\b/iu, accentWord)
      .replace(/¿(quien)(es)?\b/iu, accentWord)
      .replace(/¿(que)\b/iu, accentWord);
  }
  return out;
}

function retailOverride(text, source, target) {
  const phrase = normalizePhrase(text);
  if (source === 'es' && target === 'en') {
    if (phrase === 'si') return 'Yes.';
    if (phrase === 'no') return 'No.';
    if (phrase === 'gracias') return 'Thank you.';
    if (phrase === 'muchas gracias') return 'Thank you very much.';
    if (phrase === 'por favor') return 'Please.';
    if (phrase === 'disculpe' || phrase === 'disculpa' || phrase === 'perdon') return 'Excuse me.';
    if (phrase === 'un momento' || phrase === 'un momento por favor') return 'One moment, please.';
    if (phrase === 'entiendes') return 'Do you understand?';
    if (phrase === 'me entiendes') return 'Do you understand me?';
    if (phrase === 'de nada') return "You're welcome.";
    if (phrase === 'no hablo ingles') return "I don't speak English.";
    if (phrase === 'habla espanol' || phrase === 'hablas espanol') return 'Do you speak Spanish?';
    if (/^donde (?:esta|queda) el bano$/u.test(phrase)) return 'Where is the bathroom?';
    if (/^donde (?:estan|quedan) los banos$/u.test(phrase)) return 'Where are the bathrooms?';
    if (/^donde (?:esta|queda) el probador$/u.test(phrase)) return 'Where is the fitting room?';
    if (/^donde (?:estan|quedan) los probadores$/u.test(phrase)) return 'Where are the fitting rooms?';
    if (phrase === 'cuanto cuesta' || phrase === 'cuanto es' || phrase === 'cuanto sale') return 'How much is it?';
    if (/^(?:(?:disculp[ae]|perdon|hola) )?cuanto cuesta esto$/u.test(phrase)) {
      return /^(?:disculp|perdon)/u.test(phrase) ? 'Excuse me, how much does this cost?' : 'How much does this cost?';
    }
    if (phrase === 'la cuenta por favor' || phrase === 'me trae la cuenta por favor' || phrase === 'me da la cuenta por favor') {
      return 'Could I have the check, please?';
    }
  } else if (source === 'en' && target === 'es') {
    if (phrase === 'yes' || phrase === 'yeah') return 'Sí.';
    if (phrase === 'no') return 'No.';
    if (phrase === 'please') return 'Por favor.';
    if (phrase === 'excuse me') return 'Disculpe.';
    if (phrase === 'sorry' || phrase === 'im sorry' || phrase === "i'm sorry") return 'Perdón.';
    if (phrase === 'one moment' || phrase === 'one moment please' || phrase === 'just a moment') return 'Un momento, por favor.';
    if (phrase === 'thank you' || phrase === 'thanks') return 'Gracias.';
    if (phrase === 'thank you very much' || phrase === 'thanks a lot') return 'Muchas gracias.';
    if (phrase === "you're welcome" || phrase === 'you are welcome') return 'De nada.';
    if (phrase === 'do you understand') return '¿Entiendes?';
    if (phrase === 'do you understand me') return '¿Me entiendes?';
    if (phrase === 'do you speak spanish') return '¿Habla español?';
    if (phrase === 'do you speak english') return '¿Habla inglés?';
    if (phrase === "i don't speak spanish" || phrase === 'i do not speak spanish') return 'No hablo español.';
    if (phrase === 'where is the bathroom' || phrase === 'where is the restroom') return '¿Dónde está el baño?';
    if (phrase === 'where is the fitting room') return '¿Dónde está el probador?';
    if (phrase === 'where are the fitting rooms') return '¿Dónde están los probadores?';
    if (phrase === 'how much is it' || phrase === 'how much is this' || phrase === 'how much does this cost') return '¿Cuánto cuesta esto?';
    if (/^(?:can|could|may) (?:i|we) (?:get|have) the check(?: please)?$/u.test(phrase) || phrase === 'the check please' || phrase === 'check please') {
      return '¿Me trae la cuenta, por favor?';
    }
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
    if (/\b(?:devolver|cambiar|compra)\b/iu.test(sourceText) && /\bticket\b/iu.test(sourceText)) {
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

async function translateSegmentLive(segment, source, target, signal) {
  const prepared = normalizeSourceText(segment, source);
  if (!prepared) return '';
  const override = retailOverride(prepared, source, target);
  if (override) return override;

  const cacheKey = `${source}:${target}:${prepared}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  if (!navigator.onLine && !hasQuickTranslation(source, target) && !hasLegacyQuickTranslation(source, target)) {
    return undefined;
  }

  const existing = inFlightTranslations.get(cacheKey);
  if (existing) {
    const reused = await existing.catch(() => undefined);
    if (reused) return reused;
  }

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

  const fullKey = `${source}:${target}:${prepared}`;
  const fullCached = cacheGet(fullKey);
  if (fullCached) return fullCached;

  try {
    const clauses = splitSentences(prepared, source);
    if (clauses.length <= 1) {
      return await translateSegmentLive(prepared, source, target, signal);
    }
    // Translate completed earlier sentences from cache (~0 ms) and only run WASM on uncached tail sentences.
    const outputs = [];
    for (const clause of clauses) {
      if (signal.aborted) return undefined;
      const out = await translateSegmentLive(clause, source, target, signal);
      if (!out) return undefined;
      outputs.push(out);
    }
    const combined = outputs.join(' ').trim();
    cacheSet(fullKey, combined);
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

  const cacheKey = `${source}:${target}:${prepared}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  // Reuse an identical in-flight live translation if it is already finishing in the Bergamot worker.
  const inFlight = inFlightTranslations.get(cacheKey);
  if (inFlight) {
    const shared = await inFlight.catch(() => undefined);
    if (shared) return shared;
  }

  const legacyOpus = () => runEngine('translate', { text: prepared, source, target });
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

  const fullKey = `${source}:${target}:${prepared}`;
  const fullCached = cacheGet(fullKey);
  if (fullCached) return fullCached;

  const clauses = splitSentences(prepared, source);
  if (clauses.length <= 1) {
    return translateSingleTurn(prepared, source, target, signal);
  }

  const outputs = [];
  for (const clause of clauses) {
    if (signal.aborted) throw new Error('Translation stopped');
    const cPrep = normalizeSourceText(clause, source);
    if (!cPrep) continue;
    outputs.push(await translateSingleTurn(cPrep, source, target, signal));
  }
  const combined = outputs.filter(Boolean).join(' ').trim();
  cacheSet(fullKey, combined);
  return combined;
}
