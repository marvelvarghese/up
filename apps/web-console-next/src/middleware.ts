import { NextResponse, type NextRequest } from "next/server";
import { DEPLOY_ENVIRONMENTS, apiEdgeWorkersDevUrl, resolveAppConfig } from "@/lib/app-config";
import { SECURITY_HEADERS, buildCsp, newNonce } from "@/lib/csp";

/**
 * Every page gets a strict Content-Security-Policy with a nonce made for that
 * request (up-hardening HD-1). Next reads the policy from the REQUEST headers
 * and puts the nonce on the scripts it renders; the root layout reads it from
 * `x-nonce` for the two inline scripts it adds itself.
 */
export function middleware(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const config = resolveAppConfig(process.env, undefined, request.headers.get("host"));
  const environments = config.deployEnv ? [config.deployEnv] : [...DEPLOY_ENVIRONMENTS];
  const policy = buildCsp({
    nonce,
    apiOrigins: environments.map((env) => apiEdgeWorkersDevUrl(env, config)),
    dev: process.env.NODE_ENV === "development",
    https: request.nextUrl.protocol === "https:",
  });

  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}

export const config = {
  // Pages only: static assets carry no inline code and keep their own cache headers.
  matcher: [
    {
      source: "/((?!_next/static|_next/image|icons/|sw\\.js|manifest\\.webmanifest|favicon\\.ico).*)",
      missing: [{ type: "header", key: "next-router-prefetch" }],
    },
  ],
};
