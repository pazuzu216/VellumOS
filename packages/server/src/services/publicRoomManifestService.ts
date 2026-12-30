import fs from "fs";
import path from "path";

const MAX_PUBLIC_ROOM_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_PUBLIC_ROOM_RELEASES = 128;
const PUBLIC_OWNER_PATTERN = /^[a-zA-Z0-9._-]+$/;
const PUBLIC_ROOM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const PUBLIC_RELEASE_PATTERN = /^[a-zA-Z0-9._-]{1,160}$/;

export type PublishedRoomManifest = {
  owner: string;
  roomId: string;
  absolutePath: string;
  relativePath: string;
  text: string;
  payload: Record<string, unknown>;
  modifiedAt: number;
};

export function normalizePublishedRoomId(value: unknown): string {
  const roomId = String(value ?? "").trim().toLowerCase();
  return PUBLIC_ROOM_ID_PATTERN.test(roomId) ? roomId : "";
}

function roomPayloadFromManifest(payload: any): any {
  if (!payload || typeof payload !== "object") return null;
  if (payload.room && typeof payload.room === "object") return payload.room;
  if (payload.payload && typeof payload.payload === "object") {
    return payload.payload.room && typeof payload.payload.room === "object"
      ? payload.payload.room
      : payload.payload;
  }
  return payload;
}

function manifestPublishedAt(payload: any, fallback: number): number {
  const room = roomPayloadFromManifest(payload);
  const values = [
    payload?.publishedAt,
    payload?.exportedAt,
    room?.updatedAt,
  ];
  for (const value of values) {
    const parsed = Date.parse(String(value || ""));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

async function readManifestFile(
  owner: string,
  roomId: string,
  absolutePath: string,
  relativePath: string,
): Promise<PublishedRoomManifest | null> {
  try {
    const stat = await fs.promises.stat(absolutePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_PUBLIC_ROOM_MANIFEST_BYTES) {
      return null;
    }
    const text = await fs.promises.readFile(absolutePath, "utf8");
    const payload = JSON.parse(text.replace(/^\uFEFF/, ""));
    const room = roomPayloadFromManifest(payload);
    if (normalizePublishedRoomId(room?.id || room?.roomId) !== roomId) return null;
    return {
      owner,
      roomId,
      absolutePath,
      relativePath,
      text,
      payload,
      modifiedAt: manifestPublishedAt(payload, stat.mtimeMs),
    };
  } catch {
    return null;
  }
}

async function readPublishedManifest(
  usersRoot: string,
  owner: string,
  roomId: string,
): Promise<PublishedRoomManifest | null> {
  const roomRoot = path.join(
    usersRoot,
    owner,
    "public_html",
    "rooms",
    roomId,
  );
  const candidates: Array<Promise<PublishedRoomManifest | null>> = [
    readManifestFile(
      owner,
      roomId,
      path.join(roomRoot, "latest-room-manifest.json"),
      path.posix.join("rooms", roomId, "latest-room-manifest.json"),
    ),
  ];

  try {
    const releasesRoot = path.join(roomRoot, "releases");
    const releaseEntries = await fs.promises.readdir(releasesRoot, {
      withFileTypes: true,
    });
    releaseEntries
      .filter((entry) =>
        entry.isDirectory() && PUBLIC_RELEASE_PATTERN.test(entry.name)
      )
      .sort((left, right) => right.name.localeCompare(left.name))
      .slice(0, MAX_PUBLIC_ROOM_RELEASES)
      .forEach((entry) => {
        candidates.push(readManifestFile(
          owner,
          roomId,
          path.join(releasesRoot, entry.name, "room-manifest.json"),
          path.posix.join(
            "rooms",
            roomId,
            "releases",
            entry.name,
            "room-manifest.json",
          ),
        ));
      });
  } catch {
    // A legacy publication may only contain latest-room-manifest.json.
  }

  const manifests = (await Promise.all(candidates))
    .filter((candidate): candidate is PublishedRoomManifest => !!candidate)
    .sort((left, right) =>
      right.modifiedAt - left.modifiedAt ||
      right.relativePath.localeCompare(left.relativePath)
    );
  return manifests[0] || null;
}

export async function findPublishedRoomManifest(
  usersRoot: string,
  ownerInput: unknown,
  roomIdInput: unknown,
): Promise<PublishedRoomManifest | null> {
  const owner = String(ownerInput ?? "").trim();
  const roomId = normalizePublishedRoomId(roomIdInput);
  if (!usersRoot || !PUBLIC_OWNER_PATTERN.test(owner) || !roomId) return null;

  return readPublishedManifest(usersRoot, owner, roomId);
}

export async function findPublishedRoomManifests(
  usersRoot: string,
  roomIdInput: unknown,
): Promise<PublishedRoomManifest[]> {
  const roomId = normalizePublishedRoomId(roomIdInput);
  if (!usersRoot || !roomId) return [];

  let owners: fs.Dirent[] = [];
  try {
    owners = await fs.promises.readdir(usersRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const candidates = await Promise.all(
    owners
      .filter((entry) => entry.isDirectory() && PUBLIC_OWNER_PATTERN.test(entry.name))
      .map((entry) => readPublishedManifest(usersRoot, entry.name, roomId)),
  );

  return candidates
    .filter((candidate): candidate is PublishedRoomManifest => !!candidate)
    .sort((left, right) =>
      right.modifiedAt - left.modifiedAt || left.owner.localeCompare(right.owner),
    );
}
