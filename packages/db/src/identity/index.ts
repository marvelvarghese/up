export type {
  User,
  AuthIdentity,
  LoginChallenge,
  Session,
  SecurityEvent,
  CreateUserInput,
  CreateAuthIdentityInput,
  CreateLoginChallengeInput,
  CreateSessionInput,
  CreateSecurityEventInput,
  SecurityEventCursorPosition,
  SecurityEventPageQueryParams,
  SecurityEventPagedResult,
  IdentityRepository,
  IdentityResult,
  IdentityRepositoryError,
  ApiKey,
  ServicePrincipal,
  CreateServicePrincipalInput,
  CreateApiKeyInput,
  ApiKeyCursorPosition,
  ApiKeyPageQueryParams,
  ApiKeyPagedResult,
  UpdateUserProfileInput,
  UserWithPhoto,
  ProfilePhoto,
  ProfilePhotoContentType,
  ProfilePhotoRepository,
  PutProfilePhotoInput,
} from "./types.js";

export { LOGIN_CODE_MAX_ATTEMPTS } from "./types.js";
export { createIdentityRepository } from "./repository.js";
export { createProfilePhotoRepository } from "./photos.js";

export { createIdentityAccountRepository } from "./account.js";
export type { IdentityPurgeCounts } from "./account.js";

export { createPhoneRepository } from "./phone.js";
export type {
  PhoneRepository,
  PhoneChallenge,
  PhoneChallengePurpose,
  CreatePhoneChallengeInput,
  PhoneChallengeLimits,
  PhoneWindowLimit,
} from "./phone.js";
