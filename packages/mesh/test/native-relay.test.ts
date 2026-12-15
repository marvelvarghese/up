// The iPhone's background relay (up-mesh MS-13) against this package: phones
// running packages/mesh (over the real WebAssembly crypto) link with the Swift
// relay in apps/mobile/ios/UpMeshCore, driven through its `upmesh-peer`
// executable, and messages cross it both ways.
//
// Needs Swift with CryptoKit, so it runs on a Mac (the mobile workflow's iOS
// job runs it); elsewhere it is skipped. UP_MESH_NATIVE_PEER may name a
// prebuilt executable.
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type MeshNode,
  MeshTrust,
  PacketKind,
  base64ToBytes,
  bytesToBase64,
  encodePacket,
  hex,
  recipientHint,
  utcDay,
  MeshNode as Node,
} from "../src";
import { ORG, type Phone, type Signer, mc, newSigner, phone, revocations } from "./fixtures";

const PACKAGE = fileURLToPath(new URL("../../../apps/mobile/ios/UpMeshCore", import.meta.url));
const canRun = Boolean(process.env.UP_MESH_NATIVE_PEER) || (process.platform === "darwin" && existsSync(PACKAGE));

let binary = process.env.UP_MESH_NATIVE_PEER ?? "";

type Event = Record<string, unknown> & { ev: string };

/** The Swift relay in a child process, and the JS phones it is linked with. */
class Harness {
  private child: ChildProcessWithoutNullStreams;
  private waiters: Array<{ ev: string; resolve: (e: Event) => void }> = [];
  readonly events: Event[] = [];
  /** JS phones by the peer id the relay knows them by. */
  readonly nodes = new Map<string, MeshNode>();
  /** Chunks crossing in either direction since the last settle. */
  private traffic = 0;

  constructor() {
    this.child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
    createInterface({ input: this.child.stdout }).on("line", (line) => this.onLine(JSON.parse(line) as Event));
  }

  private onLine(e: Event): void {
    this.events.push(e);
    if (e.ev === "send") {
      this.traffic++;
      // The relay wrote to a JS phone: it receives the chunk from "relay".
      this.nodes.get(e.peer as string)?.frame("relay", base64ToBytes(e.data as string));
    }
    if (e.ev === "disconnect") this.nodes.get(e.peer as string)?.peerDown("relay");
    const i = this.waiters.findIndex((w) => w.ev === e.ev);
    if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(e);
  }

  op(message: object): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  next(ev: string): Promise<Event> {
    return new Promise((resolve) => this.waiters.push({ ev, resolve }));
  }

  /** Until a round trip passes with no chunk crossing: everything in flight has landed. */
  async settle(): Promise<number> {
    for (let round = 0; round < 200; round++) {
      this.traffic = 0;
      const synced = this.next("synced");
      this.op({ op: "sync" });
      const e = await synced;
      if (this.traffic === 0) return e.held as number;
    }
    throw new Error("the mesh did not settle");
  }

  async configure(p: Phone, signer: Signer, revoked?: { payload: string; signature: string }): Promise<void> {
    const done = this.next("configured");
    this.op({
      op: "config",
      kit: {
        org: ORG,
        device: p.device,
        linkPrivateKey: bytesToBase64(p.linkPrivateKey),
        credential: p.credential,
        signingKeys: [signer.key],
        revocations: revoked ?? null,
      },
    });
    await done;
  }

  /** A JS phone the relay can link with; its chunks go to the relay as frames. */
  async phone(p: Phone, signer: Signer): Promise<{ node: MeshNode; received: Uint8Array[]; closed: string[] }> {
    const received: Uint8Array[] = [];
    const closed: string[] = [];
    const trust = new MeshTrust(ORG, [signer.key], mc);
    const node = new Node({
      device: p.device,
      identity: { linkPrivateKey: p.linkPrivateKey, credential: p.credential },
      trust,
      crypto: mc,
      transport: {
        send: (_peer, chunk) => {
          this.traffic++;
          this.op({ op: "frame", peer: p.name, data: bytesToBase64(chunk) });
        },
        disconnect: () => this.op({ op: "peerDown", peer: p.name }),
      },
      onPacket: (packet) => received.push(packet.body),
      onPeerClosed: (_peer, reason) => closed.push(reason),
    });
    await node.ready();
    this.nodes.set(p.name, node);
    return { node, received, closed };
  }

  /** Links a JS phone and the relay; `relayDials` makes the relay the initiator (the BLE central). */
  link(name: string, relayDials: boolean, mtu = 185): void {
    this.op({ op: "peerUp", peer: name, initiator: relayDials, mtu });
    this.nodes.get(name)!.peerUp("relay", { initiator: !relayDials, mtu });
  }

  unlink(name: string): void {
    this.op({ op: "peerDown", peer: name });
    this.nodes.get(name)!.peerDown("relay");
  }

  close(): void {
    this.child.stdin.end();
    this.child.kill();
  }
}

const hintFor = (device: string) => recipientHint(ORG, device, utcDay(Date.now()));
const body = (text: string) => new TextEncoder().encode(text);

describe.skipIf(!canRun)("the iPhone's native relay (Swift) with packages/mesh phones", () => {
  let h: Harness;
  let signer: Signer;

  beforeAll(() => {
    if (binary) return;
    execFileSync("swift", ["build", "--package-path", PACKAGE, "--product", "upmesh-peer"], { stdio: "ignore" });
    const bin = execFileSync("swift", ["build", "--package-path", PACKAGE, "--show-bin-path"], { encoding: "utf8" }).trim();
    binary = `${bin}/upmesh-peer`;
  }, 600_000);

  afterEach(() => h?.close());

  async function setup() {
    signer = newSigner();
    h = new Harness();
    const now = Date.now();
    const r = phone(signer, "r", now);
    await h.configure(r, signer);
    const a = await h.phone(phone(signer, "a", now), signer);
    const c = await h.phone(phone(signer, "c", now), signer);
    return { r, a, c };
  }

  it("links both ways round, and relays A → C and C → A through the Swift relay", async () => {
    const { a, c } = await setup();
    h.link("a", false); // a dials the relay
    h.link("c", true); // the relay dials c
    await h.settle();
    expect(a.node.openPeers().map((p) => p.claims.device)).toEqual(["dev_r"]);
    expect(c.node.openPeers().map((p) => p.claims.device)).toEqual(["dev_r"]);
    expect(h.events.filter((e) => e.ev === "open").map((e) => e.device).sort()).toEqual(["dev_a", "dev_c"]);

    // A 1.5 KB envelope: fragmented on both 185-byte links.
    a.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c"), body: body("x".repeat(1500)) });
    const held = await h.settle();
    expect(c.received.map((b) => b.length)).toEqual([1500]);
    // C's ack crossed back: neither the relay nor A holds a copy now.
    expect(held).toBe(0);
    expect(a.node.held.packets).toBe(0);

    c.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_a"), body: body("and back") });
    await h.settle();
    expect(a.received.map((b) => new TextDecoder().decode(b))).toEqual(["and back"]);
    expect(h.events.filter((e) => e.ev === "error")).toEqual([]);
  });

  it("holds a message for a phone that is not in range, and hands it over when it arrives", async () => {
    const { a, c } = await setup();
    h.link("a", false);
    await h.settle();
    a.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_c"), body: body("later") });
    expect(await h.settle()).toBe(1);
    h.unlink("a");
    await h.settle();

    h.link("c", true); // announce, want, the packet
    expect(await h.settle()).toBe(0);
    expect(c.received.map((b) => new TextDecoder().decode(b))).toEqual(["later"]);
  });

  it("keeps an envelope for this iPhone, unopened, for the page; and acks it", async () => {
    const { a } = await setup();
    h.link("a", false);
    await h.settle();
    const { packet } = a.node.send({ kind: PacketKind.envelope, to: await hintFor("dev_r"), body: body("for the iPhone") });
    await h.settle();
    expect(h.events.filter((e) => e.ev === "delivered").map((e) => e.id)).toEqual([hex(packet.id)]);
    expect(a.node.held.packets).toBe(0); // acked

    const back = h.next("takeBack");
    h.op({ op: "takeBack" });
    const taken = await back;
    expect(taken.delivered).toEqual([bytesToBase64(encodePacket({ ...packet, ttl: packet.ttl }))]);
    expect(taken.held).toEqual([]);
  });

  it("relays what the page handed over, as packages/mesh encodes it", async () => {
    const { c } = await setup();
    const packet = {
      kind: PacketKind.envelope,
      id: crypto.getRandomValues(new Uint8Array(16)),
      ttl: 7,
      to: await hintFor("dev_c"),
      created: Math.floor(Date.now() / 1000),
      body: body("from the page"),
    };
    h.op({ op: "adopt", held: [{ packet: bytesToBase64(encodePacket(packet)), storedAt: Date.now() }], seen: [] });
    h.link("c", true);
    await h.settle();
    expect(c.received.map((b) => new TextDecoder().decode(b))).toEqual(["from the page"]);
  });

  it("refuses a revoked phone, as packages/mesh would", async () => {
    signer = newSigner();
    h = new Harness();
    const now = Date.now();
    await h.configure(phone(signer, "r", now), signer, revocations(signer, ["dev_m"], Math.floor(now / 1000)));
    const m = await h.phone(phone(signer, "m", now), signer);
    h.link("m", false);
    await h.settle();
    expect(m.node.openPeers()).toEqual([]);
    expect(h.events.filter((e) => e.ev === "closed").map((e) => e.reason)).toEqual(["revoked"]);
  });
});
