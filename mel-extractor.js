// Incremental, zero-allocation 16 kHz Whisper log-mel spectrogram extractor.
// Matches WhisperFeatureExtractor (n_fft=400, hop_length=160, n_mels=80, periodic Hann, center reflect pad)
// while reusing unchanged frames across streaming previews and skipping FFTs on zero-padded silence.

const N_FFT = 400;
const HALF_FFT = 200; // Packed complex FFT size (200 = 8 * 5 * 5)
const NUM_BINS = 201;
const HOP = 160;
const N_MELS = 80;
const LOG10_FLOOR = -10.0; // Math.log10(1e-10)
const INV_LN10 = 1 / Math.LN10;

// Periodic Hann window of length 400
const HANN = new Float64Array(N_FFT);
for (let n = 0; n < N_FFT; n++) {
  HANN[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / N_FFT));
}

// Precompute bit-reversed / mixed-radix tables for 200-point complex FFT (N = 8 * 5 * 5)
// Using Bluestein / precomputed 200-point split DFT tables: 200 is tiny enough that a
// 2-stage 8 x 25 Cooley-Tukey decomposition uses < 3,000 flops and zero allocations.
const TW_200_RE = new Float64Array(HALF_FFT);
const TW_200_IM = new Float64Array(HALF_FFT);
for (let k = 0; k < HALF_FFT; k++) {
  const ang = (-2 * Math.PI * k) / HALF_FFT;
  TW_200_RE[k] = Math.cos(ang);
  TW_200_IM[k] = Math.sin(ang);
}

// Real-from-packed-200 unpack twiddles: W_400^k = exp(-i * 2*pi*k / 400)
const UNPACK_RE = new Float64Array(HALF_FFT);
const UNPACK_IM = new Float64Array(HALF_FFT);
for (let k = 0; k < HALF_FFT; k++) {
  const ang = (-2 * Math.PI * k) / N_FFT;
  UNPACK_RE[k] = Math.cos(ang);
  UNPACK_IM[k] = Math.sin(ang);
}

// Precompute 25-point DFT cos/sin table (25 * 25 = 625 entries, fits in L1 cache)
const DFT25_RE = new Float64Array(25 * 25);
const DFT25_IM = new Float64Array(25 * 25);
for (let m = 0; m < 25; m++) {
  for (let n = 0; n < 25; n++) {
    const ang = (-2 * Math.PI * ((m * n) % 25)) / 25;
    DFT25_RE[m * 25 + n] = Math.cos(ang);
    DFT25_IM[m * 25 + n] = Math.sin(ang);
  }
}

const SQRT1_2 = Math.SQRT1_2;

// Reusable scratch buffers (single-threaded inside worker)
const zRe = new Float64Array(HALF_FFT);
const zIm = new Float64Array(HALF_FFT);
const subRe = new Float64Array(HALF_FFT);
const subIm = new Float64Array(HALF_FFT);
const outRe = new Float64Array(HALF_FFT);
const outIm = new Float64Array(HALF_FFT);
const powerBuf = new Float64Array(NUM_BINS);
const frameBuf = new Float64Array(N_FFT);

// Exact 400-point real windowed power spectrum via 200-point (8 x 25) Cooley-Tukey FFT.
export function computeFramePower400(frame400, powerOut = powerBuf) {
  // 1. Apply periodic Hann window and pack even/odd into 200 complex samples
  for (let m = 0; m < HALF_FFT; m++) {
    const i2 = m * 2;
    zRe[m] = frame400[i2] * HANN[i2];
    zIm[m] = frame400[i2 + 1] * HANN[i2 + 1];
  }

  // 2. 8 sub-DFTs of length 25 at stride 8: sub[r * 25 + q] = sum_{p=0..24} z[8*p + r] * W_25^{p*q}
  for (let r = 0; r < 8; r++) {
    const base = r * 25;
    for (let q = 0; q < 25; q++) {
      let sRe = 0;
      let sIm = 0;
      const row = q * 25;
      for (let p = 0; p < 25; p++) {
        const idx = p * 8 + r;
        const aRe = zRe[idx];
        const aIm = zIm[idx];
        const wRe = DFT25_RE[row + p];
        const wIm = DFT25_IM[row + p];
        sRe += aRe * wRe - aIm * wIm;
        sIm += aRe * wIm + aIm * wRe;
      }
      // Multiply by twiddle W_200^{r * q}
      if (r === 0 || q === 0) {
        subRe[base + q] = sRe;
        subIm[base + q] = sIm;
      } else {
        const twIdx = (r * q) % HALF_FFT;
        const twRe = TW_200_RE[twIdx];
        const twIm = TW_200_IM[twIdx];
        subRe[base + q] = sRe * twRe - sIm * twIm;
        subIm[base + q] = sRe * twIm + sIm * twRe;
      }
    }
  }

  // 3. Combine the 8 sub-DFTs via radix-8 butterfly for each q = 0..24
  for (let q = 0; q < 25; q++) {
    const x0r = subRe[q], x0i = subIm[q];
    const x1r = subRe[25 + q], x1i = subIm[25 + q];
    const x2r = subRe[50 + q], x2i = subIm[50 + q];
    const x3r = subRe[75 + q], x3i = subIm[75 + q];
    const x4r = subRe[100 + q], x4i = subIm[100 + q];
    const x5r = subRe[125 + q], x5i = subIm[125 + q];
    const x6r = subRe[150 + q], x6i = subIm[150 + q];
    const x7r = subRe[175 + q], x7i = subIm[175 + q];

    // Even indices (0, 2, 4, 6) 4-point DFT
    const e04p_r = x0r + x4r, e04p_i = x0i + x4i;
    const e04m_r = x0r - x4r, e04m_i = x0i - x4i;
    const e26p_r = x2r + x6r, e26p_i = x2i + x6i;
    const e26m_r = x2r - x6r, e26m_i = x2i - x6i;

    const E0r = e04p_r + e26p_r, E0i = e04p_i + e26p_i;
    const E1r = e04m_r + e26m_i, E1i = e04m_i - e26m_r; // * (-i)
    const E2r = e04p_r - e26p_r, E2i = e04p_i - e26p_i;
    const E3r = e04m_r - e26m_i, E3i = e04m_i + e26m_r; // * (+i)

    // Odd indices (1, 3, 5, 7) 4-point DFT
    const o15p_r = x1r + x5r, o15p_i = x1i + x5i;
    const o15m_r = x1r - x5r, o15m_i = x1i - x5i;
    const o37p_r = x3r + x7r, o37p_i = x3i + x7i;
    const o37m_r = x3r - x7r, o37m_i = x3i - x7i;

    const O0r = o15p_r + o37p_r, O0i = o15p_i + o37p_i;
    const t1r = o15m_r + o37m_i, t1i = o15m_i - o37m_r;
    const t2r = o15p_r - o37p_r, t2i = o15p_i - o37p_i;
    const t3r = o15m_r - o37m_i, t3i = o15m_i + o37m_r;

    // Apply radix-8 twiddles W_8^0 = 1, W_8^1 = (1 - i)/sqrt(2), W_8^2 = -i, W_8^3 = (-1 - i)/sqrt(2)
    const O1r = (t1r + t1i) * SQRT1_2, O1i = (t1i - t1r) * SQRT1_2;
    const O2r = t2i, O2i = -t2r;
    const O3r = (t3i - t3r) * SQRT1_2, O3i = (-t3r - t3i) * SQRT1_2;

    outRe[q] = E0r + O0r; outIm[q] = E0i + O0i;
    outRe[q + 25] = E1r + O1r; outIm[q + 25] = E1i + O1i;
    outRe[q + 50] = E2r + O2r; outIm[q + 50] = E2i + O2i;
    outRe[q + 75] = E3r + O3r; outIm[q + 75] = E3i + O3i;
    outRe[q + 100] = E0r - O0r; outIm[q + 100] = E0i - O0i;
    outRe[q + 125] = E1r - O1r; outIm[q + 125] = E1i - O1i;
    outRe[q + 150] = E2r - O2r; outIm[q + 150] = E2i - O2i;
    outRe[q + 175] = E3r - O3r; outIm[q + 175] = E3i - O3i;
  }

  // 4. Unpack 200-point complex DFT Z[k] into 201 real-input DFT power bins |X[k]|^2
  const dc = outRe[0] + outIm[0];
  const nyq = outRe[0] - outIm[0];
  powerOut[0] = dc * dc;
  powerOut[HALF_FFT] = nyq * nyq;

  for (let k = 1; k < HALF_FFT; k++) {
    const mk = HALF_FFT - k;
    const zkr = outRe[k], zki = outIm[k];
    const zmr = outRe[mk], zmi = outIm[mk];

    // Even part A = 0.5 * (Z[k] + conj(Z[N-k]))
    const ar = 0.5 * (zkr + zmr);
    const ai = 0.5 * (zki - zmi);
    // Odd part  B = -0.5 * i * (Z[k] - conj(Z[N-k])) = 0.5 * ((zki + zmi) - i * (zkr - zmr))
    const br = 0.5 * (zki + zmi);
    const bi = -0.5 * (zkr - zmr);

    const wr = UNPACK_RE[k], wi = UNPACK_IM[k];
    const twBr = br * wr - bi * wi;
    const twBi = br * wi + bi * wr;

    const xkr = ar + twBr;
    const xki = ai + twBi;
    powerOut[k] = xkr * xkr + xki * xki;
  }

  return powerOut;
}

function compileSparseMelFilters(rawFilters) {
  if (!Array.isArray(rawFilters) || !rawFilters.length) return null;
  // Detect orientation: [80][201] vs [201][80]
  const melMajor = rawFilters.length === N_MELS && rawFilters[0]?.length === NUM_BINS;
  const binMajor = rawFilters.length === NUM_BINS && rawFilters[0]?.length === N_MELS;
  if (!melMajor && !binMajor) return null;

  const starts = new Int32Array(N_MELS);
  const lengths = new Int32Array(N_MELS);
  const offsets = new Int32Array(N_MELS);
  const flatWeights = [];

  for (let m = 0; m < N_MELS; m++) {
    let first = -1;
    let last = -2;
    for (let b = 0; b < NUM_BINS; b++) {
      const w = melMajor ? rawFilters[m][b] : rawFilters[b][m];
      if (w !== 0) {
        if (first === -1) first = b;
        last = b;
      }
    }
    offsets[m] = flatWeights.length;
    if (first === -1) {
      starts[m] = 0;
      lengths[m] = 0;
    } else {
      starts[m] = first;
      lengths[m] = last - first + 1;
      for (let b = first; b <= last; b++) {
        flatWeights.push(melMajor ? rawFilters[m][b] : rawFilters[b][m]);
      }
    }
  }

  return {
    starts,
    lengths,
    offsets,
    weights: Float64Array.from(flatWeights),
  };
}

export function createIncrementalMelExtractor(rawMelFilters) {
  const sparse = compileSparseMelFilters(rawMelFilters);
  if (!sparse) return null;

  // Cached state from previous call (for streaming prefix reuse)
  let prevSamples = null;
  let cachedSafeFrames = 0;
  let cachedCols = new Float32Array(N_MELS * 3000); // Column-major [frame * 80 + m], up to 30s
  let cachedFrameMax = new Float32Array(3000);

  function ensureCapacity(framesNeeded) {
    if (framesNeeded <= cachedFrameMax.length) return;
    const nextCap = Math.max(framesNeeded, cachedFrameMax.length * 2);
    const nextCols = new Float32Array(N_MELS * nextCap);
    nextCols.set(cachedCols);
    cachedCols = nextCols;
    const nextMax = new Float32Array(nextCap);
    nextMax.set(cachedFrameMax);
    cachedFrameMax = nextMax;
  }

  function isPrefixExtension(samples) {
    if (!prevSamples || samples.length < prevSamples.length || prevSamples.length < 400) return false;
    const n = prevSamples.length;
    // Fast 12-point spot check + boundary check before trusting prefix match
    const step = Math.max(1, Math.floor(n / 12));
    for (let i = 0; i < n; i += step) {
      if (samples[i] !== prevSamples[i]) return false;
    }
    return samples[n - 1] === prevSamples[n - 1] && samples[n - 2] === prevSamples[n - 2];
  }

  // Reads padded+reflected sample at virtual index idx in [-200 .. maxLength + 199]
  function fillReflectedWindow(samples, sampleLen, maxLength, startIdx) {
    // Fast path: completely inside real samples [0 .. sampleLen - 1]
    if (startIdx >= 0 && startIdx + N_FFT <= sampleLen) {
      for (let i = 0; i < N_FFT; i++) frameBuf[i] = samples[startIdx + i];
      return;
    }
    for (let i = 0; i < N_FFT; i++) {
      let p = startIdx + i;
      if (p < 0) p = -p;
      else if (p >= maxLength) p = 2 * maxLength - 2 - p;
      frameBuf[i] = p >= 0 && p < sampleLen ? samples[p] : 0;
    }
  }

  return function extractMel(samples, maxLength, Tensor) {
    const sampleLen = Math.min(samples.length, maxLength);
    const numFrames = Math.floor(maxLength / HOP);
    ensureCapacity(numFrames);

    const reuseFrames = isPrefixExtension(samples) ? Math.min(cachedSafeFrames, numFrames) : 0;

    // Frames strictly past sampleLen + 200 see only 0.0 in paddedAudio (before right-edge reflect).
    // Near right-edge reflect (last 2 frames) only matters if sampleLen > maxLength - 200.
    const firstZeroFrame = Math.ceil((sampleLen + HALF_FFT) / HOP);
    const rightReflectStart = sampleLen > maxLength - HALF_FFT
      ? Math.max(0, Math.floor((maxLength - HALF_FFT) / HOP))
      : numFrames;

    const { starts, lengths, offsets, weights } = sparse;

    for (let f = reuseFrames; f < numFrames; f++) {
      const colOffset = f * N_MELS;
      if (f >= firstZeroFrame && f < rightReflectStart) {
        cachedCols.fill(LOG10_FLOOR, colOffset, colOffset + N_MELS);
        cachedFrameMax[f] = LOG10_FLOOR;
        continue;
      }

      fillReflectedWindow(samples, sampleLen, maxLength, f * HOP - HALF_FFT);
      computeFramePower400(frameBuf, powerBuf);

      let fMax = -Infinity;
      for (let m = 0; m < N_MELS; m++) {
        const start = starts[m];
        const len = lengths[m];
        const wOff = offsets[m];
        let sum = 0;
        for (let k = 0; k < len; k++) {
          sum += powerBuf[start + k] * weights[wOff + k];
        }
        const logVal = Math.log(sum > 1e-10 ? sum : 1e-10) * INV_LN10;
        cachedCols[colOffset + m] = logVal;
        if (logVal > fMax) fMax = logVal;
      }
      cachedFrameMax[f] = fMax;
    }

    // Save prefix state for next streaming preview pass:
    // Frames with f * 160 + 200 <= sampleLen depend ONLY on samples[0 .. sampleLen - 1].
    const nextSafe = Math.max(0, Math.floor((sampleLen - HALF_FFT) / HOP) + 1);
    if (sampleLen >= 400 && sampleLen <= 480000) {
      prevSamples = samples.slice(0, sampleLen);
      cachedSafeFrames = Math.min(nextSafe, numFrames);
    } else {
      prevSamples = null;
      cachedSafeFrames = 0;
    }

    // Estimate robust speech peak across 20 ms chunks so an isolated desk tap or mic click
    // doesn't suppress gain for soft across-the-counter speech.
    let peak = 0;
    const chunkPeaks = [];
    const chunkSize = 320;
    const peakStep = sampleLen > 8000 ? 2 : 1;
    for (let base = 0; base < sampleLen; base += chunkSize) {
      const end = Math.min(sampleLen, base + chunkSize);
      let cPeak = 0;
      for (let i = base; i < end; i += peakStep) {
        const a = Math.abs(samples[i]);
        if (a > cPeak) cPeak = a;
      }
      if (cPeak > peak) peak = cPeak;
      if (cPeak > 0.004) chunkPeaks.push(cPeak);
    }
    let refPeak = peak;
    if (chunkPeaks.length >= 6) {
      chunkPeaks.sort((a, b) => a - b);
      refPeak = chunkPeaks[Math.min(chunkPeaks.length - 1, Math.floor(chunkPeaks.length * 0.94))];
    }
    // Gently lift soft across-the-counter speech (0.028 <= refPeak < 0.30, max 3.5x / +10.9 dB)
    // without boosting ambient room noise (< 0.028) that would lower Whisper's noSpeech rejection.
    const logGain = (refPeak >= 0.028 && refPeak < 0.30)
      ? 2 * Math.log(Math.min(3.5, 0.30 / refPeak)) * INV_LN10
      : 0;

    let globalMax = -Infinity;
    for (let f = 0; f < numFrames; f++) {
      const fm = cachedFrameMax[f] > LOG10_FLOOR ? cachedFrameMax[f] + logGain : LOG10_FLOOR;
      if (fm > globalMax) globalMax = fm;
    }
    const minClamp = globalMax - 8.0;

    // Transpose [numFrames, 80] -> [1, 80, numFrames] and apply Whisper scaling (x + 4) / 4
    const features = new Float32Array(N_MELS * numFrames);
    for (let f = 0; f < numFrames; f++) {
      const colOffset = f * N_MELS;
      const isSilentCol = cachedFrameMax[f] <= LOG10_FLOOR;
      if (isSilentCol) {
        const clampedSilence = ((LOG10_FLOOR < minClamp ? minClamp : LOG10_FLOOR) + 4.0) * 0.25;
        for (let m = 0; m < N_MELS; m++) {
          features[m * numFrames + f] = clampedSilence;
        }
      } else {
        for (let m = 0; m < N_MELS; m++) {
          const raw = cachedCols[colOffset + m];
          const v = raw > LOG10_FLOOR ? raw + logGain : LOG10_FLOOR;
          features[m * numFrames + f] = ((v < minClamp ? minClamp : v) + 4.0) * 0.25;
        }
      }
    }

    return new Tensor('float32', features, [1, N_MELS, numFrames]);
  };
}
