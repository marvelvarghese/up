/**
 * What the About panel says about the running build.
 *
 * The commit is inlined at build time (`NEXT_PUBLIC_BUILD_COMMIT`, set in
 * next.config.mjs from the CI commit or from git). When a build does not know
 * its commit the value is empty and the panel links to the repository, not to
 * a commit it cannot vouch for. Nothing here invents a value.
 */

/** Where the source lives. The licence (AGPL-3.0) obliges the app to say. */
export const SOURCE_REPOSITORY_URL = "https://github.com/marvelvarghese/up";
export const LICENCE_NAME = "GNU Affero General Public License v3.0";
export const LICENCE_SPDX = "AGPL-3.0-only";

// `process.env.NEXT_PUBLIC_BUILD_COMMIT` is inlined by the build and must stay
// verbatim. The local declaration types it for the node-types-free test
// compiler; it shadows harmlessly under the app build.
declare const process: { env: Record<string, string | undefined> } | undefined;

const INLINED_COMMIT: string =
  typeof process !== "undefined" ? (process.env.NEXT_PUBLIC_BUILD_COMMIT ?? "") : "";

export interface BuildInfo {
  /** The full commit the build was made from, or null when it does not know. */
  commit: string | null;
  /** The first twelve characters, for showing. */
  shortCommit: string | null;
  /** The source at that commit; the repository when the commit is unknown. */
  sourceUrl: string;
  licenceUrl: string;
}

/** Only a full SHA-1 or SHA-256 commit id counts: anything else is "unknown". */
export function normalizeCommit(value: string | null | undefined): string | null {
  const commit = (value ?? "").trim().toLowerCase();
  return /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ? commit : null;
}

export function buildInfo(rawCommit: string | null | undefined = INLINED_COMMIT): BuildInfo {
  const commit = normalizeCommit(rawCommit);
  return {
    commit,
    shortCommit: commit ? commit.slice(0, 12) : null,
    sourceUrl: commit ? `${SOURCE_REPOSITORY_URL}/tree/${commit}` : SOURCE_REPOSITORY_URL,
    licenceUrl: commit
      ? `${SOURCE_REPOSITORY_URL}/blob/${commit}/LICENSE`
      : `${SOURCE_REPOSITORY_URL}/blob/main/LICENSE`,
  };
}

/** `sha256-<base64>` (a subresource-integrity value) as the hex digest tools print. */
export function integrityToHex(integrity: string | null | undefined): string | null {
  const match = /^sha256-([A-Za-z0-9+/]+={0,2})$/.exec((integrity ?? "").trim());
  if (!match) return null;
  try {
    const binary = atob(match[1]!);
    if (binary.length !== 32) return null;
    return Array.from(binary, (char) => char.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}
