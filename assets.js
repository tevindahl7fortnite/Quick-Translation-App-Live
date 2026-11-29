const transformers = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/';
const espeak = 'https://cdn.jsdelivr.net/npm/@echogarden/espeak-ng-emscripten@0.3.5/';

export const runtime = {
  transformers: transformers + 'transformers.min.js',
  wasm: transformers + 'ort-wasm-simd-threaded.jsep.wasm',
  wasmModule: transformers + 'ort-wasm-simd-threaded.jsep.mjs',
  espeak: espeak + 'espeak-ng.js',
  espeakData: espeak + 'espeak-ng.data',
};

export const modelRevisions = {
  'Xenova/whisper-base': '64da57285918e20ea79ea5c88eed7197933abaa8',
  'Xenova/opus-mt-en-es': '4b002a4c7edd54a7ced58877258b87f7efd3f892',
  'Xenova/opus-mt-es-en': 'eadfd7c658a9d8929ac3b8e996b68a68e2c7d480',
};

const modelFiles = [
  'config.json',
  'generation_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/encoder_model_quantized.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
];
export const modelAssets = Object.fromEntries(Object.entries(modelRevisions).map(([id, revision]) => {
  const root = 'https://huggingface.co/' + id + '/resolve/' + revision + '/';
  const files = id.includes('whisper') ? [...modelFiles, 'preprocessor_config.json'] : modelFiles;
  return [id, files.map(file => root + file)];
}));
export const translationAssets = {
  "enes": [
    "https://huggingface.co/midudev/firefox-translations/resolve/6f6acd72c26975a06a8e61b72d1fbacbd184c23f/en-es/model.enes.intgemm.alphas.bin",
    "https://huggingface.co/midudev/firefox-translations/resolve/6f6acd72c26975a06a8e61b72d1fbacbd184c23f/en-es/lex.50.50.enes.s2t.bin",
    "https://huggingface.co/midudev/firefox-translations/resolve/6f6acd72c26975a06a8e61b72d1fbacbd184c23f/en-es/vocab.enes.spm"
  ],
  "esen": [
    "https://huggingface.co/midudev/firefox-translations/resolve/6f6acd72c26975a06a8e61b72d1fbacbd184c23f/es-en/model.esen.intgemm.alphas.bin",
    "https://huggingface.co/midudev/firefox-translations/resolve/6f6acd72c26975a06a8e61b72d1fbacbd184c23f/es-en/lex.50.50.esen.s2t.bin",
    "https://huggingface.co/midudev/firefox-translations/resolve/6f6acd72c26975a06a8e61b72d1fbacbd184c23f/en-es/vocab.enes.spm"
  ]
};
export const legacyQuickTranslationAssets = {
  "enes": [
    "https://bergamot.s3.amazonaws.com/models/enes/model.enes.intgemm.alphas.bin",
    "https://bergamot.s3.amazonaws.com/models/enes/lex.50.50.enes.s2t.bin",
    "https://bergamot.s3.amazonaws.com/models/enes/vocab.esen.spm"
  ],
  "esen": [
    "https://bergamot.s3.amazonaws.com/models/esen/model.esen.intgemm.alphas.bin",
    "https://bergamot.s3.amazonaws.com/models/esen/lex.50.50.esen.s2t.bin",
    "https://bergamot.s3.amazonaws.com/models/enes/vocab.esen.spm"
  ]
};
export const offlineAssets = [
  ...Object.values(runtime),
  ...modelAssets['Xenova/whisper-base'],
  ...new Set(Object.values(translationAssets).flat()),
];

export const dataCacheName = 'easy-translater-models-v1';

const voiceRoot = 'https://huggingface.co/rhasspy/piper-voices/resolve/7d1912925c997866f80a3948d2122926c87a6058/';
export const voiceModels = {
  en: voiceRoot + 'en/en_US/lessac/low/en_US-lessac-low.onnx',
  es: voiceRoot + 'es/es_MX/ald/medium/es_MX-ald-medium.onnx',
};
export const naturalVoiceAssets = [
  runtime.espeak, runtime.espeakData, ...Object.values(voiceModels).flatMap(url => [url, url + '.json']),
];
