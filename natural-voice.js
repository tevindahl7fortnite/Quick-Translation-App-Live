import { dataCacheName, voiceModels } from './assets.js';

let voice;
const segmenters = new Map();

function getSentences(text, language) {
  if (typeof Intl.Segmenter !== 'function') return [text];
  let segmenter = segmenters.get(language);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
    segmenters.set(language, segmenter);
  }
  return Array.from(segmenter.segment(text), item => item.segment);
}

export async function warmNaturalVoiceModel(language, { Session }) {
  if (!language || (voice && voice.language === language)) return;
  const url = voiceModels[language];
  if (!url) return;
  const cache = await caches.open(dataCacheName);
  const [model, configFile] = await Promise.all([cache.match(url), cache.match(url + '.json')]);
  if (!model || !configFile) return;
  if (voice) {
    await voice.session.release();
    voice = undefined;
  }
  const config = await configFile.json();
  const session = await Session.create(new Uint8Array(await model.arrayBuffer()), {
    executionProviders: ['wasm'],
  });
  voice = { language, config, session };
}

export async function synthesizeNatural(text, language, { Tensor, Session, phonemizer }) {
  if (!voice || voice.language !== language) {
    await warmNaturalVoiceModel(language, { Session });
    if (!voice || voice.language !== language) return;
  }

  const { config, session } = voice;
  phonemizer.set_voice(config.espeak.voice);
  const ids = [...config.phoneme_id_map['^'], ...config.phoneme_id_map._];
  const sentences = getSentences(text, language);
  for (const [index, clause] of sentences.entries()) {
    const ipa = phonemizer.synthesize_ipa(clause).ipa.trim().normalize('NFD').replaceAll('_', '');
    const punctuation = clause.trim().match(/[.!?;:]$/u)?.[0] ?? '.';
    for (const phoneme of ipa + punctuation + (index < sentences.length - 1 ? ' ' : '')) {
      const tokens = config.phoneme_id_map[phoneme];
      if (tokens) ids.push(...tokens, ...config.phoneme_id_map._);
    }
  }
  ids.push(...config.phoneme_id_map.$);
  const { noise_scale, length_scale, noise_w } = config.inference;
  const input = new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]).ort_tensor;
  const inputLengths = new Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]).ort_tensor;
  const scales = new Tensor('float32', Float32Array.of(noise_scale, length_scale, noise_w), [3]).ort_tensor;
  let output;
  try {
    output = await session.run({ input, input_lengths: inputLengths, scales });
    return { samples: Float32Array.from(output.output.data), sampleRate: config.audio.sample_rate };
  } finally {
    output?.output?.dispose?.();
    input?.dispose?.();
    inputLengths?.dispose?.();
    scales?.dispose?.();
  }
}
