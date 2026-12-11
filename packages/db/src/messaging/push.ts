import type { SqlExecutor, SqlRow } from "../d1/executor.js";

export interface PushSubscriptionRecord {
  deviceId: string;
  orgId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: string;
  updatedAt: string;
}

export type PushSubscriptionRepositoryError =
  | { code: "not_found"; message: string }
  | { code: "database_error"; message: string };

export type PushSubscriptionResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: PushSubscriptionRepositoryError };

export interface UpsertPushSubscriptionInput {
  deviceId: string;
  orgId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  now: Date;
}

export interface PushSubscriptionRepository {
  upsertSubscription(input: UpsertPushSubscriptionInput): Promise<PushSubscriptionResult<PushSubscriptionRecord>>;
  getSubscription(orgId: string, deviceId: string): Promise<PushSubscriptionResult<PushSubscriptionRecord>>;
  listSubscriptionsForDevices(orgId: string, deviceIds: readonly string[]): Promise<PushSubscriptionResult<PushSubscriptionRecord[]>>;
  deleteSubscription(orgId: string, deviceId: string): Promise<PushSubscriptionResult<{ deleted: boolean }>>;
  deleteByDeviceId(deviceId: string): Promise<PushSubscriptionResult<{ deleted: boolean }>>;
}

function rowToSubscription(row: SqlRow): PushSubscriptionRecord {
  return {
    deviceId: String(row.device_id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    endpoint: String(row.endpoint),
    p256dh: String(row.p256dh),
    auth: String(row.auth),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function createPushSubscriptionRepository(executor: SqlExecutor): PushSubscriptionRepository {
  return {
    async upsertSubscription(input) {
      const nowIso = input.now.toISOString();
      try {
        const res = await executor.execute(
          `INSERT INTO messaging_push_subscriptions (
             device_id, org_id, user_id, endpoint, p256dh, auth, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (device_id) DO UPDATE SET
             org_id = excluded.org_id,
             user_id = excluded.user_id,
             endpoint = excluded.endpoint,
             p256dh = excluded.p256dh,
             auth = excluded.auth,
             updated_at = excluded.updated_at
           RETURNING device_id, org_id, user_id, endpoint, p256dh, auth, created_at, updated_at`,
          [
            input.deviceId,
            input.orgId,
            input.userId,
            input.endpoint,
            input.p256dh,
            input.auth,
            nowIso,
            nowIso,
          ],
        );
        const row = res.rows[0];
        if (!row) return { ok: false, error: { code: "database_error", message: "Could not save push subscription" } };
        return { ok: true, value: rowToSubscription(row) };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not save push subscription" } };
      }
    },

    async getSubscription(orgId, deviceId) {
      try {
        const res = await executor.execute(
          `SELECT device_id, org_id, user_id, endpoint, p256dh, auth, created_at, updated_at
             FROM messaging_push_subscriptions
            WHERE org_id = $1 AND device_id = $2`,
          [orgId, deviceId],
        );
        const row = res.rows[0];
        if (!row) return { ok: false, error: { code: "not_found", message: "Push subscription not found" } };
        return { ok: true, value: rowToSubscription(row) };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not read push subscription" } };
      }
    },

    async listSubscriptionsForDevices(orgId, deviceIds) {
      if (deviceIds.length === 0) return { ok: true, value: [] };
      try {
        const res = await executor.execute(
          `SELECT device_id, org_id, user_id, endpoint, p256dh, auth, created_at, updated_at
             FROM messaging_push_subscriptions
            WHERE org_id = $1 AND device_id IN (SELECT value FROM json_each($2))`,
          [orgId, JSON.stringify(deviceIds)],
        );
        return { ok: true, value: res.rows.map(rowToSubscription) };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not list push subscriptions" } };
      }
    },

    async deleteSubscription(orgId, deviceId) {
      try {
        const res = await executor.execute(
          "DELETE FROM messaging_push_subscriptions WHERE org_id = $1 AND device_id = $2 RETURNING device_id",
          [orgId, deviceId],
        );
        return { ok: true, value: { deleted: res.rows.length > 0 } };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not delete push subscription" } };
      }
    },

    async deleteByDeviceId(deviceId) {
      try {
        const res = await executor.execute(
          "DELETE FROM messaging_push_subscriptions WHERE device_id = $1 RETURNING device_id",
          [deviceId],
        );
        return { ok: true, value: { deleted: res.rows.length > 0 } };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not delete push subscription" } };
      }
    },
  };
}
