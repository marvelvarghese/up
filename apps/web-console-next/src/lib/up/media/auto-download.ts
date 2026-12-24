/**
 * What downloads by itself (up-media MD-6): for photos, voice notes, videos
 * and files, "always", "on Wi-Fi only" or "never". Kept on the device, per
 * member. What is not downloaded shows its size and a button.
 */

export type MediaClass = "photos" | "voice" | "video" | "files";
export type AutoDownload = "always" | "wifi" | "never";
export type AutoDownloadPrefs = Record<MediaClass, AutoDownload>;
export type NetworkKind = "wifi" | "cellular" | "unknown";

export const MEDIA_CLASSES: readonly MediaClass[] = ["photos", "voice", "video", "files"];
export const AUTO_DOWNLOAD_CHOICES: readonly AutoDownload[] = ["always", "wifi", "never"];

/** Photos and voice notes are small; a video or a file can be 25 MB. */
export const DEFAULT_AUTO_DOWNLOAD: AutoDownloadPrefs = { photos: "always", voice: "always", video: "wifi", files: "wifi" };

/** Which setting an attachment falls under. */
export function mediaClassOf(ref: { kind: "image" | "file" | "voice"; video?: unknown }): MediaClass {
  if (ref.kind === "image") return "photos";
  if (ref.kind === "voice") return "voice";
  return ref.video ? "video" : "files";
}

/**
 * Whether to download without being asked. "On Wi-Fi only" holds back when
 * the browser says the connection is mobile data or that the person asked to
 * save data. Most browsers do not say which network they are on: then it
 * downloads, since holding everything back on a desk would be the worse
 * guess (Settings says so).
 */
export function autoDownloads(choice: AutoDownload, network: NetworkKind): boolean {
  if (choice === "always") return true;
  if (choice === "never") return false;
  return network !== "cellular";
}

interface ConnectionLike {
  type?: string;
  saveData?: boolean;
}

/** What `navigator.connection` says, where a browser has it. */
export function networkKindOf(connection: ConnectionLike | null | undefined): NetworkKind {
  if (!connection) return "unknown";
  if (connection.saveData) return "cellular";
  if (connection.type === "cellular") return "cellular";
  if (connection.type === "wifi" || connection.type === "ethernet") return "wifi";
  return "unknown";
}

export function currentNetwork(): NetworkKind {
  if (typeof navigator === "undefined") return "unknown";
  return networkKindOf((navigator as unknown as { connection?: ConnectionLike }).connection);
}

const KEY = "up.auto-download";

function parse(raw: string | null): AutoDownloadPrefs {
  const prefs = { ...DEFAULT_AUTO_DOWNLOAD };
  if (!raw) return prefs;
  try {
    const stored = JSON.parse(raw) as Record<string, unknown>;
    for (const name of MEDIA_CLASSES) {
      const value = stored?.[name];
      if (typeof value === "string" && (AUTO_DOWNLOAD_CHOICES as readonly string[]).includes(value)) prefs[name] = value as AutoDownload;
    }
  } catch {
    /* the defaults */
  }
  return prefs;
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function readAutoDownload(userId: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): AutoDownloadPrefs {
  try {
    return parse(storage?.getItem(`${KEY}.${userId}`) ?? null);
  } catch {
    return { ...DEFAULT_AUTO_DOWNLOAD };
  }
}

export function writeAutoDownload(userId: string, prefs: AutoDownloadPrefs, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(`${KEY}.${userId}`, JSON.stringify(prefs));
  } catch {
    /* not remembered */
  }
}
