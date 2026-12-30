/**
 * Audio Entropy Service
 *
 * Captures audio from sound card and extracts entropy from the least significant
 * bits of audio samples. Based on the Delphi RND implementation.
 *
 * The LSBs of audio samples contain thermal noise from the ADC which provides
 * good entropy for random number generation.
 */

import { RngService } from "../../../shared/src/rng/rng.service";
import { WhiteNoiseDetector } from "./whiteNoiseDetector";
import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";

// Lazy-load naudiodon to make it optional
let portAudio: typeof import("naudiodon") | null = null;

export interface AudioEntropyOptions {
  rngService: RngService;
  deviceId?: number;        // Audio input device ID (-1 for default)
  autoStart?: boolean;      // Used when no persisted runtime state exists
  stateFilePath?: string;   // Persists desired running state and selected device
  sampleRate?: number;      // Sample rate in Hz (default 11025, matching Delphi)
  channels?: number;        // Number of channels (default 1 = mono)
  bitsPerSample?: number;   // Bits per sample (default 16)
  framesPerBuffer?: number; // Buffer size in frames (default 1024)
}

export interface AudioEntropyStatus {
  running: boolean;
  captureStalled: boolean;
  lastBufferAt: string | null;
  sampleAgeMs: number | null;
  desiredRunning: boolean;
  configuredDeviceId: number;
  deviceName: string | null;
  sampleRate: number;
  bytesExtracted: number;
  bufferLevel: number;
  errorMessage: string | null;
  volumePercent: number;       // Current volume level 0-100%
  volumeAverage: number;       // Running average volume 0-100%
  noisePercent: number;        // White noise quality 0-100%
  qualityGateEnabled: boolean; // Whether quality gate is active
  qualityPaused: boolean;      // Whether entropy paused due to poor quality
}

export interface AudioEntropyNativeProbe {
  ok: boolean;
  inputDeviceCount: number;
  error: string;
}

/**
 * Converts a signed 16-bit sample to Delphi's one's complement format.
 * Matches Delphi: if SP^<0 then v:=1+NOT(ABS(SP^)) else v:=SP^
 * This conversion happens BEFORE filtering in Delphi.
 */
function toDelphiFormat(sample: number): number {
  if (sample < 0) {
    // One's complement of absolute value plus 1
    return (1 + (~Math.abs(sample))) & 0xFFFF;
  } else {
    return sample & 0xFFFF;
  }
}

/**
 * Extracts entropy bits using XOR folding.
 * Matches Delphi's ByteToRndX function exactly.
 * Input should already be in Delphi format (from toDelphiFormat).
 */
function byteToRndX(data: number, bitCount: number): number {
  // XOR fold 16 bits into bitCount output bits (matching Delphi's ByteToRndX)
  const bits: number[] = new Array(bitCount).fill(0);
  let t = 0;
  for (let l = 0; l < 16; l++) {
    bits[t] ^= data & 1;
    data >>>= 1;
    t = (t + 1) % bitCount;
  }

  // Build result from bits
  let result = 0;
  for (let i = 0; i < bitCount; i++) {
    result |= bits[i] << i;
  }
  return result;
}

interface PersistedAudioEntropyState {
  version: 1;
  enabled: boolean;
  deviceId: number;
  updatedAt: string;
}

// Raw input calibration for the entropy volume meter.
// The earlier scale intentionally exaggerated quiet raw audio to mimic the old
// Delphi AGC behavior. That made modest input show up close to 100%.
// This reference keeps the displayed percent closer to actual incoming level.
// After the spike fix, the reading still felt a bit conservative, so the meter is
// nudged roughly 33% upward relative to the previous calibration.
const RAW_VOLUME_DISPLAY_REFERENCE = 3375;

// Volume quality thresholds should stay tied to the legacy meter semantics:
// red below 50%, green up to 90%, red again above 90%.
// The display calibration can move, but the meaning of "red" should not.
const VOLUME_GREEN_MIN = 50;
const VOLUME_GREEN_MAX = 90;
const VOLUME_CRITICAL_LOW = 50;
const VOLUME_CRITICAL_HIGH = 90;
const VOLUME_MAX_STEP_UP = 4;
const VOLUME_MAX_STEP_DOWN = 8;
const AUDIO_CAPTURE_STALE_AFTER_MS = 5_000;
const AUDIO_INPUT_RECOVERY_DELAY_MS = 1_000;
const AUDIO_ERROR_LOG_INTERVAL_MS = 30_000;

export class AudioEntropyService {
  private audioInput: any = null;
  private running = false;
  private captureStartedAtMs = 0;
  private lastBufferAtMs = 0;
  private deviceName: string | null = null;
  private sampleRate: number;
  private bytesExtracted = 0;
  private errorMessage: string | null = null;
  private readonly rngService: RngService;
  private readonly options: {
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
    framesPerBuffer: number;
  };
  private readonly stateFilePath: string | null;
  private desiredRunning: boolean;
  private configuredDeviceId: number;
  private activeDeviceSelection: number | null = null;
  private controlQueue: Promise<void> = Promise.resolve();
  private stateWriteQueue: Promise<void> = Promise.resolve();
  private stateWriteSerial = 0;
  private audioRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastAudioErrorLogAt = 0;
  private suppressedAudioErrors = 0;

  // Volume tracking
  private currentVolume = 0;           // Current volume 0-100% (smoothed)
  private volumeSum = 0;               // Sum for averaging
  private volumeSampleCount = 0;       // Number of samples for averaging
  private meterEnabled = false;        // Whether meter display is active
  private meterCallback: ((volume: number, noise: number, isGreenZone: boolean) => void) | null = null;
  private readonly volumeSmoothingFactor = 0.15; // Lower = smoother (0.1-0.3 typical)

  // White noise detection
  private noiseDetector: WhiteNoiseDetector;
  private currentNoise = 0;            // White noise quality 0-100% (smoothed)
  private lastRawNoise = -1;           // Track last raw value to detect new analysis
  private readonly noiseSmoothingFactor = 0.25; // Only applied on NEW detector values

  // Quality gate - pauses audio entropy feeding when quality degrades to red zone.
  // It must not globally pause dice/RNG, because verifiable entropy can fall back
  // to OS crypto or other signed sources when TSim audio is weak/unavailable.
  private qualityGateEnabled = false;
  private qualityPaused = false;       // True when entropy paused due to poor quality
  private qualityAlertCallback: ((paused: boolean, reason: string) => void) | null = null;
  private readonly qualityCheckInterval = 1; // Check quality every buffer for fast response
  private qualityCheckCounter = 0;
  private noiseHistory: number[] = [];  // Track last 10 noise values for quality gate
  private volumeHistory: number[] = []; // Track last 10 volume values for quality gate
  private readonly historySize = 10;

  constructor(options: AudioEntropyOptions) {
    this.rngService = options.rngService;
    this.sampleRate = options.sampleRate ?? 11025; // Match Delphi Truly Random
    this.configuredDeviceId = this.normalizeDeviceId(options.deviceId, -1);
    this.desiredRunning = options.autoStart ?? false;
    this.stateFilePath = options.stateFilePath ? path.resolve(options.stateFilePath) : null;
    this.options = {
      sampleRate: this.sampleRate,
      channels: options.channels ?? 1,
      bitsPerSample: options.bitsPerSample ?? 16,
      framesPerBuffer: options.framesPerBuffer ?? 1024,
    };
    this.loadPersistedState();

    // Initialize white noise detector
    this.noiseDetector = new WhiteNoiseDetector();
    const weightsPath = path.join(__dirname, "../../assets/sync.dat");
    if (!this.noiseDetector.loadWeights(weightsPath)) {
      console.warn("[audio-entropy] White noise detector not available (missing sync.dat)");
    }
  }

  static probeNativeAccess(
    timeoutMs = 5_000,
    modulePathOverride = "",
  ): Promise<AudioEntropyNativeProbe> {
    let modulePath = String(modulePathOverride || "").trim();
    if (!modulePath) {
      try {
        modulePath = require.resolve("naudiodon");
      } catch {
        return Promise.resolve({
          ok: false,
          inputDeviceCount: 0,
          error: "naudiodon is not installed",
        });
      }
    }
    const boundedTimeoutMs = Math.max(250, Math.min(30_000, Math.floor(timeoutMs)));
    const script = [
      "const modulePath = process.argv[1];",
      "const finish = (payload, code) => {",
      "  process.stdout.write(JSON.stringify(payload), () => process.exit(code));",
      "};",
      "try {",
      "  const portAudio = require(modulePath);",
      "  const devices = portAudio.getDevices();",
      "  const inputDeviceCount = Array.isArray(devices)",
      "    ? devices.filter((device) => Number(device && device.maxInputChannels) > 0).length",
      "    : 0;",
      "  finish({ ok: inputDeviceCount > 0, inputDeviceCount, error: inputDeviceCount > 0 ? '' : 'No audio input devices found' }, inputDeviceCount > 0 ? 0 : 2);",
      "} catch (error) {",
      "  finish({ ok: false, inputDeviceCount: 0, error: error && error.message ? error.message : String(error) }, 2);",
      "}",
    ].join("\n");

    return new Promise((resolve) => {
      let settled = false;
      let output = "";
      const child = spawn(process.execPath, ["-e", script, modulePath], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const finish = (result: AudioEntropyNativeProbe) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        finish({
          ok: false,
          inputDeviceCount: 0,
          error: `Audio device probe timed out after ${boundedTimeoutMs} ms`,
        });
      }, boundedTimeoutMs);
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (output.length < 16_384) output += chunk;
      });
      child.once("error", (error) => {
        finish({
          ok: false,
          inputDeviceCount: 0,
          error: error.message || String(error),
        });
      });
      child.once("close", () => {
        try {
          const parsed = JSON.parse(output || "{}");
          finish({
            ok: parsed.ok === true,
            inputDeviceCount: Math.max(0, Math.floor(Number(parsed.inputDeviceCount) || 0)),
            error: String(parsed.error || ""),
          });
        } catch {
          finish({
            ok: false,
            inputDeviceCount: 0,
            error: "Audio device probe returned an invalid response",
          });
        }
      });
    });
  }

  recordStartFailure(message: string): void {
    this.running = false;
    this.errorMessage = String(message || "Audio entropy input is unavailable");
  }

  start(deviceId?: number): Promise<boolean> {
    const operation = this.controlQueue.then(() => this.startInternal(deviceId));
    this.controlQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async startInternal(deviceId?: number): Promise<boolean> {
    if (deviceId !== undefined && (!Number.isInteger(deviceId) || deviceId < -1)) {
      this.errorMessage = `Invalid audio input device ID: ${String(deviceId)}`;
      return false;
    }

    const targetDeviceId = deviceId ?? this.configuredDeviceId;
    this.desiredRunning = true;
    this.configuredDeviceId = targetDeviceId;
    await this.persistDesiredState();

    // If already running, check if we need to restart with a different device
    if (this.running) {
      if (deviceId === undefined || this.activeDeviceSelection === targetDeviceId) {
        return true;
      }
      console.log(`[audio-entropy] Stopping to switch from current device to device ${targetDeviceId}`);
      this.stopCapture();
    }

    try {
      // Lazy load naudiodon
      if (!portAudio) {
        try {
          portAudio = await import("naudiodon");
        } catch (err) {
          this.errorMessage = "naudiodon not installed. Run: npm install naudiodon";
          console.error("[audio-entropy]", this.errorMessage);
          return false;
        }
      }

      // Get device info
      const devices = portAudio.getDevices();
      const inputDevices = devices.filter((d: any) => d.maxInputChannels > 0);

      if (inputDevices.length === 0) {
        this.errorMessage = "No audio input devices found";
        console.error("[audio-entropy]", this.errorMessage);
        return false;
      }

      // Select device
      let device: any;
      let deviceIndex: number = -1;
      if (targetDeviceId >= 0) {
        // First try to find by d.id property
        device = devices.find((d: any) => d.id === targetDeviceId);
        if (device) {
          deviceIndex = devices.indexOf(device);
        } else {
          // Fallback: use targetDeviceId as array index (for USB devices with undefined d.id)
          if (targetDeviceId < devices.length) {
            device = devices[targetDeviceId];
            deviceIndex = targetDeviceId;
          }
        }
        if (!device || device.maxInputChannels === 0) {
          this.errorMessage = `Device ${targetDeviceId} not found or has no input`;
          console.error("[audio-entropy]", this.errorMessage);
          return false;
        }
      } else {
        // Use default input device
        device = inputDevices[0];
        deviceIndex = devices.indexOf(device);
      }

      // Use array index as device ID if d.id is not a valid finite number
      // (handles undefined, null, NaN, Infinity - common with USB devices)
      const effectiveDeviceId = Number.isFinite(device.id) ? device.id : deviceIndex;
      this.deviceName = device.name || `Device ${effectiveDeviceId}`;
      console.log(`[audio-entropy] Using device: ${this.deviceName} (ID: ${effectiveDeviceId})`);

      // Create audio input stream
      const audioInput = new (portAudio as any).AudioIO({
        inOptions: {
          channelCount: this.options.channels,
          sampleFormat: this.options.bitsPerSample === 16
            ? portAudio.SampleFormat16Bit
            : portAudio.SampleFormat8Bit,
          sampleRate: this.options.sampleRate,
          framesPerBuffer: this.options.framesPerBuffer,
          deviceId: effectiveDeviceId,
          closeOnError: false,
        },
      });
      this.audioInput = audioInput;

      // naudiodon installs an unconditional console.error listener. Replace it
      // so expected PortAudio overflows cannot flood watchdog logs.
      if (typeof audioInput.removeAllListeners === "function") {
        audioInput.removeAllListeners("error");
      }

      // Process audio data
      audioInput.on("data", (buffer: Buffer) => {
        if (this.audioInput !== audioInput) return;
        this.processAudioBuffer(buffer);
      });

      audioInput.on("error", (err: Error) => {
        this.handleAudioInputError(audioInput, err);
      });

      // Start capturing
      audioInput.start();
      this.running = true;
      this.captureStartedAtMs = Date.now();
      this.lastBufferAtMs = 0;
      this.activeDeviceSelection = targetDeviceId;
      this.errorMessage = null;
      this.bytesExtracted = 0;

      console.log(`[audio-entropy] Started capturing at ${this.options.sampleRate}Hz`);
      return true;

    } catch (err) {
      this.errorMessage = (err as Error).message;
      console.error("[audio-entropy] Failed to start:", this.errorMessage);
      return false;
    }
  }

  stop(): Promise<void> {
    const operation = this.controlQueue.then(() => this.stopInternal());
    this.controlQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async stopInternal(): Promise<void> {
    this.desiredRunning = false;
    this.stopCapture();
    await this.persistDesiredState();
  }

  shouldAutoStart(): boolean {
    return this.desiredRunning;
  }

  getConfiguredDeviceId(): number {
    return this.configuredDeviceId;
  }

  async flushStatePersistence(): Promise<void> {
    await this.stateWriteQueue;
  }

  private stopCapture(): void {
    if (this.audioRecoveryTimer) {
      clearTimeout(this.audioRecoveryTimer);
      this.audioRecoveryTimer = null;
    }
    if (this.audioInput) {
      try {
        const stopped = this.audioInput.quit();
        if (stopped && typeof stopped.catch === "function") {
          stopped.catch((err: Error) => {
            console.warn("[audio-entropy] Error stopping:", err.message);
          });
        }
      } catch (err) {
        console.warn("[audio-entropy] Error stopping:", (err as Error).message);
      }
    }

    this.audioInput = null;
    this.activeDeviceSelection = null;
    this.captureStartedAtMs = 0;
    this.lastBufferAtMs = 0;
    const wasRunning = this.running;
    this.running = false;
    if (wasRunning) {
      console.log(`[audio-entropy] Stopped. Total bytes extracted: ${this.bytesExtracted}`);
    }
  }

  private handleAudioInputError(audioInput: any, error: Error): void {
    if (this.audioInput !== audioInput) return;
    const message = String(error?.message || error || "Audio input failed");
    this.errorMessage = message;
    this.running = false;
    this.captureStartedAtMs = 0;
    this.lastBufferAtMs = 0;

    const now = Date.now();
    if (now - this.lastAudioErrorLogAt >= AUDIO_ERROR_LOG_INTERVAL_MS) {
      const suppressed = this.suppressedAudioErrors;
      this.suppressedAudioErrors = 0;
      this.lastAudioErrorLogAt = now;
      console.warn(
        `[audio-entropy] Audio input interrupted: ${message}${suppressed ? ` (${suppressed} repeated errors suppressed)` : ""}`
      );
    } else {
      this.suppressedAudioErrors += 1;
    }

    if (!this.desiredRunning || this.audioRecoveryTimer) return;
    this.audioRecoveryTimer = setTimeout(() => {
      this.audioRecoveryTimer = null;
      if (!this.desiredRunning || this.audioInput !== audioInput) return;
      // The stream has already been destroyed by naudiodon on read failure.
      this.audioInput = null;
      this.activeDeviceSelection = null;
      void this.start(this.configuredDeviceId).then((started) => {
        if (!started) {
          console.warn(`[audio-entropy] Automatic input recovery failed: ${this.errorMessage || "unknown error"}`);
        }
      });
    }, AUDIO_INPUT_RECOVERY_DELAY_MS);
    try { (this.audioRecoveryTimer as any).unref?.(); } catch {}
  }

  private normalizeDeviceId(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isInteger(value) && value >= -1
      ? value
      : fallback;
  }

  private loadPersistedState(): void {
    if (!this.stateFilePath || !fs.existsSync(this.stateFilePath)) {
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFilePath, "utf8")) as Partial<PersistedAudioEntropyState>;
      if (typeof parsed.enabled !== "boolean") {
        throw new Error("missing enabled flag");
      }
      this.desiredRunning = parsed.enabled;
      this.configuredDeviceId = this.normalizeDeviceId(parsed.deviceId, this.configuredDeviceId);
      console.log(
        `[audio-entropy] Restored desired state: ${this.desiredRunning ? "enabled" : "disabled"}, device ${this.configuredDeviceId}`
      );
    } catch (err) {
      console.warn("[audio-entropy] Failed to load persisted input state:", (err as Error).message);
    }
  }

  private persistDesiredState(): Promise<void> {
    if (!this.stateFilePath) {
      return Promise.resolve();
    }
    const snapshot: PersistedAudioEntropyState = {
      version: 1,
      enabled: this.desiredRunning,
      deviceId: this.configuredDeviceId,
      updatedAt: new Date().toISOString(),
    };
    const stateFilePath = this.stateFilePath;
    const serial = ++this.stateWriteSerial;

    this.stateWriteQueue = this.stateWriteQueue.then(async () => {
      const tempPath = `${stateFilePath}.${process.pid}.${serial}.tmp`;
      try {
        await fs.promises.mkdir(path.dirname(stateFilePath), { recursive: true });
        await fs.promises.writeFile(tempPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
        await fs.promises.rename(tempPath, stateFilePath);
      } finally {
        await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
      }
    }).catch((err) => {
      console.warn("[audio-entropy] Failed to save input state:", (err as Error).message);
    });

    return this.stateWriteQueue;
  }

  private processAudioBuffer(buffer: Buffer): void {
    this.lastBufferAtMs = Date.now();
    const bytesPerSample = this.options.bitsPerSample / 8;
    const sampleCount = Math.floor(buffer.length / bytesPerSample);

    // First pass: calculate DC offset (mVer) and volume sums from RAW signed samples
    // Matches Delphi MakeRND.pas lines 487-507
    let mVer = 0;  // DC offset sum (from raw signed samples)
    let volSumPos = 0;
    let volSumNeg = 0;

    for (let i = 0; i < sampleCount; i++) {
      const vv = bytesPerSample === 2
        ? buffer.readInt16LE(i * 2)
        : buffer.readInt8(i);

      // Volume from raw signed samples (Delphi line 495):
      // if vv>0 then sVolP:=sVolP+vv else sVolN:=sVolN-vv;
      if (vv > 0) {
        volSumPos += vv;
      } else if (vv < 0) {
        volSumNeg += -vv;
      }

      // DC offset sum from raw signed samples (Delphi line 496):
      // mVer:=mVer+vv;
      mVer += vv;
    }

    // Calculate DC offset average (Delphi line 507): mVer:=mVer DIV (2*N)
    // Note: Delphi divides by 2*N, not N
    const dcOffset = sampleCount > 0 ? Math.floor(mVer / (2 * sampleCount)) : 0;

    // Second pass: extract entropy matching Delphi's exact order (lines 618-638):
    // 1. Convert to one's complement: if SP^<0 then v:=1+NOT(ABS(SP^)) else v:=SP^
    // 2. Filter on converted value: if ((v<>32768)AND(v<>0)AND(v<>32767))
    // 3. Add to FFT buffer: FFTu.OneCopyToBufferInt(v)
    // 4. Subtract DC: v:=v-mVer
    // 5. Extract entropy: ByteToRndX(Bits,v)
    let accumulator = 0;
    let bitCount = 0;
    const entropyBytes: number[] = [];
    const filteredSamples: number[] = [];  // For noise detector
    const ENTROPY_BITS = 6; // Delphi uses 6 bits per sample (line 460: Bits:=6)

    for (let i = 0; i < sampleCount; i++) {
      const rawSample = bytesPerSample === 2
        ? buffer.readInt16LE(i * 2)
        : buffer.readInt8(i);

      // Step 1: Convert to one's complement FIRST (Delphi line 620):
      // if SP^<0 then v:=1+NOT(ABS(SP^)) else v:=SP^
      const v = toDelphiFormat(rawSample);

      // Step 2: Filter on CONVERTED value (Delphi line 622):
      // if ((v<>32768)AND(v<>0)AND(v<>32767))
      if (v !== 32768 && v !== 0 && v !== 32767) {
        // Step 3: Add converted value to FFT buffer (Delphi line 624):
        // FFTu.OneCopyToBufferInt(v)
        filteredSamples.push(v);

        // Step 4: Subtract DC offset from converted value (Delphi line 625):
        // v:=v-mVer
        const vAdjusted = (v - dcOffset) & 0xFFFF;  // Keep as 16-bit

        // Step 5: Extract entropy bits (Delphi lines 626-637):
        // bc:=bc+Bits; d1:=(d1*PCnt)+ByteToRndX(Bits,v);
        // if bc>7 then begin Push(byte(d1)); bc:=0; d1:=0; end;
        // Note: Delphi resets bc and d1, discarding extra bits (4 out of 12)
        const entropy = byteToRndX(vAdjusted, ENTROPY_BITS);

        accumulator = (accumulator << ENTROPY_BITS) | entropy;
        bitCount += ENTROPY_BITS;

        // Match Delphi exactly: extract when >7 bits, then RESET (discard extra bits)
        if (bitCount > 7) {
          entropyBytes.push(accumulator & 0xFF);
          accumulator = 0;  // Reset like Delphi: d1:=0
          bitCount = 0;     // Reset like Delphi: bc:=0
        }
      }
    }

    // Feed filtered samples to noise detector (matches Delphi's FFT buffer)
    this.noiseDetector.addSamples(filteredSamples);

    // Calculate volume as percentage (0-100)
    // NOTE: Delphi uses scaleFactor=5000 but it has AGC (Automatic Gain Control) via
    // PIDvolume() that boosts the Windows mixer to maintain ~75% display. Without AGC,
    // raw audio has much lower average values (typically 50-200 vs 3000-4000 with AGC).
    // We use scaleFactor=120 to show meaningful values for raw (non-AGC) audio:
    //   avgVolume=60  → 50% (lower threshold)
    //   avgVolume=90  → 75% (typical good level)
    //   avgVolume=108 → 90% (upper threshold)
    // Recalibrated note: the actual scale used below is RAW_VOLUME_DISPLAY_REFERENCE,
    // not the old AGC-style scale mentioned in the legacy Delphi comment above.
    if (sampleCount > 0) {
      // Divide by TOTAL sample count (matching Delphi), not filtered count
      const avgVolume = Math.max(volSumPos, volSumNeg) / sampleCount;
      // Scale against the recalibrated raw-input reference instead of the old AGC-like UI scale.
      const scaledVolume = Math.min(100, (avgVolume / RAW_VOLUME_DISPLAY_REFERENCE) * 100);
      const limitedVolume = Math.min(
        this.currentVolume + VOLUME_MAX_STEP_UP,
        Math.max(this.currentVolume - VOLUME_MAX_STEP_DOWN, scaledVolume)
      );

      // Exponential smoothing: smoothed = alpha * new + (1-alpha) * old
      // This averages over time to reduce flickering
      this.currentVolume = Math.round(
        this.volumeSmoothingFactor * limitedVolume +
        (1 - this.volumeSmoothingFactor) * this.currentVolume
      );

      // Update running average
      this.volumeSum += this.currentVolume;
      this.volumeSampleCount += 1;

      // Analyze noise from samples already fed to detector (done in entropy extraction loop)
      // Only apply smoothing when detector returns a NEW value (actual FFT analysis happened)
      // This prevents drift from stale values while still smoothing new readings
      const rawNoise = this.noiseDetector.analyze();
      if (rawNoise !== this.lastRawNoise) {
        // Scale noise so 75% raw = 100% displayed (makes "good" range more visible)
        const scaledNoise = Math.min(100, Math.round(rawNoise * 100 / 75));
        // New analysis - apply smoothing
        this.currentNoise = Math.round(
          this.noiseSmoothingFactor * scaledNoise +
          (1 - this.noiseSmoothingFactor) * this.currentNoise
        );
        this.lastRawNoise = rawNoise;
      }
      // If same value, keep currentNoise unchanged (no drift from stale readings)

      // Call meter callback if enabled
      // Green zone: volume 50-90% AND noise >= 80%
      if (this.meterEnabled && this.meterCallback) {
        const isGreenZone = this.currentVolume >= VOLUME_GREEN_MIN &&
                           this.currentVolume <= VOLUME_GREEN_MAX &&
                           this.currentNoise >= 80;
        this.meterCallback(this.currentVolume, this.currentNoise, isGreenZone);
      }

      // Quality gate check - pause entropy if quality falls to red zone
      if (this.qualityGateEnabled) {
        this.qualityCheckCounter++;
        if (this.qualityCheckCounter >= this.qualityCheckInterval) {
          this.qualityCheckCounter = 0;

          // Add current values to history (keep last 10)
          this.noiseHistory.push(this.currentNoise);
          if (this.noiseHistory.length > this.historySize) {
            this.noiseHistory.shift();
          }
          this.volumeHistory.push(this.currentVolume);
          if (this.volumeHistory.length > this.historySize) {
            this.volumeHistory.shift();
          }

          // Pause entropy only when a live measurement is actually in the red zone.
          // Red volume stays aligned with the legacy meter semantics instead of moving
          // with display recalibration.
          const volUnderCritical = this.currentVolume < VOLUME_CRITICAL_LOW;
          const volOverCritical = this.currentVolume > VOLUME_CRITICAL_HIGH;
          const volumeInRed = volUnderCritical || volOverCritical;

          // Noise red zone matches the meter's red threshold.
          const noiseUnder30 = this.currentNoise < 30;
          const noiseInRed = this.currentNoise < 50;

          const qualityBad = volumeInRed || noiseInRed;

          if (qualityBad && !this.qualityPaused) {
            // Quality degraded - pause audio entropy feeding. Do not pause the
            // shared RNG service; fallback policy decides whether rolls continue.
            this.qualityPaused = true;
            let reason = "";
            if (volumeInRed && noiseInRed) {
              reason = `Volume and Noise both in red zone`;
            } else if (volUnderCritical) {
              reason = `Volume ${this.currentVolume}% critically low (<${VOLUME_CRITICAL_LOW}%)`;
            } else if (volOverCritical) {
              reason = `Volume ${this.currentVolume}% critically high (>${VOLUME_CRITICAL_HIGH}%)`;
            } else if (noiseUnder30) {
              reason = `Noise ${this.currentNoise}% critically low (<30%)`;
            } else {
              reason = `Noise ${this.currentNoise}% in red zone (<50%)`;
            }
            if (this.qualityAlertCallback) {
              this.qualityAlertCallback(true, reason);
            }
          } else if (!qualityBad && this.qualityPaused) {
            // Quality recovered - resume audio entropy feeding.
            this.qualityPaused = false;
            // Defensive cleanup for older builds that paused the shared RNG.
            this.rngService.unpause();
            if (this.qualityAlertCallback) {
              this.qualityAlertCallback(false, `Quality restored: Volume ${this.currentVolume}%, Noise ${this.currentNoise}%`);
            }
          }
        }
      }
    }

    // Feed entropy to RNG service (only if quality gate allows)
    if (entropyBytes.length > 0 && !this.qualityPaused) {
      this.rngService.fill(entropyBytes);
      this.bytesExtracted += entropyBytes.length;
    }
  }

  getStatus(): AudioEntropyStatus {
    const now = Date.now();
    const freshnessReference = this.lastBufferAtMs || this.captureStartedAtMs;
    const sampleAgeMs = this.running && freshnessReference > 0
      ? Math.max(0, now - freshnessReference)
      : null;
    const captureStalled = this.running
      && sampleAgeMs !== null
      && sampleAgeMs > AUDIO_CAPTURE_STALE_AFTER_MS;
    const avgVolume = this.volumeSampleCount > 0
      ? Math.round(this.volumeSum / this.volumeSampleCount)
      : 0;

    return {
      running: this.running,
      captureStalled,
      lastBufferAt: this.lastBufferAtMs > 0 ? new Date(this.lastBufferAtMs).toISOString() : null,
      sampleAgeMs,
      desiredRunning: this.desiredRunning,
      configuredDeviceId: this.configuredDeviceId,
      deviceName: this.deviceName,
      sampleRate: this.sampleRate,
      bytesExtracted: this.bytesExtracted,
      bufferLevel: this.rngService.bufferedBytes,
      errorMessage: this.errorMessage,
      volumePercent: this.currentVolume,
      volumeAverage: avgVolume,
      noisePercent: this.currentNoise,
      qualityGateEnabled: this.qualityGateEnabled,
      qualityPaused: this.qualityPaused,
    };
  }

  /**
   * Reset the average volume calculation
   */
  resetVolumeAverage(): void {
    this.volumeSum = 0;
    this.volumeSampleCount = 0;
  }

  /**
   * Enable real-time volume meter with callback
   */
  startMeter(callback: (volume: number, noise: number, isGreenZone: boolean) => void): void {
    this.meterCallback = callback;
    this.meterEnabled = true;
  }

  /**
   * Disable real-time volume meter
   */
  stopMeter(): void {
    this.meterEnabled = false;
    this.meterCallback = null;
  }

  /**
   * Check if meter is currently active
   */
  isMeterActive(): boolean {
    return this.meterEnabled;
  }

  /**
   * Enable quality gate - pauses audio entropy feeding when quality degrades.
   * Volume blocking conditions:
   *   A. volume < 50% - immediate block
   *   B. volume > 90% - immediate block
   * Noise blocking conditions:
   *   A. noise < 50% - immediate block
   *
   * Yellow / historical instability no longer blocks entropy.
   */
  enableQualityGate(callback: (paused: boolean, reason: string) => void): void {
    this.qualityGateEnabled = true;
    this.qualityAlertCallback = callback;
    this.qualityPaused = false;
    // Defensive cleanup for older builds that paused the shared RNG.
    this.rngService.unpause();
    this.qualityCheckCounter = 0;
    this.noiseHistory = [];
    this.volumeHistory = [];
    console.log("[audio-entropy] Quality gate enabled");
  }

  /**
   * Disable quality gate
   */
  disableQualityGate(): void {
    this.qualityGateEnabled = false;
    this.qualityAlertCallback = null;
    this.qualityPaused = false;
    // Disabling the quality gate must also clear any legacy/global RNG pause.
    this.rngService.unpause();
    this.noiseHistory = [];
    this.volumeHistory = [];
  }

  /**
   * Check if quality gate is enabled
   */
  isQualityGateEnabled(): boolean {
    return this.qualityGateEnabled;
  }

  /**
   * Check if entropy is paused due to quality issues
   */
  isQualityPaused(): boolean {
    return this.qualityPaused;
  }

  /**
   * List available audio input devices
   */
  static async listDevices(): Promise<Array<{ id: number; name: string; channels: number }>> {
    try {
      if (!portAudio) {
        portAudio = await import("naudiodon");
      }
      const devices = portAudio.getDevices();
      const result: Array<{ id: number; name: string; channels: number }> = [];
      for (let i = 0; i < devices.length; i++) {
        const d = devices[i] as any;
        if (d.maxInputChannels > 0) {
          // Use array index as fallback when d.id is not a valid finite number
          // (handles undefined, null, NaN, Infinity - common with USB devices)
          const deviceId = Number.isFinite(d.id) ? d.id : i;
          console.log(`[audio-entropy] Device ${i}: id=${d.id} (effective=${deviceId}), name=${d.name}`);
          result.push({
            id: deviceId,
            name: d.name || `Device ${deviceId}`,
            channels: d.maxInputChannels,
          });
        }
      }
      return result;
    } catch (err) {
      console.error("[audio-entropy] Failed to list devices:", (err as Error).message);
      return [];
    }
  }
}
