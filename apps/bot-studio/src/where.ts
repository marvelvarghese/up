// Which environment Studio is, from its own host (up-bots BT-5). No imports, so tests can load it.

export type Env = "dev" | "stage" | "prod";

export function environmentOf(host: string): { env: Env; api: string; console: string } {
  const m = /^up-bot-studio-(dev|stage|prod)\.([a-z0-9-]+)\.workers\.dev$/.exec(host);
  const env = (m?.[1] as Env | undefined) ?? "stage";
  const account = m?.[2] ?? "cookpool";
  return {
    env,
    api: `https://up-api-edge-${env}.${account}.workers.dev`,
    console: `https://up-web-console-next-${env}.${account}.workers.dev`,
  };
}
