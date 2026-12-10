import type { Env } from "../env.js";
import type { IdentityRepository, ProfilePhotoRepository } from "@saas/db/identity";
import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, createProfilePhotoRepository } from "@saas/db/identity";
import {
  PROFILE_LIMITS,
  ownPhotoPath,
  type DeleteProfilePhotoResponse,
  type PutProfilePhotoResponse,
} from "@saas/contracts/people";
import { createAuthService } from "../services/auth.js";
import { errorResponse, extractBearerToken, successResponse, validationError } from "../http.js";
import { parseSessionToken, parseUserPublicId } from "../ids.js";
import {
  bytesToBase64,
  declaredPhotoType,
  photoResponse,
  photoVersion,
  readCappedBody,
  sniffPhotoType,
} from "../profile-photo.js";

/**
 * /v1/auth/profile/photo — the signed-in person's own profile photo
 * (up-messenger UP7).
 *
 *   PUT     the raw image as the body, `Content-Type: image/webp` or
 *           `image/jpeg`, at most 64 KiB. The bytes' magic numbers must say
 *           the same type as the header. Replaces any earlier photo.
 *   DELETE  removes it.
 *   GET     the bytes, for the person themselves (settings, before they are
 *           in any workspace). Everyone else reads a photo through a
 *           workspace: GET /v1/organizations/{org}/members/{user}/photo.
 *
 * Authenticated like the rest of /v1/auth/profile: by the bearer session
 * token, resolved here. API keys are refused (403): a photo is a person's.
 *
 * NOT END-TO-END ENCRYPTED, by decision (risk UP-N): the server stores the
 * picture and shows it to every member of a workspace the person is in.
 */

export interface ProfilePhotoDeps {
  repo?: IdentityRepository;
  photos?: ProfilePhotoRepository;
  now?: () => Date;
}

export async function handleProfilePhoto(
  request: Request,
  env: Env,
  requestId: string,
  deps?: ProfilePhotoDeps,
): Promise<Response> {
  const token = extractBearerToken(request);
  if (!token) {
    return errorResponse("unauthenticated", "Missing or invalid Authorization header", 401, requestId);
  }
  if (!deps?.repo && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const executor = deps?.repo && deps?.photos ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps?.repo ?? createIdentityRepository(executor!);
    const photos = deps?.photos ?? createProfilePhotoRepository(executor!);
    const now = deps?.now ?? (() => new Date());
    const auth = createAuthService({
      repo,
      now,
      ctx: { requestId, ip: request.headers.get("cf-connecting-ip"), userAgent: request.headers.get("user-agent") },
    });

    // An API key does not parse as a session token. Refused before anything
    // is resolved or read.
    if (!parseSessionToken(token)) {
      return errorResponse("forbidden", "API keys have no profile photo", 403, requestId);
    }
    const session = await auth.getProfile(token);
    if ("error" in session) return errorResponse(session.error, session.message, 401, requestId);
    const userUuid = parseUserPublicId(session.user.id);
    if (!userUuid) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);

    if (request.method === "GET") {
      const photo = await photos.getPhoto(userUuid);
      if (!photo.ok) {
        return photo.error.kind === "not_found"
          ? errorResponse("not_found", "No profile photo", 404, requestId)
          : errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
      return photoResponse(request, photo.value);
    }

    if (request.method === "DELETE") {
      const deleted = await photos.deletePhoto(userUuid);
      if (!deleted.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      return successResponse<DeleteProfilePhotoResponse>({ photo: null, deleted: deleted.value.deleted }, requestId);
    }

    // PUT: the header says what the client thinks it is sending ...
    const declared = declaredPhotoType(request.headers.get("content-type"));
    if (!declared) {
      return errorResponse(
        "unsupported_media_type",
        "A profile photo is a WebP or JPEG image: send it as image/webp or image/jpeg",
        415,
        requestId,
      );
    }
    const body = await readCappedBody(request, PROFILE_LIMITS.photoMaxBytes);
    if (!body.ok) {
      return body.reason === "too_large"
        ? errorResponse(
            "payload_too_large",
            `A profile photo is at most ${PROFILE_LIMITS.photoMaxBytes} bytes`,
            413,
            requestId,
            { limit: PROFILE_LIMITS.photoMaxBytes },
          )
        : validationError(requestId, { body: ["Send the image as the request body"] });
    }
    // ... and the bytes say what it is. They must agree.
    const sniffed = sniffPhotoType(body.bytes);
    if (sniffed !== declared) {
      return errorResponse(
        "unsupported_media_type",
        `The bytes are not a ${declared === "image/webp" ? "WebP" : "JPEG"} image`,
        415,
        requestId,
      );
    }

    const version = await photoVersion(body.bytes);
    const stored = await photos.putPhoto({
      userId: userUuid,
      contentType: sniffed,
      data: bytesToBase64(body.bytes),
      size: body.bytes.byteLength,
      version,
      updatedAt: now(),
    });
    if (!stored.ok) {
      return stored.error.kind === "not_found"
        ? errorResponse("unauthenticated", "Session not found", 401, requestId)
        : errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }
    return successResponse<PutProfilePhotoResponse>(
      {
        photo: {
          url: ownPhotoPath(stored.value.version),
          version: stored.value.version,
          contentType: sniffed,
          size: body.bytes.byteLength,
        },
      },
      requestId,
      200,
    );
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}
