"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { captureGroupInvite } from "@/components/up/groups/join-gate";
import { WorkspaceShell } from "@/components/up/shell";

/**
 * /w/{workspace}: Up, the messenger, for one workspace (up-messenger design
 * §3). The shell draws both panes from the URL, so the pages under this
 * layout exist to make their addresses real and render nothing themselves.
 */
export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  // An invite link's fragment (up-groups GR-3) is put aside before anything below can redirect to sign-in.
  React.useState(() => captureGroupInvite());
  const params = useParams<{ orgSlug: string }>();
  const orgSlug = decodeURIComponent(params?.orgSlug ?? "");
  return (
    <>
      <WorkspaceShell orgSlug={orgSlug} />
      {children}
    </>
  );
}
