import type { PublicFileOperationPriority } from "./publicFileOperationQueue";

function normalizePriority(value: unknown): PublicFileOperationPriority {
  const normalized = String(Array.isArray(value) ? value[0] : value || "")
    .trim()
    .toLocaleLowerCase("en-US");
  if (normalized === "critical" || normalized === "background") return normalized;
  return "normal";
}

function normalizeUploadPath(relDir: unknown, filename: unknown): string {
  return `${String(relDir || "").trim()}/${String(filename || "").trim()}`
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

export function classifyFuploadQueuePriority(
  relDir: unknown,
  filename: unknown,
  requestedPriority?: unknown,
): PublicFileOperationPriority {
  const targetPath = normalizeUploadPath(relDir, filename);

  // Transfer bundles can contain dozens of files and may be retried by an old
  // Maps client. They must never block durable scene state or ordinary files.
  if (/^public_html\/apps\/ttrpg-map\/game-assets__game_[^/]+\/transfers\/[^/]+\//i.test(targetPath)) {
    return "background";
  }

  // Draft and live snapshots are the durable state users are explicitly
  // waiting for. Let them pass queued asset traffic after the active write.
  if (/^public_html\/ttrpg-map\/(?:draft-v1|live-v3)\/[^/]+\/snapshots\/(?:draft|live)-r\d+-t\d+\.json$/i.test(targetPath)) {
    return "critical";
  }

  return normalizePriority(requestedPriority);
}
