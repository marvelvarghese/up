"use client";

import * as React from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "@/lib/session";
import { readLastOrgSlug } from "@/lib/last-org";
import { botChatPath } from "@/lib/up/routes";

/**
 * A bot's link (up-bots BT-3): `/b/weatherbot`, optionally `?start=payload`.
 * Bot chats open inside the messenger, so this goes to the workspace the
 * person was last in (or their first), keeping the deep-link payload; signed
 * out, it goes to sign-in first.
 */
export default function BotLinkPage() {
  const params = useParams<{ username: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const { client, token } = useSession();
  React.useEffect(() => {
    const username = decodeURIComponent(params?.username ?? "");
    const start = search?.get("start");
    const suffix = start ? `?start=${encodeURIComponent(start)}` : "";
    if (!token) {
      router.replace(`/login`);
      return;
    }
    void (async () => {
      let slug = readLastOrgSlug();
      if (!slug) {
        try {
          slug = (await client.organizations.list()).organizations[0]?.slug ?? null;
        } catch {
          slug = null;
        }
      }
      router.replace(slug ? `${botChatPath(slug, username)}${suffix}` : "/onboarding");
    })();
  }, [client, params, router, search, token]);
  return null;
}
