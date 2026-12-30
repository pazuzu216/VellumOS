import type { Server as HttpServer } from "http";
import type {
  ControlledShutdownOptions,
  ControlledShutdownResult,
} from "./websocketService";

export interface ControlledWebSocketService {
  prepareControlledShutdown(options?: ControlledShutdownOptions): Promise<ControlledShutdownResult>;
  shutdown(): Promise<void>;
}

export interface FlushableService {
  flush?: () => Promise<void>;
  shutdown?: () => Promise<void>;
}

export interface ControlledServerShutdownOptions {
  webSocketService: ControlledWebSocketService;
  servers: HttpServer[];
  flushables?: FlushableService[];
  drainTimeoutMs?: number;
  reconnectAfterMs?: number;
  httpCloseTimeoutMs?: number;
}

export interface ControlledServerShutdownState {
  active: boolean;
  reason: string;
  requestedAt: number;
  completedAt: number;
  result: ControlledShutdownResult | null;
  error: string;
}

export class ControlledServerShutdown {
  private readonly webSocketService: ControlledWebSocketService;
  private readonly servers: HttpServer[];
  private readonly flushables: FlushableService[];
  private readonly drainTimeoutMs?: number;
  private readonly reconnectAfterMs?: number;
  private readonly httpCloseTimeoutMs: number;
  private shutdownPromise: Promise<ControlledShutdownResult> | null = null;
  private state: ControlledServerShutdownState = {
    active: false,
    reason: "",
    requestedAt: 0,
    completedAt: 0,
    result: null,
    error: "",
  };

  constructor(options: ControlledServerShutdownOptions) {
    this.webSocketService = options.webSocketService;
    this.servers = Array.from(new Set(options.servers.filter(Boolean)));
    this.flushables = options.flushables || [];
    this.drainTimeoutMs = options.drainTimeoutMs;
    this.reconnectAfterMs = options.reconnectAfterMs;
    this.httpCloseTimeoutMs = Math.max(1000, Math.floor(Number(options.httpCloseTimeoutMs) || 10000));
  }

  request(reason = "server-restart"): Promise<ControlledShutdownResult> {
    if (this.shutdownPromise) return this.shutdownPromise;
    const normalizedReason = String(reason || "server-restart").trim().slice(0, 240) || "server-restart";
    this.state = {
      active: true,
      reason: normalizedReason,
      requestedAt: Date.now(),
      completedAt: 0,
      result: null,
      error: "",
    };
    this.shutdownPromise = this.run(normalizedReason).then((result) => {
      this.state = {
        ...this.state,
        active: false,
        completedAt: Date.now(),
        result,
      };
      return result;
    }).catch((error) => {
      this.state = {
        ...this.state,
        active: false,
        completedAt: Date.now(),
        error: error instanceof Error ? error.message : String(error),
      };
      this.shutdownPromise = null;
      throw error;
    });
    return this.shutdownPromise;
  }

  getState(): ControlledServerShutdownState {
    return {
      ...this.state,
      result: this.state.result
        ? { ...this.state.result, remaining: { ...this.state.result.remaining } }
        : null,
    };
  }

  private async run(reason: string): Promise<ControlledShutdownResult> {
    const result = await this.webSocketService.prepareControlledShutdown({
      reason,
      drainTimeoutMs: this.drainTimeoutMs,
      reconnectAfterMs: this.reconnectAfterMs,
    });
    await Promise.all(this.flushables.map(async (service) => {
      if (typeof service.flush === "function") await service.flush();
    }));
    await this.webSocketService.shutdown();
    await Promise.all(this.servers.map((server) => this.closeServer(server)));
    await Promise.all(this.flushables.map(async (service) => {
      if (typeof service.shutdown === "function") await service.shutdown();
    }));
    return result;
  }

  private closeServer(server: HttpServer): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try { (server as any).closeAllConnections?.(); } catch {}
        finish();
      }, this.httpCloseTimeoutMs);
      try { (timer as any).unref?.(); } catch {}
      try {
        server.close((error?: Error) => {
          if (error && (error as any).code !== "ERR_SERVER_NOT_RUNNING") {
            console.warn("[shutdown] HTTP server close failed:", error.message);
          }
          finish();
        });
        try { (server as any).closeIdleConnections?.(); } catch {}
      } catch (error: any) {
        if (String(error?.code || "") !== "ERR_SERVER_NOT_RUNNING") {
          console.warn(
            "[shutdown] HTTP server close failed:",
            error instanceof Error ? error.message : String(error),
          );
        }
        finish();
      }
    });
  }
}
