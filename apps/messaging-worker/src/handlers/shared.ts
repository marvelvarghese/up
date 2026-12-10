import type { ConversationRepositoryError, MessagingRepositoryError } from "@saas/db/messaging";
import { MESSAGING_ERROR_CODES, MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type { Env } from "../env.js";
import { errorResponse } from "../http.js";

/** Every route needs all three bindings; without one the Worker cannot decide
 *  who the caller is or store anything. */
export function bindingsMissing(env: Env): boolean {
  return !env.PLATFORM_DB || !env.MEMBERSHIP_WORKER || !env.POLICY_WORKER;
}

/** The routes that reach a Mailbox need its namespace too. */
export function mailboxMissing(env: Env): boolean {
  return bindingsMissing(env) || !env.MAILBOX;
}

export function unavailable(requestId: string): Response {
  return errorResponse("internal_error", "Service unavailable", 503, requestId);
}

export function bodyError(reason: "too_large" | "invalid_json", requestId: string): Response {
  return reason === "too_large"
    ? errorResponse("bad_request", "Request body too large", 413, requestId)
    : errorResponse("bad_request", "Invalid JSON body", 400, requestId);
}

/** The repository's refusals, as the API states them. */
export function repositoryError(error: MessagingRepositoryError, requestId: string): Response {
  switch (error.kind) {
    case "not_found":
      return errorResponse("not_found", "Not found", 404, requestId);
    case "identity_key_mismatch":
      return errorResponse(
        MESSAGING_ERROR_CODES.IDENTITY_KEY_MISMATCH,
        "This member already has a device with a different identity key. Link the new device to it, or send replaceIdentity: true to revoke the member's other devices and start over.",
        409,
        requestId,
      );
    case "device_limit_reached":
      return errorResponse(
        MESSAGING_ERROR_CODES.DEVICE_LIMIT_REACHED,
        `A member can have at most ${MESSAGING_LIMITS.maxActiveDevicesPerMember} active devices in a workspace. Revoke one first.`,
        409,
        requestId,
        { limit: MESSAGING_LIMITS.maxActiveDevicesPerMember },
      );
    case "device_numbers_exhausted":
      return errorResponse(
        MESSAGING_ERROR_CODES.DEVICE_NUMBERS_EXHAUSTED,
        `This member has registered ${MESSAGING_LIMITS.maxDeviceNumber} devices in this workspace, and a device number is never reused. No further device can be registered for them here.`,
        409,
        requestId,
        { limit: MESSAGING_LIMITS.maxDeviceNumber },
      );
    case "prekey_conflict":
      return errorResponse(
        MESSAGING_ERROR_CODES.PREKEY_ID_CONFLICT,
        "A key id in this upload was already used by this device. Nothing was stored; upload keys with new ids.",
        409,
        requestId,
      );
    case "internal":
      return unavailable(requestId);
  }
}

/** The conversation repository's refusals, as the API states them. */
export function conversationError(error: ConversationRepositoryError, requestId: string): Response {
  switch (error.kind) {
    case "not_found":
      return errorResponse("not_found", "Not found", 404, requestId);
    case "direct_immutable":
      return errorResponse(
        MESSAGING_ERROR_CODES.DIRECT_CONVERSATION_IMMUTABLE,
        "A direct conversation always has the same two members.",
        409,
        requestId,
      );
    case "forbidden":
      return errorResponse(
        "forbidden",
        "Only an admin of the group can add members or remove someone else. Any member can remove themselves.",
        403,
        requestId,
      );
    case "conversation_full":
      return errorResponse(
        MESSAGING_ERROR_CODES.CONVERSATION_FULL,
        `A conversation can have at most ${MESSAGING_LIMITS.maxConversationMembers} members.`,
        409,
        requestId,
        { limit: MESSAGING_LIMITS.maxConversationMembers },
      );
    case "internal":
      return unavailable(requestId);
  }
}
