// Average incoming samples into 16 kHz frames for both voice detection and recognition.
class MicrophoneCapture extends AudioWorkletProcessor {
  ratio = sampleRate / 16000;
  remaining = this.ratio;
  sum = 0;
  buffer = new Float32Array(320);
  offset = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      let weight = 1;
      while (weight > 0) {
        const used = Math.min(this.remaining, weight);
        this.sum += used * sample;
        this.remaining -= used;
        weight -= used;
        if (this.remaining > 1e-8) continue;
        this.buffer[this.offset++] = this.sum / this.ratio;
        this.remaining = this.ratio;
        this.sum = 0;
        if (this.offset === this.buffer.length) {
          this.port.postMessage(this.buffer, [this.buffer.buffer]);
          this.buffer = new Float32Array(320);
          this.offset = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('microphone-capture', MicrophoneCapture);
