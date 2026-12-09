# messaging-worker

Cloudflare Worker for the Up messenger key directory (devices, public prekeys, prekey bundles)

Part of the up runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable — reached only through `api-edge` service bindings.

It is the server half of end-to-end encryption, and it is deliberately small: it stores each member's devices and their **public** prekeys, and hands a sender the bundle it needs to start a Signal session with a device. It does not link libsignal. A key is opaque bytes of a checked length; private keys, sessions and messages never reach it.

## Routes

All under `/v1/organizations/{org}`, answered in the `{ data, meta }` envelope. Every route needs a session and membership of `{org}`; device routes also need the caller to own `{dev}`.

| Method | Path | What it does |
|---|---|---|
| `POST` | `/devices` | Register a device: registration id, identity key, signed prekey, Kyber last-resort key, one-time keys of both kinds |
| `GET` | `/devices` | The caller's own active devices |
| `DELETE` | `/devices/{dev}` | Revoke a device (soft: `revoked_at`) |
| `PUT` | `/devices/{dev}/prekeys` | Upload more one-time keys; optionally rotate the signed prekey and the Kyber last-resort key |
| `GET` | `/devices/{dev}/prekeys/count` | Unconsumed one-time keys left, by kind |
| `GET` | `/members/{user}/prekey-bundles` | One bundle per active device of the member, and the member's device ids. Consumes the one-time keys it returns |

Wire types: `packages/contracts/src/messaging.ts`. Client: `packages/sdk/src/messaging.ts`.

## Depends on

- **membership-worker** — Cloudflare Worker for the Membership org runtime
- **db-migrate** — Applies database migrations to the stage and prod Cloudflare D1 databases
- **policy-worker** — Cloudflare Worker for policy authorization decisions
- **cloudflare-d1** — Provisions the Cloudflare D1 platform database for stage and prod

## Depended on by

- **api-edge** — Cloudflare Worker for the API edge Runtime
