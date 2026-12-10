/**
 * Profile photos (up-messenger UP7), fetched once per version.
 *
 * A photo is served only with the session's `Authorization` header, which an
 * `<img src>` cannot carry, so it is fetched with the SDK and shown from an
 * object URL. The directory gives each photo a version that changes with the
 * picture, so a (workspace, person, version) triple never changes: it is
 * kept in memory for the tab and in the Cache API (or nowhere, where the
 * browser has none) so a reload does not fetch unchanged photos again. A new
 * version replaces the old one in both.
 */

export interface PhotoBytes {
  bytes: ArrayBuffer;
  contentType: string | null;
}

/** The part of the Cache API this uses: a store of responses by URL. */
export interface PhotoStore {
  match(key: string): Promise<Blob | null>;
  put(key: string, blob: Blob): Promise<void>;
  /** Drop every stored version of one person but `keep`. */
  prune(prefix: string, keep: string): Promise<void>;
}

export interface PhotoCacheDeps {
  orgId: string;
  fetchPhoto(userId: string, version: string): Promise<PhotoBytes>;
  store: PhotoStore | null;
  createUrl(blob: Blob): string;
  revokeUrl(url: string): void;
}

/** The key a photo is stored under. Not a real address: nothing is fetched from it. */
export function photoKey(orgId: string, userId: string, version: string): string {
  return `${photoPrefix(orgId, userId)}${encodeURIComponent(version)}`;
}

export function photoPrefix(orgId: string, userId: string): string {
  return `https://photos.up.invalid/${encodeURIComponent(orgId)}/${encodeURIComponent(userId)}/`;
}

export class PhotoCache {
  private readonly urls = new Map<string, Promise<string | null>>();
  private readonly current = new Map<string, string>();

  constructor(private readonly deps: PhotoCacheDeps) {}

  /** The object URL of one person's photo at a version, or null when it cannot be had. */
  url(userId: string, version: string): Promise<string | null> {
    const key = photoKey(this.deps.orgId, userId, version);
    const known = this.urls.get(key);
    if (known) return known;
    const loading = this.load(userId, version, key);
    this.urls.set(key, loading);
    // A failure is not remembered: the next render may try again.
    void loading.then((url) => {
      if (url === null) this.urls.delete(key);
    });
    return loading;
  }

  /** What is already in memory, synchronously: no flash of initials for a known photo. */
  peek(userId: string, version: string): string | null {
    const key = photoKey(this.deps.orgId, userId, version);
    return this.ready.get(key) ?? null;
  }

  private readonly ready = new Map<string, string>();

  private async load(userId: string, version: string, key: string): Promise<string | null> {
    let blob: Blob | null = null;
    try {
      blob = (await this.deps.store?.match(key)) ?? null;
    } catch {
      blob = null;
    }
    if (!blob) {
      try {
        const photo = await this.deps.fetchPhoto(userId, version);
        blob = new Blob([photo.bytes], { type: photo.contentType ?? "image/webp" });
      } catch {
        return null;
      }
      try {
        await this.deps.store?.put(key, blob);
        await this.deps.store?.prune(photoPrefix(this.deps.orgId, userId), key);
      } catch {
        // Not kept: fetched again after a reload, which is all that costs.
      }
    }
    const url = this.deps.createUrl(blob);
    this.ready.set(key, url);
    // An older version of the same person's photo is no longer shown.
    const previous = this.current.get(userId);
    this.current.set(userId, key);
    if (previous && previous !== key) {
      const old = this.ready.get(previous);
      this.ready.delete(previous);
      this.urls.delete(previous);
      if (old) this.deps.revokeUrl(old);
    }
    return url;
  }

  dispose(): void {
    for (const url of this.ready.values()) this.deps.revokeUrl(url);
    this.ready.clear();
    this.urls.clear();
    this.current.clear();
  }
}

/** The browser's Cache API as a PhotoStore, or null where there is none (an insecure origin). */
export async function browserPhotoStore(): Promise<PhotoStore | null> {
  if (typeof caches === "undefined") return null;
  let cache: Cache;
  try {
    cache = await caches.open("up-photos-v1");
  } catch {
    return null;
  }
  return {
    match: async (key) => {
      const response = await cache.match(key);
      return response ? response.blob() : null;
    },
    put: (key, blob) => cache.put(key, new Response(blob, { headers: { "content-type": blob.type } })),
    prune: async (prefix, keep) => {
      for (const request of await cache.keys()) {
        if (request.url.startsWith(prefix) && request.url !== keep) await cache.delete(request);
      }
    },
  };
}
