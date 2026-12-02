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
  // Mode 1 (balanced) preserves soft Spanish initial syllables (silent 'h', unaspirated p/t/k) while filtering noise.
  if (!buffer || module._fvad_set_sample_rate(detector, vadRate) !== 0 || module._fvad_set_mode(detector, 1) !== 0) {
    if (buffer) module._free(buffer);
    module._fvad_free(detector);
    throw new Error('Speech detector could not initialize');
  }

  let floor = 0.003;
  let activeStreak = 0;
  let hangover = 0;
  // 70 Hz 1-pole high-pass filter rejects sub-bass breath pops, wind, and AC rumble before VAD + RMS
  const hpAlpha = 0.973;
  let hpPrevX = 0;
  let hpY = 0;
  const ratio = sourceRate / vadRate;
  const pcmOffset = buffer >> 1;
  return {
    inspect(frame) {
      let energy = 0;
      const pcm = module.HEAP16;
      if (ratio === 1 && frame.length === vadSamples) {
        for (let i = 0; i < vadSamples; i++) {
          const sample = frame[i];
          hpY = hpAlpha * (hpY + sample - hpPrevX);
          hpPrevX = sample;
          energy += hpY * hpY;
          const scaled = hpY * 32768;
          pcm[pcmOffset + i] = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
        }
      } else {
        // Filter into 20 ms of 16 kHz PCM for WebRTC and loudness measurement.
        for (let i = 0; i < vadSamples; i++) {
          const from = Math.floor(i * ratio);
          const to = Math.min(frame.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
          let sum = 0;
          for (let j = from; j < to; j++) sum += frame[j];
          const average = to > from ? sum / (to - from) : 0;
          hpY = hpAlpha * (hpY + average - hpPrevX);
          hpPrevX = average;
          energy += hpY * hpY;
          const scaled = hpY * 32768;
          pcm[pcmOffset + i] = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
        }
      }
      const rms = Math.sqrt(energy / vadSamples);
      const looksLikeSpeech = module._fvad_process(detector, buffer, vadSamples) === 1;
      const threshold = Math.min(0.034, Math.max(0.0038, floor * 1.9));
      const nearby = rms >= threshold;
      const directVoiced = nearby && looksLikeSpeech;
      let voiced = directVoiced;
      if (directVoiced) {
        activeStreak++;
        if (activeStreak >= 2) hangover = 3; // 60 ms hangover preserves trailing -s/-t/-k consonants & brief stop closures
      } else {
        activeStreak = 0;
        if (hangover > 0 && rms >= Math.max(0.0026, floor * 1.28)) {
          hangover--;
          voiced = true;
        } else {
          hangover = 0;
        }
      }
      if (!voiced) {
        floor = Math.min(0.028, floor * 0.96 + Math.min(rms, Math.max(0.01, floor * 2)) * 0.04);
      }
      const level = Math.min(1, Math.max(0, (rms - floor * 1.1) / 0.075));
      return { voiced, rms, level };
    },
    reset() {
      // libfvad reset restores its default rate and mode.
      hpPrevX = 0;
      hpY = 0;
      activeStreak = 0;
      hangover = 0;
      module._fvad_reset(detector);
      module._fvad_set_sample_rate(detector, vadRate);
      module._fvad_set_mode(detector, 1);
    },
    dispose() {
      module._free(buffer);
      module._fvad_free(detector);
    },
  };
}
