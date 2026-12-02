// Anti-aliased 16 kHz microphone capture processor.
// Applies a flat-passband 7.2 kHz 2nd-order Butterworth low-pass filter before decimating from
// hardware rates (48 kHz / 44.1 kHz) so high-frequency sibilants ('s', 'f', 'th', 'ch', 't') stay crisp without Nyquist aliasing.
class MicrophoneCapture extends AudioWorkletProcessor {
  ratio = sampleRate / 16000;
  remaining = this.ratio;
  sum = 0;
  buffer = new Float32Array(320);
  offset = 0;
  useFilter = sampleRate > 16800;
  hpAlpha = Math.exp((-2 * Math.PI * 55) / sampleRate);
  hpPrevX = 0;
  hpY = 0;
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  z1 = 0;
  z2 = 0;

  constructor() {
    super();
    if (this.useFilter) {
      const fc = 7200;
      const w0 = (2 * Math.PI * fc) / sampleRate;
      const cosW0 = Math.cos(w0);
      const alpha = Math.sin(w0) * Math.SQRT1_2; // Q = 1 / sqrt(2) (Butterworth)
      const invA0 = 1 / (1 + alpha);
      const b1 = (1 - cosW0) * invA0;
      this.b0 = b1 * 0.5;
      this.b1 = b1;
      this.b2 = this.b0;
      this.a1 = (-2 * cosW0) * invA0;
      this.a2 = (1 - alpha) * invA0;
    }
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    const { useFilter, hpAlpha, b0, b1, b2, a1, a2, ratio } = this;
    let { hpPrevX, hpY, z1, z2, remaining, sum, offset, buffer } = this;

    for (let i = 0; i < channel.length; i++) {
      const raw = channel[i];
      // 55 Hz 1-pole high-pass removes DC offset, counter thumps, and sub-bass HVAC rumble
      hpY = hpAlpha * (hpY + raw - hpPrevX);
      hpPrevX = raw;
      let sample = hpY;
      if (useFilter) {
        const filtered = b0 * sample + z1;
        z1 = b1 * sample - a1 * filtered + z2;
        z2 = b2 * sample - a2 * filtered;
        sample = filtered;
      }
      let weight = 1;
      while (weight > 0) {
        const used = remaining < weight ? remaining : weight;
        sum += used * sample;
        remaining -= used;
        weight -= used;
        if (remaining > 1e-8) continue;
        buffer[offset++] = sum / ratio;
        remaining = ratio;
        sum = 0;
        if (offset === 320) {
          this.port.postMessage(buffer, [buffer.buffer]);
          buffer = new Float32Array(320);
          offset = 0;
        }
      }
    }

    this.hpPrevX = hpPrevX;
    this.hpY = hpY;
    this.z1 = z1;
    this.z2 = z2;
    this.remaining = remaining;
    this.sum = sum;
    this.offset = offset;
    this.buffer = buffer;
    return true;
  }
}

registerProcessor('microphone-capture', MicrophoneCapture);
