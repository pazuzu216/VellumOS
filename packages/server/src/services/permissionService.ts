// @ts-nocheck
import fs from "fs";
import path from "path";

// --- Constants ---

export const PERMISSIONS_FILENAME = ".permissions.json";

const DEFAULT_FILE_MODE = 0o644;   // rw-r--r--
const DEFAULT_DIR_MODE  = 0o755;   // rwxr-xr-x
const DEFAULT_GROUP = "users";

// Permission bits
const S_IRUSR = 0o400; const S_IWUSR = 0o200; const S_IXUSR = 0o100;
const S_IRGRP = 0o040; const S_IWGRP = 0o020; const S_IXGRP = 0o010;
const S_IROTH = 0o004; const S_IWOTH = 0o002; const S_IXOTH = 0o001;

// --- Types ---

export interface FilePermissionEntry {
  owner: string;
  group: string;
  mode: string;  // Octal string, e.g. "0644"
}

export interface DirectoryPermissions {
  files: Record<string, FilePermissionEntry>;
  default: {
    owner: string;
    group: string;
    fileMode: string;
    dirMode: string;
  };
}

export type PermissionAction = "read" | "write" | "execute";

// --- Cache ---

const permissionsCache = new Map<string, { data: DirectoryPermissions | null; loadedAt: number }>();
const permissionsLoadInFlight = new Map<string, Promise<DirectoryPermissions | null>>();
const CACHE_TTL_MS = 5000;
const permissionSaveBackoff = new Map<string, { retryAfter: number; failures: number }>();
const SAVE_BACKOFF_MS = 30000;

export function invalidatePermissionsCache(dirPath: string): void {
  permissionsCache.delete(dirPath);
}

// --- Helpers ---

/** Returns true if this filename is the permissions sidecar — used everywhere to hide it */
export function isPermissionsFile(filename: string): boolean {
  return filename === PERMISSIONS_FILENAME;
}

/** Extract the owner username from a filesystem path under usersRoot.
 *  e.g. <usersRoot>\alice\docs\file.txt -> "alice" */
export function ownerFromPath(filePath: string, usersRoot: string): string {
  const rel = path.relative(usersRoot, filePath);
  const first = rel.split(path.sep)[0];
  return first || "unknown";
}

// --- Load / Save ---

/** Load .permissions.json from a directory. Returns null if missing/malformed. Uses 5s cache. */
export function loadPermissions(dirPath: string): DirectoryPermissions | null {
  const cached = permissionsCache.get(dirPath);
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
    return cached.data;
  }
  const filePath = path.join(dirPath, PERMISSIONS_FILENAME);
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const data = normalizePermissions(JSON.parse(raw) as DirectoryPermissions);
    permissionsCache.set(dirPath, { data, loadedAt: Date.now() });
    return data;
  } catch {
    permissionsCache.set(dirPath, { data: null, loadedAt: Date.now() });
    return null;
  }
}

export function loadPermissionsAsync(dirPath: string): Promise<DirectoryPermissions | null> {
  const cached = permissionsCache.get(dirPath);
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
    return Promise.resolve(cached.data);
  }
  const inFlight = permissionsLoadInFlight.get(dirPath);
  if (inFlight) return inFlight;

  const filePath = path.join(dirPath, PERMISSIONS_FILENAME);
  const load = fs.promises.readFile(filePath, "utf-8")
    .then((raw) => {
      const data = normalizePermissions(JSON.parse(raw) as DirectoryPermissions);
      permissionsCache.set(dirPath, { data, loadedAt: Date.now() });
      return data;
    })
    .catch(() => {
      permissionsCache.set(dirPath, { data: null, loadedAt: Date.now() });
      return null;
    })
    .finally(() => {
      permissionsLoadInFlight.delete(dirPath);
    });
  permissionsLoadInFlight.set(dirPath, load);
  return load;
}

function normalizePermissions(data: DirectoryPermissions): DirectoryPermissions {
  if (!data || typeof data !== "object") {
    return createDefaultPermissions("unknown", DEFAULT_GROUP);
  }
  if (!data.files || typeof data.files !== "object") {
    data.files = {};
  }
  if (!data.default || typeof data.default !== "object") {
    data.default = {
      owner: "unknown",
      group: DEFAULT_GROUP,
      fileMode: modeToString(DEFAULT_FILE_MODE),
      dirMode: modeToString(DEFAULT_DIR_MODE),
    };
  }
  return data;
}

/** Write .permissions.json atomically (tmp + rename). Invalidates cache. */
export function savePermissions(dirPath: string, perms: DirectoryPermissions): void {
  const filePath = path.join(dirPath, PERMISSIONS_FILENAME);
  const tmpPath = filePath + ".tmp";
  const backoff = permissionSaveBackoff.get(dirPath);
  if (backoff && Date.now() < backoff.retryAfter) {
    permissionsCache.set(dirPath, { data: perms, loadedAt: Date.now() });
    return;
  }
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(perms, null, 2), "utf-8");
    fs.renameSync(tmpPath, filePath);
    permissionSaveBackoff.delete(dirPath);
  } catch (e) {
    // Cross-device or permissions issue — try direct write
    try {
      fs.writeFileSync(filePath, JSON.stringify(perms, null, 2), "utf-8");
      permissionSaveBackoff.delete(dirPath);
    } catch (e2) {
      const err: any = e2;
      const code = err && err.code ? String(err.code) : "UNKNOWN";
      const message = err && err.message ? String(err.message) : String(err || "save failed");
      const failures = (backoff?.failures || 0) + 1;
      permissionSaveBackoff.set(dirPath, { retryAfter: Date.now() + SAVE_BACKOFF_MS, failures });
      if (failures <= 3 || failures % 10 === 0) {
        console.warn(`[permissions] Failed to save ${filePath}: ${code} ${message}; backing off ${SAVE_BACKOFF_MS}ms`);
      }
    }
    // Clean up tmp if it exists
    try { fs.unlinkSync(tmpPath); } catch {}
  }
  permissionsCache.set(dirPath, { data: perms, loadedAt: Date.now() });
}

export async function savePermissionsAsync(dirPath: string, perms: DirectoryPermissions): Promise<void> {
  const filePath = path.join(dirPath, PERMISSIONS_FILENAME);
  const tmpPath = filePath + ".tmp";
  const backoff = permissionSaveBackoff.get(dirPath);
  if (backoff && Date.now() < backoff.retryAfter) {
    permissionsCache.set(dirPath, { data: perms, loadedAt: Date.now() });
    return;
  }
  try {
    await fs.promises.writeFile(tmpPath, JSON.stringify(perms, null, 2), "utf-8");
    await fs.promises.rename(tmpPath, filePath);
    permissionSaveBackoff.delete(dirPath);
  } catch (e) {
    try {
      await fs.promises.writeFile(filePath, JSON.stringify(perms, null, 2), "utf-8");
      permissionSaveBackoff.delete(dirPath);
    } catch (e2) {
      const err: any = e2;
      const code = err && err.code ? String(err.code) : "UNKNOWN";
      const message = err && err.message ? String(err.message) : String(err || "save failed");
      const failures = (backoff?.failures || 0) + 1;
      permissionSaveBackoff.set(dirPath, { retryAfter: Date.now() + SAVE_BACKOFF_MS, failures });
      if (failures <= 3 || failures % 10 === 0) {
        console.warn(`[permissions] Failed to save ${filePath}: ${code} ${message}; backing off ${SAVE_BACKOFF_MS}ms`);
      }
    }
    try { await fs.promises.unlink(tmpPath); } catch {}
  }
  permissionsCache.set(dirPath, { data: perms, loadedAt: Date.now() });
}

// --- Mode parsing ---

/** Parse octal mode string ("755", "0755") to integer */
export function parseMode(modeString: string): number {
  const trimmed = modeString.trim();
  // All digits → octal
  if (/^\d+$/.test(trimmed)) {
    return parseInt(trimmed, 8);
  }
  return NaN;
}

/** Apply symbolic mode change (e.g. "u+x", "g-w", "o=r", "a+rw") to a base mode.
 *  Supports comma-separated: "u+x,g-w" */
export function applySymbolicMode(baseMode: number, symbolic: string): number {
  let mode = baseMode;
  const parts = symbolic.split(",");
  for (const part of parts) {
    const m = part.trim().match(/^([ugoa]*)([+\-=])([rwx]*)$/);
    if (!m) continue;
    const whoChars = m[1] || "a";
    const op = m[2];
    const permChars = m[3];

    // Build the permission bits for the specified perms
    let permBits = 0;
    if (permChars.includes("r")) permBits |= 4;
    if (permChars.includes("w")) permBits |= 2;
    if (permChars.includes("x")) permBits |= 1;

    // Determine which positions (user/group/other) to apply to
    const whos: string[] = [];
    if (whoChars.includes("a") || whoChars === "") {
      whos.push("u", "g", "o");
    } else {
      if (whoChars.includes("u")) whos.push("u");
      if (whoChars.includes("g")) whos.push("g");
      if (whoChars.includes("o")) whos.push("o");
    }

    for (const who of whos) {
      const shift = who === "u" ? 6 : who === "g" ? 3 : 0;
      const shifted = permBits << shift;
      const mask = 7 << shift;

      if (op === "+") {
        mode |= shifted;
      } else if (op === "-") {
        mode &= ~shifted;
      } else if (op === "=") {
        mode = (mode & ~mask) | shifted;
      }
    }
  }
  return mode;
}

/** Is the mode string symbolic (contains letters like u+x) rather than octal? */
export function isSymbolicMode(modeString: string): boolean {
  return /[ugoa]/.test(modeString) || /[+\-=]/.test(modeString);
}

// --- Mode display ---

/** Convert mode integer to octal string: 0o755 → "0755" */
export function modeToString(mode: number): string {
  return "0" + mode.toString(8).padStart(3, "0");
}

/** Convert mode integer to symbolic string: 0o755 → "rwxr-xr-x" */
export function modeToSymbolic(mode: number): string {
  let s = "";
  s += (mode & S_IRUSR) ? "r" : "-";
  s += (mode & S_IWUSR) ? "w" : "-";
  s += (mode & S_IXUSR) ? "x" : "-";
  s += (mode & S_IRGRP) ? "r" : "-";
  s += (mode & S_IWGRP) ? "w" : "-";
  s += (mode & S_IXGRP) ? "x" : "-";
  s += (mode & S_IROTH) ? "r" : "-";
  s += (mode & S_IWOTH) ? "w" : "-";
  s += (mode & S_IXOTH) ? "x" : "-";
  return s;
}

/** Format an entry for display: "rwxr-xr-x alice:players" */
export function formatPermissionEntry(entry: FilePermissionEntry, isDir: boolean): string {
  const modeInt = parseMode(entry.mode);
  const sym = isNaN(modeInt) ? "?????????": modeToSymbolic(modeInt);
  const prefix = isDir ? "d" : "-";
  return `${prefix}${sym} ${entry.owner}:${entry.group}`;
}

// --- Entry lookup ---

/** Get permission entry for a file/dir in a directory.
 *  Falls back to directory defaults, then to synthesized defaults from path. */
export function getEntryPermissions(
  dirPath: string,
  entryName: string,
  usersRoot: string,
  isDirectory?: boolean
): FilePermissionEntry {
  const perms = loadPermissions(dirPath);

  if (perms) {
    // Direct lookup
    const entry = perms.files[entryName];
    if (entry) return entry;

    // Fall back to directory defaults
    const isDir = isDirectory ?? isDirectorySync(path.join(dirPath, entryName));
    return {
      owner: perms.default.owner,
      group: perms.default.group,
      mode: isDir ? perms.default.dirMode : perms.default.fileMode,
    };
  }

  // No .permissions.json — synthesize from path
  const owner = ownerFromPath(dirPath, usersRoot);
  const isDir = isDirectory ?? isDirectorySync(path.join(dirPath, entryName));
  return {
    owner,
    group: DEFAULT_GROUP,
    mode: modeToString(isDir ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE),
  };
}

export async function getEntryPermissionsAsync(
  dirPath: string,
  entryName: string,
  usersRoot: string,
  isDirectory?: boolean
): Promise<FilePermissionEntry> {
  const perms = await loadPermissionsAsync(dirPath);
  if (perms) {
    const entry = perms.files[entryName];
    if (entry) return entry;
    const isDir = isDirectory ?? await isDirectoryAsync(path.join(dirPath, entryName));
    return {
      owner: perms.default.owner,
      group: perms.default.group,
      mode: isDir ? perms.default.dirMode : perms.default.fileMode,
    };
  }

  const owner = ownerFromPath(dirPath, usersRoot);
  const isDir = isDirectory ?? await isDirectoryAsync(path.join(dirPath, entryName));
  return {
    owner,
    group: DEFAULT_GROUP,
    mode: modeToString(isDir ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE),
  };
}

function isDirectorySync(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// --- Permission checking ---

/** Check if a user has permission to perform an action on a file.
 *  The file's entry is stored in its parent directory's .permissions.json. */
export function checkPermission(
  username: string,
  userGroups: string[],
  isGM: boolean,
  filePath: string,
  action: PermissionAction,
  usersRoot: string
): boolean {
  if (isGM) return true;

  const dirPath = path.dirname(filePath);
  const entryName = path.basename(filePath);
  const entry = getEntryPermissions(dirPath, entryName, usersRoot);
  return checkEntryAccess(username, userGroups, entry, action);
}

export async function checkPermissionAsync(
  username: string,
  userGroups: string[],
  isGM: boolean,
  filePath: string,
  action: PermissionAction,
  usersRoot: string,
  isDirectory = false
): Promise<boolean> {
  if (isGM) return true;
  const dirPath = path.dirname(filePath);
  const entryName = path.basename(filePath);
  const entry = await getEntryPermissionsAsync(dirPath, entryName, usersRoot, isDirectory);
  return checkEntryAccess(username, userGroups, entry, action);
}

/** Check if a user has permission on a directory itself.
 *  The directory's entry is stored in its PARENT's .permissions.json. */
export function checkDirPermission(
  username: string,
  userGroups: string[],
  isGM: boolean,
  dirPath: string,
  action: PermissionAction,
  usersRoot: string
): boolean {
  if (isGM) return true;

  // Special case: user's own home directory — always accessible to owner
  const rel = path.relative(usersRoot, dirPath);
  const segments = rel.split(path.sep).filter(Boolean);
  if (segments.length === 1 && segments[0].toLowerCase() === username.toLowerCase()) {
    return true;
  }

  const parentPath = path.dirname(dirPath);
  const dirName = path.basename(dirPath);
  const entry = getEntryPermissions(parentPath, dirName, usersRoot, true);
  return checkEntryAccess(username, userGroups, entry, action);
}

export async function checkDirPermissionAsync(
  username: string,
  userGroups: string[],
  isGM: boolean,
  dirPath: string,
  action: PermissionAction,
  usersRoot: string
): Promise<boolean> {
  if (isGM) return true;
  const rel = path.relative(usersRoot, dirPath);
  const segments = rel.split(path.sep).filter(Boolean);
  if (segments.length === 1 && segments[0].toLowerCase() === username.toLowerCase()) {
    return true;
  }
  const parentPath = path.dirname(dirPath);
  const dirName = path.basename(dirPath);
  const entry = await getEntryPermissionsAsync(parentPath, dirName, usersRoot, true);
  return checkEntryAccess(username, userGroups, entry, action);
}

/** Core access check: given user info and a permission entry, is the action allowed? */
function checkEntryAccess(
  username: string,
  userGroups: string[],
  entry: FilePermissionEntry,
  action: PermissionAction
): boolean {
  const modeInt = parseMode(entry.mode);
  if (isNaN(modeInt)) return false;

  // Determine relationship
  let bits: number;
  if (username.toLowerCase() === entry.owner.toLowerCase()) {
    // Owner bits (high 3)
    bits = (modeInt >> 6) & 7;
  } else if (userGroups.some(g => g.toLowerCase() === entry.group.toLowerCase())) {
    // Group bits (middle 3)
    bits = (modeInt >> 3) & 7;
  } else {
    // Other bits (low 3)
    bits = modeInt & 7;
  }

  switch (action) {
    case "read":    return (bits & 4) !== 0;
    case "write":   return (bits & 2) !== 0;
    case "execute": return (bits & 1) !== 0;
    default:        return false;
  }
}

// --- Mutation ---

/** Set or update a permission entry in the parent directory's .permissions.json. */
export function setEntryPermissions(
  dirPath: string,
  entryName: string,
  updates: Partial<FilePermissionEntry>,
  usersRoot: string
): void {
  let perms = loadPermissions(dirPath);
  if (!perms) {
    const owner = ownerFromPath(dirPath, usersRoot);
    perms = createDefaultPermissions(owner, DEFAULT_GROUP);
  }
  const existing = perms.files[entryName] || {
    owner: perms.default.owner,
    group: perms.default.group,
    mode: perms.default.fileMode,
  };
  perms.files[entryName] = {
    owner: updates.owner ?? existing.owner,
    group: updates.group ?? existing.group,
    mode: updates.mode ?? existing.mode,
  };
  savePermissions(dirPath, perms);
}

/** Remove a permission entry (called when file/dir is deleted). */
export function removeEntryPermissions(dirPath: string, entryName: string): void {
  const perms = loadPermissions(dirPath);
  if (!perms) return;
  if (entryName in perms.files) {
    delete perms.files[entryName];
    savePermissions(dirPath, perms);
  }
}

/** Create a new entry when a file or directory is created. */
export function initPermissionsForNewEntry(
  dirPath: string,
  entryName: string,
  isDirectory: boolean,
  owner: string,
  group: string,
  usersRoot: string
): void {
  let perms = loadPermissions(dirPath);
  if (!perms) {
    const dirOwner = ownerFromPath(dirPath, usersRoot);
    perms = createDefaultPermissions(dirOwner, group);
  }
  perms.files[entryName] = {
    owner,
    group,
    mode: modeToString(isDirectory ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE),
  };
  savePermissions(dirPath, perms);
}

async function isDirectoryAsync(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export async function initPermissionsForNewEntryAsync(
  dirPath: string,
  entryName: string,
  isDirectory: boolean,
  owner: string,
  group: string,
  usersRoot: string
): Promise<void> {
  let perms = await loadPermissionsAsync(dirPath);
  if (!perms) {
    const dirOwner = ownerFromPath(dirPath, usersRoot);
    perms = createDefaultPermissions(dirOwner, group);
  }
  perms.files[entryName] = {
    owner,
    group,
    mode: modeToString(isDirectory ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE),
  };
  await savePermissionsAsync(dirPath, perms);
}

export async function initPermissionsForNewEntryIfNeededAsync(
  dirPath: string,
  entryName: string,
  isDirectory: boolean,
  owner: string,
  group: string,
  usersRoot: string
): Promise<void> {
  const desiredMode = modeToString(isDirectory ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE);
  let perms = await loadPermissionsAsync(dirPath);
  if (!perms) {
    const dirOwner = ownerFromPath(dirPath, usersRoot);
    if (
      dirOwner.toLowerCase() === String(owner || "").toLowerCase() &&
      String(group || "").toLowerCase() === DEFAULT_GROUP &&
      desiredMode === modeToString(isDirectory ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE)
    ) {
      return;
    }
    perms = createDefaultPermissions(dirOwner, group);
  }

  const defaultMode = isDirectory ? perms.default.dirMode : perms.default.fileMode;
  if (
    !perms.files[entryName] &&
    String(perms.default.owner || "").toLowerCase() === String(owner || "").toLowerCase() &&
    String(perms.default.group || "").toLowerCase() === String(group || "").toLowerCase() &&
    String(defaultMode || "") === desiredMode
  ) {
    return;
  }

  perms.files[entryName] = {
    owner,
    group,
    mode: desiredMode,
  };
  await savePermissionsAsync(dirPath, perms);
}

/** Create .permissions.json inside a newly created directory with defaults. */
export function initDirectoryPermissionsFile(
  dirPath: string,
  owner: string,
  group: string
): void {
  const perms = createDefaultPermissions(owner, group);
  savePermissions(dirPath, perms);
}

export async function initDirectoryPermissionsFileAsync(
  dirPath: string,
  owner: string,
  group: string
): Promise<void> {
  const perms = createDefaultPermissions(owner, group);
  await savePermissionsAsync(dirPath, perms);
}

/** Copy permission entry from source to destination. */
export function copyPermissions(
  srcDir: string,
  srcName: string,
  dstDir: string,
  dstName: string,
  newOwner: string,
  usersRoot: string
): void {
  const srcPerms = loadPermissions(srcDir);
  const entry = srcPerms?.files[srcName];
  if (entry) {
    setEntryPermissions(dstDir, dstName, {
      owner: newOwner,
      group: entry.group,
      mode: entry.mode,
    }, usersRoot);
  }
}

/** Move permission entry from source to destination (remove + add). */
export function movePermissions(
  srcDir: string,
  srcName: string,
  dstDir: string,
  dstName: string,
  usersRoot: string
): void {
  const srcPerms = loadPermissions(srcDir);
  const entry = srcPerms?.files[srcName];
  if (entry) {
    setEntryPermissions(dstDir, dstName, entry, usersRoot);
    removeEntryPermissions(srcDir, srcName);
  }
}

// --- Factory ---

function createDefaultPermissions(owner: string, group: string): DirectoryPermissions {
  return {
    files: {},
    default: {
      owner,
      group,
      fileMode: modeToString(DEFAULT_FILE_MODE),
      dirMode: modeToString(DEFAULT_DIR_MODE),
    },
  };
}
