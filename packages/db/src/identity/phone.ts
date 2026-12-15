import type { SqlExecutor, SqlRow } from "../d1/executor.js";
import type { IdentityResult } from "./types.js";

// identity_phone_challenges (migration 290) and the 'phone' auth identities
// (up-phone PH-2). The rules (code length, tries, limits) live in
// identity-worker (apps/identity-worker/src/services/phone.ts); this file
// only stores and counts.

export type PhoneChallengePurpose = "sign_in" | "add_number";

export interface PhoneChallenge {
  id: string;
  phoneE164: string;
  purpose: PhoneChallengePurpose;
  userId: string | null;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

export interface CreatePhoneChallengeInput {
  id: string;
  phoneE164: string;
  purpose: PhoneChallengePurpose;
  userId: string | null;
  codeHash: string;
  expiresAt: Date;
  ipHash: string | null;
  createdAt: Date;
}

export interface PhoneRepository {
  createChallenge(input: CreatePhoneChallengeInput): Promise<IdentityResult<PhoneChallenge>>;
  getChallenge(id: string): Promise<IdentityResult<PhoneChallenge>>;
  /** Adds one to `attempts` and answers the new count. */
  recordAttempt(id: string): Promise<IdentityResult<number>>;
  /** Marks the challenge used, once: `already_consumed` if it was. */
  consumeChallenge(id: string, consumedAt: Date): Promise<IdentityResult<PhoneChallenge>>;
  countByPhoneSince(phoneE164: string, since: Date): Promise<IdentityResult<number>>;
  countByIpSince(ipHash: string, since: Date): Promise<IdentityResult<number>>;
  /** The newest challenge for a number, for the resend timer. */
  latestByPhone(phoneE164: string): Promise<IdentityResult<PhoneChallenge | null>>;
  /** The verified numbers on an account, oldest first. */
  listPhonesForUser(userId: string): Promise<IdentityResult<string[]>>;
}

function mapChallenge(row: SqlRow): PhoneChallenge {
  return {
    id: row.id as string,
    phoneE164: row.phone_e164 as string,
    purpose: row.purpose as PhoneChallengePurpose,
    userId: (row.user_id as string | null) ?? null,
    codeHash: row.code_hash as string,
    attempts: Number(row.attempts),
    expiresAt: new Date(row.expires_at as string),
    consumedAt: row.consumed_at ? new Date(row.consumed_at as string) : null,
    createdAt: new Date(row.created_at as string),
  };
}

const COLUMNS = "id, phone_e164, purpose, user_id, code_hash, attempts, expires_at, consumed_at, created_at";

function internal(message: string): IdentityResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createPhoneRepository(executor: SqlExecutor): PhoneRepository {
  return {
    async createChallenge(input) {
      try {
        const result = await executor.execute(
          `INSERT INTO identity_phone_challenges
             (id, phone_e164, purpose, user_id, code_hash, expires_at, ip_hash, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING ${COLUMNS}`,
          [
            input.id,
            input.phoneE164,
            input.purpose,
            input.userId,
            input.codeHash,
            input.expiresAt.toISOString(),
            input.ipHash,
            input.createdAt.toISOString(),
          ],
        );
        return { ok: true, value: mapChallenge(result.rows[0]!) };
      } catch {
        return internal("Failed to create phone challenge");
      }
    },

    async getChallenge(id) {
      try {
        const result = await executor.execute(
          `SELECT ${COLUMNS} FROM identity_phone_challenges WHERE id = $1`,
          [id],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapChallenge(result.rows[0]!) };
      } catch {
        return internal("Failed to get phone challenge");
      }
    },

    async recordAttempt(id) {
      try {
        const result = await executor.execute(
          `UPDATE identity_phone_challenges SET attempts = attempts + 1
           WHERE id = $1 RETURNING attempts`,
          [id],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: Number(result.rows[0]!.attempts) };
      } catch {
        return internal("Failed to record attempt");
      }
    },

    async consumeChallenge(id, consumedAt) {
      try {
        // One statement: only an unused challenge is marked, so two racing
        // verifies cannot both succeed.
        const result = await executor.execute(
          `UPDATE identity_phone_challenges SET consumed_at = $2
           WHERE id = $1 AND consumed_at IS NULL
           RETURNING ${COLUMNS}`,
          [id, consumedAt.toISOString()],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "already_consumed" } };
        return { ok: true, value: mapChallenge(result.rows[0]!) };
      } catch {
        return internal("Failed to consume phone challenge");
      }
    },

    async countByPhoneSince(phoneE164, since) {
      try {
        const result = await executor.execute(
          `SELECT COUNT(*) AS n FROM identity_phone_challenges
           WHERE phone_e164 = $1 AND created_at >= $2`,
          [phoneE164, since.toISOString()],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return internal("Failed to count phone challenges");
      }
    },

    async countByIpSince(ipHash, since) {
      try {
        const result = await executor.execute(
          `SELECT COUNT(*) AS n FROM identity_phone_challenges
           WHERE ip_hash = $1 AND created_at >= $2`,
          [ipHash, since.toISOString()],
        );
        return { ok: true, value: Number(result.rows[0]?.n ?? 0) };
      } catch {
        return internal("Failed to count phone challenges");
      }
    },

    async latestByPhone(phoneE164) {
      try {
        const result = await executor.execute(
          `SELECT ${COLUMNS} FROM identity_phone_challenges
           WHERE phone_e164 = $1 ORDER BY created_at DESC LIMIT 1`,
          [phoneE164],
        );
        return { ok: true, value: result.rowCount === 0 ? null : mapChallenge(result.rows[0]!) };
      } catch {
        return internal("Failed to read phone challenge");
      }
    },

    async listPhonesForUser(userId) {
      try {
        const result = await executor.execute(
          `SELECT subject FROM identity_auth_identities
           WHERE user_id = $1 AND provider = 'phone' ORDER BY created_at ASC`,
          [userId],
        );
        return { ok: true, value: result.rows.map((r) => r.subject as string) };
      } catch {
        return internal("Failed to list phone numbers");
      }
    },
  };
}
