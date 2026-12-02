import { dataCacheName, defaultVoiceProfile, legacyVoiceModels, voiceProfiles } from './assets.js';

// Keep 1 neural voice hot in WASM RAM on iOS / mobile devices (< 8 GB RAM) to stay well below Safari's Jetsam limit.
const MAX_HOT_VOICES = (typeof navigator !== 'undefined' && navigator.deviceMemory >= 8) ? 2 : 1;
const VOICE_SESSION_OPTIONS = {
  executionProviders: ['wasm'],
  enableCpuMemArena: false,
  enableMemPattern: false,
};
const voices = new Map(); // url -> { url, config, session }
const loadingVoices = new Map();
const segmenters = new Map();

function getSentences(text, language) {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return [];
  if (typeof Intl.Segmenter !== 'function') return [trimmed];
  let segmenter = segmenters.get(language);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
    segmenters.set(language, segmenter);
  }
  return Array.from(segmenter.segment(trimmed), item => item.segment.trim()).filter(Boolean);
}

// Split a sentence into prosodic sub-clauses at major breath boundaries while keeping short
// 1-2 word Spanish openers ("Sí, claro", "Hola, buenos días", "De nada, con gusto") connected
// when mergeShortOpeners is enabled so Spanish cross-word spirantization ([β]/[ð]/[ɣ]) and synalepha stay fluid.
export function splitProsodicClauses(sentence, { mergeShortOpeners = false } = {}) {
  const parts = [];
  const pattern = /([,;:—–]+)(?=\s|$)/gu;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(sentence)) !== null) {
    const chunk = sentence.slice(lastIndex, match.index).trim();
    const rawMark = match[1];
    const mark = rawMark.includes(';') ? ';' : rawMark.includes(':') ? ':' : ',';
    const wordCount = chunk ? chunk.split(/\s+/u).length : 0;
    const restText = sentence.slice(match.index + match[0].length).trim();
    const restWords = restText ? restText.split(/\s+/u).length : 0;
    if (mergeShortOpeners && mark === ',' && (wordCount <= 2 || restWords <= 1)) {
      continue;
    }
    if (chunk) parts.push({ text: chunk, pauseMark: mark });
    lastIndex = match.index + match[0].length;
  }
  const tail = sentence.slice(lastIndex).trim();
  if (tail) {
    const endMarks = tail.match(/[.!?]+$/u)?.[0] ?? '.';
    const endPunct = endMarks.includes('?') ? '?' : endMarks.includes('!') ? '!' : '.';
    const cleanTail = tail.replace(/[.!?;:,—–]+$/u, '').trim();
    if (cleanTail) parts.push({ text: cleanTail, endMark: endPunct });
  } else if (parts.length) {
    parts[parts.length - 1].endMark = '.';
    delete parts[parts.length - 1].pauseMark;
  }
  return parts;
}

// Normalize currency, percentages, abbreviations, times, and standalone "No." before feeding TTS
// so Spanish "$15" reads naturally as "15 dólares" (never "dólar 15") and "No." never reads as "Número/Number".
export function prepareTextForSpeech(text, language) {
  let out = (text ?? '').trim();
  if (!out) return '';
  if (/^No[.!]?$/u.test(out)) {
    return out[0] === 'N' ? 'no' + out.slice(2) : out;
  }
  if (language === 'es') {
    out = out
      .replace(/\$(\d+)[.,](\d{2})\b/gu, (_, d, c) =>
        `${d} ${d === '1' ? 'dólar' : 'dólares'} con ${c}`)
      .replace(/\$(\d+)\b/gu, (_, d) =>
        `${d} ${d === '1' ? 'dólar' : 'dólares'}`)
      .replace(/#(\d+)\b/gu, 'número $1')
      .replace(/\b(\d{1,2}):00(?=\s*(?:a\.?m\.?|p\.?m\.?)\b)/giu, '$1')
      .replace(/\ba\s+las\s+(\d{1,2}):00\b/giu, 'a las $1 en punto')
      .replace(/\b(\d{1,2}):30\b/gu, '$1 y media')
      .replace(/\btalla\s+XXL\b/giu, 'talla doble extra grande')
      .replace(/\btalla\s+XL\b/giu, 'talla extra grande')
      .replace(/\btalla\s+XS\b/giu, 'talla extra chica')
      .replace(/\bSr\.(?=[.!?,;:\s]|$)/gu, 'señor')
      .replace(/\bSra\.(?=[.!?,;:\s]|$)/gu, 'señora')
      .replace(/\bSrta\.(?=[.!?,;:\s]|$)/gu, 'señorita')
      .replace(/\bDr\.(?=[.!?,;:\s]|$)/gu, 'doctor')
      .replace(/\bDra\.(?=[.!?,;:\s]|$)/gu, 'doctora')
      .replace(/\bUds\.(?=[.!?,;:\s]|$)/gu, 'ustedes')
      .replace(/\bUd\.(?=[.!?,;:\s]|$)/gu, 'usted')
      .replace(/\bPIN\b/gu, 'pin')
      .replace(/(\d+)\s*%/gu, '$1 por ciento');
  } else {
    out = out
      .replace(/\$(\d+)\.00\b/gu, (_, d) => `${d} ${d === '1' ? 'dollar' : 'dollars'}`)
      .replace(/\$(\d+)\.(\d{2})\b/gu, (_, d, c) =>
        `${d} ${d === '1' ? 'dollar' : 'dollars'} and ${Number(c)} cents`)
      .replace(/\$(\d+)\b/gu, (_, d) =>
        `${d} ${d === '1' ? 'dollar' : 'dollars'}`)
      .replace(/#(\d+)\b/gu, 'number $1')
      .replace(/\b(\d{1,2}):00(?=\s*(?:a\.?m\.?|p\.?m\.?)\b)/giu, '$1')
      .replace(/\bat\s+(\d{1,2}):00\b/giu, "at $1 o'clock")
      .replace(/\bID\b/gu, 'I D')
      .replace(/(\d+)\s*%/gu, '$1 percent');
  }
  return out;
}

export function buildSentencePhonemeIds(sentence, config, phonemizer, language = 'en') {
  const spokenSentence = prepareTextForSpeech(sentence, language);
  const map = config.phoneme_id_map;
  const pad = map._ ?? [0];
  const ids = [...(map['^'] ?? []), ...pad];
  const clauses = splitProsodicClauses(spokenSentence, { mergeShortOpeners: language === 'es' });

  for (let i = 0; i < clauses.length; i++) {
    const { text, pauseMark, endMark } = clauses[i];
    const cleanInput = text.replace(/[¿¡"«»()]/gu, '').trim();
    if (!cleanInput) continue;

    // Pass ? / ! intonation cue to espeak-ng so Spanish final-syllable stress & vowels shape naturally
    const espeakText = (endMark === '?' || endMark === '!') ? cleanInput + endMark : cleanInput;
    const ipa = phonemizer.synthesize_ipa(espeakText).ipa.trim().normalize('NFD').replaceAll('_', '');
    for (const ch of ipa) {
      const tokens = map[ch];
      if (tokens) ids.push(...tokens, ...pad);
    }

    if (pauseMark) {
      const pTok = map[pauseMark] ?? map[','];
      if (pTok) ids.push(...pTok, ...pad);
      const spTok = map[' '];
      if (spTok && i < clauses.length - 1) ids.push(...spTok, ...pad);
    } else if (endMark) {
      const eTok = map[endMark] ?? map['.'];
      if (eTok) ids.push(...eTok, ...pad);
    }
  }

  if (map.$) ids.push(...map.$);
  return ids;
}

// Studio warmth post-processing: removes DC offset, tames HiFi-GAN 9-11 kHz metallic sizzle,
// applies click-free raised-cosine fades, and normalizes to a warm, unclipped vocal level.
export function polishVoiceAudio(rawSamples, sampleRate = 22050) {
  const n = rawSamples.length;
  if (!n) return rawSamples;

  // Trim extreme leading/trailing near-zero VITS padding while keeping natural air
  let start = 0;
  let end = n;
  while (start < n - 64 && Math.abs(rawSamples[start]) < 0.0006) start++;
  while (end > start + 64 && Math.abs(rawSamples[end - 1]) < 0.0006) end--;
  start = Math.max(0, start - Math.round(sampleRate * 0.008));
  end = Math.min(n, end + Math.round(sampleRate * 0.014));

  const len = end - start;
  const out = new Float32Array(len);

  let sum = 0;
  for (let i = 0; i < len; i++) sum += rawSamples[start + i];
  const dc = sum / len;

  // Gentle ultrasonic roll-off at 10.2 kHz removes 11 kHz Nyquist vocoder fizz while preserving crisp Spanish 's'/'ch' air
  const fc = Math.min(10200, sampleRate * 0.46);
  const alpha = 1 - Math.exp((-2 * Math.PI * fc) / sampleRate);
  let lp = 0;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const x = rawSamples[start + i] - dc;
    lp += alpha * (x - lp);
    out[i] = lp;
    const a = Math.abs(lp);
    if (a > peak) peak = a;
  }

  // Normalize to natural conversational loudness (~ -1.6 dBFS ceiling with soft knee)
  const targetGain = peak > 0.01 ? Math.min(1.8, 0.82 / peak) : 1.0;
  const fadeIn = Math.min(Math.round(sampleRate * 0.010), Math.floor(len / 4));
  const fadeOut = Math.min(Math.round(sampleRate * 0.016), Math.floor(len / 4));

  for (let i = 0; i < len; i++) {
    let env = targetGain;
    if (i < fadeIn) {
      env *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeIn));
    } else if (i >= len - fadeOut) {
      const rem = len - 1 - i;
      env *= 0.5 * (1 - Math.cos((Math.PI * rem) / fadeOut));
    }
    let s = out[i] * env;
    // Smooth soft-knee saturation above 0.84 so peaks never clip harshly
    if (s > 0.84) s = 0.84 + 0.14 * Math.tanh((s - 0.84) / 0.14);
    else if (s < -0.84) s = -0.84 + 0.14 * Math.tanh((s + 0.84) / 0.14);
    out[i] = s;
  }

  return out;
}

let voiceCachePromise;
function openVoiceCache() {
  voiceCachePromise ??= caches.open(dataCacheName).catch(err => {
    voiceCachePromise = undefined;
    throw err;
  });
  return voiceCachePromise;
}

async function resolveCachedVoiceSpec(language, voiceId = defaultVoiceProfile) {
  const cache = await openVoiceCache();
  const requestedProfile = voiceProfiles[voiceId] ?? voiceProfiles[defaultVoiceProfile];
  const candidates = [
    requestedProfile?.[language],
    ...Object.values(voiceProfiles)
      .filter(p => p.id !== requestedProfile?.id)
      .map(p => p[language]),
    legacyVoiceModels[language] ? { url: legacyVoiceModels[language], speakerId: 0 } : null,
  ].filter(Boolean);

  for (const spec of candidates) {
    const [model, configFile] = await Promise.all([
      cache.match(spec.url),
      cache.match(spec.url + '.json'),
    ]);
    if (model && configFile) {
      return { ...spec, model, configFile };
    }
  }
  return undefined;
}

async function evictIfNeeded(keepUrl) {
  while (voices.size >= MAX_HOT_VOICES) {
    const oldestKey = voices.keys().next().value;
    if (!oldestKey || oldestKey === keepUrl) break;
    const old = voices.get(oldestKey);
    voices.delete(oldestKey);
    await old?.session?.release?.().catch(() => {});
  }
}

export async function warmNaturalVoiceModel(language, { Session, voiceId = defaultVoiceProfile }) {
  if (!language) return undefined;
  const resolved = await resolveCachedVoiceSpec(language, voiceId);
  if (!resolved) return undefined;
  const { url, speakerId, model, configFile } = resolved;

  if (voices.has(url)) {
    const hit = voices.get(url);
    voices.delete(url);
    voices.set(url, hit);
    return { ...hit, speakerId };
  }
  if (loadingVoices.has(url)) {
    const entry = await loadingVoices.get(url);
    return entry ? { ...entry, speakerId } : undefined;
  }

  const job = (async () => {
    await evictIfNeeded(url);
    const config = await configFile.json();
    let bytes = new Uint8Array(await model.arrayBuffer());
    let session;
    try {
      session = await Session.create(bytes, VOICE_SESSION_OPTIONS);
    } catch {
      for (const [k, v] of voices) {
        await v.session.release().catch(() => {});
        voices.delete(k);
      }
      session = await Session.create(bytes, VOICE_SESSION_OPTIONS);
    } finally {
      bytes = null;
    }
    const entry = { url, language, config, session };
    voices.set(url, entry);
    return entry;
  })().finally(() => {
    loadingVoices.delete(url);
  });

  loadingVoices.set(url, job);
  const entry = await job;
  return entry ? { ...entry, speakerId } : undefined;
}

export async function synthesizeNatural(text, language, { Tensor, Session, phonemizer, voiceId = defaultVoiceProfile }) {
  const active = await warmNaturalVoiceModel(language, { Session, voiceId });
  if (!active) return;

  const { config, session, speakerId = 0 } = active;
  const sampleRate = config.audio?.sample_rate ?? 22050;
  phonemizer.set_voice(config.espeak.voice);

  const sentences = getSentences(text, language);
  if (!sentences.length) return;

  // Language-tuned VITS prosody: preserve full stochastic melodic contour & crisp syllable rhythm in Spanish
  const isSpanish = language === 'es';
  const noiseScale = isSpanish
    ? (config.inference?.noise_scale ?? 0.667)
    : Math.min(config.inference?.noise_scale ?? 0.667, 0.63);
  const lengthScale = (config.inference?.length_scale ?? 1.0) * (isSpanish ? 0.98 : 1.02);
  const noiseW = isSpanish
    ? Math.max(config.inference?.noise_w ?? 0.8, 0.82)
    : Math.min(config.inference?.noise_w ?? 0.8, 0.75);
  const multiSpeaker = (config.num_speakers ?? 1) > 1;
  const pauseSamples = Math.round(sampleRate * (isSpanish ? 0.10 : 0.13));

  const renderedChunks = [];
  let totalLength = 0;

  for (let i = 0; i < sentences.length; i++) {
    const ids = buildSentencePhonemeIds(sentences[i], config, phonemizer, language);
    if (ids.length <= 3) continue;

    const input = new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]).ort_tensor;
    const inputLengths = new Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]).ort_tensor;
    const scales = new Tensor('float32', Float32Array.of(noiseScale, lengthScale, noiseW), [3]).ort_tensor;
    const sid = multiSpeaker
      ? new Tensor('int64', BigInt64Array.of(BigInt(speakerId)), [1]).ort_tensor
      : undefined;

    let output;
    try {
      const feeds = sid
        ? { input, input_lengths: inputLengths, scales, sid }
        : { input, input_lengths: inputLengths, scales };
      output = await session.run(feeds);
      const polished = polishVoiceAudio(output.output.data, sampleRate);
      if (polished.length) {
        if (renderedChunks.length > 0) {
          renderedChunks.push(new Float32Array(pauseSamples));
          totalLength += pauseSamples;
        }
        renderedChunks.push(polished);
        totalLength += polished.length;
      }
    } finally {
      output?.output?.dispose?.();
      input?.dispose?.();
      inputLengths?.dispose?.();
      scales?.dispose?.();
      sid?.dispose?.();
    }
  }

  if (!totalLength) return;
  if (renderedChunks.length === 1) {
    return { samples: renderedChunks[0], sampleRate };
  }

  const combined = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of renderedChunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return { samples: combined, sampleRate };
}
