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

function coreRetailOverride(phrase, source, target) {
  if (source === 'es' && target === 'en') {
    if (phrase === 'si') return 'Yes.';
    if (phrase === 'no') return 'No.';
    if (phrase === 'hola') return 'Hello.';
    if (phrase === 'buenos dias') return 'Good morning.';
    if (phrase === 'buenas tardes') return 'Good afternoon.';
    if (phrase === 'buenas noches') return 'Good evening.';
    if (phrase === 'adios' || phrase === 'hasta luego') return 'Goodbye.';
    if (phrase === 'gracias') return 'Thank you.';
    if (phrase === 'muchas gracias') return 'Thank you very much.';
    if (phrase === 'por favor') return 'Please.';
    if (phrase === 'disculpe' || phrase === 'disculpa' || phrase === 'perdon') return 'Excuse me.';
    if (phrase === 'un momento' || phrase === 'un momento por favor') return 'One moment, please.';
    if (phrase === 'aqui tiene' || phrase === 'aqui tienes' || phrase === 'aqui esta') return 'Here you go.';
    if (phrase === 'entiendes') return 'Do you understand?';
    if (phrase === 'me entiendes') return 'Do you understand me?';
    if (phrase === 'de nada') return "You're welcome.";
    if (phrase === 'no hablo ingles') return "I don't speak English.";
    if (phrase === 'habla espanol' || phrase === 'hablas espanol') return 'Do you speak Spanish?';
    if (phrase === 'en que le puedo ayudar' || phrase === 'en que te puedo ayudar' || phrase === 'como le puedo ayudar') {
      return 'How can I help you?';
    }
    if (phrase === 'necesito ayuda' || phrase === 'necesito ayuda por favor') return 'I need help, please.';
    if (phrase === 'me puede ayudar' || phrase === 'me puedes ayudar' || phrase === 'me puede ayudar por favor') {
      return 'Can you help me?';
    }
    if (/^donde (?:esta|queda) el bano$/u.test(phrase)) return 'Where is the bathroom?';
    if (/^donde (?:estan|quedan) los banos$/u.test(phrase)) return 'Where are the bathrooms?';
    if (/^donde (?:esta|queda) el probador$/u.test(phrase)) return 'Where is the fitting room?';
    if (/^donde (?:estan|quedan) los probadores$/u.test(phrase)) return 'Where are the fitting rooms?';
    if (phrase === 'cuanto cuesta' || phrase === 'cuanto es' || phrase === 'cuanto sale') return 'How much is it?';
    if (/^(?:(?:disculp[ae]|perdon|hola) )?cuanto cuesta esto$/u.test(phrase)) {
      return /^(?:disculp|perdon)/u.test(phrase) ? 'Excuse me, how much does this cost?' : 'How much does this cost?';
    }
    if (phrase === 'puedo pagar con tarjeta') return 'Can I pay by card?';
    if (phrase === 'aceptan tarjeta' || phrase === 'acepta tarjeta') return 'Do you take card?';
    if (phrase === 'aceptan efectivo' || phrase === 'acepta efectivo') return 'Do you take cash?';
    if (phrase === 'con tarjeta por favor') return 'By card, please.';
    if (phrase === 'en efectivo por favor') return 'In cash, please.';
    if (phrase === 'tiene el recibo' || phrase === 'tienes el recibo') return 'Do you have the receipt?';
    if (phrase === 'me da una bolsa por favor' || phrase === 'una bolsa por favor') return 'Could I get a bag, please?';
    if (phrase === 'la cuenta por favor' || phrase === 'me trae la cuenta por favor' || phrase === 'me da la cuenta por favor') {
      return 'Could I have the check, please?';
    }
  } else if (source === 'en' && target === 'es') {
    if (phrase === 'yes' || phrase === 'yeah') return 'Sí.';
    if (phrase === 'no') return 'No.';
    if (phrase === 'hello' || phrase === 'hi') return 'Hola.';
    if (phrase === 'good morning') return 'Buenos días.';
    if (phrase === 'good afternoon') return 'Buenas tardes.';
    if (phrase === 'good evening' || phrase === 'good night') return 'Buenas noches.';
    if (phrase === 'goodbye' || phrase === 'bye') return 'Adiós.';
    if (phrase === 'have a nice day' || phrase === 'have a good day') return 'Que tenga un buen día.';
    if (phrase === 'please') return 'Por favor.';
    if (phrase === 'excuse me') return 'Disculpe.';
    if (phrase === 'sorry' || phrase === 'im sorry' || phrase === "i'm sorry") return 'Perdón.';
    if (phrase === 'one moment' || phrase === 'one moment please' || phrase === 'just a moment') return 'Un momento, por favor.';
    if (phrase === 'here you go' || phrase === 'here you are') return 'Aquí tiene.';
    if (phrase === 'thank you' || phrase === 'thanks') return 'Gracias.';
    if (phrase === 'thank you very much' || phrase === 'thanks a lot') return 'Muchas gracias.';
    if (phrase === "you're welcome" || phrase === 'you are welcome') return 'De nada.';
    if (phrase === 'how can i help you' || phrase === 'how may i help you') return '¿En qué le puedo ayudar?';
    if (phrase === 'i need help' || phrase === 'i need help please') return 'Necesito ayuda, por favor.';
    if (phrase === 'can you help me' || phrase === 'can you help me please') return '¿Me puede ayudar, por favor?';
    if (phrase === 'do you understand') return '¿Entiendes?';
    if (phrase === 'do you understand me') return '¿Me entiendes?';
    if (phrase === 'do you speak spanish') return '¿Habla español?';
    if (phrase === 'do you speak english') return '¿Habla inglés?';
    if (phrase === "i don't speak spanish" || phrase === 'i do not speak spanish') return 'No hablo español.';
    if (phrase === 'where is the bathroom' || phrase === 'where is the restroom') return '¿Dónde está el baño?';
    if (phrase === 'where is the fitting room') return '¿Dónde está el probador?';
    if (phrase === 'where are the fitting rooms') return '¿Dónde están los probadores?';
    if (phrase === 'how much is it' || phrase === 'how much is this' || phrase === 'how much does this cost') return '¿Cuánto cuesta esto?';
    if (phrase === 'can i pay by card' || phrase === 'can i pay with card' || phrase === 'can i pay with a card') return '¿Puedo pagar con tarjeta?';
    if (phrase === 'do you take card' || phrase === 'do you accept cards' || phrase === 'do you take credit cards') return '¿Aceptan tarjeta?';
    if (phrase === 'do you take cash' || phrase === 'do you accept cash') return '¿Aceptan efectivo?';
    if (phrase === 'do you have the receipt' || phrase === 'do you have your receipt') return '¿Tiene el recibo?';
    if (phrase === 'would you like a bag' || phrase === 'do you need a bag') return '¿Necesita una bolsa?';
    if (/^(?:can|could|may) (?:i|we) (?:get|have) the check(?: please)?$/u.test(phrase) || phrase === 'the check please' || phrase === 'check please') {
      return '¿Me trae la cuenta, por favor?';
    }
    if (phrase === 'intended') return 'intencionado';
  }
  return undefined;
}

const COMPOUND_LEAD_ES = /^(hola|buenos dias|buenas tardes|buenas noches|disculpe|disculpa|perdon)\s+(.+)$/u;
const COMPOUND_LEAD_EN = /^(hello|hi|good morning|good afternoon|good evening|excuse me|sorry)\s+(.+)$/u;

export function retailOverride(text, source, target) {
  const phrase = normalizePhrase(text);
  const direct = coreRetailOverride(phrase, source, target);
  if (direct) return direct;

  // Fast-path compound greeting/opener + common counter phrase ("Buenos días, ¿dónde está el baño?")
  const leadMatch = phrase.match(source === 'es' ? COMPOUND_LEAD_ES : COMPOUND_LEAD_EN);
  if (leadMatch) {
    const leadTrans = coreRetailOverride(leadMatch[1], source, target);
    const tailTrans = coreRetailOverride(leadMatch[2], source, target);
    if (leadTrans && tailTrans) {
      const cleanLead = leadTrans.replace(/[.!?]+$/u, '');
      if (target === 'es' && tailTrans.startsWith('¿')) {
        const lowerTail = '¿' + tailTrans[1].toLowerCase() + tailTrans.slice(2);
        return `${cleanLead}, ${lowerTail}`;
      }
      const lowerTail = /^(?:I\b|I'm\b|I'd\b)/u.test(tailTrans)
        ? tailTrans
        : tailTrans[0].toLowerCase() + tailTrans.slice(1);
      return `${cleanLead}, ${lowerTail}`;
    }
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

async function runBergamotBatch(getEngine, clearEngine, texts, source, target, signal) {
  if (texts.length === 1) {
    return [await runBergamot(getEngine, clearEngine, texts[0], source, target, signal)];
  }
  let engine;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const timeout = setTimeout(stop, 32000);
  try {
    engine = await getEngine();
    if (controller.signal.aborted) throw new Error('Translation stopped');
    const res = await engine.translateBatch({ from: source, to: target, texts }, { signal: controller.signal });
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
