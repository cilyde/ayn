/*
 * Audio-thread processors.
 *
 *  capture   batches raw microphone samples and reports the input level.
 *  denoise   gentle spectral noise reduction, used ONLY for monitoring.
 *
 * Recognition always receives the untouched signal. The noise and echo
 * benchmarks pass without cleaning, and cleaning could remove real detail.
 */
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 25);
    this.buffer = new Float32Array(this.size);
    this.filled = 0;
    this.energy = 0;
    this.peak = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const channels = input.length;
    const n = input[0].length;
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let c = 0; c < channels; c++) v += input[c][i];
      v /= channels;
      this.buffer[this.filled++] = v;
      this.energy += v * v;
      const a = v < 0 ? -v : v;
      if (a > this.peak) this.peak = a;
      if (this.filled === this.size) {
        const samples = this.buffer;
        const rms = Math.sqrt(this.energy / this.size);
        this.port.postMessage({ samples, rms, peak: this.peak }, [samples.buffer]);
        this.buffer = new Float32Array(this.size);
        this.filled = 0;
        this.energy = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}

/** In-place radix-2 FFT. */
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
}

class DenoiseProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = 1024;
    this.hop = 256;
    this.window = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++)
      this.window[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.n));
    const bins = this.n / 2 + 1;
    this.input = new Float32Array(this.n);
    this.overlap = new Float32Array(this.n);
    this.output = new Float32Array(this.hop);
    this.at = 0;
    this.noise = new Float32Array(bins).fill(1e-4);
    this.smooth = new Float32Array(bins);
    this.gain = new Float32Array(bins).fill(1);
    this.re = new Float32Array(this.n);
    this.im = new Float32Array(this.n);
    this.lowBin = Math.ceil((70 * this.n) / sampleRate);
  }
  frame() {
    const { n, re, im, window, noise, smooth, gain } = this;
    for (let i = 0; i < n; i++) {
      re[i] = this.input[i] * window[i];
      im[i] = 0;
    }
    fft(re, im, false);
    for (let k = 0; k <= n / 2; k++) {
      const power = re[k] * re[k] + im[k] * im[k];
      smooth[k] = 0.7 * smooth[k] + 0.3 * power;
      // Noise follows dips quickly and rises very slowly, so a long madd is
      // never learned as noise.
      noise[k] = smooth[k] < noise[k]
        ? 0.9 * noise[k] + 0.1 * smooth[k]
        : Math.min(noise[k] * 1.0015 + 1e-12, smooth[k]);
      const snr = Math.max(0, smooth[k] / (noise[k] * 2 + 1e-12) - 1);
      let g = Math.max(0.16, snr / (1 + snr));
      if (k < this.lowBin) g = 0.02;
      gain[k] = 0.6 * gain[k] + 0.4 * g;
      re[k] *= gain[k];
      im[k] *= gain[k];
      if (k > 0 && k < n / 2) {
        re[n - k] = re[k];
        im[n - k] = -im[k];
      }
    }
    fft(re, im, true);
    const scale = (2 * this.hop) / n;
    for (let i = 0; i < n; i++) this.overlap[i] += re[i] * window[i] * scale;
    this.output.set(this.overlap.subarray(0, this.hop));
    this.overlap.copyWithin(0, this.hop);
    this.overlap.fill(0, n - this.hop);
  }
  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    const out = outputs[0];
    const n = out[0].length;
    for (let i = 0; i < n; i++) {
      const value = this.output[this.at];
      for (let c = 0; c < out.length; c++) out[c][i] = value;
      this.input[this.n - this.hop + this.at] = input ? input[i] : 0;
      if (++this.at === this.hop) {
        this.at = 0;
        this.frame();
        this.input.copyWithin(0, this.hop);
      }
    }
    return true;
  }
}

registerProcessor("capture", CaptureProcessor);
registerProcessor("denoise", DenoiseProcessor);
