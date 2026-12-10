"use client";

import * as React from "react";
import { useSession } from "@/lib/session";
import { PhotoCache, browserPhotoStore, type PhotoStore } from "@/lib/up/photo-cache";
import type { PhotoRef } from "@/lib/up/api";

const Ctx = React.createContext<PhotoCache | null>(null);

/**
 * Profile photos for one workspace (UP7): fetched with the session, shown from
 * object URLs, cached by version in memory and in the Cache API.
 */
export function PhotoProvider({ orgId, children }: { orgId: string; children: React.ReactNode }) {
  const { client } = useSession();
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const cache = React.useMemo(() => {
    let store: Promise<PhotoStore | null> | null = null;
    const lazyStore: PhotoStore = {
      match: async (key) => (await (store ??= browserPhotoStore()))?.match(key) ?? null,
      put: async (key, blob) => (await (store ??= browserPhotoStore()))?.put(key, blob),
      prune: async (prefix, keep) => (await (store ??= browserPhotoStore()))?.prune(prefix, keep),
    };
    return new PhotoCache({
      orgId,
      store: lazyStore,
      fetchPhoto: async (userId, version) => {
        const response = await clientRef.current.people.memberPhoto(orgId, userId, version);
        if (!response.bytes) throw new Error("no photo");
        return { bytes: response.bytes, contentType: response.contentType };
      },
      createUrl: (blob) => URL.createObjectURL(blob),
      revokeUrl: (url) => URL.revokeObjectURL(url),
    });
  }, [orgId]);
  React.useEffect(() => () => cache.dispose(), [cache]);
  return <Ctx.Provider value={cache}>{children}</Ctx.Provider>;
}

/** The object URL of someone's photo, or null (none, loading, or outside a workspace). */
export function usePhotoUrl(userId: string, photo: PhotoRef | null | undefined): string | null {
  const cache = React.useContext(Ctx);
  const version = photo?.version ?? null;
  const [url, setUrl] = React.useState<string | null>(() => (cache && version ? cache.peek(userId, version) : null));
  React.useEffect(() => {
    if (!cache || !version) {
      setUrl(null);
      return;
    }
    const known = cache.peek(userId, version);
    if (known) {
      setUrl(known);
      return;
    }
    let live = true;
    void cache.url(userId, version).then((next) => {
      if (live) setUrl(next);
    });
    return () => {
      live = false;
    };
  }, [cache, userId, version]);
  return url;
}
