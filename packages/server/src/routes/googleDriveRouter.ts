// @ts-nocheck
import express from "express";
import multer from "multer";
import crypto from "crypto";
import { GoogleDriveService } from "../services/googleDriveService";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: Infinity } });

function getSessionUser(req: any): string {
  if (!req.session?.isPlayer && !req.session?.isGM) return "";
  return String(req.session.username || "").trim();
}

function sendError(res: any, err: any) {
  const status = Number(err && err.status) || 500;
  const message = String((err && err.message) || err || "GOOGLE_DRIVE_ERROR").trim();
  res.status(status).json({ ok: false, error: message });
}

function requireLogin(req: any, res: any): string {
  const username = getSessionUser(req);
  if (!username) {
    res.status(401).json({ ok: false, error: "NOT_LOGGED_IN" });
    return "";
  }
  return username;
}

function saveSession(req: any): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!req.session || typeof req.session.save !== "function") return resolve();
    req.session.save((err: Error | null) => err ? reject(err) : resolve());
  });
}

export function createGoogleDriveRouter(service: GoogleDriveService): express.Router {
  const router = express.Router();

  router.get("/status", (req, res) => {
    const username = getSessionUser(req);
    const pendingLink = !!(req.session && req.session.googleDrivePendingRefreshToken);
    res.json(service.getStatus(username, req.sessionID, pendingLink));
  });

  router.get("/auth/start", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      if (!service.isConfigured()) return res.status(503).type("text/plain").send("Google Drive is not configured.");
      const state = crypto.randomBytes(24).toString("base64url");
      req.session.googleDriveOAuthState = state;
      req.session.googleDrivePendingRefreshToken = "";
      await saveSession(req);
      res.redirect(service.buildAuthUrl(req, state));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/auth/callback", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const expectedState = String(req.session.googleDriveOAuthState || "");
      const state = String(req.query.state || "");
      const code = String(req.query.code || "");
      if (!expectedState || state !== expectedState) {
        return res.status(400).type("html").send("<h1>Google Drive link failed</h1><p>Invalid OAuth state.</p>");
      }
      if (!code) {
        const error = String(req.query.error || "Missing code");
        return res.status(400).type("html").send(`<h1>Google Drive link failed</h1><p>${error}</p>`);
      }
      const token = await service.exchangeCode(req, code);
      req.session.googleDriveOAuthState = "";
      req.session.googleDrivePendingRefreshToken = token.refresh_token || "";
      await saveSession(req);
      res.type("html").send(`<!doctype html>
<html><head><meta charset="utf-8"><title>Google Drive linked</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px;">
  <h1>Google Drive authorization received</h1>
  <p>Return to VellumOS to choose your Drive unlock passphrase.</p>
  <script>
    try { if (window.opener) window.opener.postMessage({ type: 'vellumos-google-drive-linked' }, window.location.origin); } catch (_) {}
    setTimeout(function(){ try { window.close(); } catch (_) {} }, 800);
  </script>
</body></html>`);
    } catch (err) {
      const message = String((err && err.message) || err || "Google Drive link failed");
      res.status(Number(err && err.status) || 500).type("html").send(`<h1>Google Drive link failed</h1><p>${message}</p>`);
    }
  });

  router.post("/auth/complete", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const pendingToken = String(req.session.googleDrivePendingRefreshToken || "");
      if (!pendingToken) return res.status(400).json({ ok: false, error: "GOOGLE_DRIVE_NO_PENDING_TOKEN" });
      const passphrase = String(req.body?.passphrase || "");
      const status = await service.completeLink(username, req.sessionID, pendingToken, passphrase);
      req.session.googleDrivePendingRefreshToken = "";
      await saveSession(req);
      res.json(Object.assign({ ok: true }, status));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/unlock", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const status = await service.unlock(username, req.sessionID, String(req.body?.passphrase || ""));
      res.json(Object.assign({ ok: true }, status));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/lock", (req, res) => {
    const username = getSessionUser(req);
    if (username) service.lock(username, req.sessionID);
    res.json({ ok: true });
  });

  router.post("/disconnect", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      req.session.googleDrivePendingRefreshToken = "";
      req.session.googleDriveOAuthState = "";
      await service.disconnect(username, req.sessionID);
      await saveSession(req);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/fs/list", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const entries = await service.list(username, req.sessionID, String(req.query.path || ""));
      res.json({ ok: true, entries });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/fs/metadata", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const metadata = await service.metadata(username, req.sessionID, String(req.query.path || ""));
      res.json({ ok: true, metadata });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/fs/blob", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const result = await service.readFile(username, req.sessionID, String(req.query.path || ""));
      res.setHeader("Content-Type", result.mimeType || "application/octet-stream");
      res.setHeader("Content-Length", String(result.buffer.length));
      res.setHeader("X-Google-Drive-Name", encodeURIComponent(result.metadata?.name || ""));
      res.setHeader("X-Google-Drive-Mime", encodeURIComponent(result.mimeType || ""));
      res.send(result.buffer);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/fs/write", upload.single("file"), async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const relPath = String(req.body?.path || "");
      const file = (req as any).file;
      let buffer: Buffer;
      let mimeType = String(req.body?.mimeType || file?.mimetype || "application/octet-stream");
      if (file && Buffer.isBuffer(file.buffer)) {
        buffer = file.buffer;
      } else if (typeof req.body?.content === "string") {
        buffer = Buffer.from(req.body.content, "utf8");
        mimeType = mimeType || "text/plain";
      } else {
        return res.status(400).json({ ok: false, error: "GOOGLE_DRIVE_NO_FILE" });
      }
      const metadata = await service.writeFile(username, req.sessionID, relPath, buffer, mimeType);
      res.json({ ok: true, metadata });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/fs/mkdir", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const metadata = await service.mkdir(username, req.sessionID, String(req.body?.path || ""));
      res.json({ ok: true, metadata });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/fs/delete", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      await service.trash(username, req.sessionID, String(req.body?.path || ""));
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/fs/move", async (req, res) => {
    try {
      const username = requireLogin(req, res);
      if (!username) return;
      const metadata = await service.move(username, req.sessionID, String(req.body?.fromPath || ""), String(req.body?.toPath || ""));
      res.json({ ok: true, metadata });
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
