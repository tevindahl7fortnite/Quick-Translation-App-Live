import { dataCacheName, modelRevisions, runtime } from './assets.js';
import { collapseRepeatedPhrases } from './echo-guard.js';
import { createIncrementalMelExtractor } from './mel-extractor.js';
import { prepareTextForSpeech, synthesizeNatural, warmNaturalVoiceModel } from './natural-voice.js';
import { shortenEncoder } from './whisper-encoder.js';

const modelOptions = {
  device: 'wasm',
  dtype: 'q8',
  session_options: {
    enableCpuMemArena: false,
    enableMemPattern: false,
  },
};
const speechModel = 'Xenova/whisper-base';
const encoderUrl = 'https://huggingface.co/' + speechModel + '/resolve/'
  + modelRevisions[speechModel] + '/onnx/encoder_model_quantized.onnx';
const shortenedEncoderCacheKey = encoderUrl + '?short=v1';
const languageIds = { en: 50259, es: 50262 };
const noSpeechId = 50362; // Whisper's <|nocaptions|> token.
const nonSpeechCue = /(?:\[([^\[\]]+)\]|\(([^()]+)\))/gu;
const noiseWords = /^(?:(?:background|instrumental|upbeat|soft|loud) )?(?:silence|noise|music|singing|laughter|laughing|applause|cheering|coughing|cough|sighing|breathing|static|wind|inaudible|unintelligible|blank audio|música|ruido|risa|risas|aplausos|silencio|tos|suspiro|ininteligible|inaudible)$/iu;
const boilerplateHallucination = /^(?:thanks? (?:you )?for watching(?:[,!.\s].*)?$|thank you (?:very|so) much for watching[.!]?|(?:please )?(?:like and )?subscribe[.!]?|subt[íi]tulos (?:(?:realizados|creados) )?(?:por|en)\b.*|amara\.org.*|gracias por ver(?: el video)?[.!]?|(?:no olvides suscribirte|¡?suscr[íi]bete\b).*|captioned by\b.*|transcribed by\b.*)$/iu;
const trailingWatermark = /\s*(?:subt[íi]tulos (?:(?:realizados|creados) )?(?:por|en)\b.*|gracias por ver(?: el video)?[.!]?|thanks? (?:you )?for watching[.!]?)$/iu;
const spanishMarkers = /[¿¡ñáéíóúü]|\b(?:el|la|los|las|un|una|unos|unas|del|al|es|son|está|están|estoy|estamos|era|fue|hay|tengo|tienes|tiene|tienen|tenemos|voy|va|vas|vamos|van|hago|hace|hacen|me|te|se|le|les|nos|lo|mi|mis|tu|tus|su|sus|en|con|sin|sobre|entre|hasta|desde|hacia|pero|porque|aunque|qué|quién|quienes|cuál|cuáles|cómo|dónde|cuándo|cuánto|cuántos|cuántas|muy|más|menos|ya|todavía|aquí|acá|allá|ahí|allí|algo|alguien|nadie|nunca|siempre|también|tampoco|talla|gracias|quiero|quisiera|puedo|puede|puedes|por|para|usted|ustedes|hola|entiend(?:o|e|es|en|a|as)|tienda|probador(?:es)?|cuanto|cuesta|cuestan|vale|precio|recibo|devolver|cambiar|cambio|feria|grande|pequen[oa]|pequeñ[oa]|mediana|mediano|chica|chico|bolsa|efectivo|tarjeta|debito|débito|credito|crédito|dolar(?:es)?|peso(?:s)?|disculpe|disculpa|perdon|perdón|permiso|ayuda|ayudar|favor|nada|buenos|buenas|claro|listo|esto|esta|este|eso|donde|cuando|como|quien|cual|quince|cincuenta|veinte|treinta|cuarenta|cien|llevo|llevar|descuento|baño|bano|agua|cuenta|mesa|comida|menú|menu|picante|receta|cita|farmacia|medicina|intoxicad[oa]|alergia|alérgico|salida|entrada|derecha|izquierda|calle|hotel|aeropuerto|boleto|maleta|llave|hora|hoy|mañana|ayer|dinero|número|numero|teléfono|telefono|necesito|necesita|busco|regala|regalas|parquear|checar|biles|troca|ahorita|mande|ándale|andale|órale|orale|dime|dígame|digame|servirle|quedó|quedo|habla|hablas|español|espanol|inglés|ingles|momento|espera|espere|todo|todos|bien|mal|sí|[a-záéíóúñ]{3,}(?:ción|sión|mente|ando|iendo))\b/iu;
const englishMarkers = /\b(?:the|and|but|for|with|from|about|into|over|after|under|between|without|you|your|yours|yourself|i'm|i'd|i'll|i've|you're|you've|you'll|we're|they're|it's|that's|what's|where's|how's|there's|here's|who's|don't|doesn't|didn't|can't|couldn't|won't|wouldn't|shouldn't|isn't|aren't|wasn't|weren't|haven't|hasn't|this|that|these|those|is|are|am|was|were|been|being|have|has|had|do|does|did|doing|where|what|when|which|who|why|how|much|many|some|any|every|other|another|please|would|could|should|can|will|might|must|need|needs|needed|want|wants|wanted|looking|look|like|take|give|get|got|make|know|think|see|come|going|went|my|our|ours|their|theirs|his|her|hers|its|we|us|they|them|he|him|she|not|just|really|very|too|also|still|already|right|left|back|away|down|out|off|only|receipt|prescription|appointment|allergy|allergic|spicy|return|exchange|refund|size|small|medium|large|larger|smaller|fitting|room|rooms|bathroom|restroom|water|table|check|menu|bill|paid|pay|tap|insert|swipe|pin|dollars|cents|cash|card|credit|debit|bag|total|price|cost|change|money|help|thank|thanks|sorry|excuse|pardon|welcome|worries|gotcha|alright|stock|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|hundred|understand|speak|english|spanish|days|intended|today|tomorrow|yesterday|street|hotel|airport|ticket|phone|number|moment|second|wait|hang|hold|here|there|good|morning|afternoon|evening|night|hello|yes|yeah|nope|sure|okay)\b/iu;
const translations = new Map();
let library;
let recognition;
let synthesizer;
let shortEncoder = false;

function transformers() {
  library ??= import(runtime.transformers).then(async module => {
    module.env.allowLocalModels = false;
    module.env.useBrowserCache = false;
    module.env.backends.onnx.wasm.numThreads = globalThis.crossOriginIsolated
      ? Math.min(4, navigator.hardwareConcurrency || 2)
      : 1;
    module.env.backends.onnx.wasm.wasmPaths = { mjs: runtime.wasmModule, wasm: runtime.wasm };
    let cache;
    try {
      cache = await globalThis.caches?.open(dataCacheName);
    } catch (error) {
      console.warn('Speech model cache unavailable', error);
    }
    module.env.useCustomCache = true;
    module.env.customCache = {
      async match(key) {
        if (key !== encoderUrl) return cache?.match(key);
        // Fast path: return pre-shortened encoder directly from CacheStorage (<1 ms, zero 23 MB SHA-256 or Blob copy)
        const preShortened = await cache?.match(shortenedEncoderCacheKey);
        if (preShortened?.ok) {
          shortEncoder = true;
          return preShortened;
        }
        const saved = await cache?.match(key);
        const response = saved ?? await fetch(key);
        if (!response.ok) return undefined;
        const original = await response.blob();
        if (cache && !saved) {
          await cache.put(key, new Response(original)).catch(error => console.warn('Encoder cache update failed', error));
        }
        const optimized = await shortenEncoder(original);
        shortEncoder = Boolean(optimized);
        if (cache && optimized) {
          cache.put(
            shortenedEncoderCacheKey,
            new Response(optimized, { headers: { 'content-length': String(optimized.size) } }),
          ).catch(() => {});
        }
        const model = optimized ?? original;
        return new Response(model, { headers: { 'content-length': String(model.size) } });
      },
      async put(key, response) {
        await cache?.put(key, response);
      },
    };
    return module;
  }).catch(error => {
    library = undefined;
    throw error;
  });
  return library;
}

function loadModel(task, id) {
  return transformers().then(({ pipeline }) => pipeline(task, id, {
    ...modelOptions,
    revision: modelRevisions[id],
  }));
}

function buildDecoderRuntime(speech, Tensor) {
  const decSession = speech.model.sessions.decoder_model_merged;
  const encSession = speech.model.sessions.model;
  const cfg = speech.model.config;
  const genCfg = speech.model.generation_config;
  const numLayers = cfg.decoder_layers;
  const numHeads = cfg.decoder_attention_heads;
  const headDim = cfg.d_model / numHeads;
  const vocabSize = cfg.vocab_size;
  const eosId = cfg.eos_token_id;
  const sotId = cfg.decoder_start_token_id;
  const transcribeId = genCfg.task_to_id.transcribe;
  const noTimestampsId = genCfg.no_timestamps_token_id;
  const allLangIds = Int32Array.from(Object.values(genCfg.lang_to_id));
  const suppressTokens = Int32Array.from(genCfg.suppress_tokens ?? []);
  const beginSuppressTokens = Int32Array.from(genCfg.begin_suppress_tokens ?? []);

  const useCacheFalse = new Tensor('bool', [false], [1]).ort_tensor;
  const useCacheTrue = new Tensor('bool', [true], [1]).ort_tensor;
  const emptyPast = new Tensor('float32', new Float32Array(0), [1, numHeads, 0, headDim]).ort_tensor;
  const emptyPastInputs = {};
  const decKeyNames = [];
  const decValNames = [];
  const encKeyNames = [];
  const encValNames = [];
  const outDecKeyNames = [];
  const outDecValNames = [];
  const outEncKeyNames = [];
  const outEncValNames = [];
  for (let i = 0; i < numLayers; i++) {
    const dk = `past_key_values.${i}.decoder.key`;
    const dv = `past_key_values.${i}.decoder.value`;
    const ek = `past_key_values.${i}.encoder.key`;
    const ev = `past_key_values.${i}.encoder.value`;
    decKeyNames.push(dk);
    decValNames.push(dv);
    encKeyNames.push(ek);
    encValNames.push(ev);
    outDecKeyNames.push(`present.${i}.decoder.key`);
    outDecValNames.push(`present.${i}.decoder.value`);
    outEncKeyNames.push(`present.${i}.encoder.key`);
    outEncValNames.push(`present.${i}.encoder.value`);
    emptyPastInputs[dk] = emptyPast;
    emptyPastInputs[dv] = emptyPast;
    emptyPastInputs[ek] = emptyPast;
    emptyPastInputs[ev] = emptyPast;
  }
  const decOutNames = ['logits', ...outDecKeyNames, ...outDecValNames];
  const prefillOutNames = ['logits', ...outDecKeyNames, ...outDecValNames, ...outEncKeyNames, ...outEncValNames];
  const sotTensor = new Tensor('int64', BigInt64Array.of(BigInt(sotId)), [1, 1]).ort_tensor;

  return {
    encSession,
    decSession,
    numLayers,
    vocabSize,
    eosId,
    sotId,
    transcribeId,
    noTimestampsId,
    allLangIds,
    suppressTokens,
    beginSuppressTokens,
    useCacheFalse,
    useCacheTrue,
    emptyPastInputs,
    decKeyNames,
    decValNames,
    encKeyNames,
    encValNames,
    outDecKeyNames,
    outDecValNames,
    outEncKeyNames,
    outEncValNames,
    decOutNames,
    prefillOutNames,
    sotTensor,
  };
}

export function warmRecognition() {
  recognition ??= Promise.all([transformers(), loadModel('automatic-speech-recognition', speechModel)])
    .then(([{ Tensor }, speech]) => {
      if (!speech.model.forward_params.includes('encoder_outputs')) {
        speech.model.forward_params.push('encoder_outputs');
      }
      speech._fast = buildDecoderRuntime(speech, Tensor);
      speech._mel = createIncrementalMelExtractor(speech.processor?.feature_extractor?.config?.mel_filters);
      return speech;
    })
    .catch(error => {
      recognition = undefined;
      throw error;
    });
  return recognition;
}

function probAt(data, offset, len, targetIdx) {
  const targetVal = data[offset + targetIdx];
  let peak = -Infinity;
  for (let i = 0; i < len; i++) {
    const v = data[offset + i];
    if (v > peak) peak = v;
  }
  if (!Number.isFinite(peak)) return 0;
  const cutoff = peak - 18;
  if (targetVal <= cutoff) return 0;
  let total = 0;
  for (let i = 0; i < len; i++) {
    const v = data[offset + i];
    if (v > cutoff) total += Math.exp(v - peak);
  }
  return Math.exp(targetVal - peak) / total;
}

function fastArgmaxLogProb(data, offset, len, isFirst, rt, generated) {
  const suppress = rt.suppressTokens;
  for (let i = 0; i < suppress.length; i++) data[offset + suppress[i]] = -Infinity;
  if (isFirst) {
    const begin = rt.beginSuppressTokens;
    for (let i = 0; i < begin.length; i++) data[offset + begin[i]] = -Infinity;
  }
  for (let i = rt.eosId + 1; i < len; i++) data[offset + i] = -Infinity;

  // Prevent Whisper greedy decoding from wrapping back to t=0 and repeating phrases 2-3x:
  // 1) Block exact repeated 3-grams (no_repeat_ngram_size = 3)
  // 2) Penalize immediate 1-token stutter or restarting generated[0] right after punctuation
  if (generated?.length >= 1) {
    const n = generated.length;
    const prev1 = generated[n - 1];
    if (prev1 >= 0 && prev1 < rt.eosId) {
      data[offset + prev1] -= 3.0;
    }
    if (n >= 2) {
      const prev2 = generated[n - 2];
      const firstTok = generated[0];
      if (firstTok >= 0 && firstTok < rt.eosId && (n === 2 || prev1 < 256)) {
        data[offset + firstTok] -= 2.8;
      }
      if (n >= 3) {
        for (let k = 0; k <= n - 3; k++) {
          if (generated[k] === prev2 && generated[k + 1] === prev1) {
            const banned = generated[k + 2];
            if (banned >= 0 && banned < rt.eosId) data[offset + banned] = -Infinity;
          }
        }
      }
    }
  }

  let bestIdx = 0;
  let bestVal = data[offset];
  for (let i = 1; i < len; i++) {
    const v = data[offset + i];
    if (v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }
  if (!Number.isFinite(bestVal)) return { token: rt.eosId, logProb: -10 };
  const cutoff = bestVal - 18;
  let sumExp = 0;
  for (let i = 0; i < len; i++) {
    const v = data[offset + i];
    if (v > cutoff) sumExp += Math.exp(v - bestVal);
  }
  return { token: bestIdx, logProb: -Math.log(sumExp) };
}

function disposeDecStep(stepOut, rt) {
  if (!stepOut) return;
  stepOut.logits?.dispose?.();
  for (let i = 0; i < rt.numLayers; i++) {
    stepOut[rt.outDecKeyNames[i]]?.dispose?.();
    stepOut[rt.outDecValNames[i]]?.dispose?.();
  }
}

function disposePrefill(prefillOut, rt) {
  if (!prefillOut) return;
  disposeDecStep(prefillOut, rt);
  for (let i = 0; i < rt.numLayers; i++) {
    prefillOut[rt.outEncKeyNames[i]]?.dispose?.();
    prefillOut[rt.outEncValNames[i]]?.dispose?.();
  }
}

export function hasTokenLoop(generated) {
  const n = generated.length;
  if (n < 6) return 0;
  for (let span = 1; span <= 8 && span * 3 <= n; span++) {
    let match = true;
    for (let j = 0; j < span; j++) {
      const token = generated[n - 1 - j];
      if (generated[n - 1 - span - j] !== token || generated[n - 1 - 2 * span - j] !== token) {
        match = false;
        break;
      }
    }
    if (match) return span;
  }
  for (let span = 5; span <= 16 && span * 2 <= n; span++) {
    let match = true;
    for (let j = 0; j < span; j++) {
      if (generated[n - 1 - j] !== generated[n - 1 - span - j]) {
        match = false;
        break;
      }
    }
    if (match) return span;
  }
  return 0;
}

export function cleanTranscript(text) {
  if (/[♪♫]/u.test(text) || /^\s*(?:\[[^\[\]]+\]|\([^()]+\))\s*[.!?]?\s*$/u.test(text)) return '';
  const words = text
    .replace(nonSpeechCue, (cue, square, round) =>
      noiseWords.test((square ?? round).replaceAll('_', ' ').trim()) ? ' ' : cue,
    )
    .replace(trailingWatermark, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (/^(?:[uú]h+|um+|m+h*m+|ah+|eh+)[.!?…]*$/iu.test(words)) return '';
  if (boilerplateHallucination.test(words)) return '';
  const collapsed = collapseRepeatedPhrases(words);
  if (boilerplateHallucination.test(collapsed)) return '';
  return /[\p{L}\p{N}]/u.test(collapsed) ? collapsed : '';
}

function normalized(text) {
  return text.toLowerCase().replace(/[¿¡.!?,…]/gu, '').trim();
}

function preserveCase(source, replacement) {
  return source[0] === source[0].toUpperCase()
    ? replacement[0].toUpperCase() + replacement.slice(1)
    : replacement;
}

export function correctSpanish(text) {
  // Correct unambiguous Spanish ASR splits, homophones, and mergers from Whisper Base q8.
  let out = text
    // Split / misheard "Hola" ("o la", "Oh la", "Oh, la", "Ola", "Hóla", "Holla") at start or standalone
    .replace(/^(?:¡)?(?:o\s+la|oh[,]?\s+la|[oó]la|h[oó]la|holla)(?=[.!?,;:\s]|$)/iu, word => {
      const prefix = word.startsWith('¡') ? '¡' : '';
      return prefix + 'Hola';
    })
    .replace(/^(?:a\s+di[oó]s|adios)(?=[.!?,;:\s]|$)/iu, 'Adiós')
    .replace(/\b(?:asta\s+luego|astaluego)\b/giu, word => preserveCase(word, 'hasta luego'))
    .replace(/\bmentiendes\b/giu, word => preserveCase(word, 'me entiendes'))
    .replace(/\bintiendes\b/giu, word => preserveCase(word, 'entiendes'))
    .replace(/\bno\s+in\s*tiendo\b/giu, word => preserveCase(word, 'no entiendo'))
    .replace(/\bprovador(es)?\b/giu, (word, plural = '') => preserveCase(word, 'probador' + plural))
    .replace(/\bresibo(s)?\b/giu, (word, plural = '') => preserveCase(word, 'recibo' + plural))
    .replace(/\bdevolber\b/giu, word => preserveCase(word, 'devolver'))
    .replace(/\bc(?:anbi|amvi)ar\b/giu, word => preserveCase(word, 'cambiar'))
    .replace(/\btargeta(s)?\b/giu, (word, plural = '') => preserveCase(word, 'tarjeta' + plural))
    .replace(/\befetivo\b/giu, word => preserveCase(word, 'efectivo'))
    .replace(/\bdesquento(s)?\b/giu, (word, plural = '') => preserveCase(word, 'descuento' + plural))
    .replace(/\b(el|los|un|al)\s+bano(s)?\b/giu, (_, art, plural = '') => `${art} baño${plural}`)
    .replace(/\bnesesito\b/giu, word => preserveCase(word, 'necesito'))
    .replace(/\b(?:porfavor|por\s+fa\s+vor|porfa|por\s+fa)\b/giu, word => preserveCase(word, 'por favor'))
    .replace(/\b(?:denada|de\s+na\s+da)\b/giu, word => preserveCase(word, 'de nada'))
    .replace(/\b(?:grasias|gra\s+cias)\b/giu, word => preserveCase(word, 'gracias'))
    .replace(/\bmucha\s+gracias\b/giu, word => preserveCase(word, 'muchas gracias'))
    .replace(/\b(?:disqulpe|dis\s+culpe)\b/giu, word => preserveCase(word, 'disculpe'))
    .replace(/\bper\s+d[oó]n\b/giu, word => preserveCase(word, 'perdón'))
    .replace(/\bconpermiso\b/giu, word => preserveCase(word, 'con permiso'))
    .replace(/\bbueno\s+d[ií]as\b/giu, word => preserveCase(word, 'buenos días'))
    .replace(/\bbuenos\s+d[ií]a\b/giu, word => preserveCase(word, 'buenos días'))
    .replace(/\bbuena\s+tardes\b/giu, word => preserveCase(word, 'buenas tardes'))
    .replace(/\bbuena\s+noches\b/giu, word => preserveCase(word, 'buenas noches'))
    .replace(/\b(?:estabien|ta\s+bien)\b/giu, word => preserveCase(word, 'está bien'))
    .replace(/\bmuybien\b/giu, word => preserveCase(word, 'muy bien'))
    .replace(/\btodobien\b/giu, word => preserveCase(word, 'todo bien'))
    .replace(/\bunmomento\b/giu, word => preserveCase(word, 'un momento'))
    .replace(/\bporsupuesto\b/giu, word => preserveCase(word, 'por supuesto'))
    .replace(/\bno\s+ai\s+problema\b/giu, word => preserveCase(word, 'no hay problema'))
    .replace(/\bcu[aá]nto\s+bale\b/giu, word => preserveCase(word, 'cuánto vale'))
    .replace(/\bquiero\s+saver\b/giu, word => preserveCase(word, 'quiero saber'))
    .replace(/\bestasionar(me|se)?\b/giu, (word, suf = '') => preserveCase(word, 'estacionar' + suf))
    .replace(/\bestasionamiento\b/giu, word => preserveCase(word, 'estacionamiento'))
    .replace(/\bidentificasion\b/giu, word => preserveCase(word, 'identificación'))
    .replace(/\bhabitasion(es)?\b/giu, (word, suf = '') => preserveCase(word, 'habitación' + (suf ? 'es' : '')))
    .replace(/\binformasion\b/giu, word => preserveCase(word, 'información'))
    .replace(/\bfarmasia(s)?\b/giu, (word, suf = '') => preserveCase(word, 'farmacia' + suf))
    .replace(/\bmedisina(s)?\b/giu, (word, suf = '') => preserveCase(word, 'medicina' + suf))
    .replace(/\bemergensia(s)?\b/giu, (word, suf = '') => preserveCase(word, 'emergencia' + suf));

  // Standalone unaccented "Si" -> "Sí" so Bergamot translates "Yes." instead of "If."
  if (/^si([.!?]*)$/iu.test(out)) {
    out = out.replace(/^si/iu, m => (m[0] === 'S' ? 'Sí' : 'sí'));
  }
  return out;
}

export function correctEnglish(text) {
  return text
    .replace(/^(?:hel\s+lo|he\s+lo|hullo)(?=[.!?,;:\s]|$)/iu, 'Hello')
    .replace(/\b(?:tank\s+you|thankyou)\b/giu, word => preserveCase(word, 'thank you'))
    .replace(/\b(?:ex\s+cuse\s+me|scuse\s+me)\b/giu, word => preserveCase(word, 'excuse me'))
    .replace(/\bbath\s+room(s)?\b/giu, (word, p = '') => preserveCase(word, 'bathroom' + p))
    .replace(/\brest\s+room(s)?\b/giu, (word, p = '') => preserveCase(word, 'restroom' + p))
    .replace(/\bfittingroom(s)?\b/giu, (word, p = '') => preserveCase(word, 'fitting room' + p))
    .replace(/\byour\s+welcome\b/giu, word => preserveCase(word, "you're welcome"));
}

export function repairByLanguage(text, language) {
  return language === 'es' ? correctSpanish(text) : correctEnglish(text);
}

/**
 * Prepends 240 ms of clean zero-padded lead-in silence with an 8 ms raised-cosine fade-in,
 * preventing Whisper's Conv1D edge reflection from smearing initial phonemes ("Hola" -> "o la")
 * while keeping every streaming slice a bit-exact prefix extension for incremental mel caching.
 */
export function padAudioForWhisper(samples) {
  if (!samples?.length) return samples;
  if (samples.length > 440000) return samples;

  const leadPad = 3840; // 240 ms @ 16 kHz
  const out = new Float32Array(leadPad + samples.length);
  out.set(samples, leadPad);
  // 8 ms raised-cosine fade-in at splice so zero-to-room-floor transition has no click
  const fade = Math.min(128, samples.length);
  for (let i = 0; i < fade; i++) {
    out[leadPad + i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fade));
  }
  return out;
}

export function hasRepeatedPhrase(text, shortClip) {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  for (let size = 1; size <= 10 && size * 3 <= words.length; size++) {
    const phrase = words.slice(-size).join(' ');
    if (words.slice(-2 * size, -size).join(' ') === phrase
      && words.slice(-3 * size, -2 * size).join(' ') === phrase) return true;
  }
  if (!shortClip || words.length < 6 || words.length % 2) return false;
  const half = words.length / 2;
  return words.slice(0, half).join(' ') === words.slice(half).join(' ');
}

const spanishDiacritics = /[¿¡ñáéíóúü]/gu;
const spanishMarkersGlobal = new RegExp(spanishMarkers.source, 'giu');
const englishMarkersGlobal = new RegExp(englishMarkers.source, 'giu');
const englishContraction = /\b(?:i'm|i'd|i'll|i've|you're|we're|they're|it's|that's|what's|where's|how's|there's|don't|doesn't|didn't|can't|couldn't|won't|wouldn't|isn't|aren't|wasn't)\b/giu;

export function languageEvidence(text, language) {
  if (!text) return 0;
  if (language === 'es') {
    const diacritics = text.match(spanishDiacritics)?.length ?? 0;
    const hits = (text.match(spanishMarkersGlobal)?.length ?? 0) + (diacritics ? 1 : 0);
    if (!hits) return 0;
    return hits >= 4 ? .56 : hits === 3 ? .46 : hits === 2 ? .35 : .24;
  }
  const contractions = text.match(englishContraction)?.length ?? 0;
  const hits = (text.match(englishMarkersGlobal)?.length ?? 0) + contractions;
  if (!hits) return 0;
  return hits >= 4 ? .56 : hits === 3 ? .46 : hits === 2 ? .35 : .24;
}

export async function recognize(
  samples,
  { isStale, onText, sourceLanguage, expectedLanguage, draftTokens, draftLanguage, isFinalCandidate } = {},
) {
  const [lib, speech] = await Promise.all([transformers(), warmRecognition()]);
  const framed = padAudioForWhisper(samples);
  const isLivePreview = Boolean(isStale) && !isFinalCandidate;
  // Crucial Whisper attention-sink preservation:
  // Whisper's encoder & decoder cross-attention were trained on 30s windows full of trailing silent
  // attention sinks. Truncating below 8s-12s starves P(<|endoftext|>) (causing 2-3x phrase repeats)
  // and distorts <|startoftranscript|> EN/ES language logits.
  // Mel extraction skips zero-padded frames in O(1), so 8s (live) / 12s (final) stays fast and crisp.
  const initialPadding = isLivePreview
    ? Math.max(64000, 128000 - framed.length)
    : Math.max(96000, 192000 - framed.length);
  return recognizeAudio(
    framed,
    {
      isStale,
      onText,
      sourceLanguage,
      expectedLanguage,
      draftTokens,
      draftLanguage,
      isFinalCandidate,
      rawSampleCount: samples?.length ?? framed.length,
    },
    lib,
    speech,
    initialPadding,
    true,
  );
}

async function recognizeAudio(
  samples,
  { isStale, onText, sourceLanguage, expectedLanguage, draftTokens, draftLanguage, isFinalCandidate, rawSampleCount },
  lib,
  speech,
  padding,
  isInitial,
) {
  const { Tensor } = lib;
  const rt = speech._fast;
  if (isStale?.()) return;

  const actualSamples = rawSampleCount ?? samples.length;
  const isLivePreview = Boolean(isStale) && !isFinalCandidate;

  // Snap encoder input length to 3 fixed buckets (8s / 12s / 30s) instead of arbitrary frame counts
  // so ONNX Runtime never fragments WASM memory across dozens of distinct input shapes on iOS Safari.
  const targetSamples = samples.length + padding;
  const maxLength = shortEncoder
    ? (targetSamples <= 128000 ? 128000 : targetSamples <= 192000 ? 192000 : 480000)
    : 480000;
  const inputTensor = speech._mel
    ? speech._mel(samples, maxLength, Tensor).ort_tensor
    : (await speech.processor.feature_extractor(samples, { max_length: maxLength })).input_features.ort_tensor;
  if (isStale?.()) {
    inputTensor?.dispose?.();
    return;
  }

  let encoded;
  try {
    encoded = await rt.encSession.run(
      { input_features: inputTensor }, ['last_hidden_state'],
    );
  } finally {
    inputTensor?.dispose?.();
  }
  const encHidden = encoded.last_hidden_state;
  let prefillOut;
  let retryPadding = 0;
  const safeDraft = Array.isArray(draftTokens) && draftTokens.length
    ? draftTokens.slice(0, 56)
    : undefined;

  try {
    if (isStale?.()) return;

    const speechSec = actualSamples / 16000;
    const maxTokens = isLivePreview
      ? Math.min(48, Math.max(8, Math.ceil(speechSec * 8.5) + 5))
      : Math.min(112, Math.max(10, Math.ceil(speechSec * 9.5) + 7));
    const shortReplyClip = actualSamples <= 32000;

    // Fast path when spoken language is fixed or locked: single prefill with optional self-speculative draft tokens.
    if (sourceLanguage) {
      const draft = (!draftLanguage || draftLanguage === sourceLanguage) ? safeDraft : undefined;
      const prompt = draft?.length
        ? [rt.sotId, languageIds[sourceLanguage], rt.transcribeId, rt.noTimestampsId, ...draft]
        : [rt.sotId, languageIds[sourceLanguage], rt.transcribeId, rt.noTimestampsId];
      const promptTensor = new Tensor('int64', BigInt64Array.from(prompt, BigInt), [1, prompt.length]).ort_tensor;
      try {
        prefillOut = await rt.decSession.run({
          input_ids: promptTensor,
          encoder_hidden_states: encHidden,
          ...rt.emptyPastInputs,
          use_cache_branch: rt.useCacheFalse,
        }, rt.prefillOutNames);
      } finally {
        promptTensor.dispose?.();
      }
      if (isStale?.()) return;

      const noSpeech = probAt(prefillOut.logits.data, 0, rt.vocabSize, noSpeechId);
      const shortReply = shortReplyClip && noSpeech < .55;
      const canRetryShort = shortEncoder && !isLivePreview && shortReply && isInitial;
      if (noSpeech > .95) {
        if (canRetryShort) retryPadding = 192000;
        else return undefined;
      } else {
        let seedTokens = [];
        let seedLogProbs = [];
        let firstOffset = 3 * rt.vocabSize;
        let finishedEarly = false;

        if (draft?.length) {
          const verified = verifySpeculativeBatch(
            prefillOut.logits.data, 3, draft, maxTokens, rt,
          );
          seedTokens = verified.tokens;
          seedLogProbs = verified.logProbs;
          finishedEarly = verified.finished;
          if (!verified.allMatched && !finishedEarly) {
            disposePrefill(prefillOut, rt);
            prefillOut = undefined;
            const resyncPrompt = [
              rt.sotId, languageIds[sourceLanguage], rt.transcribeId, rt.noTimestampsId, ...seedTokens,
            ];
            const resyncTensor = new Tensor(
              'int64', BigInt64Array.from(resyncPrompt, BigInt), [1, resyncPrompt.length],
            ).ort_tensor;
            try {
              prefillOut = await rt.decSession.run({
                input_ids: resyncTensor,
                encoder_hidden_states: encHidden,
                ...rt.emptyPastInputs,
                use_cache_branch: rt.useCacheFalse,
              }, rt.prefillOutNames);
            } finally {
              resyncTensor.dispose?.();
            }
            if (isStale?.()) return;
          }
          firstOffset = (3 + seedTokens.length) * rt.vocabSize;
        }

        const selected = await decodeContinuation(
          encHidden, prefillOut, prefillOut, firstOffset, sourceLanguage,
          maxTokens, shortReply, noSpeech, onText, false, seedTokens, seedLogProbs, finishedEarly,
        );
        if (isStale?.()) return;
        const outcome = finalizeSelection(selected, undefined, Infinity, noSpeech, shortReply, false, canRetryShort, Infinity);
        if (outcome?.retryPadding) retryPadding = outcome.retryPadding;
        else return outcome;
      }
    } else {
      // Auto-detect path: single SOT prefill computes both language logits AND reusable encoder KV cache.
      prefillOut = await rt.decSession.run({
        input_ids: rt.sotTensor,
        encoder_hidden_states: encHidden,
        ...rt.emptyPastInputs,
        use_cache_branch: rt.useCacheFalse,
      }, rt.prefillOutNames);
      if (isStale?.()) return;

      const sotLogits = prefillOut.logits.data;
      const englishScore = sotLogits[languageIds.en];
      const spanishScore = sotLogits[languageIds.es];
      let langPeak = -Infinity;
      for (let i = 0; i < rt.allLangIds.length; i++) {
        const v = sotLogits[rt.allLangIds[i]];
        if (v > langPeak) langPeak = v;
      }
      let langTotal = 0;
      for (let i = 0; i < rt.allLangIds.length; i++) {
        const v = sotLogits[rt.allLangIds[i]];
        if (v > langPeak - 18) langTotal += Math.exp(v - langPeak);
      }
      const supportedLanguage = (Math.exp(englishScore - langPeak) + Math.exp(spanishScore - langPeak)) / langTotal;
      const noSpeech = probAt(sotLogits, 0, rt.vocabSize, noSpeechId);
      const shortReply = shortReplyClip && noSpeech < .55;
      const canRetryShort = shortEncoder && !isLivePreview && shortReply && isInitial;

      if (supportedLanguage < (shortReply ? .05 : .10) || noSpeech > .95) {
        if (canRetryShort) retryPadding = 192000;
        else return undefined;
      } else {
        // With 8s-12s attention-sink padding restored, Whisper's language head is well-calibrated;
        // apply only a gentle short-clip prior nudge so neither English nor Spanish dominates unfairly.
        const spanishPrior = actualSamples < 28800 ? 0.28 : 0.12;
        const adjustedSpanish = spanishScore + spanishPrior;
        const language = adjustedSpanish > englishScore ? 'es' : 'en';
        const otherLanguage = language === 'en' ? 'es' : 'en';
        const margin = Math.abs(englishScore - adjustedSpanish);
        const weakShortReply = shortReply && supportedLanguage < .5;
        const brief = actualSamples <= 36000;
        const holdStreamUntilVerified = margin < 2.2 || weakShortReply;

        const primaryDraft = (!draftLanguage || draftLanguage === language) ? safeDraft : undefined;
        const primary = await decodeFromSot(
          encHidden, prefillOut, language, maxTokens, shortReply, noSpeech,
          !holdStreamUntilVerified ? onText : undefined, primaryDraft,
        );
        if (isStale?.()) return;

        // Reusing encoder KV cache makes dual-decoding fast (~20-30 ms):
        // verify both EN & ES on final turns, final candidates, AND ambiguous live previews!
        const primaryRepaired = repairByLanguage(primary.text, language);
        const ownEv = languageEvidence(primaryRepaired, language);
        const otherEv = languageEvidence(primaryRepaired, otherLanguage);
        const needsAlternative = noSpeech < .86 && (
          isLivePreview
            ? (margin < 1.85 || primary.confidence < .60 || !primaryRepaired || otherEv > ownEv)
            : (holdStreamUntilVerified || margin < 3.4 || primary.confidence < .76 || !primaryRepaired || primary.repeated || ownEv <= 0 || otherEv > 0)
        );

        let selected = primary;
        let runnerUp;
        let rankGap = Infinity;
        if (needsAlternative) {
          const altMaxTokens = isLivePreview
            ? Math.min(maxTokens, 16)
            : (brief ? Math.min(maxTokens, 24) : maxTokens);
          const alternative = await decodeFromSot(
            encHidden, prefillOut, otherLanguage, altMaxTokens, shortReply, noSpeech, undefined, undefined,
          );
          if (isStale?.()) return;
          const rank = ({ text, language: lang, confidence, repeated }) => {
            if (!text || repeated) return -Infinity;
            const cleaned = repairByLanguage(text, lang);
            const other = lang === 'en' ? 'es' : 'en';
            const stutter = /^([a-z])[.,]?(?:\s+\1[.,]?)+$/iu.test(cleaned);
            const acousticDelta = lang === 'es' ? (adjustedSpanish - englishScore) : (englishScore - adjustedSpanish);
            const acousticBonus = Math.max(-0.52, Math.min(0.52, acousticDelta * 0.18));
            const continuityBonus = (expectedLanguage && lang === expectedLanguage && margin < 2.0) ? .18 : 0;
            return Math.log(Math.max(.005, confidence)) * 1.15
              + acousticBonus
              + languageEvidence(cleaned, lang) * 1.30
              - languageEvidence(cleaned, other) * 1.10
              + continuityBonus
              - (stutter ? .80 : 0);
          };
          const primaryRank = rank(primary);
          const alternativeRank = rank(alternative);
          if (alternativeRank > primaryRank) {
            selected = alternative;
            runnerUp = primary;
          } else {
            runnerUp = alternative;
          }
          if (Number.isFinite(primaryRank) && Number.isFinite(alternativeRank)) {
            rankGap = Math.abs(primaryRank - alternativeRank);
          }
        }

        const outcome = finalizeSelection(selected, runnerUp, rankGap, noSpeech, shortReply, weakShortReply, canRetryShort, margin);
        if (outcome?.retryPadding) retryPadding = outcome.retryPadding;
        else {
          if (holdStreamUntilVerified && onText && outcome?.text && !isStale?.()) {
            onText({ text: outcome.text, language: outcome.language });
          }
          return outcome;
        }
      }
    }
  } finally {
    disposePrefill(prefillOut, rt);
    encHidden?.dispose?.();
  }

  if (retryPadding) {
    return recognizeAudio(
      samples,
      { sourceLanguage, expectedLanguage, rawSampleCount: actualSamples },
      lib,
      speech,
      retryPadding,
      false,
    );
  }

  function verifySpeculativeBatch(logitsData, basePos, draft, maxTokens, rt) {
    const tokens = [];
    const logProbs = [];
    const limit = Math.min(draft.length, maxTokens);
    for (let i = 0; i < limit; i++) {
      const { token, logProb } = fastArgmaxLogProb(
        logitsData, (basePos + i) * rt.vocabSize, rt.vocabSize, i === 0, rt, tokens,
      );
      if (token === rt.eosId) {
        return { tokens, logProbs, allMatched: false, finished: true };
      }
      tokens.push(token);
      logProbs.push(logProb);
      if (hasTokenLoop(tokens) || tokens.length >= maxTokens) {
        return { tokens, logProbs, allMatched: false, finished: true };
      }
      if (token !== draft[i]) {
        return { tokens, logProbs, allMatched: false, finished: false };
      }
    }
    return { tokens, logProbs, allMatched: true, finished: tokens.length >= maxTokens };
  }

  function finalizeSelection(selected, runnerUp, rankGap, noSpeech, shortReply, weakShortReply, canRetryShort, margin) {
    const garbled = /^([b-hj-z])(?:[.,]?\s+\1)*[.,]?$/iu.test(selected.text);
    if (canRetryShort && (!selected.text || selected.repeated || garbled)) {
      return { retryPadding: 192000 };
    }
    if (selected.repeated && !shortReply && !isLivePreview && shortEncoder
      && isInitial && actualSamples < 160000) {
      return { retryPadding: 192000 };
    }
    if (!selected.text || selected.repeated || (garbled && weakShortReply && !sourceLanguage)
      || (noSpeech > .72 && selected.confidence < .42)) return;

    const phrase = normalized(selected.text);
    // Reject phantom Whisper hallucinations ("Thank you.", "Gracias.", "Bye.") on brief coughs/bumps.
    if (actualSamples < 22000 && noSpeech > .58 && selected.confidence < .52
      && /^(?:thank you|thanks|gracias|you|bye)$/iu.test(phrase)) {
      return;
    }

    const isSharedReply = /^(?:no|ok|okay|oh|ah|eh)$/u.test(phrase);
    const languageFromWords = /^(?:yes|yeah|yep|nope|sure|of course|thanks|thank you|thank you very much|thank you so much|you're welcome|no worries|no problem|all set|you're all set|got it|gotcha|sounds good|alright|all right|hello|hel lo|he lo|hi|good morning|good afternoon|good evening|goodbye|bye|excuse me|pardon|pardon me|sorry|please|one moment|just a moment|just a second|hang on|hold on|for here|to go|for here or to go|cash or card|debit or credit)$/u.test(phrase) ? 'en'
      : /^(?:sí|si|o la|oh la|ola|óla|hóla|holla|hola|gracias|muchas gracias|mil gracias|de nada|con gusto|con mucho gusto|para servirle|no pasa nada|no se preocupe|por favor|con permiso|perdón|disculpe|disculpa|buenos días|buen día|buenas tardes|buenas noches|adiós|a dios|hasta luego|igualmente|claro|claro que sí|por supuesto|cómo no|perfecto|está bien|de acuerdo|listo|todo listo|ya quedó|ahorita|ahorita vengo|sale|sale pues|ándale|andale|órale|orale|dime|dígame|un momento|para llevar|para comer aquí|(?:me )?(?:entiendes|intiendes)|mentiendes|entiendo|no entiendo|mande)$/u.test(phrase) ? 'es'
      : (isSharedReply && expectedLanguage && margin < 1.85 ? expectedLanguage : selected.language);
    const detected = sourceLanguage ?? languageFromWords;
    const text = repairByLanguage(selected.text, detected);
    const knownWord = languageEvidence(text, detected) > 0 || /^(?:yes|yeah|sí|no|ok|okay|thanks|thank you)$/u.test(phrase);
    const differentReading = runnerUp?.text && !runnerUp.repeated
      && normalized(runnerUp.text) !== phrase && runnerUp.language !== detected;
    const brief = actualSamples <= 24000;
    // Hands-free counter resolution: never block conversation with a tap-to-confirm modal.
    // Use turn-alternation context + lexical evidence to pick the stronger reading, or drop pure noise.
    if (!sourceLanguage && !isLivePreview && brief) {
      if (!knownWord && selected.confidence < .34) return;
      if (differentReading && rankGap < .34) {
        const runnerText = repairByLanguage(runnerUp.text, runnerUp.language);
        const runnerKnown = languageEvidence(runnerText, runnerUp.language) > 0;
        if (
          expectedLanguage === runnerUp.language
          && (runnerKnown || (!knownWord && runnerUp.confidence >= .40))
        ) {
          return {
            text: runnerText,
            language: runnerUp.language,
            confidence: runnerUp.confidence,
            margin,
            tokens: runnerUp.tokens,
            confident: false,
          };
        }
        if (!knownWord && !runnerKnown && selected.confidence < .44) return;
      }
    }
    return {
      text,
      language: detected,
      confidence: selected.confidence,
      margin,
      tokens: selected.tokens,
      confident: !selected.repeated && selected.confidence >= .70 && (Boolean(sourceLanguage) || margin >= 1.9) && knownWord,
    };
  }

  async function runFromSotCache(encHidden, sotOut, prompt) {
    const promptTensor = new Tensor('int64', BigInt64Array.from(prompt, BigInt), [1, prompt.length]).ort_tensor;
    const feeds = {
      input_ids: promptTensor,
      encoder_hidden_states: encHidden,
      use_cache_branch: rt.useCacheTrue,
    };
    for (let i = 0; i < rt.numLayers; i++) {
      feeds[rt.decKeyNames[i]] = sotOut[rt.outDecKeyNames[i]];
      feeds[rt.decValNames[i]] = sotOut[rt.outDecValNames[i]];
      feeds[rt.encKeyNames[i]] = sotOut[rt.outEncKeyNames[i]];
      feeds[rt.encValNames[i]] = sotOut[rt.outEncValNames[i]];
    }
    try {
      return await rt.decSession.run(feeds, rt.decOutNames);
    } finally {
      promptTensor.dispose?.();
    }
  }

  async function decodeFromSot(encHidden, sotOut, language, maxTokens, shortReply, noSpeech, publish, draft) {
    const basePrompt = [languageIds[language], rt.transcribeId, rt.noTimestampsId];
    let stepOut = await runFromSotCache(
      encHidden, sotOut, draft?.length ? [...basePrompt, ...draft] : basePrompt,
    );
    let seedTokens = [];
    let seedLogProbs = [];
    let firstOffset = 2 * rt.vocabSize;
    let finishedEarly = false;

    if (draft?.length) {
      if (isStale?.()) {
        disposeDecStep(stepOut, rt);
        return { text: '', language, confidence: 0, repeated: false, tokens: [] };
      }
      const verified = verifySpeculativeBatch(stepOut.logits.data, 2, draft, maxTokens, rt);
      seedTokens = verified.tokens;
      seedLogProbs = verified.logProbs;
      finishedEarly = verified.finished;
      if (!verified.allMatched && !finishedEarly) {
        disposeDecStep(stepOut, rt);
        stepOut = await runFromSotCache(encHidden, sotOut, [...basePrompt, ...seedTokens]);
      }
      firstOffset = (2 + seedTokens.length) * rt.vocabSize;
    }

    return decodeContinuation(
      encHidden, sotOut, stepOut, firstOffset, language,
      maxTokens, shortReply, noSpeech, publish, true, seedTokens, seedLogProbs, finishedEarly,
    );
  }

  async function decodeContinuation(
    encHidden, encKvSource, initialOut, firstOffset, language,
    maxTokens, shortReply, noSpeech, publish, ownsInitialOut,
    seedTokens = [], seedLogProbs = [], finishedEarly = false,
  ) {
    let stepOut = initialOut;
    let ownsStepOut = ownsInitialOut;
    const generated = [...seedTokens];
    const tokenLogProbs = [...seedLogProbs];
    let loopSpan = hasTokenLoop(generated);
    let lastPublished = '';
    let tokensSinceEmit = 0;
    const canStream = Boolean(publish && noSpeech < (isLivePreview ? .80 : .62));

    const trimWraparoundIfRepeated = () => {
      if (generated.length < 3) return false;
      const raw = speech.tokenizer.decode(generated, { skip_special_tokens: true }).replace(/\s+/gu, ' ').trim();
      if (!raw) return false;
      const collapsed = collapseRepeatedPhrases(raw);
      const normCol = normalized(collapsed);
      const normRaw = normalized(raw);
      if (!collapsed || raw.length < collapsed.length + 3 || normRaw === normCol) return false;
      const rawWordCount = normRaw.split(/\s+/u).filter(Boolean).length;
      const colWordCount = normCol.split(/\s+/u).filter(Boolean).length;
      // Require either a 1-word whole-utterance repeat ("Hola. Hola.") or 2+ repeated words before halting decode,
      // so a real second sentence ("How much is this? How about that?") isn't halted on its first word.
      if (colWordCount >= 2 && rawWordCount < colWordCount + 2 && !/[.!?]$/u.test(raw)) return false;
      for (let k = generated.length - 1; k >= 1; k--) {
        const sub = speech.tokenizer.decode(generated.slice(0, k), { skip_special_tokens: true }).replace(/\s+/gu, ' ').trim();
        if (sub === collapsed || (normalized(sub) === normCol && sub.length <= collapsed.length + 1)) {
          generated.length = k;
          tokenLogProbs.length = k;
          return true;
        }
      }
      return false;
    };

    const emitPartial = (force = false) => {
      if (!canStream || !generated.length) return;
      if (!force && generated.length > 1 && ++tokensSinceEmit < 2) return;
      tokensSinceEmit = 0;
      const partial = cleanTranscript(speech.tokenizer.decode(generated, { skip_special_tokens: true }));
      if (partial) {
        const repaired = repairByLanguage(partial, language);
        if (repaired && repaired !== lastPublished) {
          lastPublished = repaired;
          publish({ text: repaired, language });
        }
      }
    };

    try {
      emitPartial(true);

      if (!finishedEarly && !loopSpan && generated.length < maxTokens) {
        let { token, logProb } = fastArgmaxLogProb(
          stepOut.logits.data, firstOffset, rt.vocabSize, generated.length === 0, rt, generated,
        );
        const nextIdBuf = new BigInt64Array(1);
        // Pre-populate static encoder KV feeds once per utterance instead of rebuilding 27 keys every token.
        const nextFeed = {
          input_ids: null,
          encoder_hidden_states: encHidden,
          use_cache_branch: rt.useCacheTrue,
        };
        for (let i = 0; i < rt.numLayers; i++) {
          nextFeed[rt.encKeyNames[i]] = encKvSource[rt.outEncKeyNames[i]];
          nextFeed[rt.encValNames[i]] = encKvSource[rt.outEncValNames[i]];
        }

        while (token !== rt.eosId && generated.length < maxTokens) {
          if (isStale?.()) break;
          generated.push(token);
          tokenLogProbs.push(logProb);

          loopSpan = hasTokenLoop(generated);
          if (loopSpan) break;
          if (generated.length >= 4 && trimWraparoundIfRepeated()) break;

          emitPartial(false);

          const prevOut = stepOut;
          const prevOwned = ownsStepOut;
          nextIdBuf[0] = BigInt(token);
          const stepInput = new Tensor('int64', nextIdBuf, [1, 1]).ort_tensor;
          nextFeed.input_ids = stepInput;
          for (let i = 0; i < rt.numLayers; i++) {
            nextFeed[rt.decKeyNames[i]] = prevOut[rt.outDecKeyNames[i]];
            nextFeed[rt.decValNames[i]] = prevOut[rt.outDecValNames[i]];
          }
          try {
            stepOut = await rt.decSession.run(nextFeed, rt.decOutNames);
          } finally {
            stepInput.dispose?.();
          }
          ownsStepOut = true;
          if (prevOwned) disposeDecStep(prevOut, rt);

          ({ token, logProb } = fastArgmaxLogProb(stepOut.logits.data, 0, rt.vocabSize, false, rt, generated));
        }
        emitPartial(true);
      }
    } finally {
      if (ownsStepOut) disposeDecStep(stepOut, rt);
    }

    // If an utterance transcribed cleanly and then looped on trailing silence/noise,
    // recover the clean spoken prefix instead of discarding the turn.
    if (loopSpan && generated.length >= loopSpan * 3) {
      const unitStart = generated.length - loopSpan;
      const unitTokens = generated.slice(unitStart);
      const unitText = cleanTranscript(speech.tokenizer.decode(unitTokens, { skip_special_tokens: true }));
      const prefixTokens = generated.slice(0, generated.length - loopSpan * 3);
      const prefixText = prefixTokens.length
        ? cleanTranscript(speech.tokenizer.decode(prefixTokens, { skip_special_tokens: true }))
        : '';
      const wholeRepeat = !prefixText || normalized(prefixText) === normalized(unitText);
      const cleanPrefix = wholeRepeat ? (prefixText || unitText) : prefixText;
      const cleanLen = wholeRepeat ? (prefixTokens.length || loopSpan) : (prefixTokens.length + loopSpan);
      const candidateTokens = wholeRepeat ? null : generated.slice(0, cleanLen);
      const candidateText = candidateTokens
        ? cleanTranscript(speech.tokenizer.decode(candidateTokens, { skip_special_tokens: true }))
        : cleanPrefix;
      if (candidateText) {
        let firstLogConf = 0;
        for (let i = 0; i < cleanLen; i++) firstLogConf += tokenLogProbs[i];
        const firstConf = Math.exp(firstLogConf / cleanLen);
        const recoveredWords = candidateText.match(/\p{L}+/gu) ?? [];
        const recoveredGarbled = /^([b-hj-z])(?:[.,]?\s+\1)*[.,]?$/iu.test(candidateText);
        if (!recoveredGarbled && recoveredWords.length >= 1 && recoveredWords.length <= 24 && firstConf >= .55) {
          return {
            text: candidateText,
            language,
            confidence: firstConf,
            repeated: false,
            tokens: generated.slice(0, cleanLen),
          };
        }
      }
    }

    // Trim phantom low-confidence noise tail (1-3 tokens with <6% confidence after sentence punctuation).
    if (!loopSpan && generated.length >= 4) {
      for (let tail = 3; tail >= 1; tail--) {
        if (generated.length <= tail + 1) continue;
        let tailSum = 0;
        for (let i = generated.length - tail; i < generated.length; i++) tailSum += tokenLogProbs[i];
        if (tailSum / tail < -2.75) {
          const prior = speech.tokenizer.decode(generated.slice(0, -tail), { skip_special_tokens: true }).trim();
          if (/[.!?]$/u.test(prior)) {
            generated.length -= tail;
            tokenLogProbs.length -= tail;
            break;
          }
        }
      }
    }

    let logConfidence = 0;
    for (let i = 0; i < tokenLogProbs.length; i++) logConfidence += tokenLogProbs[i];
    const confidence = generated.length ? Math.exp(logConfidence / generated.length) : 0;
    const decoded = speech.tokenizer.decode(generated, { skip_special_tokens: true });
    const rawTrimmed = decoded.replace(/\s+/gu, ' ').trim();
    const text = cleanTranscript(decoded);
    const wasCollapsed = Boolean(text && rawTrimmed.length >= text.length * 1.7);
    const finalText = text ? repairByLanguage(text, language) : text;
    return {
      text: finalText,
      language,
      confidence,
      tokens: generated,
      repeated: Boolean(loopSpan) || (wasCollapsed && confidence < .52) || hasRepeatedPhrase(finalText, shortReply) || generated.length >= maxTokens,
    };
  }
}

export async function translate(text, source, target) {
  const direction = source + '-' + target;
  if (!translations.has(direction)) {
    translations.set(direction, loadModel('translation', 'Xenova/opus-mt-' + direction).catch(error => {
      translations.delete(direction);
      throw error;
    }));
  }
  const model = await translations.get(direction);
  const [result] = await model(text, { max_new_tokens: 192, num_beams: 1 });
  return result.translation_text.trim();
}

function phonemizer() {
  synthesizer ??= import(runtime.espeak).then(async ({ default: init }) => {
    const module = await init();
    return new module.eSpeakNGWorker();
  }).catch(error => {
    synthesizer = undefined;
    throw error;
  });

  return synthesizer;
}

async function getOrtSessionClass() {
  const mod = await transformers();
  if (mod.backends?.onnx?.InferenceSession) return mod.backends.onnx.InferenceSession;
  const speech = await warmRecognition();
  return speech.model.sessions.model.constructor;
}

export async function warmPhonemizer(language, voiceId) {
  const langs = Array.isArray(language) ? language : (language ? [language] : []);
  const [, Session] = await Promise.all([phonemizer(), langs.length ? getOrtSessionClass() : Promise.resolve()]);
  if (Session && langs.length) {
    for (const lang of langs) {
      await warmNaturalVoiceModel(lang, { Session, voiceId }).catch(() => {});
    }
  }
}

export async function naturalVoice(text, language, voiceId) {
  const [{ Tensor }, Session, engine] = await Promise.all([transformers(), getOrtSessionClass(), phonemizer()]);
  return synthesizeNatural(text, language, {
    Tensor, Session, phonemizer: engine, voiceId,
  });
}

export async function offlineVoice(text, language) {
  const voice = await phonemizer();
  voice.set_voice(language === 'es' ? 'es-419' : 'en-us');
  const spoken = prepareTextForSpeech(text, language);
  const chunks = [];
  let length = 0;
  voice.synthesize(spoken, samples => {
    if (samples?.length) {
      chunks.push(Float32Array.from(samples, sample => sample / 32768));
      length += samples.length;
    }
  });
  const audio = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.length;
  }
  return audio;
}
