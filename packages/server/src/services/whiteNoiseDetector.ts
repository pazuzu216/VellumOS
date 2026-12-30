/**
 * White Noise Detector using FFT and Neural Network
 * Ported from Delphi RND project (NeuroBP.pas, FFT.pas, Main.pas)
 *
 * The neural network was trained to recognize white noise patterns
 * in the frequency spectrum of audio input.
 */

import * as fs from "fs";

// Neural network configuration (matches Delphi implementation)
const NN_INPUTS = 100;   // 100 boolean inputs from FFT analysis
const NN_HIDDEN = 4;     // 4 hidden neurons
const NN_OUTPUTS = 1;    // 1 output (noise quality 0-1)

/**
 * Simple FFT implementation (Cooley-Tukey radix-2)
 * Ported from Delphi FFT.pas
 */
function fft(ar: number[], ai: number[], n: number): void {
  const m = Math.round(Math.log2(n));
  const n2 = n >>> 1;

  // Bit-reversal permutation
  let l = 1;
  for (let k = 0; k < n - 1; k++) {
    if (k < l - 1) {
      // Swap ar[k] <-> ar[l-1] and ai[k] <-> ai[l-1]
      let tmp = ar[l - 1];
      ar[l - 1] = ar[k];
      ar[k] = tmp;
      tmp = ai[l - 1];
      ai[l - 1] = ai[k];
      ai[k] = tmp;
    }
    let j = n2;
    while (j < l) {
      l -= j;
      j >>>= 1;
    }
    l += j;
  }

  // Cooley-Tukey FFT
  let l2 = 1;
  for (let level = 0; level < m; level++) {
    const l1 = l2;
    l2 = l1 << 1;
    let q = 0;
    const qStep = Math.PI / l1;

    for (let k = 0; k < l1; k++) {
      const u = Math.cos(q);
      const v = -Math.sin(q);
      q += qStep;

      for (let j = k; j < n; j += l2) {
        const i = j + l1;
        const a1 = ar[i] * u - ai[i] * v;
        const a2 = ar[i] * v + ai[i] * u;
        ar[i] = ar[j] - a1;
        ar[j] = ar[j] + a1;
        ai[i] = ai[j] - a2;
        ai[j] = ai[j] + a2;
      }
    }
  }
}

/**
 * Compute FFT magnitude spectrum from audio samples
 */
function computeFFTMagnitude(samples: number[], fftSize: number): number[] {
  const ar = new Array(fftSize).fill(0);
  const ai = new Array(fftSize).fill(0);

  // Copy samples to real part
  for (let i = 0; i < Math.min(samples.length, fftSize); i++) {
    ar[i] = samples[i];
  }

  // Perform FFT
  fft(ar, ai, fftSize);

  // Compute magnitude spectrum (only first half is meaningful)
  const magnitude = new Array(fftSize / 2);
  for (let i = 1; i < fftSize / 2; i++) {
    magnitude[i] = Math.sqrt(ar[i] * ar[i] + ai[i] * ai[i]);
  }
  magnitude[0] = 0; // DC component

  return magnitude;
}

/**
 * Convert FFT magnitude to neural network input
 * Ported from Delphi Main.pas FFTtoTrain()
 *
 * Creates 100 boolean features from FFT:
 * - 20 logarithmically-spaced frequency bands
 * - 5 threshold levels per band
 */
function fftToTrainData(fftMagnitude: number[], lenIn: number, lenOut: number): boolean[] {
  const result = new Array(lenOut).fill(false);
  const tmp = Math.floor(lenOut / 5); // 20 bands
  const step = lenIn / tmp;

  // Calculate average magnitude for each logarithmic band
  const bandAvg = new Array(tmp).fill(0);
  let maxAvg = 1; // Avoid division by zero

  for (let t = 1; t < tmp; t++) {
    const startBin = Math.round(step * Math.log10(t));
    const endBin = Math.round(step * Math.log10(t + 1));

    if (endBin > startBin) {
      let sum = 0;
      // Delphi loop is INCLUSIVE: for tt:=startBin to endBin do
      // So we use <= endBin to match Delphi's behavior
      for (let bin = startBin; bin <= endBin && bin < fftMagnitude.length; bin++) {
        sum += fftMagnitude[bin] || 0;
      }
      // Delphi divides by (endBin - startBin), NOT (endBin - startBin + 1)
      // This matches the original Delphi implementation exactly
      bandAvg[t] = sum / (endBin - startBin);
      if (bandAvg[t] > maxAvg) {
        maxAvg = bandAvg[t];
      }
    }
  }

  // Create 5 threshold levels for each band
  for (let level = 0; level < 5; level++) {
    const threshold = (tmp * (level + 1)) - 17;
    for (let t = 1; t < tmp; t++) {
      const normalized = Math.round(100 * bandAvg[t] / maxAvg);
      if (normalized > threshold) {
        result[level * tmp + t - 1] = true;
      }
    }
  }

  return result;
}

/**
 * Sigmoid activation function
 */
function sigmoid(x: number): number {
  if (x > 50) return 1;
  if (x < -50) return 0;
  return 1 / (1 + Math.exp(-x));
}

/**
 * White Noise Detector class
 */
export class WhiteNoiseDetector {
  private w1: number[] = []; // Input to hidden weights (100 * 4 = 400)
  private w2: number[] = []; // Hidden to output weights (4 * 1 = 4)
  private initialized = false;
  private sampleBuffer: number[] = [];
  private readonly fftSize = 2048;
  private readonly bufferSize = 2048;
  private smoothedOutput = 0;
  private readonly smoothingFactor = 1 / 6; // Match Delphi: (new + 5*old) / 6

  constructor() {}

  /**
   * Load pre-trained weights from sync.dat
   */
  loadWeights(weightsPath: string): boolean {
    try {
      const buffer = fs.readFileSync(weightsPath);

      // sync.dat contains 404 doubles (64-bit floats)
      // W1: 100*4 = 400 weights, W2: 4*1 = 4 weights
      const expectedSize = (NN_INPUTS * NN_HIDDEN + NN_HIDDEN * NN_OUTPUTS) * 8;

      if (buffer.length !== expectedSize) {
        console.error(`[white-noise] Invalid weights file size: ${buffer.length} (expected ${expectedSize})`);
        return false;
      }

      // Read W1 weights (input -> hidden)
      this.w1 = new Array(NN_INPUTS * NN_HIDDEN);
      for (let i = 0; i < NN_INPUTS * NN_HIDDEN; i++) {
        this.w1[i] = buffer.readDoubleLE(i * 8);
      }

      // Read W2 weights (hidden -> output)
      this.w2 = new Array(NN_HIDDEN * NN_OUTPUTS);
      const w2Offset = NN_INPUTS * NN_HIDDEN * 8;
      for (let i = 0; i < NN_HIDDEN * NN_OUTPUTS; i++) {
        this.w2[i] = buffer.readDoubleLE(w2Offset + i * 8);
      }

      this.initialized = true;
      console.log("[white-noise] Model loaded");
      return true;
    } catch (err) {
      console.error("[white-noise] Model load failed");
      return false;
    }
  }

  /**
   * Feed audio samples to the detector
   */
  addSamples(samples: number[]): void {
    this.sampleBuffer.push(...samples);

    // Keep buffer at manageable size
    if (this.sampleBuffer.length > this.bufferSize * 2) {
      this.sampleBuffer = this.sampleBuffer.slice(-this.bufferSize);
    }
  }

  /**
   * Process buffered samples and return noise quality (0-100)
   */
  analyze(): number {
    if (!this.initialized) {
      return 0;
    }

    if (this.sampleBuffer.length < this.fftSize) {
      return Math.round(this.smoothedOutput * 100);
    }

    // Get most recent samples for FFT
    const samples = this.sampleBuffer.slice(-this.fftSize);

    // Compute FFT magnitude
    const magnitude = computeFFTMagnitude(samples, this.fftSize);

    // Convert to neural network input (100 boolean features)
    const nnInput = fftToTrainData(magnitude, this.fftSize / 2, NN_INPUTS);

    // Forward pass through neural network
    const output = this.forwardPass(nnInput);

    // Apply smoothing (matches Delphi: (new + 5*old) / 6)
    this.smoothedOutput = this.smoothingFactor * output + (1 - this.smoothingFactor) * this.smoothedOutput;

    // Shift buffer to process new data next time
    this.sampleBuffer = this.sampleBuffer.slice(this.fftSize / 2);

    return Math.round(this.smoothedOutput * 100);
  }

  /**
   * Neural network forward pass
   * Input -> Hidden (sigmoid) -> Output (sigmoid)
   */
  private forwardPass(input: boolean[]): number {
    // Hidden layer
    const hidden = new Array(NN_HIDDEN);
    for (let h = 0; h < NN_HIDDEN; h++) {
      let sum = 0;
      for (let i = 0; i < NN_INPUTS; i++) {
        if (input[i]) {
          // Weight index: h + i * NN_HIDDEN (matches Delphi: W1^[nn + n*OldSkult])
          sum += this.w1[h + i * NN_HIDDEN];
        }
      }
      hidden[h] = sigmoid(sum);
    }

    // Output layer
    let output = 0;
    for (let h = 0; h < NN_HIDDEN; h++) {
      // Weight index: 0 + h * NN_OUTPUTS (matches Delphi: W2^[nn + n*OldUt])
      output += hidden[h] * this.w2[h * NN_OUTPUTS];
    }

    return sigmoid(output);
  }

  /**
   * Check if detector is ready
   */
  isReady(): boolean {
    return this.initialized;
  }

  /**
   * Reset the detector state
   */
  reset(): void {
    this.sampleBuffer = [];
    this.smoothedOutput = 0;
  }
}
