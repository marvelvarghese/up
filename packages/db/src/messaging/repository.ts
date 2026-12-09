import type { SqlExecutor, SqlRow, SqlStatement } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import { isUniqueViolation } from "../d1/errors.js";
import type {
  ConsumedBundles,
  Device,
  DeviceBundle,
  MessagingRepository,
  MessagingResult,
  PreKeyCounts,
  PreKeyInput,
  PreKeyKind,
  RegisterDeviceInput,
  RegisterDeviceOutput,
  ReplenishPreKeysInput,
  RevokeDeviceOutput,
  SignedPreKeyInput,
  StoredSignedPreKey,
} from "./types.js";

// The messaging context's tables: `messaging_devices` and `messaging_prekeys`
// (migration 200). Three rules shape every statement here.
//
//   1. D1 HAS NO INTERACTIVE TRANSACTIONS. Anything that must be
//      all-or-nothing is ONE statement, or one atomic `batch` whose statements
//      were all decided before the first one ran. A later statement can never
//      depend on reading an earlier one's result in JavaScript, so each
//      carries its own guard (`WHERE EXISTS (…)`) instead.
//   2. A ONE-TIME PREKEY IS CONSUMED BY THE STATEMENT THAT READS IT
//      (`CONSUME_ONE_TIME_PREKEYS_SQL`). There is no SELECT-then-UPDATE
//      anywhere in this file for one-time keys: two senders racing for the
//      same device must never be handed the same key.
//   3. KEY MATERIAL IS OPAQUE. Keys are base64 text in and base64 text out;
//      nothing here decodes one, and no error message carries one.

const DEVICE_COLUMNS =
  "id, org_id, user_id, registration_id, identity_key, name, last_seen_at, revoked_at, created_at";

/** Rows per `json_each` insert. A Kyber key is about 2.2 KB as base64, so forty
 *  of them are about 90 KB in one bound parameter: far below D1's 2 MB limit on
 *  a bound string, and below its 100 KB limit on a statement even if that were
 *  ever read to include the parameters. */
const PREKEY_INSERT_CHUNK = 40;

/**
 * Hand out one unconsumed one-time key of each kind for every active device of
 * a member, and mark exactly those keys consumed, in ONE statement.
 *
 * The subquery picks the oldest available row per (device, kind); the UPDATE
 * stamps them and RETURNING reports what was stamped. SQLite runs a statement
 * atomically and D1 runs statements one at a time, so a second fetch cannot
 * see a row as available after this statement has returned it. When a device
 * has no key of a kind left, the subquery has no row for that pair and the
 * caller falls back (no EC one-time key; the Kyber last-resort key).
 *
 * Params: $1 = consumed_at (ISO-8601), $2 = org_id, $3 = user_id.
 */
export const CONSUME_ONE_TIME_PREKEYS_SQL = `UPDATE messaging_prekeys
SET consumed_at = $1
WHERE rowid IN (
  SELECT MIN(p.rowid)
  FROM messaging_prekeys p
  JOIN messaging_devices d ON d.id = p.device_id
  WHERE d.org_id = $2
    AND d.user_id = $3
    AND d.revoked_at IS NULL
    AND p.kind IN ('one_time', 'kyber_one_time')
    AND p.consumed_at IS NULL
  GROUP BY p.device_id, p.kind
)
RETURNING device_id, kind, key_id, public_key, signature`;

/** Unconsumed one-time keys of a device the caller owns; no row when the
 *  device is missing, revoked, or someone else's.
 *  Params: $1 = device id, $2 = org_id, $3 = user_id. */
const COUNT_AVAILABLE_SQL = `SELECT d.id,
  (SELECT COUNT(*) FROM messaging_prekeys p
    WHERE p.device_id = d.id AND p.kind = 'one_time' AND p.consumed_at IS NULL) AS one_time,
  (SELECT COUNT(*) FROM messaging_prekeys p
    WHERE p.device_id = d.id AND p.kind = 'kyber_one_time' AND p.consumed_at IS NULL) AS kyber_one_time
FROM messaging_devices d
WHERE d.id = $1 AND d.org_id = $2 AND d.user_id = $3 AND d.revoked_at IS NULL`;

/** True while the device exists, is active, and belongs to this member.
 *  Uses $1 = device id plus the two positions given. */
function ownedActiveDevice(orgParam: string, userParam: string): string {
  return `EXISTS (SELECT 1 FROM messaging_devices d
    WHERE d.id = $1 AND d.org_id = ${orgParam} AND d.user_id = ${userParam} AND d.revoked_at IS NULL)`;
}

function mapDevice(row: SqlRow): Device {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    userId: row.user_id as string,
    registrationId: Number(row.registration_id),
    identityKey: row.identity_key as string,
    name: row.name as string,
    lastSeenAt: new Date(row.last_seen_at as string),
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
    createdAt: new Date(row.created_at as string),
  };
}

function mapSignedKey(row: SqlRow): StoredSignedPreKey {
  return {
    keyId: Number(row.key_id),
    publicKey: row.public_key as string,
    signature: (row.signature as string | null) ?? "",
  };
}

function mapCounts(row: SqlRow): PreKeyCounts {
  return { oneTime: Number(row.one_time ?? 0), kyberOneTime: Number(row.kyber_one_time ?? 0) };
}

/** Never carries the driver's message: it could quote a bound value. */
function internal(message: string): MessagingResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

interface PreKeyRow {
  kind: PreKeyKind;
  keyId: number;
  publicKey: string;
  signature: string | null;
}

function oneTimeRows(keys: PreKeyInput[]): PreKeyRow[] {
  return keys.map((k) => ({ kind: "one_time", keyId: k.keyId, publicKey: k.publicKey, signature: null }));
}

function signedRows(kind: PreKeyKind, keys: SignedPreKeyInput[]): PreKeyRow[] {
  return keys.map((k) => ({ kind, keyId: k.keyId, publicKey: k.publicKey, signature: k.signature }));
}

/**
 * Insert prekeys for a device, a chunk per statement, each guarded so that it
 * inserts nothing unless the device is active and owned by this member. The
 * rows travel as one JSON parameter per statement: D1 caps bound parameters
 * at 100 per query, and a hundred keys would need five hundred.
 */
function insertPreKeyStatements(
  deviceId: string,
  orgId: string,
  userId: string,
  rows: PreKeyRow[],
  now: Date,
): SqlStatement[] {
  const statements: SqlStatement[] = [];
  for (let i = 0; i < rows.length; i += PREKEY_INSERT_CHUNK) {
    statements.push({
      text: `INSERT INTO messaging_prekeys (device_id, kind, key_id, public_key, signature, created_at)
SELECT $1,
       json_extract(j.value, '$.kind'),
       json_extract(j.value, '$.keyId'),
       json_extract(j.value, '$.publicKey'),
       json_extract(j.value, '$.signature'),
       $2
FROM json_each($3) AS j
WHERE ${ownedActiveDevice("$4", "$5")}`,
      params: [deviceId, now.toISOString(), JSON.stringify(rows.slice(i, i + PREKEY_INSERT_CHUNK)), orgId, userId],
    });
  }
  return statements;
}

/**
 * Make `key` the device's one current key of a singleton kind (`signed` or
 * `kyber_last_resort`): write it, then drop every other key of that kind.
 */
function replaceSingletonKeyStatements(
  deviceId: string,
  orgId: string,
  userId: string,
  kind: "signed" | "kyber_last_resort",
  key: SignedPreKeyInput,
  now: Date,
): SqlStatement[] {
  return [
    {
      text: `INSERT INTO messaging_prekeys (device_id, kind, key_id, public_key, signature, created_at)
SELECT $1, $2, $3, $4, $5, $6
WHERE ${ownedActiveDevice("$7", "$8")}
ON CONFLICT (device_id, kind, key_id) DO UPDATE SET
  public_key = excluded.public_key,
  signature = excluded.signature,
  created_at = excluded.created_at`,
      params: [deviceId, kind, key.keyId, key.publicKey, key.signature, now.toISOString(), orgId, userId],
    },
    {
      text: `DELETE FROM messaging_prekeys
WHERE device_id = $1 AND kind = $2 AND key_id <> $3 AND ${ownedActiveDevice("$4", "$5")}`,
      params: [deviceId, kind, key.keyId, orgId, userId],
    },
  ];
}

/** A revoked device's public keys are of no use to anyone: drop them. */
function deleteRevokedPreKeysStatement(orgId: string, userId: string): SqlStatement {
  return {
    text: `DELETE FROM messaging_prekeys
WHERE device_id IN (
  SELECT id FROM messaging_devices WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NOT NULL
)`,
    params: [orgId, userId],
  };
}

export function createMessagingRepository(executor: SqlExecutor): MessagingRepository {
  async function listActive(orgId: string, userId: string): Promise<Device[]> {
    const result = await executor.execute(
      `SELECT ${DEVICE_COLUMNS} FROM messaging_devices
       WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL
       ORDER BY created_at, id`,
      [orgId, userId],
    );
    return result.rows.map(mapDevice);
  }

  return {
    async registerDevice(input: RegisterDeviceInput): Promise<MessagingResult<RegisterDeviceOutput>> {
      const nowIso = input.now.toISOString();
      const statements: SqlStatement[] = [];

      // replaceIdentity: the member's other active devices are revoked in the
      // same batch that inserts the new one, so there is no moment with two
      // identity keys active and no moment with none.
      let revokeIndex = -1;
      if (input.replaceIdentity) {
        revokeIndex = statements.length;
        statements.push({
          text: `UPDATE messaging_devices SET revoked_at = $3
                 WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL
                 RETURNING id`,
          params: [input.orgId, input.userId, nowIso],
        });
        statements.push(deleteRevokedPreKeysStatement(input.orgId, input.userId));
      }

      // ONE STATEMENT decides whether the device may exist. It inserts only if
      // the member has no active device with a different identity key and is
      // under the device limit, so two registrations racing each other cannot
      // both pass a check that either would have failed alone.
      const insertIndex = statements.length;
      statements.push({
        text: `INSERT INTO messaging_devices
                 (id, org_id, user_id, registration_id, identity_key, name, last_seen_at, created_at)
               SELECT $1, $2, $3, $4, $5, $6, $7, $7
               WHERE NOT EXISTS (
                       SELECT 1 FROM messaging_devices
                       WHERE org_id = $2 AND user_id = $3 AND revoked_at IS NULL AND identity_key <> $5
                     )
                 AND (
                       SELECT COUNT(*) FROM messaging_devices
                       WHERE org_id = $2 AND user_id = $3 AND revoked_at IS NULL
                     ) < $8
               RETURNING ${DEVICE_COLUMNS}`,
        params: [
          input.id,
          input.orgId,
          input.userId,
          input.registrationId,
          input.identityKey,
          input.name,
          nowIso,
          input.maxActiveDevices,
        ],
      });

      // Guarded on the device row: when the insert above was refused these
      // insert nothing, so a refused registration leaves no orphan keys.
      statements.push(
        ...insertPreKeyStatements(
          input.id,
          input.orgId,
          input.userId,
          [
            ...signedRows("signed", [input.signedPreKey]),
            ...signedRows("kyber_last_resort", [input.kyberLastResortPreKey]),
            ...oneTimeRows(input.oneTimePreKeys),
            ...signedRows("kyber_one_time", input.kyberOneTimePreKeys),
          ],
          input.now,
        ),
      );

      const countIndex = statements.length;
      statements.push({ text: COUNT_AVAILABLE_SQL, params: [input.id, input.orgId, input.userId] });

      let results;
      try {
        results = await executeBatch(executor, statements);
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: false, error: { kind: "prekey_conflict" } };
        return internal("Failed to register device");
      }

      const inserted = results[insertIndex]?.rows[0];
      if (!inserted) {
        // Refused. Say why; the read is after the fact, so it is a diagnosis,
        // not the decision (the insert already made that).
        try {
          const active = await listActive(input.orgId, input.userId);
          if (active.some((d) => d.identityKey !== input.identityKey)) {
            return { ok: false, error: { kind: "identity_key_mismatch" } };
          }
          if (active.length >= input.maxActiveDevices) {
            return { ok: false, error: { kind: "device_limit_reached" } };
          }
        } catch {
          // fall through
        }
        return internal("Device registration was refused; retry");
      }

      const revokedDeviceIds =
        revokeIndex >= 0 ? (results[revokeIndex]?.rows ?? []).map((r) => r.id as string) : [];
      const countRow = results[countIndex]?.rows[0];
      return {
        ok: true,
        value: {
          device: mapDevice(inserted),
          revokedDeviceIds,
          prekeys: countRow ? mapCounts(countRow) : { oneTime: 0, kyberOneTime: 0 },
        },
      };
    },

    async listActiveDevices(orgId: string, userId: string): Promise<MessagingResult<Device[]>> {
      try {
        return { ok: true, value: await listActive(orgId, userId) };
      } catch {
        return internal("Failed to list devices");
      }
    },

    async revokeDevice(
      orgId: string,
      userId: string,
      deviceId: string,
      now: Date,
    ): Promise<MessagingResult<RevokeDeviceOutput>> {
      const nowIso = now.toISOString();
      try {
        // COALESCE keeps the first revocation's timestamp, so revoking twice
        // is a no-op that still answers with the device.
        const [revoked] = await executeBatch(executor, [
          {
            text: `UPDATE messaging_devices SET revoked_at = COALESCE(revoked_at, $4)
                   WHERE id = $1 AND org_id = $2 AND user_id = $3
                   RETURNING ${DEVICE_COLUMNS}`,
            params: [deviceId, orgId, userId, nowIso],
          },
          deleteRevokedPreKeysStatement(orgId, userId),
        ]);
        const row = revoked?.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: { device: mapDevice(row), newlyRevoked: row.revoked_at === nowIso } };
      } catch {
        return internal("Failed to revoke device");
      }
    },

    async replenishPreKeys(input: ReplenishPreKeysInput): Promise<MessagingResult<PreKeyCounts>> {
      const { orgId, userId, deviceId, now } = input;
      // The first statement proves ownership and touches last_seen_at; every
      // later one repeats the ownership guard in SQL, because in a batch none
      // of them can look at this one's result first.
      const statements: SqlStatement[] = [
        {
          text: `UPDATE messaging_devices SET last_seen_at = $4
                 WHERE id = $1 AND org_id = $2 AND user_id = $3 AND revoked_at IS NULL
                 RETURNING id`,
          params: [deviceId, orgId, userId, now.toISOString()],
        },
      ];
      if (input.signedPreKey) {
        statements.push(...replaceSingletonKeyStatements(deviceId, orgId, userId, "signed", input.signedPreKey, now));
      }
      if (input.kyberLastResortPreKey) {
        statements.push(
          ...replaceSingletonKeyStatements(deviceId, orgId, userId, "kyber_last_resort", input.kyberLastResortPreKey, now),
        );
      }
      statements.push(
        ...insertPreKeyStatements(
          deviceId,
          orgId,
          userId,
          [...oneTimeRows(input.oneTimePreKeys), ...signedRows("kyber_one_time", input.kyberOneTimePreKeys)],
          now,
        ),
      );
      const countIndex = statements.length;
      statements.push({ text: COUNT_AVAILABLE_SQL, params: [deviceId, orgId, userId] });

      let results;
      try {
        results = await executeBatch(executor, statements);
      } catch (err) {
        // A reused key id fails the primary key and the whole batch rolls
        // back: nothing was uploaded, and the client is told so.
        if (isUniqueViolation(err)) return { ok: false, error: { kind: "prekey_conflict" } };
        return internal("Failed to store prekeys");
      }
      if (!results[0]?.rows[0]) return { ok: false, error: { kind: "not_found" } };
      const countRow = results[countIndex]?.rows[0];
      if (!countRow) return { ok: false, error: { kind: "not_found" } };
      return { ok: true, value: mapCounts(countRow) };
    },

    async countAvailablePreKeys(
      orgId: string,
      userId: string,
      deviceId: string,
    ): Promise<MessagingResult<PreKeyCounts>> {
      try {
        const result = await executor.execute(COUNT_AVAILABLE_SQL, [deviceId, orgId, userId]);
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapCounts(row) };
      } catch {
        return internal("Failed to count prekeys");
      }
    },

    async consumePreKeyBundles(orgId: string, userId: string, now: Date): Promise<MessagingResult<ConsumedBundles>> {
      let results;
      try {
        // One atomic batch, so the device list, the consumed keys and the
        // static keys describe the same instant. The consume itself is the
        // single statement in the middle (see CONSUME_ONE_TIME_PREKEYS_SQL).
        results = await executeBatch(executor, [
          {
            text: `SELECT ${DEVICE_COLUMNS} FROM messaging_devices
                   WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL
                   ORDER BY created_at, id`,
            params: [orgId, userId],
          },
          { text: CONSUME_ONE_TIME_PREKEYS_SQL, params: [now.toISOString(), orgId, userId] },
          {
            text: `SELECT p.device_id, p.kind, p.key_id, p.public_key, p.signature
                   FROM messaging_prekeys p
                   JOIN messaging_devices d ON d.id = p.device_id
                   WHERE d.org_id = $1 AND d.user_id = $2 AND d.revoked_at IS NULL
                     AND p.kind IN ('signed', 'kyber_last_resort')`,
            params: [orgId, userId],
          },
        ]);
      } catch {
        return internal("Failed to fetch prekey bundles");
      }

      const devices = (results[0]?.rows ?? []).map(mapDevice);
      const bundles = new Map<string, DeviceBundle>();
      for (const device of devices) {
        bundles.set(device.id, {
          device,
          signedPreKey: null,
          oneTimePreKey: null,
          kyberOneTimePreKey: null,
          kyberLastResortPreKey: null,
        });
      }
      for (const row of [...(results[1]?.rows ?? []), ...(results[2]?.rows ?? [])]) {
        const bundle = bundles.get(row.device_id as string);
        if (!bundle) continue;
        switch (row.kind as PreKeyKind) {
          case "one_time":
            bundle.oneTimePreKey = { keyId: Number(row.key_id), publicKey: row.public_key as string };
            break;
          case "kyber_one_time":
            bundle.kyberOneTimePreKey = mapSignedKey(row);
            break;
          case "signed":
            bundle.signedPreKey = mapSignedKey(row);
            break;
          case "kyber_last_resort":
            bundle.kyberLastResortPreKey = mapSignedKey(row);
            break;
        }
      }
      return { ok: true, value: { devices, bundles: devices.map((d) => bundles.get(d.id)!) } };
    },
  };
}
