import type { SqlExecutor, SqlRow } from "../d1/executor.js";

// Status items: `messaging_status_items` (migration 231).
//
// A Status item is END-TO-END ENCRYPTED: the author's browser encrypts it
// under a fresh random key and sends that key to each member device as an
// ordinary pairwise envelope. This table holds the ciphertext and nothing that
// describes its content: no key, no kind, no caption, no colour. And no view
// records, anywhere: who has seen an item is told to its author by the
// viewers' own encrypted messages.
//
// EXPIRY. An item expires 24 hours after it was posted. Every read here takes
// `now` and filters `expires_at > now`, so an expired row is never returned
// even in the minutes before the sweep (`deleteExpired`) removes it.
//
// D1 HAS NO INTERACTIVE TRANSACTIONS. The 30-item cap and the sending device's
// ownership are both guards inside the one INSERT statement, so two posts at
// once cannot both slip under the cap. A refusal is explained by a read
// afterwards, which only chooses the error.

export type StatusRepositoryError =
  | { kind: "not_found" }
  /** The author already has the maximum number of live items in this workspace. */
  | { kind: "limit_reached" }
  /** `authorDeviceId` is not an active device of the author in this workspace. */
  | { kind: "device_invalid" }
  /** The item exists and is live, but the caller did not post it. */
  | { kind: "not_author" }
  | { kind: "internal"; message: string };

export type StatusResult<T> = { ok: true; value: T } | { ok: false; error: StatusRepositoryError };

/** What the list shows: everything but the ciphertext. */
export interface StatusItemMeta {
  /** UUID; `sts_<32 hex>` on the wire. */
  id: string;
  orgId: string;
  authorUserId: string;
  /** Device UUID. */
  authorDeviceId: string;
  /** Decoded ciphertext length in bytes. */
  size: number;
  createdAt: Date;
  expiresAt: Date;
}

export interface StatusItem extends StatusItemMeta {
  /** Standard padded base64, exactly as posted. */
  ciphertext: string;
}

export interface CreateStatusItemInput {
  id: string;
  orgId: string;
  authorUserId: string;
  /** Device UUID. */
  authorDeviceId: string;
  ciphertext: string;
  size: number;
  createdAt: Date;
  expiresAt: Date;
  /** The most live items one author may hold in one workspace. */
  maxActivePerAuthor: number;
}

export interface StatusRepository {
  create(input: CreateStatusItemInput): Promise<StatusResult<StatusItemMeta>>;
  /** Every live item in the workspace, newest first. */
  listActive(orgId: string, now: Date): Promise<StatusResult<StatusItemMeta[]>>;
  /** One live item with its ciphertext, or not_found (also when expired). */
  getActive(orgId: string, id: string, now: Date): Promise<StatusResult<StatusItem>>;
  /** Delete a live item the caller posted. not_found when there is no live item (an expired one included); not_author when it is someone else's. */
  deleteByAuthor(orgId: string, id: string, authorUserId: string, now: Date): Promise<StatusResult<{ id: string }>>;
  /**
   * Delete expired items, at most `batchSize` per statement and `maxBatches`
   * statements; in one workspace when `orgId` is given, everywhere otherwise.
   * Returns how many rows went.
   */
  deleteExpired(now: Date, options?: { orgId?: string; batchSize?: number; maxBatches?: number }): Promise<StatusResult<number>>;
}

const META_COLUMNS = "id, org_id, author_user_id, author_device_id, size, created_at, expires_at";

function mapMeta(row: SqlRow): StatusItemMeta {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    authorUserId: row.author_user_id as string,
    authorDeviceId: row.author_device_id as string,
    size: Number(row.size),
    createdAt: new Date(row.created_at as string),
    expiresAt: new Date(row.expires_at as string),
  };
}

function internal(message: string): StatusResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

export function createStatusRepository(executor: SqlExecutor): StatusRepository {
  return {
    async create(input: CreateStatusItemInput): Promise<StatusResult<StatusItemMeta>> {
      const nowIso = input.createdAt.toISOString();
      try {
        // One statement, three guards: the device is the author's and active
        // in this workspace, and the author holds fewer than the cap of live
        // items here. `expires_at > now` is what "live" means.
        const inserted = await executor.execute(
          `INSERT INTO messaging_status_items
             (id, org_id, author_user_id, author_device_id, ciphertext, size, created_at, expires_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8
           WHERE EXISTS (
               SELECT 1 FROM messaging_devices d
               WHERE d.id = $4 AND d.org_id = $2 AND d.user_id = $3 AND d.revoked_at IS NULL
             )
             AND (
               SELECT COUNT(*) FROM messaging_status_items s
               WHERE s.org_id = $2 AND s.author_user_id = $3 AND s.expires_at > $7
             ) < $9
           RETURNING ${META_COLUMNS}`,
          [
            input.id,
            input.orgId,
            input.authorUserId,
            input.authorDeviceId,
            input.ciphertext,
            input.size,
            nowIso,
            input.expiresAt.toISOString(),
            input.maxActivePerAuthor,
          ],
        );
        if (inserted.rowCount > 0) return { ok: true, value: mapMeta(inserted.rows[0]!) };

        // Refused. Which guard? (A read after the fact chooses the message only.)
        const device = await executor.execute(
          `SELECT 1 AS ok FROM messaging_devices
           WHERE id = $1 AND org_id = $2 AND user_id = $3 AND revoked_at IS NULL`,
          [input.authorDeviceId, input.orgId, input.authorUserId],
        );
        if (device.rowCount === 0) return { ok: false, error: { kind: "device_invalid" } };
        return { ok: false, error: { kind: "limit_reached" } };
      } catch {
        return internal("Failed to store status item");
      }
    },

    async listActive(orgId: string, now: Date): Promise<StatusResult<StatusItemMeta[]>> {
      try {
        const result = await executor.execute(
          `SELECT ${META_COLUMNS} FROM messaging_status_items
           WHERE org_id = $1 AND expires_at > $2
           ORDER BY created_at DESC, id DESC`,
          [orgId, now.toISOString()],
        );
        return { ok: true, value: result.rows.map(mapMeta) };
      } catch {
        return internal("Failed to list status items");
      }
    },

    async getActive(orgId: string, id: string, now: Date): Promise<StatusResult<StatusItem>> {
      try {
        const result = await executor.execute(
          `SELECT ${META_COLUMNS}, ciphertext FROM messaging_status_items
           WHERE id = $1 AND org_id = $2 AND expires_at > $3`,
          [id, orgId, now.toISOString()],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        const row = result.rows[0]!;
        return { ok: true, value: { ...mapMeta(row), ciphertext: row.ciphertext as string } };
      } catch {
        return internal("Failed to get status item");
      }
    },

    async deleteByAuthor(
      orgId: string,
      id: string,
      authorUserId: string,
      now: Date,
    ): Promise<StatusResult<{ id: string }>> {
      try {
        const deleted = await executor.execute(
          `DELETE FROM messaging_status_items
           WHERE id = $1 AND org_id = $2 AND author_user_id = $3 AND expires_at > $4
           RETURNING id`,
          [id, orgId, authorUserId, now.toISOString()],
        );
        if (deleted.rowCount > 0) return { ok: true, value: { id } };

        const live = await executor.execute(
          `SELECT 1 AS ok FROM messaging_status_items WHERE id = $1 AND org_id = $2 AND expires_at > $3`,
          [id, orgId, now.toISOString()],
        );
        return { ok: false, error: { kind: live.rowCount > 0 ? "not_author" : "not_found" } };
      } catch {
        return internal("Failed to delete status item");
      }
    },

    async deleteExpired(
      now: Date,
      options: { orgId?: string; batchSize?: number; maxBatches?: number } = {},
    ): Promise<StatusResult<number>> {
      const batchSize = options.batchSize ?? 500;
      const maxBatches = options.maxBatches ?? 20;
      const nowIso = now.toISOString();
      let total = 0;
      try {
        for (let i = 0; i < maxBatches; i++) {
          // Bounded batches: one statement never holds the database for long,
          // however much expired at once.
          const result = options.orgId
            ? await executor.execute(
                `DELETE FROM messaging_status_items WHERE rowid IN (
                   SELECT rowid FROM messaging_status_items
                   WHERE org_id = $1 AND expires_at <= $2 LIMIT $3
                 ) RETURNING id`,
                [options.orgId, nowIso, batchSize],
              )
            : await executor.execute(
                `DELETE FROM messaging_status_items WHERE rowid IN (
                   SELECT rowid FROM messaging_status_items
                   WHERE expires_at <= $1 LIMIT $2
                 ) RETURNING id`,
                [nowIso, batchSize],
              );
          total += result.rowCount;
          if (result.rowCount < batchSize) break;
        }
        return { ok: true, value: total };
      } catch {
        return internal("Failed to delete expired status items");
      }
    },
  };
}
