"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { UpMark } from "@/components/up/up-mark";
import { useRequireAuth } from "@/lib/use-async";

/**
 * The frame around the baseline console's pages (organizations, projects,
 * usage, webhooks, integrations, API keys, billing and the rest).
 *
 * Up is a messenger: its signed-in home is `/w/{workspace}` (components/up).
 * These pages are kept, but nothing in the product links to them any more.
 * The sidebar, top bar, bottom tabs and command palette that navigated between
 * them are not mounted (up-messenger UP2), so someone who reaches one by its
 * address finds a single way out, back to their chats. Workspace
 * administration that a messenger needs (people, invitations, leaving) lives
 * in Up's own settings.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const ready = useRequireAuth();
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-30 flex h-12 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur-md pt-safe">
        <Link
          href="/"
          data-testid="back-to-up"
          className="inline-flex items-center gap-2 rounded-md text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="h-4 w-4" />
          <UpMark className="h-6 w-6" />
          Back to chats
        </Link>
      </header>
      <main className="mx-auto w-full max-w-5xl px-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] pt-6 md:px-8">
        {ready ? children : <ShellSkeleton />}
      </main>
    </div>
  );
}

function ShellSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="space-y-3">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    </div>
  );
}
