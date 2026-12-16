// Instance identity for api-edge (saas-bootstrap-factory BF3 seam).
//
// Every deployment-identity literal this Worker needs lives here, so a new
// instance of the starter retargets one file (or, later, one generated
// config) instead of hunting through handler code. Do not add behavior —
// values and trivial derivations only.

/** The Cloudflare account's workers.dev subdomain serving this instance. */
export const WORKERS_DEV_SUBDOMAIN = "cookpool";

/** Worker name prefix of the console delivery (per-env: `${prefix}-${env}`). */
export const CONSOLE_WORKER_PREFIX = "up-web-console-next";

/** workers.dev origin of the console for a given environment name. */
/** Bot Studio's origin per environment (up-bots BT-5): up-bot-studio-<env>.<account>.workers.dev. */
export function botStudioWorkersDevOrigin(environment: string): string {
  return `https://up-bot-studio-${environment}.${WORKERS_DEV_SUBDOMAIN}.workers.dev`;
}

export function consoleWorkersDevOrigin(environment: string): string {
  return `https://${CONSOLE_WORKER_PREFIX}-${environment}.${WORKERS_DEV_SUBDOMAIN}.workers.dev`;
}
