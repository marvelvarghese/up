import type { SqlExecutor, SqlRow } from "../d1/executor.js";

export type DeviceLinkStatus = "pending" | "approved";

export interface DeviceLinkRecord {
  code: string;
  orgId: string;
  userId: string;
  ephemeralPublicKey: string;
  deviceName: string;
  status: DeviceLinkStatus;
  approverEphemeralPublicKey: string | null;
  wrappedIdentity: string | null;
  createdAt: string;
  expiresAt: string;
  approvedAt: string | null;
}

export type DeviceLinkRepositoryError =
  | { code: "not_found"; message: string }
  | { code: "conflict"; message: string }
  | { code: "database_error"; message: string };

export type DeviceLinkResult<T> = { ok: true; value: T } | { ok: false; error: DeviceLinkRepositoryError };

export interface CreateDeviceLinkInput {
  code: string;
  orgId: string;
  userId: string;
  ephemeralPublicKey: string;
  deviceName: string;
  now: Date;
  expiresAt: Date;
}

export interface ApproveDeviceLinkInput {
  code: string;
  orgId: string;
  userId: string;
  approverEphemeralPublicKey: string;
  wrappedIdentity: string;
  now: Date;
}

export interface DeviceLinkRepository {
  createLink(input: CreateDeviceLinkInput): Promise<DeviceLinkResult<DeviceLinkRecord>>;
  getLink(orgId: string, userId: string, code: string, now: Date): Promise<DeviceLinkResult<DeviceLinkRecord>>;
  approveLink(input: ApproveDeviceLinkInput): Promise<DeviceLinkResult<DeviceLinkRecord>>;
  deleteLink(orgId: string, userId: string, code: string): Promise<DeviceLinkResult<{ deleted: boolean }>>;
  pruneExpired(now: Date): Promise<DeviceLinkResult<{ deleted: number }>>;
}

function rowToLink(row: SqlRow): DeviceLinkRecord {
  return {
    code: String(row.code),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    ephemeralPublicKey: String(row.ephemeral_public_key),
    deviceName: String(row.device_name),
    status: row.status === "approved" ? "approved" : "pending",
    approverEphemeralPublicKey: row.approver_ephemeral_public_key ? String(row.approver_ephemeral_public_key) : null,
    wrappedIdentity: row.wrapped_identity ? String(row.wrapped_identity) : null,
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
    approvedAt: row.approved_at ? String(row.approved_at) : null,
  };
}

export function createDeviceLinkRepository(executor: SqlExecutor): DeviceLinkRepository {
  return {
    async createLink(input) {
      const nowIso = input.now.toISOString();
      const expiresIso = input.expiresAt.toISOString();
      try {
        await executor.execute(
          "DELETE FROM messaging_device_links WHERE org_id = $1 AND user_id = $2 AND expires_at <= $3",
          [input.orgId, input.userId, nowIso],
        );
        await executor.execute(
          `INSERT INTO messaging_device_links (
            code, org_id, user_id, ephemeral_public_key, device_name, status,
            approver_ephemeral_public_key, wrapped_identity, created_at, expires_at, approved_at
          ) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, $6, $7, NULL)`,
          [
            input.code,
            input.orgId,
            input.userId,
            input.ephemeralPublicKey,
            input.deviceName,
            nowIso,
            expiresIso,
          ],
        );
        return {
          ok: true,
          value: {
            code: input.code,
            orgId: input.orgId,
            userId: input.userId,
            ephemeralPublicKey: input.ephemeralPublicKey,
            deviceName: input.deviceName,
            status: "pending",
            approverEphemeralPublicKey: null,
            wrappedIdentity: null,
            createdAt: nowIso,
            expiresAt: expiresIso,
            approvedAt: null,
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("UNIQUE") || message.includes("PRIMARY KEY")) {
          return { ok: false, error: { code: "conflict", message: "Link code already exists" } };
        }
        return { ok: false, error: { code: "database_error", message: "Could not create device link" } };
      }
    },

    async getLink(orgId, userId, code, now) {
      try {
        const res = await executor.execute(
          `SELECT code, org_id, user_id, ephemeral_public_key, device_name, status,
                  approver_ephemeral_public_key, wrapped_identity, created_at, expires_at, approved_at
             FROM messaging_device_links
            WHERE code = $1 AND org_id = $2 AND user_id = $3 AND expires_at > $4`,
          [code, orgId, userId, now.toISOString()],
        );
        const row = res.rows[0];
        if (!row) return { ok: false, error: { code: "not_found", message: "Link not found or expired" } };
        return { ok: true, value: rowToLink(row) };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not read device link" } };
      }
    },

    async approveLink(input) {
      const nowIso = input.now.toISOString();
      try {
        const res = await executor.execute(
          `UPDATE messaging_device_links
              SET status = 'approved',
                  approver_ephemeral_public_key = $1,
                  wrapped_identity = $2,
                  approved_at = $3
            WHERE code = $4 AND org_id = $5 AND user_id = $6 AND status = 'pending' AND expires_at > $7
        RETURNING code, org_id, user_id, ephemeral_public_key, device_name, status,
                  approver_ephemeral_public_key, wrapped_identity, created_at, expires_at, approved_at`,
          [
            input.approverEphemeralPublicKey,
            input.wrappedIdentity,
            nowIso,
            input.code,
            input.orgId,
            input.userId,
            nowIso,
          ],
        );
        const row = res.rows[0];
        if (!row) return { ok: false, error: { code: "not_found", message: "Link not found, already approved, or expired" } };
        return { ok: true, value: rowToLink(row) };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not approve device link" } };
      }
    },

    async deleteLink(orgId, userId, code) {
      try {
        const res = await executor.execute(
          "DELETE FROM messaging_device_links WHERE code = $1 AND org_id = $2 AND user_id = $3 RETURNING code",
          [code, orgId, userId],
        );
        return { ok: true, value: { deleted: res.rows.length > 0 } };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not delete device link" } };
      }
    },

    async pruneExpired(now) {
      try {
        const res = await executor.execute(
          "DELETE FROM messaging_device_links WHERE expires_at <= $1 RETURNING code",
          [now.toISOString()],
        );
        return { ok: true, value: { deleted: res.rows.length } };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not prune expired device links" } };
      }
    },
  };
}
