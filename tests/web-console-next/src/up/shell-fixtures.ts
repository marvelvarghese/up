import { postCreatePath } from "@web-console-next/components/orgs/create-org-model";

/** Where the console's own create-organization flow sends a new workspace's creator. */
export function buildCreateOrgPath(slug: string): string {
  return postCreatePath("parent", { kind: "scratch" }, slug, false);
}
