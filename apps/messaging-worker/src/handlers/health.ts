import type { Env } from "../env.js";
import { successResponse } from "../http.js";

export function handleHealth(env: Env, requestId: string): Response {
  return successResponse(
    {
      service: "messaging-worker",
      environment: env.ENVIRONMENT ?? "local",
      checks: {
        database: { configured: !!env.PLATFORM_DB },
        membership: { configured: !!env.MEMBERSHIP_WORKER },
        policy: { configured: !!env.POLICY_WORKER },
        mailbox: { configured: !!env.MAILBOX },
      },
    },
    requestId,
  );
}
