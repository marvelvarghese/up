import type {
  LoginCompleteRequest,
  LoginCompleteResponse,
  LoginStartRequest,
  LoginStartResponse,
  LogoutResponse,
  OAuthProvidersResponse,
  PhoneAddVerifyResponse,
  PhoneStartRequest,
  PhoneStartResponse,
  PhoneVerifyRequest,
  PhoneVerifyResponse,
  SignInMethodsResponse,
  ProfileResponse,
  SessionResponse,
  UpdateProfileRequest,
} from "@saas/contracts/auth";
import type {
  DeleteProfilePhotoResponse,
  ProfilePhotoContentType,
  PutProfilePhotoResponse,
} from "@saas/contracts/people";

import type { BinaryResponse, RequestOptions, Transport } from "./transport.js";

/**
 * Auth resource client (Task 0103).
 *
 * Wraps the identity-worker public auth surface exposed by the api-edge
 * `auth-facade` route table:
 *   - POST   /v1/auth/login/start
 *   - POST   /v1/auth/login/complete
 *   - GET    /v1/auth/session
 *   - POST   /v1/auth/logout
 *   - GET    /v1/auth/profile
 *   - PATCH  /v1/auth/profile
 *
 * Stripe parity: `loginStart`, `loginComplete`, and `logout` are POSTs that
 * accept a caller-owned `idempotencyKey` via `RequestOptions`. The SDK MUST
 * NOT auto-generate one — it is forwarded verbatim if present, omitted
 * otherwise.
 *
 * Note: `/v1/auth/resolve` is intentionally NOT exposed — that endpoint is
 * internal to service-binding bearer resolution. `/v1/auth/security-events`
 * is also out of scope here; it lives on `SecurityEventsClient` (Task 0099).
 */
export class AuthClient {
  constructor(private readonly transport: Transport) {}

  /** POST /v1/auth/login/start */
  loginStart(
    input: LoginStartRequest,
    opts: RequestOptions = {},
  ): Promise<LoginStartResponse> {
    return this.transport.request<LoginStartResponse>(
      {
        method: "POST",
        path: "/v1/auth/login/start",
        body: input,
      },
      opts,
    );
  }

  /** POST /v1/auth/login/complete */
  loginComplete(
    input: LoginCompleteRequest,
    opts: RequestOptions = {},
  ): Promise<LoginCompleteResponse> {
    return this.transport.request<LoginCompleteResponse>(
      {
        method: "POST",
        path: "/v1/auth/login/complete",
        body: input,
      },
      opts,
    );
  }

  /** GET /v1/auth/methods — which sign-in methods this environment offers (up-phone). */
  signInMethods(opts: RequestOptions = {}): Promise<SignInMethodsResponse> {
    return this.transport.request<SignInMethodsResponse>({ method: "GET", path: "/v1/auth/methods" }, opts);
  }

  /** POST /v1/auth/phone/start — text a sign-in code to a number (E.164). */
  phoneStart(input: PhoneStartRequest, opts: RequestOptions = {}): Promise<PhoneStartResponse> {
    return this.transport.request<PhoneStartResponse>({ method: "POST", path: "/v1/auth/phone/start", body: input }, opts);
  }

  /** POST /v1/auth/phone/verify — the texted code, and a name for a new account; answers a session. */
  phoneVerify(input: PhoneVerifyRequest, opts: RequestOptions = {}): Promise<PhoneVerifyResponse> {
    return this.transport.request<PhoneVerifyResponse>({ method: "POST", path: "/v1/auth/phone/verify", body: input }, opts);
  }

  /** POST /v1/auth/phone/add/start — text a code to add a number to the signed-in account. */
  phoneAddStart(input: PhoneStartRequest, opts: RequestOptions = {}): Promise<PhoneStartResponse> {
    return this.transport.request<PhoneStartResponse>({ method: "POST", path: "/v1/auth/phone/add/start", body: input }, opts);
  }

  /** POST /v1/auth/phone/add/verify — the code that adds the number. */
  phoneAddVerify(
    input: { challengeId: string; code: string },
    opts: RequestOptions = {},
  ): Promise<PhoneAddVerifyResponse> {
    return this.transport.request<PhoneAddVerifyResponse>(
      { method: "POST", path: "/v1/auth/phone/add/verify", body: input },
      opts,
    );
  }

  /** GET /v1/auth/oauth/providers — the configured OAuth sign-in providers. */
  listOAuthProviders(opts: RequestOptions = {}): Promise<OAuthProvidersResponse> {
    return this.transport.request<OAuthProvidersResponse>(
      {
        method: "GET",
        path: "/v1/auth/oauth/providers",
      },
      opts,
    );
  }

  /**
   * Build the absolute URL that begins an OAuth login. This is NOT an XHR
   * endpoint — assign it to `window.location` so the provider redirect and the
   * state-cookie handshake run as top-level browser navigations.
   *
   * @param providerId provider id from {@link listOAuthProviders} (e.g. "github")
   * @param returnTo   absolute URL the user is returned to after sign-in
   *                   (must be an allow-listed console origin server-side)
   */
  oauthStartUrl(providerId: string, returnTo: string): string {
    const url = new URL(
      `${this.transport.baseUrl}/v1/auth/oauth/${encodeURIComponent(providerId)}/start`,
    );
    url.searchParams.set("return_to", returnTo);
    return url.toString();
  }

  /** GET /v1/auth/session */
  getSession(opts: RequestOptions = {}): Promise<SessionResponse> {
    return this.transport.request<SessionResponse>(
      {
        method: "GET",
        path: "/v1/auth/session",
      },
      opts,
    );
  }

  /** POST /v1/auth/logout */
  logout(opts: RequestOptions = {}): Promise<LogoutResponse> {
    return this.transport.request<LogoutResponse>(
      {
        method: "POST",
        path: "/v1/auth/logout",
      },
      opts,
    );
  }

  /** GET /v1/auth/profile */
  getProfile(opts: RequestOptions = {}): Promise<ProfileResponse> {
    return this.transport.request<ProfileResponse>(
      {
        method: "GET",
        path: "/v1/auth/profile",
      },
      opts,
    );
  }

  /** PATCH /v1/auth/profile — display name, about line (UP7), last workspace. */
  updateProfile(
    input: UpdateProfileRequest,
    opts: RequestOptions = {},
  ): Promise<ProfileResponse> {
    return this.transport.request<ProfileResponse>(
      {
        method: "PATCH",
        path: "/v1/auth/profile",
        body: input,
      },
      opts,
    );
  }

  /**
   * PUT /v1/auth/profile/photo — set the profile photo (up-messenger UP7).
   *
   * `bytes` is a square WebP or JPEG of at most 64 KiB; the server checks the
   * magic bytes against `contentType` (415 when they disagree, 413 when it is
   * too large). NOT end-to-end encrypted: every member of the person's
   * workspaces can see it.
   */
  setProfilePhoto(
    bytes: Uint8Array | ArrayBuffer | Blob,
    contentType: ProfilePhotoContentType,
    opts: RequestOptions = {},
  ): Promise<PutProfilePhotoResponse> {
    return this.transport.request<PutProfilePhotoResponse>(
      { method: "PUT", path: "/v1/auth/profile/photo", rawBody: { bytes, contentType } },
      opts,
    );
  }

  /**
   * DELETE /v1/auth/account — delete the signed-in person's account and
   * everything the server holds about them (up-launch LN-4). `confirmEmail`
   * must be the account's email. 422 `precondition_failed` (reason
   * `last_owner`) names the workspaces that need another owner first.
   */
  deleteAccount(confirmEmail: string, opts: RequestOptions = {}): Promise<void> {
    return this.transport.request<void>({ method: "DELETE", path: "/v1/auth/account", body: { confirmEmail } }, opts);
  }

  /** DELETE /v1/auth/profile/photo */
  deleteProfilePhoto(opts: RequestOptions = {}): Promise<DeleteProfilePhotoResponse> {
    return this.transport.request<DeleteProfilePhotoResponse>(
      { method: "DELETE", path: "/v1/auth/profile/photo" },
      opts,
    );
  }

  /**
   * GET /v1/auth/profile/photo — the signed-in person's own photo, as bytes.
   * Pass the version from `getProfile().user.photo` so the browser may cache it.
   */
  getProfilePhoto(version?: string, opts: RequestOptions = {}): Promise<BinaryResponse> {
    return this.transport.requestBinary(
      { path: "/v1/auth/profile/photo", ...(version ? { query: { v: version } } : {}) },
      opts,
    );
  }
}
