"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { workspacePath } from "@/lib/up/routes";
import { PendingInvitations } from "./invitations";
import { useWorkspace } from "./workspace-context";

/**
 * "Workspaces": the ones this account belongs to, to switch between, and any
 * invitations waiting for it. Each workspace has its own device and keys, so
 * switching opens that workspace's own store.
 */
export function WorkspacesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { org } = useWorkspace();
  const { client } = useSession();
  const router = useRouter();
  const orgs = useApiQuery(qk.orgs(), () => wrap(async () => (await client.organizations.list()).organizations));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="workspaces-dialog">
        <DialogHeader>
          <DialogTitle>{t("workspacesDialog.workspaces")}</DialogTitle>
          <DialogDescription>{t("workspacesDialog.eachWorkspaceIsItsOwnClosed")}</DialogDescription>
        </DialogHeader>
        <ul className="space-y-1">
          {(orgs.data ?? []).map((item) => {
            const current = item.id === org.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  data-testid="workspace-option"
                  aria-current={current ? "true" : undefined}
                  onClick={() => {
                    onOpenChange(false);
                    if (!current) router.push(workspacePath(item.slug));
                  }}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring",
                    current && "bg-up-accent-soft",
                  )}
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-up-accent text-sm font-semibold text-up-accent-foreground">
                    {item.name.charAt(0).toUpperCase()}
                  </span>
                  <span dir="auto" className="up-line min-w-0 flex-1 truncate text-sm font-medium">{item.name}</span>
                  {current && <Check className="h-4 w-4 text-up-accent" aria-label={t("workspacesDialog.currentWorkspace")} />}
                </button>
              </li>
            );
          })}
        </ul>
        <PendingInvitations heading={t("workspacesDialog.invitations")} onJoined={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
