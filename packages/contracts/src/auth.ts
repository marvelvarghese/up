// Auth contract types for the identity-worker API surface.

export interface LoginStartRequest {
  email: string;
}

export interface LoginCompleteRequest {
  challengeId: string;
  code: string;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string | null;
  /**
   * Slug of the org the user last worked in — a cross-device default-landing
   * hint. Optional: only the profile/session read populates it.
   */
  lastOrgSlug?: string | null;
  /** The about line (up-messenger UP7): plain text, at most 140 characters, "" when unset. */
  about?: string;
  /**
   * The person's own profile photo, on `GET /v1/auth/profile` only: where to
   * fetch it (`/v1/auth/profile/photo?v=…`) and its version; null when none.
   */
  photo?: { url: string; version: string } | null;
  /** The account's verified numbers (E.164), on `GET /v1/auth/profile` only (up-phone PH-4). */
  phones?: string[];
}

export interface LoginStartResponse {
  challengeId: string;
  expiresAt: string;
  delivery: {
    mode: "local_debug" | "email";
    emailHint: string;
    code?: string;
  };
}

export interface LoginCompleteResponse {
  token: string;
  tokenType: "bearer";
  expiresAt: string;
  user: AuthUser;
}

// Sign in with a mobile number (up-phone PH-2).

/** The domain of the placeholder email a phone-only account keeps (RFC 2606 `.invalid`): never delivered to, never shown. */
export const PHONE_PLACEHOLDER_EMAIL_DOMAIN = "phone.up.invalid";

/** True when an account's email is the placeholder of a phone-only account. */
export function isPhonePlaceholderEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.toLowerCase().endsWith(`@${PHONE_PLACEHOLDER_EMAIL_DOMAIN}`);
}

/**
 * The address an invitation to a number is filed under (up-phone PH-4):
 * `+447700900123@phone.up.invalid`. Invitations are keyed by address, and
 * this one can never be an inbox, so it is never emailed.
 */
export function phoneInvitationAddress(e164: string): string {
  return `${e164}@${PHONE_PLACEHOLDER_EMAIL_DOMAIN}`;
}

/** The number an invitation address names, or null for an email address. */
export function phoneOfInvitationAddress(address: string | null | undefined): string | null {
  if (!isPhonePlaceholderEmail(address)) return null;
  const local = address!.slice(0, address!.indexOf("@"));
  return /^\+[1-9]\d{7,14}$/.test(local) ? local : null;
}

export type SignInMethod = "phone" | "email" | "oauth";

export interface SignInMethodsResponse {
  methods: SignInMethod[];
}

export interface PhoneStartRequest {
  /** The number in E.164 (`+447700900123`). The client parses and formats; the server checks the shape. */
  phone: string;
}

export interface PhoneStartResponse {
  challengeId: string;
  expiresAt: string;
  /** When "Resend" may be pressed again. */
  resendAfter: string;
  /** `+44 •••• ••0123`-style, for "We texted …". */
  maskedPhone: string;
  delivery: {
    mode: "sms" | "local_debug";
    /** Only in `local_debug` (dev and stage without an SMS provider, and test numbers). */
    code?: string;
  };
}

export interface PhoneVerifyRequest {
  challengeId: string;
  code: string;
  /** Required when the number has no account yet; the name the new account starts with. */
  displayName?: string;
}

export interface PhoneVerifyResponse extends LoginCompleteResponse {
  isNewUser: boolean;
}

export interface PhoneAddVerifyResponse {
  phone: string;
}

/** Error codes the phone routes add to the shared envelope. */
export const PHONE_ERROR_CODES = {
  invalidPhone: "invalid_phone",
  rateLimited: "rate_limited",
  smsUnavailable: "sms_unavailable",
  smsFailed: "sms_failed",
  invalidCode: "invalid_code",
  codeExpired: "code_expired",
  tooManyAttempts: "too_many_attempts",
  displayNameRequired: "display_name_required",
  phoneInUse: "phone_in_use",
  methodRetired: "sign_in_method_retired",
} as const;

export interface SessionResponse {
  session: {
    id: string;
    expiresAt: string;
    createdAt: string;
  };
  user: AuthUser;
}

export interface LogoutResponse {
  success: true;
}

// Actor context returned by bearer resolution.
// Backward-compatible: user-session flows return actorType "user";
// API-key flows return actorType "service_principal".
export interface ActorContext {
  actorType: "user" | "service_principal";
  actorId: string;
  orgId?: string;
  projectId?: string | null;
  displayName?: string | null;
  email?: string | null;
}

// Extended session response with optional actor context.
// When `actor` is absent, the caller should infer actorType "user"
// from the existing `user` field for backward compatibility.
export interface BearerResolutionResponse {
  actor: ActorContext;
  session?: {
    id: string;
    expiresAt: string;
    createdAt: string;
  };
  user?: AuthUser;
}

// OAuth sign-in contracts.
//
// The `start` and `callback` routes are browser-redirect flows (not JSON
// endpoints), so they have no request/response body contract. The only JSON
// surface is the provider list, which lets the console render a sign-in button
// only for providers that are fully configured server-side.

export interface OAuthProviderInfo {
  /** Stable provider id used in the route path, e.g. "github". */
  id: string;
  /** Human-readable label for the sign-in button, e.g. "GitHub". */
  displayName: string;
}

export interface OAuthProvidersResponse {
  providers: OAuthProviderInfo[];
}

// Profile route contracts (self-scoped, user-session only)

export interface ProfileResponse {
  user: AuthUser;
}

export interface UpdateProfileRequest {
  /** Omit to leave unchanged (partial update). */
  displayName?: string | null;
  /** Omit to leave unchanged (partial update). */
  lastOrgSlug?: string | null;
  /**
   * The about line (up-messenger UP7). Omit to leave unchanged; "" or null
   * clears it. Plain text on one line, at most 140 characters after trimming.
   * Not end-to-end encrypted: every member of your workspaces can read it.
   */
  about?: string | null;
}

export interface ApiSuccessEnvelope<T> {
  data: T;
  meta: {
    requestId: string;
    cursor: string | null;
  };
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    requestId: string;
  };
}
