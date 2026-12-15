import type { Env } from "../env.js";
import type { OAuthProvidersResponse } from "@saas/contracts/auth";
import { successResponse } from "../http.js";
import { listEnabledProviderInfos } from "../oauth/providers.js";
import { signInMethods } from "./phone.js";

/**
 * GET /v1/auth/oauth/providers
 *
 * Public, pre-auth. Lists the OAuth providers that are fully configured so the
 * console only renders buttons for sign-in paths that will actually work.
 */
export function handleOAuthProviders(env: Env, requestId: string): Response {
  // Phone only (up-phone PH-5): no buttons for a retired method.
  const response: OAuthProvidersResponse = {
    providers: signInMethods(env).includes("oauth") ? listEnabledProviderInfos(env) : [],
  };
  return successResponse(response, requestId, 200);
}
