import init from './vendor/fvad/fvad.js';

const vadRate = 16000;
export const frameSeconds = 0.02;
const vadSamples = Math.round(vadRate * frameSeconds);
let loading;

export async function createSpeechDetector(sourceRate) {
  loading ??= init().catch(error => {
    loading = undefined;
    throw error;
  });
  const module = await loading;
  const detector = module._fvad_new();
  if (!detector) throw new Error('Speech detector could not start');
  const buffer = module._malloc(vadSamples * Int16Array.BYTES_PER_ELEMENT);
  if (!buffer || module._fvad_set_sample_rate(detector, vadRate) !== 0 || module._fvad_set_mode(detector, 2) !== 0) {
    if (buffer) module._free(buffer);
    module._fvad_free(detector);
    throw new Error('Speech detector could not initialize');
  }

  let floor = 0.003;
  const ratio = sourceRate / vadRate;
  const pcmOffset = buffer >> 1;
  return {
    inspect(frame) {
      let energy = 0;
      const pcm = module.HEAP16;
      if (ratio === 1 && frame.length === vadSamples) {
        for (let i = 0; i < vadSamples; i++) {
          const sample = frame[i];
          energy += sample * sample;
          const scaled = sample * 32768;
          pcm[pcmOffset + i] = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
        }
      } else {
        // Use the original samples for loudness and average into 20 ms of 16 kHz PCM for WebRTC.
        for (let i = 0; i < frame.length; i++) energy += frame[i] * frame[i];
        for (let i = 0; i < vadSamples; i++) {
          const from = Math.floor(i * ratio);
          const to = Math.min(frame.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
          let sum = 0;
          for (let j = from; j < to; j++) sum += frame[j];
          const average = to > from ? sum / (to - from) : 0;
          const scaled = average * 32768;
          pcm[pcmOffset + i] = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
        }
      }
      const rms = Math.sqrt(energy / frame.length);
      const looksLikeSpeech = module._fvad_process(detector, buffer, vadSamples) === 1;
      const nearby = rms >= Math.max(0.006, floor * 2.2);
      if (!looksLikeSpeech || !nearby) {
        floor = floor * 0.96 + Math.min(rms, Math.max(0.01, floor * 2)) * 0.04;
      }
      return { voiced: nearby && looksLikeSpeech, rms };
    },
    reset() {
      // libfvad reset restores its default rate and mode.
      module._fvad_reset(detector);
      module._fvad_set_sample_rate(detector, vadRate);
      module._fvad_set_mode(detector, 2);
    },
    dispose() {
      module._free(buffer);
      module._fvad_free(detector);
    },
  };
}
