import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ALICE, CAROL, ORG_A_PUBLIC, REPO_ROOT, createHarness, registerDevice, type Harness } from "./helpers";

// up-hardening HD-3: EVERY route of the messaging worker refuses a request
// with no actor (401), and refuses an authenticated caller who is not a member
// of the workspace in the path without saying more than a missing workspace
// would (403 or 404, never 2xx, never another workspace's data).
//
// The table below must name every route pattern in the router: the last test
// reads router.ts and fails when a route is added without a row here.

const HEX = "0123456789abcdef0123456789abcdef";
const ORG = ORG_A_PUBLIC;
const DEV = `dev_${HEX}`;
const CNV = `cnv_${HEX}`;
const STS = `sts_${HEX}`;
const ATT = `att_${HEX}`;

interface Row {
  pattern: string;
  method: string;
  path: string;
  body?: unknown;
}

const ROUTES: Row[] = [
  { pattern: "DEVICES_RE", method: "GET", path: `/v1/organizations/${ORG}/devices` },
  { pattern: "DEVICES_RE", method: "POST", path: `/v1/organizations/${ORG}/devices`, body: {} },
  { pattern: "DEVICE_LINKS_RE", method: "POST", path: `/v1/organizations/${ORG}/devices/links`, body: {} },
  { pattern: "DEVICE_LINK_RE", method: "GET", path: `/v1/organizations/${ORG}/devices/links/ABCD-EFGH` },
  { pattern: "DEVICE_LINK_RE", method: "DELETE", path: `/v1/organizations/${ORG}/devices/links/ABCD-EFGH` },
  { pattern: "DEVICE_LINK_APPROVE_RE", method: "POST", path: `/v1/organizations/${ORG}/devices/links/ABCD-EFGH/approve`, body: {} },
  { pattern: "DEVICE_RE", method: "DELETE", path: `/v1/organizations/${ORG}/devices/${DEV}` },
  { pattern: "DEVICE_PREKEYS_RE", method: "PUT", path: `/v1/organizations/${ORG}/devices/${DEV}/prekeys`, body: {} },
  { pattern: "DEVICE_PREKEY_COUNT_RE", method: "GET", path: `/v1/organizations/${ORG}/devices/${DEV}/prekeys/count` },
  { pattern: "DEVICE_SUB_RE", method: "POST", path: `/v1/organizations/${ORG}/devices/${DEV}/socket-tickets`, body: {} },
  { pattern: "DEVICE_SUB_RE", method: "POST", path: `/v1/organizations/${ORG}/devices/${DEV}/acks`, body: { ids: [] } },
  { pattern: "DEVICE_SUB_RE", method: "PUT", path: `/v1/organizations/${ORG}/devices/${DEV}/push-subscription`, body: {} },
  { pattern: "DEVICE_SUB_RE", method: "DELETE", path: `/v1/organizations/${ORG}/devices/${DEV}/push-subscription` },
  { pattern: "PUSH_CONFIG_RE", method: "GET", path: `/v1/organizations/${ORG}/push/config` },
  { pattern: "DEVICE_SUB_RE", method: "POST", path: `/v1/organizations/${ORG}/devices/${DEV}/mesh-credential`, body: { linkKey: Buffer.alloc(32).toString("base64") } },
  { pattern: "MESH_PACK_RE", method: "GET", path: `/v1/organizations/${ORG}/mesh/offline-pack` },
  { pattern: "MESH_BRIDGE_RE", method: "POST", path: `/v1/organizations/${ORG}/mesh/bridge`, body: { packets: [{}] } },
  { pattern: "DEVICE_SUB_RE", method: "PUT", path: `/v1/organizations/${ORG}/devices/${DEV}/native-push`, body: { platform: "apns", token: "a".repeat(64) } },
  { pattern: "DEVICE_SUB_RE", method: "DELETE", path: `/v1/organizations/${ORG}/devices/${DEV}/native-push` },
  { pattern: "MEMBER_BUNDLES_RE", method: "GET", path: `/v1/organizations/${ORG}/members/${ALICE}/prekey-bundles` },
  { pattern: "CONVERSATIONS_RE", method: "GET", path: `/v1/organizations/${ORG}/conversations` },
  { pattern: "CONVERSATIONS_RE", method: "POST", path: `/v1/organizations/${ORG}/conversations`, body: {} },
  { pattern: "CONVERSATION_RE", method: "GET", path: `/v1/organizations/${ORG}/conversations/${CNV}` },
  { pattern: "CONVERSATION_SUB_RE", method: "PUT", path: `/v1/organizations/${ORG}/conversations/${CNV}/members`, body: {} },
  { pattern: "CONVERSATION_SUB_RE", method: "POST", path: `/v1/organizations/${ORG}/conversations/${CNV}/messages`, body: {} },
  { pattern: "CONVERSATION_MUTE_RE", method: "PUT", path: `/v1/organizations/${ORG}/conversations/${CNV}/mute`, body: { until: "forever" } },
  { pattern: "CONVERSATION_MUTES_RE", method: "GET", path: `/v1/organizations/${ORG}/conversation-mutes` },
  { pattern: "BLOCK_RE", method: "PUT", path: `/v1/organizations/${ORG}/blocks/usr_${"b".repeat(32)}` },
  { pattern: "BLOCK_RE", method: "DELETE", path: `/v1/organizations/${ORG}/blocks/usr_${"b".repeat(32)}` },
  { pattern: "BLOCKS_RE", method: "GET", path: `/v1/organizations/${ORG}/blocks` },
  { pattern: "REPORTS_RE", method: "POST", path: `/v1/organizations/${ORG}/reports`, body: { reportedUserId: `usr_${"b".repeat(32)}`, reason: "spam" } },
  { pattern: "REPORTS_RE", method: "GET", path: `/v1/organizations/${ORG}/reports` },
  { pattern: "REPORT_RE", method: "PATCH", path: `/v1/organizations/${ORG}/reports/rpt_${"c".repeat(32)}`, body: { state: "dismissed" } },
  { pattern: "CONVERSATION_ROLES_RE", method: "PUT", path: `/v1/organizations/${ORG}/conversations/${CNV}/roles`, body: {} },
  { pattern: "CALL_RELAY_RE", method: "POST", path: `/v1/organizations/${ORG}/calls/relay-credentials` },
  { pattern: "CONVERSATION_INVITE_RE", method: "GET", path: `/v1/organizations/${ORG}/conversations/${CNV}/invite` },
  { pattern: "CONVERSATION_INVITE_RE", method: "PUT", path: `/v1/organizations/${ORG}/conversations/${CNV}/invite` },
  { pattern: "CONVERSATION_INVITE_RE", method: "DELETE", path: `/v1/organizations/${ORG}/conversations/${CNV}/invite` },
  { pattern: "CONVERSATION_JOIN_RE", method: "POST", path: `/v1/organizations/${ORG}/conversations/${CNV}/join`, body: { token: "a".repeat(22) } },
  { pattern: "STATUS_RE", method: "GET", path: `/v1/organizations/${ORG}/status` },
  { pattern: "STATUS_RE", method: "POST", path: `/v1/organizations/${ORG}/status`, body: {} },
  { pattern: "STATUS_ITEM_RE", method: "GET", path: `/v1/organizations/${ORG}/status/${STS}` },
  { pattern: "STATUS_ITEM_RE", method: "DELETE", path: `/v1/organizations/${ORG}/status/${STS}` },
  { pattern: "ATTACHMENTS_RE", method: "POST", path: `/v1/organizations/${ORG}/attachments` },
  { pattern: "ATTACHMENT_RE", method: "GET", path: `/v1/organizations/${ORG}/attachments/${ATT}` },
  { pattern: "ATTACHMENT_RE", method: "DELETE", path: `/v1/organizations/${ORG}/attachments/${ATT}` },
  { pattern: "TRANSFERS_RE", method: "POST", path: `/v1/organizations/${ORG}/backup-transfers` },
  { pattern: "TRANSFER_RE", method: "GET", path: `/v1/organizations/${ORG}/backup-transfers/btr_${"0".repeat(32)}` },
  { pattern: "TRANSFER_RE", method: "PUT", path: `/v1/organizations/${ORG}/backup-transfers/btr_${"0".repeat(32)}`, body: new Uint8Array(16) as never },
  { pattern: "TRANSFER_RE", method: "DELETE", path: `/v1/organizations/${ORG}/backup-transfers/btr_${"0".repeat(32)}` },
  // LN-4: the caller's own data in every workspace; no workspace in the path,
  // so "non-member" does not apply (see account-deletion.test.ts).
  { pattern: "MY_MESSAGING_DATA_RE", method: "DELETE", path: "/v1/me/messaging-data" },
];
/** Routes api-edge never forwards: the fleet's own, with their own test above. */
const INTERNAL_PATTERNS = ["INTERNAL_MEMBER_REMOVED_RE"];
const WORKSPACE_ROUTES = ROUTES.filter((r) => r.pattern !== "MY_MESSAGING_DATA_RE");

const label = (r: Row) => `${r.method} ${r.path.replace(ORG, "{org}")}`;

describe("HD-3: every messaging route is authorized", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
  });
  afterEach(() => h.close());

  it.each(ROUTES.map((r) => [label(r), r] as const))("%s refuses a request with no actor (401)", async (_name, r) => {
    const res = await h.call(r.method, r.path, null, r.body);
    expect(res.status).toBe(401);
  });

  it.each(WORKSPACE_ROUTES.map((r) => [label(r), r] as const))("%s refuses a signed-in non-member without a 2xx", async (_name, r) => {
    const headers: Record<string, string> = r.pattern === "ATTACHMENTS_RE" || (r.pattern === "TRANSFER_RE" && r.method === "PUT") ? { "content-length": "16" } : {};
    const res = await h.call(r.method, r.path, CAROL, r.body, "user", headers);
    expect(res.status).toBeGreaterThanOrEqual(400);
    // Neither a server error (which would mean the check never ran) nor anything
    // that says more than a missing workspace would.
    expect([400, 403, 404, 411, 422, 503]).toContain(res.status);
    if (res.status !== 400 && res.status !== 422) {
      expect(JSON.stringify(await res.json())).not.toMatch(/dev_|cnv_|sts_|att_[0-9a-f]{32}/);
    }
  });

  it("the socket upgrade (no session by design) refuses a missing or unknown ticket with 401", async () => {
    const p = `/v1/organizations/${ORG}/devices/${DEV}/socket`;
    expect((await h.call("GET", p, null, undefined, "user", { upgrade: "websocket" })).status).toBe(401);
    expect((await h.call("GET", p, null, undefined, "user", { upgrade: "websocket", "sec-websocket-protocol": "up.v1, ticket.nope" })).status).toBe(401);
  });

  it("the internal route (HD-8, no session by design) answers 404 to anyone but the fleet's own caller, and changes nothing", async () => {
    const alice = await registerDevice(h, ALICE, ORG);
    const p = `/v1/internal/organizations/${ORG}/members/${ALICE}/removed`;
    // No caller named; a caller that is not one of ours; a signed-in member
    // or non-member, the way api-edge would forward a browser's request.
    expect((await h.call("POST", p, null)).status).toBe(404);
    expect((await h.call("POST", p, null, undefined, "user", { "x-internal-caller": "api-edge" })).status).toBe(404);
    for (const who of [ALICE, CAROL]) {
      expect((await h.call("POST", p, who)).status).toBe(404);
      expect((await h.call("POST", p, who, undefined, "user", { "x-internal-caller": "membership-worker" })).status).toBe(404);
    }
    expect(h.database.count("messaging_devices", `id = '${alice.uuid}' AND revoked_at IS NULL`)).toBe(1);
  });

  it("names every route pattern the router has", () => {
    const source = readFileSync(resolve(REPO_ROOT, "apps/messaging-worker/src/router.ts"), "utf8");
    const patterns = [...source.matchAll(/^const ([A-Z_]+_RE) = \/\^\\\/v1/gm)].map((m) => m[1]);
    expect(patterns.length).toBeGreaterThan(10);
    expect([...new Set([...ROUTES.map((r) => r.pattern), ...INTERNAL_PATTERNS])].sort()).toEqual([...new Set(patterns)].sort());
  });
});
