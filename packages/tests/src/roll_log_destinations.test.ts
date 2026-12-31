import fs from "fs";
import os from "os";
import path from "path";
import { RollLogService } from "@tsim/server/services/rollLogService";

describe("roll log destinations", () => {
  const roots: string[] = [];
  afterEach(() => {
    jest.restoreAllMocks();
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([false, true])("writes SL once and preserves distinct recipients (segments: %s)", async (segments) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "roll-target-"));
    roots.push(root);
    const log = new RollLogService(root, { segmentsOnDeniedAppend: segments });
    const master = path.join(root, "SL", "logs", "rolls.log");
    fs.mkdirSync(path.dirname(master), { recursive: true });
    fs.writeFileSync(master, "");
    if (segments) {
      const append = fs.promises.appendFile;
      jest.spyOn(fs.promises, "appendFile").mockImplementation(async (name, data, options) => {
        if (name === master) throw Object.assign(new Error("denied"), { code: "EPERM", syscall: "open" });
        return append(name, data, options);
      });
    }
    for (const username of ["SL", "alice"]) {
      log.logRoll({ username, messageId: "same", timestamp: 123, displayName: "Alice",
        system: "12", expression: "1d6", result: "4", payload: "roll" });
    }
    const queued = log.getDiagnostics().queuedWrites;
    await log.shutdown();
    expect(queued).toBe(3);
    const dir = path.join(path.dirname(master), ".roll-checkpoints");
    const file = segments ? path.join(dir, fs.readdirSync(dir)[0]) : master;
    const rows = fs.readFileSync(file, "utf8").trim().split("\n");
    expect(rows.map(line => JSON.parse(line).username)).toEqual(["SL", "alice"]);
    expect(fs.readFileSync(path.join(root, "alice", "logs", "rolls.log"), "utf8").trim()).toBe(rows[1]);
    fs.appendFileSync(file, rows[0] + "\n");
    const restored = new RollLogService(root);
    expect(restored.loadRecentHistory({ enqueueWithoutLogging: jest.fn() }).entriesLoaded).toBe(2);
    expect(restored.readRollHistory("SL", 2)).toHaveLength(1);
  });
});
