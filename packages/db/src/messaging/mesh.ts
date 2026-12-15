// Mesh credentials and offline packs (up-mesh MS-4).
//
// The mesh needs two things from the server while a phone is online:
//  - a credential for each of its devices: rebuilt from the row kept here and
//    signed by messaging-worker, never stored as signed bytes;
//  - an offline pack: the public keys every active device of the workspace
//    would need to start a session, read WITHOUT spending a one-time prekey
//    (the pack is fetched in bulk and most of it is never used), plus the
//    devices revoked recently, so phones can refuse them offline.

import { executeBatch, type SqlExecutor, type SqlRow } from "../d1/executor.js";

export interface MeshCredentialRecord {
  deviceId: string;
  orgId: string;
  userId: string;
  linkKey: string;
  keyId: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface OfflinePackKey {
  keyId: number;
  publicKey: string;
  signature: string;
}

export interface OfflinePackDevice {
  deviceId: string;
  userId: string;
  deviceNumber: number;
  registrationId: number;
  identityKey: string;
  signedPreKey: OfflinePackKey | null;
  kyberLastResortPreKey: OfflinePackKey | null;
}

export interface OfflinePackRows {
  devices: OfflinePackDevice[];
  /** Devices revoked at or after `revokedSince`, newest first. */
  revokedDeviceIds: string[];
}

export type MeshResult<T> = { ok: true; value: T } | { ok: false; error: { code: "database_error"; message: string } };

export interface MeshRepository {
  upsertCredential(input: MeshCredentialRecord): Promise<MeshResult<MeshCredentialRecord>>;
  readOfflinePack(orgId: string, revokedSince: Date): Promise<MeshResult<OfflinePackRows>>;
}

function mapCredential(row: SqlRow): MeshCredentialRecord {
  return {
    deviceId: String(row.device_id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    linkKey: String(row.link_key),
    keyId: String(row.key_id),
    issuedAt: new Date(String(row.issued_at)),
    expiresAt: new Date(String(row.expires_at)),
  };
}

function mapKey(row: SqlRow): OfflinePackKey {
  return {
    keyId: Number(row.key_id),
    publicKey: String(row.public_key),
    signature: (row.signature as string | null) ?? "",
  };
}

export function createMeshRepository(executor: SqlExecutor): MeshRepository {
  return {
    async upsertCredential(input) {
      try {
        const res = await executor.execute(
          `INSERT INTO messaging_mesh_credentials (device_id, org_id, user_id, link_key, key_id, issued_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (device_id) DO UPDATE SET
             org_id = excluded.org_id,
             user_id = excluded.user_id,
             link_key = excluded.link_key,
             key_id = excluded.key_id,
             issued_at = excluded.issued_at,
             expires_at = excluded.expires_at
           RETURNING device_id, org_id, user_id, link_key, key_id, issued_at, expires_at`,
          [
            input.deviceId,
            input.orgId,
            input.userId,
            input.linkKey,
            input.keyId,
            input.issuedAt.toISOString(),
            input.expiresAt.toISOString(),
          ],
        );
        const row = res.rows[0];
        if (!row) return { ok: false, error: { code: "database_error", message: "Could not save mesh credential" } };
        return { ok: true, value: mapCredential(row) };
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not save mesh credential" } };
      }
    },

    async readOfflinePack(orgId, revokedSince) {
      let results;
      try {
        // One batch, so the devices and their keys describe the same instant.
        // Reads only: no one-time prekey is consumed here.
        results = await executeBatch(executor, [
          {
            text: `SELECT id, user_id, device_number, registration_id, identity_key
                   FROM messaging_devices
                   WHERE org_id = $1 AND revoked_at IS NULL
                   ORDER BY user_id, created_at, id`,
            params: [orgId],
          },
          {
            text: `SELECT p.device_id, p.kind, p.key_id, p.public_key, p.signature
                   FROM messaging_prekeys p
                   JOIN messaging_devices d ON d.id = p.device_id
                   WHERE d.org_id = $1 AND d.revoked_at IS NULL
                     AND p.kind IN ('signed', 'kyber_last_resort')`,
            params: [orgId],
          },
          {
            text: `SELECT id FROM messaging_devices
                   WHERE org_id = $1 AND revoked_at IS NOT NULL AND revoked_at >= $2
                   ORDER BY revoked_at DESC, id`,
            params: [orgId, revokedSince.toISOString()],
          },
        ]);
      } catch {
        return { ok: false, error: { code: "database_error", message: "Could not read the offline pack" } };
      }

      const devices = new Map<string, OfflinePackDevice>();
      for (const row of results[0]?.rows ?? []) {
        devices.set(String(row.id), {
          deviceId: String(row.id),
          userId: String(row.user_id),
          deviceNumber: Number(row.device_number),
          registrationId: Number(row.registration_id),
          identityKey: String(row.identity_key),
          signedPreKey: null,
          kyberLastResortPreKey: null,
        });
      }
      for (const row of results[1]?.rows ?? []) {
        const device = devices.get(String(row.device_id));
        if (!device) continue;
        if (row.kind === "signed") device.signedPreKey = mapKey(row);
        else if (row.kind === "kyber_last_resort") device.kyberLastResortPreKey = mapKey(row);
      }
      return {
        ok: true,
        value: {
          devices: [...devices.values()],
          revokedDeviceIds: (results[2]?.rows ?? []).map((row) => String(row.id)),
        },
      };
    },
  };
}
