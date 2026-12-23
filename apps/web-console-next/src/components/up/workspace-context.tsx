"use client";

import * as React from "react";
import type { AuthUser } from "@saas/contracts/auth";
import type { PublicOrganization } from "@saas/contracts/membership";
import { wrap, type ApiResult } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useApiQuery, type AsyncState } from "@/lib/query";
import { fetchDirectory, isNotFound } from "@/lib/up/api";
import { peopleFromMembers, personFromDirectory, type Person } from "@/lib/up/people";
import { useRemembered } from "./flow/use-remembered";

export interface Workspace {
  org: PublicOrganization;
  user: AuthUser;
}

const Ctx = React.createContext<Workspace | null>(null);

export function WorkspaceProvider({ value, children }: { value: Workspace; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The workspace the messenger is showing and the member looking at it. */
export function useWorkspace(): Workspace {
  const value = React.useContext(Ctx);
  if (!value) throw new Error("useWorkspace must be used inside the messenger shell");
  return value;
}

export interface PeopleResult {
  people: Person[];
  /**
   * Where the list came from: the directory every member can read, or the
   * baseline members list (owners and admins only, ids without names).
   */
  source: "directory" | "members";
  /** The baseline member id of each person, when known: what removal needs. */
  memberIds: Record<string, string>;
}

export const peopleKey = (orgId: string) => ["up", "people", orgId] as const;
export const devicesKey = (orgId: string) => ["up", "devices", orgId] as const;
export const myInvitationsKey = () => ["up", "my-invitations"] as const;

/**
 * The workspace's people. Asks the directory first; a server that does not
 * have it yet answers 404, and the baseline members list is the fallback.
 */
export function usePeople(orgId: string): AsyncState<PeopleResult> {
  const { client } = useSession();
  const live = usePeopleQuery(orgId, client);
  // up-flow FL-6: with no network, the people as they were when the app last had one.
  const shown = useRemembered("people", orgId, live);
  return React.useMemo(
    () => ({ data: shown.data, loading: shown.loading, error: shown.error, reload: live.reload }),
    [shown.data, shown.loading, shown.error, live.reload],
  );
}

function usePeopleQuery(orgId: string, client: ReturnType<typeof useSession>["client"]): AsyncState<PeopleResult> {
  return useApiQuery(peopleKey(orgId), async (): Promise<ApiResult<PeopleResult>> => {
    const directory = await wrap(() => fetchDirectory(client.transport, orgId));
    if (directory.ok) {
      return {
        ...directory,
        data: { people: directory.data.map(personFromDirectory), source: "directory", memberIds: {} },
      };
    }
    if (!isNotFound({ status: directory.status, code: directory.error.code })) return directory;
    const members = await wrap(async () => (await client.memberships.listMembers(orgId)).members);
    if (!members.ok) return members;
    const memberIds: Record<string, string> = {};
    for (const member of members.data) memberIds[member.subjectId] = member.id;
    return { ...members, data: { people: peopleFromMembers(members.data), source: "members", memberIds } };
  });
}
