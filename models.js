import { dataCacheName, modelRevisions, runtime } from './assets.js';
import { synthesizeNatural } from './natural-voice.js';
import { shortenEncoder } from './whisper-encoder.js';

const modelOptions = { device: 'wasm', dtype: 'q8' };
const speechModel = 'Xenova/whisper-base';
const encoderUrl = 'https://huggingface.co/' + speechModel + '/resolve/'
  + modelRevisions[speechModel] + '/onnx/encoder_model_quantized.onnx';
const languageIds = { en: 50259, es: 50262 };
const noSpeechId = 50362; // Whisper's <|nocaptions|> token.
const timestampStartId = 50364;
const nonSpeechCue = /(?:\[([^\[\]]+)\]|\(([^()]+)\))/gu;
const noiseWords = /^(?:(?:background|instrumental) )?(?:silence|noise|music|laughter|laughing|applause|cheering|coughing|cough|sighing|breathing|inaudible|unintelligible|blank audio|música|ruido|risa|risas|aplausos|silencio|ininteligible|inaudible)$/iu;
const boilerplateHallucination = /^(?:thanks? (?:you )?for watching[.!]?|please subscribe[.!]?|subscribe[.!]?|subtítulos (?:realizados )?por\b.*|amara\.org.*|gracias por ver(?: el video)?[.!]?)$/iu;
const spanishMarkers = /[¿¡ñáéíóúü]|\b(?:talla|gracias|quiero|puedo|puede|tiene|tienen|por|para|una|usted|hola|entiend(?:o|e|es|en|a|as)|tienda|probador(?:es)?|cuanto|cuesta|precio|recibo|devolver|cambiar|grande|pequen[oa]|mediana|bolsa|efectivo|tarjeta|dolares|disculpe|perdon|ayuda|ayudar|favor|nada|buenos|buenas|claro|esto|donde|esta|quince|cincuenta|si|llevo|descuento)\b/iu;
const englishMarkers = /\b(?:the|you|your|this|that|have|where|what|how|much|please|would|could|can|receipt|return|exchange|refund|size|small|medium|large|larger|smaller|fitting|room|rooms|paid|pay|dollars|cents|cash|card|credit|bag|total|help|thank|thanks|sorry|excuse|welcome|fifteen|fifty|understand|days|intended|yes)\b/iu;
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
        const saved = await cache?.match(key);
        if (key !== encoderUrl) return saved;
        const response = saved ?? await fetch(key);
        if (!response.ok) return undefined;
        const original = await response.blob();
        if (cache && !saved) {
          await cache.put(key, new Response(original)).catch(error => console.warn('Encoder cache update failed', error));
        }
        const optimized = await shortenEncoder(original);
        shortEncoder = Boolean(optimized);
        const model = optimized ?? original;
        return new Response(model, { headers: { 'content-length': model.size } });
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

function fastArgmaxLogProb(data, offset, len, isFirst, rt) {
  const suppress = rt.suppressTokens;
  for (let i = 0; i < suppress.length; i++) data[offset + suppress[i]] = -Infinity;
  if (isFirst) {
    const begin = rt.beginSuppressTokens;
    for (let i = 0; i < begin.length; i++) data[offset + begin[i]] = -Infinity;
  }
  for (let i = timestampStartId; i < len; i++) data[offset + i] = -Infinity;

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

function hasTokenLoop(generated) {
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

function cleanTranscript(text) {
  if (/[♪♫]/u.test(text) || /^\s*(?:\[[^\[\]]+\]|\([^()]+\))\s*[.!?]?\s*$/u.test(text)) return '';
  const words = text.replace(nonSpeechCue, (cue, square, round) =>
    noiseWords.test((square ?? round).replaceAll('_', ' ').trim()) ? ' ' : cue,
  ).replace(/\s+/gu, ' ').trim();
  if (/^(?:[uú]h+|um+|m+h*m+|ah+|eh+)[.!?…]*$/iu.test(words)) return '';
  if (boilerplateHallucination.test(words)) return '';
  return /[\p{L}\p{N}]/u.test(words) ? words : '';
}

function normalized(text) {
  return text.toLowerCase().replace(/[¿¡.!?,…]/gu, '').trim();
}

function preserveCase(source, replacement) {
  return source[0] === source[0].toUpperCase()
    ? replacement[0].toUpperCase() + replacement.slice(1)
    : replacement;
}

function correctSpanish(text) {
  // Correct unambiguous non-word Spanish ASR homophones and mergers from Whisper Base q8.
  return text
    .replace(/\bmentiendes\b/giu, word => preserveCase(word, 'me entiendes'))
    .replace(/\bintiendes\b/giu, word => preserveCase(word, 'entiendes'))
    .replace(/\bprovador(es)?\b/giu, (word, plural = '') => preserveCase(word, 'probador' + plural))
    .replace(/\bresibo\b/giu, word => preserveCase(word, 'recibo'));
}

function hasRepeatedPhrase(text, shortClip) {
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

function languageEvidence(text, language) {
  if (language === 'es') return spanishMarkers.test(text) ? .26 : 0;
  return englishMarkers.test(text) ? .26 : 0;
}

export async function recognize(samples, { isStale, onText, sourceLanguage } = {}) {
  const [lib, speech] = await Promise.all([transformers(), warmRecognition()]);
  const initialPadding = isStale ? 12000 : (samples.length <= 32000 ? 32000 : 48000);
  return recognizeAudio(samples, { isStale, onText, sourceLanguage }, lib, speech, initialPadding, true);
}

async function recognizeAudio(samples, { isStale, onText, sourceLanguage }, lib, speech, padding, isInitial) {
  const { Tensor } = lib;
  const rt = speech._fast;
  if (isStale?.()) return;

  const maxLength = shortEncoder
    ? Math.min(480000, Math.ceil((samples.length + padding) / 320) * 320)
    : 480000;
  const { input_features } = await speech.processor.feature_extractor(samples, { max_length: maxLength });
  if (isStale?.()) return;

  const encoded = await rt.encSession.run(
    { input_features: input_features.ort_tensor }, ['last_hidden_state'],
  );
  const encHidden = encoded.last_hidden_state;
  let prefillOut;
  let retryPadding = 0;
  try {
    if (isStale?.()) return;

    const maxTokens = isStale
      ? Math.min(48, Math.max(18, Math.ceil((samples.length / 16000) * 10) + 8))
      : Math.min(128, Math.max(24, Math.ceil((samples.length / 16000) * 14) + 12));
    const shortReplyClip = samples.length <= 32000;

    // Fast path when spoken language is fixed: single prefill for [SOT, lang, transcribe, notimestamps].
    if (sourceLanguage) {
      const promptIds = new Tensor('int64', BigInt64Array.of(
        BigInt(rt.sotId), BigInt(languageIds[sourceLanguage]), BigInt(rt.transcribeId), BigInt(rt.noTimestampsId),
      ), [1, 4]).ort_tensor;
      prefillOut = await rt.decSession.run({
        input_ids: promptIds,
        encoder_hidden_states: encHidden,
        ...rt.emptyPastInputs,
        use_cache_branch: rt.useCacheFalse,
      }, rt.prefillOutNames);
      if (isStale?.()) return;

      const noSpeech = probAt(prefillOut.logits.data, 0, rt.vocabSize, noSpeechId);
      const shortReply = shortReplyClip && noSpeech < .55;
      const canRetryShort = shortEncoder && !isStale && shortReply && isInitial;
      if (noSpeech > .95) {
        if (canRetryShort) retryPadding = 128000;
        else return undefined;
      } else {
        const selected = await decodeContinuation(
          encHidden, prefillOut, prefillOut, 3 * rt.vocabSize, sourceLanguage,
          maxTokens, shortReply, noSpeech, onText, false,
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
      const canRetryShort = shortEncoder && !isStale && shortReply && isInitial;

      if (supportedLanguage < (shortReply ? .06 : .12) || noSpeech > .95) {
        if (canRetryShort) retryPadding = 128000;
        else return undefined;
      } else {
        const language = spanishScore > englishScore ? 'es' : 'en';
        const otherLanguage = language === 'en' ? 'es' : 'en';
        const margin = Math.abs(englishScore - spanishScore);
        const weakShortReply = shortReply && supportedLanguage < .5;
        const brief = samples.length <= 24000;
        const clearlyAmbiguous = !isStale && (margin < 1.65 || weakShortReply);

        const primary = await decodeFromSot(
          encHidden, prefillOut, language, maxTokens, shortReply, noSpeech,
          !clearlyAmbiguous ? onText : undefined,
        );
        if (isStale?.()) return;

        const needsAlternative = !isStale && noSpeech < .84 && (
          clearlyAmbiguous || (
            brief && (
              margin < 3.2
              || primary.confidence < .58
              || !primary.text
              || primary.repeated
              || languageEvidence(primary.text, language) <= 0
              || languageEvidence(primary.text, otherLanguage) > 0
            )
          )
        );

        let selected = primary;
        let runnerUp;
        let rankGap = Infinity;
        if (needsAlternative) {
          const altMaxTokens = brief ? Math.min(maxTokens, 18) : maxTokens;
          const alternative = await decodeFromSot(
            encHidden, prefillOut, otherLanguage, altMaxTokens, shortReply, noSpeech, undefined,
          );
          if (isStale?.()) return;
          const rank = ({ text, language: lang, confidence, repeated }, penalty = 0) => {
            if (!text || repeated) return -Infinity;
            const other = lang === 'en' ? 'es' : 'en';
            const stutter = /^([a-z])[.,]?(?:\s+\1[.,]?)+$/iu.test(text);
            return Math.log(Math.max(.001, confidence))
              + languageEvidence(text, lang)
              - languageEvidence(text, other) * .85
              - penalty
              - (weakShortReply && stutter ? .75 : 0);
          };
          const primaryRank = rank(primary);
          const alternativeRank = rank(alternative, margin * (weakShortReply ? .06 : .28));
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
        else return outcome;
      }
    }
  } finally {
    disposePrefill(prefillOut, rt);
    encHidden?.dispose?.();
  }

  if (retryPadding) {
    return recognizeAudio(samples, { sourceLanguage }, lib, speech, retryPadding, false);
  }

  function finalizeSelection(selected, runnerUp, rankGap, noSpeech, shortReply, weakShortReply, canRetryShort, margin) {
    const garbled = /^([b-hj-z])(?:[.,]?\s+\1)*[.,]?$/iu.test(selected.text);
    if (canRetryShort && (!selected.text || selected.repeated || garbled)) {
      return { retryPadding: selected.repeated ? 192000 : 128000 };
    }
    if (selected.repeated && !shortReply && !isStale && shortEncoder
      && isInitial && samples.length < 160000) {
      return { retryPadding: 128000 };
    }
    if (!selected.text || selected.repeated || (garbled && weakShortReply && !sourceLanguage)
      || (noSpeech > .72 && selected.confidence < .42)) return;

    const phrase = normalized(selected.text);
    const languageFromWords = /^(?:yes|thanks|thank you|you're welcome|hello|good morning|good afternoon|good evening|goodbye|excuse me|sorry|please)$/u.test(phrase) ? 'en'
      : /^(?:sí|gracias|muchas gracias|de nada|por favor|perdón|disculpe|hola|buenos días|buenas tardes|buenas noches|adiós|claro|(?:me )?(?:entiendes|intiendes)|mentiendes|entiendo)$/u.test(phrase) ? 'es'
      : selected.language;
    const detected = sourceLanguage ?? languageFromWords;
    const text = detected === 'es' ? correctSpanish(selected.text) : selected.text;
    const knownWord = languageEvidence(text, detected) > 0 || /^(?:yes|sí|no|thanks|thank you)$/u.test(phrase);
    const differentReading = runnerUp?.text && !runnerUp.repeated
      && normalized(runnerUp.text) !== phrase && runnerUp.language !== detected;
    const brief = samples.length <= 24000;
    const needsReview = !sourceLanguage && !isStale && brief && (
      (differentReading && rankGap < .34 && (!knownWord || selected.confidence < .48))
      || (!knownWord && selected.confidence < .30)
    );
    if (needsReview) {
      const choices = [{ text, language: detected }];
      if (differentReading) choices.push({
        text: runnerUp.language === 'es' ? correctSpanish(runnerUp.text) : runnerUp.text,
        language: runnerUp.language,
      });
      return { choices };
    }
    return {
      text,
      language: detected,
      confidence: selected.confidence,
      margin,
      confident: !selected.repeated && selected.confidence >= .72 && (Boolean(sourceLanguage) || margin >= 2.4) && knownWord,
    };
  }

  async function decodeFromSot(encHidden, sotOut, language, maxTokens, shortReply, noSpeech, publish) {
    const promptIds = new Tensor('int64', BigInt64Array.of(
      BigInt(languageIds[language]), BigInt(rt.transcribeId), BigInt(rt.noTimestampsId),
    ), [1, 3]).ort_tensor;
    const feeds = {
      input_ids: promptIds,
      encoder_hidden_states: encHidden,
      use_cache_branch: rt.useCacheTrue,
    };
    for (let i = 0; i < rt.numLayers; i++) {
      feeds[rt.decKeyNames[i]] = sotOut[rt.outDecKeyNames[i]];
      feeds[rt.decValNames[i]] = sotOut[rt.outDecValNames[i]];
      feeds[rt.encKeyNames[i]] = sotOut[rt.outEncKeyNames[i]];
      feeds[rt.encValNames[i]] = sotOut[rt.outEncValNames[i]];
    }
    const stepOut = await rt.decSession.run(feeds, rt.decOutNames);
    return decodeContinuation(
      encHidden, sotOut, stepOut, 2 * rt.vocabSize, language,
      maxTokens, shortReply, noSpeech, publish, true,
    );
  }

  async function decodeContinuation(
    encHidden, encKvSource, initialOut, firstOffset, language,
    maxTokens, shortReply, noSpeech, publish, ownsInitialOut,
  ) {
    let stepOut = initialOut;
    let ownsStepOut = ownsInitialOut;
    const generated = [];
    const tokenLogProbs = [];
    let loopSpan = 0;
    let lastPublished = '';
    const canStream = Boolean(publish && noSpeech < (isStale ? .78 : .58));

    try {
      let { token, logProb } = fastArgmaxLogProb(stepOut.logits.data, firstOffset, rt.vocabSize, true, rt);
      const nextIdBuf = new BigInt64Array(1);

      while (token !== rt.eosId && generated.length < maxTokens) {
        if (isStale?.()) break;
        generated.push(token);
        tokenLogProbs.push(logProb);

        loopSpan = hasTokenLoop(generated);
        if (loopSpan) break;

        if (canStream && (generated.length <= 4 || generated.length % 2 === 0)) {
          const partial = cleanTranscript(speech.tokenizer.decode(generated, { skip_special_tokens: true }));
          if (partial && partial !== lastPublished) {
            lastPublished = partial;
            publish({ text: language === 'es' ? correctSpanish(partial) : partial, language });
          }
        }

        const prevOut = stepOut;
        const prevOwned = ownsStepOut;
        nextIdBuf[0] = BigInt(token);
        const nextFeed = {
          input_ids: new Tensor('int64', nextIdBuf, [1, 1]).ort_tensor,
          encoder_hidden_states: encHidden,
          use_cache_branch: rt.useCacheTrue,
        };
        for (let i = 0; i < rt.numLayers; i++) {
          nextFeed[rt.decKeyNames[i]] = prevOut[rt.outDecKeyNames[i]];
          nextFeed[rt.decValNames[i]] = prevOut[rt.outDecValNames[i]];
          nextFeed[rt.encKeyNames[i]] = encKvSource[rt.outEncKeyNames[i]];
          nextFeed[rt.encValNames[i]] = encKvSource[rt.outEncValNames[i]];
        }
        stepOut = await rt.decSession.run(nextFeed, rt.decOutNames);
        ownsStepOut = true;
        if (prevOwned) disposeDecStep(prevOut, rt);

        ({ token, logProb } = fastArgmaxLogProb(stepOut.logits.data, 0, rt.vocabSize, false, rt));
      }
    } finally {
      if (ownsStepOut) disposeDecStep(stepOut, rt);
    }

    // If a short clip transcribed cleanly and then repeated the exact same phrase on trailing silence
    // (including BPE leading-space difference between the first and subsequent copies), recover one clean copy.
    if (loopSpan && generated.length >= loopSpan * 3) {
      const unitStart = generated.length - loopSpan;
      const unitTokens = generated.slice(unitStart);
      const unitText = cleanTranscript(speech.tokenizer.decode(unitTokens, { skip_special_tokens: true }));
      const prefixTokens = generated.slice(0, generated.length - loopSpan * 3);
      const prefixText = prefixTokens.length
        ? cleanTranscript(speech.tokenizer.decode(prefixTokens, { skip_special_tokens: true }))
        : '';
      if (!prefixText || normalized(prefixText) === normalized(unitText)) {
        const firstCopyLen = prefixTokens.length || loopSpan;
        let firstLogConf = 0;
        for (let i = 0; i < firstCopyLen; i++) firstLogConf += tokenLogProbs[i];
        const firstConf = Math.exp(firstLogConf / firstCopyLen);
        const recovered = prefixText || unitText;
        const recoveredWords = recovered.match(/\p{L}+/gu) ?? [];
        const recoveredGarbled = /^([b-hj-z])(?:[.,]?\s+\1)*[.,]?$/iu.test(recovered);
        if (recovered && !recoveredGarbled && recoveredWords.length >= 1 && recoveredWords.length <= 4 && firstConf >= .55) {
          return { text: recovered, language, confidence: firstConf, repeated: false };
        }
      }
    }

    let logConfidence = 0;
    for (let i = 0; i < tokenLogProbs.length; i++) logConfidence += tokenLogProbs[i];
    const decoded = speech.tokenizer.decode(generated, { skip_special_tokens: true });
    const text = cleanTranscript(decoded);
    return {
      text,
      language,
      confidence: generated.length ? Math.exp(logConfidence / generated.length) : 0,
      repeated: Boolean(loopSpan) || hasRepeatedPhrase(text, shortReply) || generated.length >= maxTokens,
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

export async function warmPhonemizer() {
  await phonemizer();
}

export async function naturalVoice(text, language) {
  const [{ Tensor }, speech, engine] = await Promise.all([transformers(), warmRecognition(), phonemizer()]);
  return synthesizeNatural(text, language, {
    Tensor, Session: speech.model.sessions.model.constructor, phonemizer: engine,
  });
}

export async function offlineVoice(text, language) {
  const voice = await phonemizer();
  voice.set_voice(language === 'es' ? 'es-419' : 'en-us');
  const chunks = [];
  let length = 0;
  voice.synthesize(text, samples => {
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
