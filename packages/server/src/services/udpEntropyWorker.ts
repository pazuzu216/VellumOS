import { RngService } from "../../../shared/src/rng/rng.service";
import { UdpDiceClient } from "./udpDiceClient";

export interface UdpEntropyWorkerOptions {
  rngService: RngService;
  client: UdpDiceClient;
  blockSize: number;
  highWaterMark: number;
  idleMs?: number;
  retryMs?: number;
  onStatus?: (status: UdpEntropyWorkerStatus) => void;
}

export interface UdpEntropyWorkerStatus {
  state: "starting" | "running" | "degraded" | "unavailable" | "stopped";
  consecutiveFailures: number;
  message: string;
  error?: string;
}

export function startUdpEntropyWorker(options: UdpEntropyWorkerOptions): () => void {
  const { rngService, client, blockSize, highWaterMark } = options;
  const idleMs = options.idleMs ?? 50;
  const retryMs = options.retryMs ?? 500;
  const maxConsecutiveFailures = 5;
  rngService.setMaxBufferSize(highWaterMark);

  let stopped = false;
  let inflight: Promise<void> | null = null;
  let consecutiveFailures = 0;
  let hasReceivedEntropy = false;
  const report = (
    state: UdpEntropyWorkerStatus["state"],
    message: string,
    error?: unknown,
  ) => {
    try {
      options.onStatus?.({
        state,
        consecutiveFailures,
        message,
        error: error ? (error instanceof Error ? error.message : String(error)) : undefined,
      });
    } catch {
      // Diagnostics must never interrupt entropy collection.
    }
  };
  report("starting", "UDP entropy worker is waiting for its first response.");

  const loop = async () => {
    while (!stopped) {
      try {
        const buffer = await client.fetchBytes(blockSize);
        rngService.fill(buffer.values());
        consecutiveFailures = 0; // Reset on success
        if (!hasReceivedEntropy) {
          hasReceivedEntropy = true;
          report("running", "UDP entropy is available.");
        }
        if (idleMs > 0) {
          await delay(idleMs);
        }
      } catch (error) {
        consecutiveFailures++;
        if (consecutiveFailures >= maxConsecutiveFailures) {
          console.warn(`[udp-rng] ${maxConsecutiveFailures} consecutive failures - disabling UDP entropy. Using crypto fallback.`);
          report("unavailable", "UDP entropy was disabled after repeated failures; crypto fallback remains available.", error);
          stopped = true;
          return;
        }
        report("degraded", `UDP entropy request failed (${consecutiveFailures}/${maxConsecutiveFailures}).`, error);
        console.warn("[udp-rng] fetch failed:", (error as Error).message);
        await delay(retryMs);
      }
    }
  };

  inflight = loop();

  return () => {
    stopped = true;
    report("stopped", "UDP entropy worker was stopped.");
    inflight?.catch(() => {
      /* swallow */
    });
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
