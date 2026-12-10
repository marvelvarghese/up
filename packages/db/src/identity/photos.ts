import type { SqlExecutor, SqlRow } from "../d1/executor.js";
import type {
  IdentityResult,
  ProfilePhoto,
  ProfilePhotoContentType,
  ProfilePhotoRepository,
  PutProfilePhotoInput,
} from "./types.js";

// identity_profile_photos (migration 230): one profile photo per person.
//
// NOT end-to-end encrypted, by decision (risk UP-N in the epic): like
// WhatsApp, the server holds the picture and shows it to every member of a
// workspace the person belongs to. The access rule lives in identity-worker
// (apps/identity-worker/src/handlers/member-photo.ts); this file only stores.
//
// Every write is one statement: a replace is an upsert, a delete is a delete.

function mapPhoto(row: SqlRow): ProfilePhoto {
  return {
    userId: row.user_id as string,
    contentType: row.content_type as ProfilePhotoContentType,
    data: row.data as string,
    size: Number(row.size),
    version: row.version as string,
    updatedAt: new Date(row.updated_at as string),
  };
}

function internal(message: string): IdentityResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createProfilePhotoRepository(executor: SqlExecutor): ProfilePhotoRepository {
  return {
    async getPhoto(userId: string): Promise<IdentityResult<ProfilePhoto>> {
      try {
        const result = await executor.execute(
          `SELECT user_id, content_type, data, size, version, updated_at
           FROM identity_profile_photos WHERE user_id = $1`,
          [userId],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapPhoto(result.rows[0]!) };
      } catch {
        return internal("Failed to get profile photo");
      }
    },

    async getPhotoVersion(userId: string): Promise<IdentityResult<string | null>> {
      try {
        const result = await executor.execute(
          `SELECT version FROM identity_profile_photos WHERE user_id = $1`,
          [userId],
        );
        const version = result.rows[0]?.version;
        return { ok: true, value: typeof version === "string" ? version : null };
      } catch {
        return internal("Failed to get profile photo version");
      }
    },

    async putPhoto(input: PutProfilePhotoInput): Promise<IdentityResult<{ version: string; updatedAt: Date }>> {
      try {
        // The account's existence is the guard, in the same statement: a
        // photo is never stored for an id that names nobody.
        const result = await executor.execute(
          `INSERT INTO identity_profile_photos (user_id, content_type, data, size, version, updated_at)
           SELECT $1, $2, $3, $4, $5, $6
           WHERE EXISTS (SELECT 1 FROM identity_users WHERE id = $1)
           ON CONFLICT (user_id) DO UPDATE SET
             content_type = excluded.content_type,
             data = excluded.data,
             size = excluded.size,
             version = excluded.version,
             updated_at = excluded.updated_at
           RETURNING version, updated_at`,
          [input.userId, input.contentType, input.data, input.size, input.version, input.updatedAt.toISOString()],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        const row = result.rows[0]!;
        return { ok: true, value: { version: row.version as string, updatedAt: new Date(row.updated_at as string) } };
      } catch {
        return internal("Failed to store profile photo");
      }
    },

    async deletePhoto(userId: string): Promise<IdentityResult<{ deleted: boolean }>> {
      try {
        const result = await executor.execute(
          `DELETE FROM identity_profile_photos WHERE user_id = $1 RETURNING user_id`,
          [userId],
        );
        return { ok: true, value: { deleted: result.rowCount > 0 } };
      } catch {
        return internal("Failed to delete profile photo");
      }
    },
  };
}
