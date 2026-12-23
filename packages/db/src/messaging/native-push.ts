// Native push tokens (up-mesh MS-12): where to wake the native app through
// APNs or FCM. One row per device; the push carries no content.

import type { SqlExecutor, SqlRow } from "../d1/executor.js";

export type NativePushPlatform = "apns" | "fcm";

export interface NativePushRecord {
  deviceId: string;
  orgId: string;
  userId: string;
  platform: NativePushPlatform;
  token: string;
  /** An iPhone's PushKit token for call pushes (up-calls CL-4); null when the device has sent none. */
  voipToken: string | null;
  updatedAt: string;
}

export type NativePushResult<T> = { ok: true; value: T } | { ok: false; error: { code: "database_error"; message: string } };

export interface NativePushRepository {
  upsert(input: Omit<NativePushRecord, "updatedAt"> & { now: Date }): Promise<NativePushResult<NativePushRecord>>;
  listForDevices(orgId: string, deviceIds: readonly string[]): Promise<NativePushResult<NativePushRecord[]>>;
  remove(orgId: string, deviceId: string): Promise<NativePushResult<{ removed: boolean }>>;
  removeByDeviceId(deviceId: string): Promise<NativePushResult<{ removed: boolean }>>;
}

const fail = (message: string) => ({ ok: false as const, error: { code: "database_error" as const, message } });

function map(row: SqlRow): NativePushRecord {
  return {
    deviceId: String(row.device_id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    platform: String(row.platform) as NativePushPlatform,
    token: String(row.token),
    voipToken: row.voip_token === null || row.voip_token === undefined ? null : String(row.voip_token),
    updatedAt: String(row.updated_at),
  };
}

const COLUMNS = "device_id, org_id, user_id, platform, token, voip_token, updated_at";

export function createNativePushRepository(executor: SqlExecutor): NativePushRepository {
  return {
    async upsert(input) {
      try {
        const res = await executor.execute(
          `INSERT INTO messaging_native_push (${COLUMNS})
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (device_id) DO UPDATE SET
             org_id = excluded.org_id, user_id = excluded.user_id, platform = excluded.platform,
             token = excluded.token, voip_token = excluded.voip_token, updated_at = excluded.updated_at
           RETURNING ${COLUMNS}`,
          [input.deviceId, input.orgId, input.userId, input.platform, input.token, input.voipToken, input.now.toISOString()],
        );
        const row = res.rows[0];
        return row ? { ok: true, value: map(row) } : fail("Could not save the push token");
      } catch {
        return fail("Could not save the push token");
      }
    },

    async listForDevices(orgId, deviceIds) {
      if (deviceIds.length === 0) return { ok: true, value: [] };
      try {
        // One JSON parameter, however many devices: D1 binds at most 100.
        const res = await executor.execute(
          `SELECT ${COLUMNS} FROM messaging_native_push WHERE org_id = $1 AND device_id IN (SELECT value FROM json_each($2))`,
          [orgId, JSON.stringify(deviceIds)],
        );
        return { ok: true, value: res.rows.map(map) };
      } catch {
        return fail("Could not read push tokens");
      }
    },

    async remove(orgId, deviceId) {
      try {
        const res = await executor.execute(
          "DELETE FROM messaging_native_push WHERE org_id = $1 AND device_id = $2 RETURNING 1",
          [orgId, deviceId],
        );
        return { ok: true, value: { removed: res.rows.length > 0 } };
      } catch {
        return fail("Could not remove the push token");
      }
    },

    async removeByDeviceId(deviceId) {
      try {
        const res = await executor.execute("DELETE FROM messaging_native_push WHERE device_id = $1 RETURNING 1", [deviceId]);
        return { ok: true, value: { removed: res.rows.length > 0 } };
      } catch {
        return fail("Could not remove the push token");
      }
    },
  };
}
