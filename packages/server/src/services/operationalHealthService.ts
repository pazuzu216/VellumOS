import { PersistentSessionStore } from "./persistentSessionStore";

type DiagnosticProvider = () => Record<string, any>;

export type OperationalHealthOptions = {
  sessionStore: PersistentSessionStore;
  authDiagnostics?: DiagnosticProvider;
  journeyDiagnostics?: DiagnosticProvider;
  gameSwitchDiagnostics?: DiagnosticProvider;
  probeIntervalMs?: number;
};

function isStorageFailure(message: unknown): boolean {
  return /ENOSPC|EDQUOT|EROFS|no space|quota|disk full/i.test(String(message || ""));
}

export class OperationalHealthService {
  private readonly startedAt = Date.now();
  private readonly probeTimer: NodeJS.Timeout;
  private readonly loopTimer: NodeJS.Timeout;
  private loopExpectedAt = Date.now() + 1000;
  private maxLoopDelayMs = 0;
  private lastSevereLoopDelayAt = 0;
  private sessionProbe = { ok: false, durationMs: 0, error: "not sampled", sampledAt: 0 };
  private probeInFlight = false;

  constructor(private readonly options: OperationalHealthOptions) {
    const intervalMs = Math.max(5_000, options.probeIntervalMs ?? 30_000);
    this.loopTimer = setInterval(() => this.sampleEventLoop(), 1000);
    this.probeTimer = setInterval(() => void this.runSessionProbe(), intervalMs);
    this.loopTimer.unref?.();
    this.probeTimer.unref?.();
    void this.runSessionProbe();
  }

  getSnapshot() {
    const journey = this.options.journeyDiagnostics?.() || {};
    const auth = this.options.authDiagnostics?.() || {};
    const gameSwitches = this.options.gameSwitchDiagnostics?.() || {};
    const reasons: Array<{ code: string; restartable: boolean; detail: string }> = [];
    const sessionStorageFailure = isStorageFailure(this.sessionProbe.error);

    if (!this.sessionProbe.ok) {
      reasons.push({
        code: "SESSION_STORE_CANARY_FAILED",
        restartable: !sessionStorageFailure,
        detail: this.sessionProbe.error || "session store probe failed",
      });
    } else if (this.sessionProbe.durationMs > 5_000) {
      reasons.push({ code: "SESSION_STORE_SLOW", restartable: false, detail: `${this.sessionProbe.durationMs} ms` });
    }
    const severeLoopDelayIsRecent = this.lastSevereLoopDelayAt > 0
      && Date.now() - this.lastSevereLoopDelayAt <= 15_000;
    if (this.maxLoopDelayMs > 2_000 && severeLoopDelayIsRecent) {
      reasons.push({ code: "EVENT_LOOP_STALLED", restartable: true, detail: `${this.maxLoopDelayMs} ms` });
    } else if (this.maxLoopDelayMs > 500) {
      reasons.push({ code: "EVENT_LOOP_SLOW", restartable: false, detail: `${this.maxLoopDelayMs} ms` });
    }
    if (journey.restartable === true) {
      reasons.push({
        code: "MULTI_USER_JOURNEY_TIMEOUT",
        restartable: true,
        detail: `${Array.isArray(journey.affectedUsers) ? journey.affectedUsers.length : 2} users affected`,
      });
    } else if (Number(journey.recentTimeoutCount || 0) > 0) {
      reasons.push({ code: "SINGLE_USER_JOURNEY_TIMEOUT", restartable: false, detail: "automatic cleanup and retry required" });
    }
    if (Number(gameSwitches.staleCount || 0) > 0) {
      reasons.push({ code: "STALE_GAME_SWITCH", restartable: false, detail: `${gameSwitches.staleCount} prepared switches` });
    }
    if (auth.lastPersistError) {
      reasons.push({
        code: "AUTH_STORE_WRITE_FAILED",
        restartable: !isStorageFailure(auth.lastPersistError),
        detail: String(auth.lastPersistError).slice(0, 240),
      });
    } else if (Number(auth.lastPersistDurationMs || 0) > 5_000) {
      reasons.push({ code: "AUTH_STORE_SLOW", restartable: false, detail: `${auth.lastPersistDurationMs} ms` });
    }

    const failed = reasons.some((reason) => reason.restartable)
      || reasons.some((reason) => reason.code === "SESSION_STORE_CANARY_FAILED");
    return {
      schema: "tsim-deep-health-v1",
      status: failed ? "failed" : reasons.length ? "degraded" : "ok",
      restartable: reasons.some((reason) => reason.restartable),
      sampledAt: Date.now(),
      processId: process.pid,
      startedAt: this.startedAt,
      reasons,
      checks: {
        eventLoop: { maxDelayMs: this.maxLoopDelayMs },
        sessionStore: { ...this.sessionProbe },
        authStore: auth,
        gameSwitches,
        journeys: journey,
      },
    };
  }

  stop(): void {
    clearInterval(this.loopTimer);
    clearInterval(this.probeTimer);
  }

  private sampleEventLoop(): void {
    const now = Date.now();
    const delay = Math.max(0, now - this.loopExpectedAt);
    if (delay > 2_000) this.lastSevereLoopDelayAt = now;
    this.maxLoopDelayMs = Math.max(delay, Math.round(this.maxLoopDelayMs * 0.9));
    this.loopExpectedAt = now + 1000;
  }

  private async runSessionProbe(): Promise<void> {
    if (this.probeInFlight) return;
    this.probeInFlight = true;
    try {
      const result = await this.options.sessionStore.probe();
      this.sessionProbe = { ...result, sampledAt: Date.now() };
    } finally {
      this.probeInFlight = false;
    }
  }
}
