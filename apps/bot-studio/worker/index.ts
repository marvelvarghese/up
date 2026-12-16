// Bot Studio's Worker (up-bots BT-5): serves the built single-page app from
// static assets, every unknown path answered with index.html, with a strict
// Content-Security-Policy. The app talks only to the environment's api-edge.

interface Env {
  ASSETS: Fetcher;
}

function apiOrigin(host: string): string {
  // up-bot-studio-<env>.<account>.workers.dev → up-api-edge-<env>.<account>.workers.dev
  const m = /^up-bot-studio-(dev|stage|prod)\.([a-z0-9-]+)\.workers\.dev$/.exec(host);
  if (m) return `https://up-api-edge-${m[1]}.${m[2]}.workers.dev`;
  return "https://up-api-edge-stage.cookpool.workers.dev";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    const api = apiOrigin(new URL(request.url).host);
    headers.set(
      "content-security-policy",
      [
        "default-src 'self'",
        `connect-src 'self' ${api}`,
        "img-src 'self' blob: data:",
        "style-src 'self'",
        "script-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ].join("; "),
    );
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "no-referrer");
    headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
} satisfies ExportedHandler<Env>;
