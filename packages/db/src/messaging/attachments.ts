// Who uploaded which attachment (migration 341, up-hardening HD-9).
//
// The attachment itself is ciphertext in R2; this is only the record that it
// exists and whose it is, so that deleting an account can find that account's
// uploads in pages instead of listing every object of every workspace.

import type { SqlExecutor } from "../d1/executor.js";

export interface AttachmentRef {
  orgId: string;
  id: string;
}

export interface AttachmentRecord extends AttachmentRef {
  uploaderUserId: string;
  size: number;
}

export interface AttachmentBackfillState {
  cursor: string | null;
  done: boolean;
}

/** The backfill's one row is named for the bucket it walks. */
const BUCKET = "attachments";

export interface AttachmentIndexRepository {
  /** Record an upload. Recording it twice is the same as once. */
  record(attachment: AttachmentRecord, now: Date): Promise<void>;
  /** Record many at once (the backfill). Ones already recorded are left as they are. */
  recordMany(attachments: AttachmentRecord[], now: Date): Promise<void>;
  /** Forget attachments that have been deleted from the bucket. */
  remove(refs: AttachmentRef[]): Promise<void>;
  /** A page of what a person uploaded, in every workspace. */
  listByUploader(userId: string, limit: number): Promise<AttachmentRef[]>;
  backfillState(): Promise<AttachmentBackfillState>;
  saveBackfill(state: AttachmentBackfillState, now: Date): Promise<void>;
}

export function createAttachmentIndexRepository(executor: SqlExecutor): AttachmentIndexRepository {
  return {
    async record(attachment, now) {
      await this.recordMany([attachment], now);
    },

    async recordMany(attachments, now) {
      if (attachments.length === 0) return;
      // One JSON parameter, however many rows: D1 binds at most 100.
      await executor.execute(
        `INSERT INTO messaging_attachments (org_id, id, uploader_user_id, size, created_at)
         SELECT json_extract(j.value, '$.orgId'), json_extract(j.value, '$.id'),
                json_extract(j.value, '$.uploaderUserId'), json_extract(j.value, '$.size'), $2
         FROM json_each($1) j
         WHERE true
         ON CONFLICT (org_id, id) DO NOTHING`,
        [JSON.stringify(attachments), now.toISOString()],
      );
    },

    async remove(refs) {
      if (refs.length === 0) return;
      await executor.execute(
        `DELETE FROM messaging_attachments
         WHERE (org_id, id) IN (SELECT json_extract(j.value, '$.orgId'), json_extract(j.value, '$.id') FROM json_each($1) j)`,
        [JSON.stringify(refs)],
      );
    },

    async listByUploader(userId, limit) {
      const result = await executor.execute<{ org_id: string; id: string }>(
        `SELECT org_id, id FROM messaging_attachments WHERE uploader_user_id = $1 ORDER BY org_id, id LIMIT $2`,
        [userId, limit],
      );
      return result.rows.map((row) => ({ orgId: row.org_id, id: row.id }));
    },

    async backfillState() {
      const result = await executor.execute<{ cursor: string | null; done_at: string | null }>(
        `SELECT cursor, done_at FROM messaging_attachment_backfill WHERE bucket = $1`,
        [BUCKET],
      );
      const row = result.rows[0];
      return { cursor: row?.cursor ?? null, done: Boolean(row?.done_at) };
    },

    async saveBackfill(state, now) {
      const at = now.toISOString();
      await executor.execute(
        `INSERT INTO messaging_attachment_backfill (bucket, cursor, done_at, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (bucket) DO UPDATE SET cursor = excluded.cursor, done_at = excluded.done_at, updated_at = excluded.updated_at`,
        [BUCKET, state.cursor, state.done ? at : null, at],
      );
    },
  };
}
