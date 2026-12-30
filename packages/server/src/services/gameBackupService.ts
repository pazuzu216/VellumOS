import { createHash, randomUUID } from "crypto";
import { once } from "events";
import * as fs from "fs";
import * as path from "path";
import { Readable, Writable } from "stream";

export const GAME_BACKUP_SCHEMA = "vellum-game-backup.v1";
export const GAME_BACKUP_VERSION = 1;
export const GAME_BACKUP_MEDIA_TYPE = "application/vnd.vellum.game-backup";
export const GAME_BACKUP_EXTENSION = ".vellum-game";

const ARCHIVE_MAGIC = Buffer.from("VELLUM-GAME-BACKUP-V1\n", "ascii");
const DEFAULT_MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_ARCHIVE_BYTES = 64 * 1024 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 200_000;
const HASH_PREFIX = "sha256:";

export type GameBackupRootType = "file" | "directory";

export interface GameBackupRoot {
  path: string;
  kind: string;
  type: GameBackupRootType;
}

export interface GameBackupEntry {
  path: string;
  root: string;
  size: number;
  sha256: string;
  mimeType: string;
}

export interface GameBackupGame {
  name: string;
  id: string;
  gm: string;
  system: number;
  players: Record<string, "invited" | "accepted">;
  broadcast: Record<string, string[]>;
  broadcastInitialized?: boolean;
  created: string;
  defaultSheet?: {
    url: string;
    protect: string;
  };
}

export interface GameBackupManifest {
  schema: typeof GAME_BACKUP_SCHEMA;
  version: typeof GAME_BACKUP_VERSION;
  createdAt: string;
  source: {
    username: string;
  };
  game: GameBackupGame;
  room: Record<string, unknown> | null;
  roots: GameBackupRoot[];
  entries: GameBackupEntry[];
  fileCount: number;
  totalBytes: number;
  contentHash: string;
}

export interface GameBackupLimits {
  maxManifestBytes?: number;
  maxArchiveBytes?: number;
  maxEntries?: number;
}

export interface BuildGameBackupManifestOptions {
  userHome: string;
  roots: GameBackupRoot[];
  game: GameBackupGame;
  room?: Record<string, unknown> | null;
  sourceUsername: string;
  limits?: GameBackupLimits;
}

export interface RestoreGameBackupOptions {
  input: Readable;
  targetHome: string;
  expectedGameId: string;
  expectedGameName?: string;
  limits?: GameBackupLimits;
  commitMetadata?: (manifest: GameBackupManifest) => Promise<void>;
}

export interface RestoreGameBackupResult {
  manifest: GameBackupManifest;
  restoredContentHash: string;
  fileCount: number;
  totalBytes: number;
}

export class GameBackupError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "GameBackupError";
    this.code = code;
    this.status = status;
  }
}

function getLimits(input?: GameBackupLimits): Required<GameBackupLimits> {
  return {
    maxManifestBytes: input?.maxManifestBytes ?? DEFAULT_MAX_MANIFEST_BYTES,
    maxArchiveBytes: input?.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES,
    maxEntries: input?.maxEntries ?? DEFAULT_MAX_ENTRIES,
  };
}

export function sanitizeGameBackupScopeId(value: unknown, fallback = ""): string {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || fallback;
}

function normalizeRelativePath(value: unknown): string {
  const raw = String(value ?? "").replace(/\\/g, "/");
  if (!raw || raw.includes("\0") || raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) {
    throw new GameBackupError("INVALID_PATH", "Archive contains an invalid path");
  }
  const parts = raw.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new GameBackupError("INVALID_PATH", "Archive contains an unsafe path");
  }
  const reservedWindowsName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
  if (parts.some((part) => (
    /[<>:"|?*\x00-\x1f]/.test(part)
    || /[ .]$/.test(part)
    || reservedWindowsName.test(part)
  ))) {
    throw new GameBackupError("INVALID_PATH", "Archive path is not portable to the target filesystem");
  }
  return parts.join("/");
}

function isPathAtOrBelow(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(`${root}/`);
}

function resolveInside(root: string, relativePath: string): string {
  const normalized = normalizeRelativePath(relativePath);
  const absoluteRoot = path.resolve(root);
  const absoluteTarget = path.resolve(absoluteRoot, ...normalized.split("/"));
  const prefix = absoluteRoot.endsWith(path.sep) ? absoluteRoot : `${absoluteRoot}${path.sep}`;
  if (absoluteTarget !== absoluteRoot && !absoluteTarget.startsWith(prefix)) {
    throw new GameBackupError("INVALID_PATH", "Archive path escapes the target directory");
  }
  return absoluteTarget;
}

function toPortablePath(root: string, absolutePath: string): string {
  return normalizeRelativePath(path.relative(root, absolutePath).split(path.sep).join("/"));
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) result[key] = stableValue(item);
    }
    return result;
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function sha256Buffer(buffer: Buffer): string {
  return `${HASH_PREFIX}${createHash("sha256").update(buffer).digest("hex")}`;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return `${HASH_PREFIX}${hash.digest("hex")}`;
}

function contentDescriptor(manifest: Omit<GameBackupManifest, "contentHash"> | GameBackupManifest): unknown {
  return {
    schema: manifest.schema,
    version: manifest.version,
    game: manifest.game,
    room: manifest.room,
    roots: manifest.roots.map((root) => ({
      path: root.path,
      kind: root.kind,
      type: root.type,
    })),
    entries: manifest.entries.map((entry) => ({
      path: entry.path,
      root: entry.root,
      size: entry.size,
      sha256: entry.sha256,
    })),
    fileCount: manifest.fileCount,
    totalBytes: manifest.totalBytes,
  };
}

export function computeGameBackupContentHash(
  manifest: Omit<GameBackupManifest, "contentHash"> | GameBackupManifest,
): string {
  return sha256Buffer(Buffer.from(stableStringify(contentDescriptor(manifest)), "utf8"));
}

function guessMimeType(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  const lookup: Record<string, string> = {
    ".avif": "image/avif",
    ".bin": "application/octet-stream",
    ".css": "text/css",
    ".gif": "image/gif",
    ".html": "text/html",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript",
    ".json": "application/json",
    ".m4a": "audio/mp4",
    ".m4v": "video/mp4",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".ogg": "audio/ogg",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain",
    ".wav": "audio/wav",
    ".webm": "video/webm",
    ".webp": "image/webp",
  };
  return lookup[extension] || "application/octet-stream";
}

async function statArchiveRoot(userHome: string, relativePath: string, kind: string): Promise<GameBackupRoot | null> {
  const normalized = normalizeRelativePath(relativePath);
  const absolutePath = resolveInside(userHome, normalized);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(absolutePath);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new GameBackupError("UNSUPPORTED_SYMLINK", `Backup root is a symbolic link: ${normalized}`);
  }
  if (!stat.isFile() && !stat.isDirectory()) {
    throw new GameBackupError("UNSUPPORTED_FILE", `Unsupported backup root: ${normalized}`);
  }
  return {
    path: normalized,
    kind,
    type: stat.isDirectory() ? "directory" : "file",
  };
}

async function readDirectories(directoryPath: string): Promise<fs.Dirent[]> {
  try {
    const entries = await fs.promises.readdir(directoryPath, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .sort((left, right) => left.name.localeCompare(right.name));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function assertNonOverlappingRoots(roots: GameBackupRoot[]): void {
  const paths = roots.map((root) => root.path).sort();
  for (let index = 1; index < paths.length; index += 1) {
    if (isPathAtOrBelow(paths[index], paths[index - 1])) {
      throw new GameBackupError("OVERLAPPING_ROOTS", `Backup roots overlap: ${paths[index - 1]} and ${paths[index]}`);
    }
  }
}

export async function discoverGameBackupRoots(options: {
  userHome: string;
  gameId: string;
  roomId?: string;
}): Promise<GameBackupRoot[]> {
  const userHome = path.resolve(options.userHome);
  const gameId = sanitizeGameBackupScopeId(options.gameId);
  const roomId = sanitizeGameBackupScopeId(options.roomId, "default");
  if (!gameId) {
    throw new GameBackupError("INVALID_GAME", "A valid game ID is required");
  }

  const roots: GameBackupRoot[] = [];
  const addRoot = async (relativePath: string, kind: string): Promise<void> => {
    const root = await statArchiveRoot(userHome, relativePath, kind);
    if (root) roots.push(root);
  };

  const mapRoot = path.join(userHome, "public_html", "ttrpg-map");
  for (const category of await readDirectories(mapRoot)) {
    await addRoot(`public_html/ttrpg-map/${category.name}/${gameId}`, `map:${category.name}`);
  }
  await addRoot(`appdata/coc/rooms/${roomId}.room.json`, "room-definition");
  await addRoot(`public_html/rooms/${roomId}`, "room-published-assets");

  const appsRoot = path.join(userHome, "apps");
  for (const app of await readDirectories(appsRoot)) {
    const prefix = `apps/${app.name}`;
    await addRoot(`${prefix}/appstate__game_${gameId}.json`, `app-state:${app.name}`);
    await addRoot(`${prefix}/game-sync__game_${gameId}`, `game-sync:${app.name}`);
    await addRoot(`${prefix}/game-assets__game_${gameId}`, `game-assets:${app.name}`);
    await addRoot(`${prefix}/appstate__room_${roomId}.json`, `room-state:${app.name}`);
    await addRoot(`${prefix}/room-sync__room_${roomId}`, `room-sync:${app.name}`);
    await addRoot(`${prefix}/room-assets__room_${roomId}`, `room-assets:${app.name}`);
  }

  roots.sort((left, right) => left.path.localeCompare(right.path));
  assertNonOverlappingRoots(roots);
  return roots;
}

async function collectFilesForRoot(userHome: string, root: GameBackupRoot): Promise<string[]> {
  const rootPath = resolveInside(userHome, root.path);
  if (root.type === "file") return [rootPath];

  const files: string[] = [];
  const visit = async (directoryPath: string): Promise<void> => {
    const children = await fs.promises.readdir(directoryPath, { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      const childPath = path.join(directoryPath, child.name);
      if (child.isSymbolicLink()) {
        throw new GameBackupError(
          "UNSUPPORTED_SYMLINK",
          `Symbolic links cannot be included in a game backup: ${toPortablePath(userHome, childPath)}`,
        );
      }
      if (child.isDirectory()) {
        await visit(childPath);
      } else if (child.isFile()) {
        files.push(childPath);
      } else {
        throw new GameBackupError(
          "UNSUPPORTED_FILE",
          `Unsupported file type in game backup: ${toPortablePath(userHome, childPath)}`,
        );
      }
    }
  };
  await visit(rootPath);
  return files;
}

function cloneJsonRecord(value: unknown, label: string): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new GameBackupError("INVALID_METADATA", `${label} must be a JSON object`);
  }
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function normalizeGameMetadata(game: GameBackupGame): GameBackupGame {
  const name = String(game?.name ?? "").trim().toLowerCase();
  const id = sanitizeGameBackupScopeId(game?.id || name);
  const gm = String(game?.gm ?? "").trim();
  if (!name || !id || !gm) {
    throw new GameBackupError("INVALID_GAME", "Game backup metadata is incomplete");
  }

  const players: Record<string, "invited" | "accepted"> = {};
  for (const [username, status] of Object.entries(game.players || {})) {
    const cleanUser = String(username || "").trim();
    if (cleanUser && (status === "invited" || status === "accepted")) players[cleanUser] = status;
  }

  const broadcast: Record<string, string[]> = {};
  for (const [sender, targets] of Object.entries(game.broadcast || {})) {
    const cleanSender = String(sender || "").trim();
    if (!cleanSender || !Array.isArray(targets)) continue;
    broadcast[cleanSender] = Array.from(new Set(targets.map((target) => String(target || "").trim()).filter(Boolean)));
  }

  const normalized: GameBackupGame = {
    name,
    id,
    gm,
    system: Number.isFinite(Number(game.system)) ? Math.trunc(Number(game.system)) : 0,
    players,
    broadcast,
    created: String(game.created || new Date(0).toISOString()),
  };
  if (game.broadcastInitialized !== undefined) {
    normalized.broadcastInitialized = Boolean(game.broadcastInitialized);
  }
  if (game.defaultSheet && typeof game.defaultSheet === "object") {
    normalized.defaultSheet = {
      url: String(game.defaultSheet.url || ""),
      protect: String(game.defaultSheet.protect || ""),
    };
  }
  return normalized;
}

export async function buildGameBackupManifest(
  options: BuildGameBackupManifestOptions,
): Promise<GameBackupManifest> {
  const limits = getLimits(options.limits);
  const userHome = path.resolve(options.userHome);
  const roots = options.roots.map((root) => ({
    path: normalizeRelativePath(root.path),
    kind: String(root.kind || "game-data"),
    type: root.type,
  })).sort((left, right) => left.path.localeCompare(right.path));
  assertNonOverlappingRoots(roots);

  const entries: GameBackupEntry[] = [];
  let totalBytes = 0;
  for (const root of roots) {
    const actualRoot = await statArchiveRoot(userHome, root.path, root.kind);
    if (!actualRoot || actualRoot.type !== root.type) {
      throw new GameBackupError("SOURCE_CHANGED", `Backup root changed while preparing export: ${root.path}`, 409);
    }
    const files = await collectFilesForRoot(userHome, root);
    for (const filePath of files) {
      if (entries.length >= limits.maxEntries) {
        throw new GameBackupError("TOO_MANY_FILES", "Game backup contains too many files", 413);
      }
      const stat = await fs.promises.lstat(filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new GameBackupError("SOURCE_CHANGED", `Backup file changed while preparing export: ${filePath}`, 409);
      }
      totalBytes += stat.size;
      if (totalBytes > limits.maxArchiveBytes) {
        throw new GameBackupError("ARCHIVE_TOO_LARGE", "Game backup exceeds the configured size limit", 413);
      }
      const portablePath = toPortablePath(userHome, filePath);
      entries.push({
        path: portablePath,
        root: root.path,
        size: stat.size,
        sha256: await sha256File(filePath),
        mimeType: guessMimeType(portablePath),
      });
    }
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));

  const baseManifest: Omit<GameBackupManifest, "contentHash"> = {
    schema: GAME_BACKUP_SCHEMA,
    version: GAME_BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    source: {
      username: String(options.sourceUsername || "").trim(),
    },
    game: normalizeGameMetadata(options.game),
    room: cloneJsonRecord(options.room, "Room metadata"),
    roots,
    entries,
    fileCount: entries.length,
    totalBytes,
  };
  const manifest: GameBackupManifest = {
    ...baseManifest,
    contentHash: computeGameBackupContentHash(baseManifest),
  };
  const manifestBytes = Buffer.byteLength(stableStringify(manifest), "utf8");
  if (manifestBytes > limits.maxManifestBytes) {
    throw new GameBackupError("MANIFEST_TOO_LARGE", "Game backup manifest exceeds the configured size limit", 413);
  }
  return manifest;
}

async function writeChunk(output: Writable, chunk: Buffer): Promise<void> {
  if (output.destroyed) {
    throw new GameBackupError("OUTPUT_CLOSED", "Backup destination was closed", 499);
  }
  if (!output.write(chunk)) await once(output, "drain");
}

export async function writeGameBackupArchive(
  output: Writable,
  manifest: GameBackupManifest,
  userHome: string,
  limits?: GameBackupLimits,
): Promise<void> {
  validateGameBackupManifest(manifest, limits);
  const manifestBuffer = Buffer.from(stableStringify(manifest), "utf8");
  const lengthBuffer = Buffer.allocUnsafe(4);
  lengthBuffer.writeUInt32BE(manifestBuffer.length, 0);
  await writeChunk(output, ARCHIVE_MAGIC);
  await writeChunk(output, lengthBuffer);
  await writeChunk(output, manifestBuffer);

  for (const entry of manifest.entries) {
    const filePath = resolveInside(userHome, entry.path);
    const hash = createHash("sha256");
    let bytesWritten = 0;
    const stream = fs.createReadStream(filePath);
    for await (const chunkValue of stream) {
      const chunk = chunkValue as Buffer;
      bytesWritten += chunk.length;
      if (bytesWritten > entry.size) {
        stream.destroy();
        throw new GameBackupError("SOURCE_CHANGED", `Backup file grew during export: ${entry.path}`, 409);
      }
      hash.update(chunk);
      await writeChunk(output, chunk);
    }
    const actualHash = `${HASH_PREFIX}${hash.digest("hex")}`;
    if (bytesWritten !== entry.size || actualHash !== entry.sha256) {
      throw new GameBackupError("SOURCE_CHANGED", `Backup file changed during export: ${entry.path}`, 409);
    }
  }
}

function validateHash(value: unknown): string {
  const hash = String(value || "").toLowerCase();
  if (!/^sha256:[a-f0-9]{64}$/.test(hash)) {
    throw new GameBackupError("INVALID_HASH", "Archive contains an invalid SHA-256 hash");
  }
  return hash;
}

export function validateGameBackupManifest(
  input: unknown,
  limitsInput?: GameBackupLimits,
): GameBackupManifest {
  const limits = getLimits(limitsInput);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new GameBackupError("INVALID_MANIFEST", "Archive manifest is not a JSON object");
  }
  const manifest = input as GameBackupManifest;
  if (manifest.schema !== GAME_BACKUP_SCHEMA || manifest.version !== GAME_BACKUP_VERSION) {
    throw new GameBackupError("UNSUPPORTED_VERSION", "Unsupported game backup version", 422);
  }
  if (!Array.isArray(manifest.roots) || !Array.isArray(manifest.entries)) {
    throw new GameBackupError("INVALID_MANIFEST", "Archive manifest is missing roots or entries");
  }
  if (manifest.entries.length > limits.maxEntries) {
    throw new GameBackupError("TOO_MANY_FILES", "Game backup contains too many files", 413);
  }

  const roots: GameBackupRoot[] = manifest.roots.map((root) => {
    const type = root?.type;
    if (type !== "file" && type !== "directory") {
      throw new GameBackupError("INVALID_ROOT", "Archive contains an invalid root type");
    }
    return {
      path: normalizeRelativePath(root.path),
      kind: String(root.kind || "game-data"),
      type,
    };
  });
  roots.sort((left, right) => left.path.localeCompare(right.path));
  assertNonOverlappingRoots(roots);
  if (new Set(roots.map((root) => root.path)).size !== roots.length) {
    throw new GameBackupError("DUPLICATE_ROOT", "Archive contains duplicate roots");
  }

  let totalBytes = 0;
  const seenEntries = new Set<string>();
  const entries: GameBackupEntry[] = manifest.entries.map((entry) => {
    const entryPath = normalizeRelativePath(entry.path);
    const rootPath = normalizeRelativePath(entry.root);
    const root = roots.find((candidate) => candidate.path === rootPath);
    if (!root || !isPathAtOrBelow(entryPath, root.path)) {
      throw new GameBackupError("INVALID_ENTRY_ROOT", `Archive entry is outside its declared root: ${entryPath}`);
    }
    if (root.type === "file" && entryPath !== root.path) {
      throw new GameBackupError("INVALID_ENTRY_ROOT", `File root contains an invalid entry: ${entryPath}`);
    }
    if (root.type === "directory" && entryPath === root.path) {
      throw new GameBackupError("INVALID_ENTRY_ROOT", `Directory root collides with a file entry: ${entryPath}`);
    }
    if (seenEntries.has(entryPath)) {
      throw new GameBackupError("DUPLICATE_ENTRY", `Archive contains a duplicate file: ${entryPath}`);
    }
    seenEntries.add(entryPath);
    const size = Number(entry.size);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new GameBackupError("INVALID_SIZE", `Archive contains an invalid file size: ${entryPath}`);
    }
    totalBytes += size;
    if (totalBytes > limits.maxArchiveBytes) {
      throw new GameBackupError("ARCHIVE_TOO_LARGE", "Game backup exceeds the configured size limit", 413);
    }
    return {
      path: entryPath,
      root: rootPath,
      size,
      sha256: validateHash(entry.sha256),
      mimeType: String(entry.mimeType || guessMimeType(entryPath)),
    };
  });
  entries.sort((left, right) => left.path.localeCompare(right.path));
  for (let index = 0; index < entries.length; index += 1) {
    const originalPath = String(manifest.entries[index]?.path ?? "").replace(/\\/g, "/");
    if (entries[index].path !== originalPath) {
      throw new GameBackupError("UNSORTED_ENTRIES", "Archive entries are not in canonical order");
    }
  }
  for (const root of roots) {
    if (root.type === "file" && !entries.some((entry) => entry.path === root.path)) {
      throw new GameBackupError("MISSING_ROOT_FILE", `Archive is missing its declared root file: ${root.path}`);
    }
  }

  if (manifest.fileCount !== entries.length || manifest.totalBytes !== totalBytes) {
    throw new GameBackupError("INVALID_TOTALS", "Archive file count or byte total is incorrect");
  }
  const game = normalizeGameMetadata(manifest.game);
  if (game.id !== sanitizeGameBackupScopeId(game.name)) {
    throw new GameBackupError("INVALID_GAME", "Archive game name and ID do not match");
  }

  const normalized: GameBackupManifest = {
    schema: GAME_BACKUP_SCHEMA,
    version: GAME_BACKUP_VERSION,
    createdAt: String(manifest.createdAt || ""),
    source: {
      username: String(manifest.source?.username || "").trim(),
    },
    game,
    room: cloneJsonRecord(manifest.room, "Room metadata"),
    roots,
    entries,
    fileCount: entries.length,
    totalBytes,
    contentHash: validateHash(manifest.contentHash),
  };
  if (computeGameBackupContentHash(normalized) !== normalized.contentHash) {
    throw new GameBackupError("CONTENT_HASH_MISMATCH", "Archive manifest content hash does not match", 422);
  }
  return normalized;
}

class ExactStreamReader {
  private readonly iterator: AsyncIterator<unknown>;
  private buffered: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private ended = false;

  constructor(input: Readable) {
    this.iterator = input[Symbol.asyncIterator]();
  }

  async readExact(size: number): Promise<Buffer> {
    if (size === 0) return Buffer.alloc(0);
    const chunks: Buffer[] = [];
    let collected = 0;
    while (collected < size) {
      if (this.buffered.length > 0) {
        const take = Math.min(size - collected, this.buffered.length);
        chunks.push(this.buffered.subarray(0, take));
        collected += take;
        this.buffered = this.buffered.subarray(take);
        continue;
      }
      if (this.ended) {
        throw new GameBackupError("TRUNCATED_ARCHIVE", "Game backup ended before all files were read", 422);
      }
      const next = await this.iterator.next();
      if (next.done) {
        this.ended = true;
        continue;
      }
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value as Uint8Array);
      if (chunk.length > 0) this.buffered = chunk;
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
  }

  async readToFile(filePath: string, size: number): Promise<string> {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const output = fs.createWriteStream(filePath, { flags: "wx" });
    const hash = createHash("sha256");
    let remaining = size;
    try {
      while (remaining > 0) {
        const chunk = await this.readExact(Math.min(remaining, 1024 * 1024));
        remaining -= chunk.length;
        hash.update(chunk);
        if (!output.write(chunk)) await once(output, "drain");
      }
      output.end();
      await once(output, "close");
    } catch (error) {
      output.destroy();
      throw error;
    }
    return `${HASH_PREFIX}${hash.digest("hex")}`;
  }

  async assertEnd(): Promise<void> {
    if (this.buffered.length > 0) {
      throw new GameBackupError("TRAILING_DATA", "Game backup contains unexpected trailing data", 422);
    }
    while (!this.ended) {
      const next = await this.iterator.next();
      if (next.done) {
        this.ended = true;
        break;
      }
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value as Uint8Array);
      if (chunk.length > 0) {
        throw new GameBackupError("TRAILING_DATA", "Game backup contains unexpected trailing data", 422);
      }
    }
  }
}

async function parseManifest(reader: ExactStreamReader, limits?: GameBackupLimits): Promise<GameBackupManifest> {
  const resolvedLimits = getLimits(limits);
  const magic = await reader.readExact(ARCHIVE_MAGIC.length);
  if (!magic.equals(ARCHIVE_MAGIC)) {
    throw new GameBackupError("INVALID_ARCHIVE", "File is not a Vellum game backup", 422);
  }
  const manifestLengthBuffer = await reader.readExact(4);
  const manifestLength = manifestLengthBuffer.readUInt32BE(0);
  if (manifestLength <= 0 || manifestLength > resolvedLimits.maxManifestBytes) {
    throw new GameBackupError("MANIFEST_TOO_LARGE", "Game backup manifest has an invalid size", 413);
  }
  const manifestBuffer = await reader.readExact(manifestLength);
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestBuffer.toString("utf8"));
  } catch {
    throw new GameBackupError("INVALID_MANIFEST", "Game backup manifest is not valid JSON", 422);
  }
  return validateGameBackupManifest(parsed, limits);
}

async function removeGeneratedPath(generatedRoot: string): Promise<void> {
  const parent = path.dirname(generatedRoot);
  const resolved = path.resolve(generatedRoot);
  if (resolved === path.resolve(parent) || path.basename(resolved).length < 8) {
    throw new GameBackupError("UNSAFE_CLEANUP", "Refusing unsafe backup cleanup");
  }
  await fs.promises.rm(resolved, { recursive: true, force: true });
}

async function cleanupRestoreOperation(operationRoot: string): Promise<void> {
  await removeGeneratedPath(operationRoot);
  try {
    await fs.promises.rmdir(path.dirname(operationRoot));
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
  }
}

async function verifyCommittedFiles(
  targetHome: string,
  manifest: GameBackupManifest,
): Promise<string> {
  const actualEntries: GameBackupEntry[] = [];
  let totalBytes = 0;
  for (const entry of manifest.entries) {
    const targetPath = resolveInside(targetHome, entry.path);
    const stat = await fs.promises.lstat(targetPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== entry.size) {
      throw new GameBackupError("RESTORE_VERIFY_FAILED", `Restored file has the wrong size or type: ${entry.path}`, 500);
    }
    const actualHash = await sha256File(targetPath);
    if (actualHash !== entry.sha256) {
      throw new GameBackupError("RESTORE_VERIFY_FAILED", `Restored file hash does not match: ${entry.path}`, 500);
    }
    totalBytes += stat.size;
    actualEntries.push({ ...entry, sha256: actualHash });
  }
  const verificationManifest: GameBackupManifest = {
    ...manifest,
    entries: actualEntries,
    fileCount: actualEntries.length,
    totalBytes,
  };
  return computeGameBackupContentHash(verificationManifest);
}

interface SwappedRoot {
  root: GameBackupRoot;
  targetPath: string;
  rollbackPath: string;
  installed: boolean;
  hadPrevious: boolean;
}

async function rollbackSwappedRoots(swapped: SwappedRoot[]): Promise<void> {
  for (const item of [...swapped].reverse()) {
    try {
      if (item.installed) {
        await fs.promises.rm(item.targetPath, { recursive: true, force: true });
      }
      if (item.hadPrevious) {
        await fs.promises.mkdir(path.dirname(item.targetPath), { recursive: true });
        await fs.promises.rename(item.rollbackPath, item.targetPath);
      }
    } catch {
      // Preserve the original restore error. Leftover rollback data stays on disk.
    }
  }
}

export async function restoreGameBackupArchive(
  options: RestoreGameBackupOptions,
): Promise<RestoreGameBackupResult> {
  const targetHome = path.resolve(options.targetHome);
  const expectedGameId = sanitizeGameBackupScopeId(options.expectedGameId);
  if (!expectedGameId) throw new GameBackupError("INVALID_GAME", "A target game is required");

  await fs.promises.mkdir(targetHome, { recursive: true });
  const operationId = randomUUID();
  const operationRoot = path.join(targetHome, ".vellum-game-restore", operationId);
  const stageRoot = path.join(operationRoot, "staged");
  const rollbackRoot = path.join(operationRoot, "rollback");
  const reader = new ExactStreamReader(options.input);
  let swapped: SwappedRoot[] = [];

  try {
    const manifest = await parseManifest(reader, options.limits);
    if (manifest.game.id !== expectedGameId) {
      throw new GameBackupError(
        "GAME_MISMATCH",
        `Backup is for game '${manifest.game.name}', not the active game`,
        409,
      );
    }
    if (
      options.expectedGameName
      && manifest.game.name !== String(options.expectedGameName).trim().toLowerCase()
    ) {
      throw new GameBackupError("GAME_MISMATCH", "Backup game name does not match the active game", 409);
    }

    await fs.promises.mkdir(stageRoot, { recursive: true });
    for (const root of manifest.roots) {
      const stagedRootPath = resolveInside(stageRoot, root.path);
      if (root.type === "directory") await fs.promises.mkdir(stagedRootPath, { recursive: true });
    }
    for (const entry of manifest.entries) {
      const stagePath = resolveInside(stageRoot, entry.path);
      const actualHash = await reader.readToFile(stagePath, entry.size);
      if (actualHash !== entry.sha256) {
        throw new GameBackupError("ENTRY_HASH_MISMATCH", `Backup file hash does not match: ${entry.path}`, 422);
      }
    }
    await reader.assertEnd();

    for (const root of manifest.roots) {
      const stagedPath = resolveInside(stageRoot, root.path);
      const targetPath = resolveInside(targetHome, root.path);
      const rollbackPath = resolveInside(rollbackRoot, root.path);
      await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
      const item: SwappedRoot = {
        root,
        targetPath,
        rollbackPath,
        installed: false,
        hadPrevious: false,
      };
      swapped.push(item);
      try {
        await fs.promises.lstat(targetPath);
        item.hadPrevious = true;
        await fs.promises.mkdir(path.dirname(rollbackPath), { recursive: true });
        await fs.promises.rename(targetPath, rollbackPath);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await fs.promises.rename(stagedPath, targetPath);
      item.installed = true;
    }

    const restoredContentHash = await verifyCommittedFiles(targetHome, manifest);
    if (restoredContentHash !== manifest.contentHash) {
      throw new GameBackupError("RESTORE_VERIFY_FAILED", "Restored game content hash does not match", 500);
    }
    if (options.commitMetadata) await options.commitMetadata(manifest);

    swapped = [];
    await cleanupRestoreOperation(operationRoot);
    return {
      manifest,
      restoredContentHash,
      fileCount: manifest.fileCount,
      totalBytes: manifest.totalBytes,
    };
  } catch (error) {
    if (swapped.length > 0) await rollbackSwappedRoots(swapped);
    try {
      await cleanupRestoreOperation(operationRoot);
    } catch {
      // Keep the primary restore error.
    }
    throw error;
  }
}

export function gameBackupArchiveHeaderSize(manifest: GameBackupManifest): number {
  return ARCHIVE_MAGIC.length + 4 + Buffer.byteLength(stableStringify(manifest), "utf8");
}
