/**
 * A simulated radio network for tests (design decision 1): phones, the links
 * between them with their MTU, latency and loss, and a virtual clock. Runs in
 * `pnpm test`; no radio, no timers. Everything happens when `run()` drains
 * the event queue, in time order, deterministically for a given seed.
 */

import type { MeshNode, MeshTransport } from "../node";

export interface SimLinkOptions {
  mtu?: number;
  latencyMs?: number;
  /** Probability a chunk is dropped. A dropped chunk breaks the link's ordering and the link closes. */
  loss?: number;
}

interface Edge {
  a: string;
  b: string;
  options: Required<SimLinkOptions>;
  up: boolean;
}

interface Event {
  at: number;
  seq: number;
  run: () => void;
}

/** mulberry32: a small seeded generator, so a lossy test is repeatable. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimNetwork {
  private time: number;
  private seq = 0;
  private readonly queue: Event[] = [];
  private readonly nodes = new Map<string, MeshNode>();
  private readonly edges: Edge[] = [];
  private readonly random: () => number;
  /** Every chunk that crossed a link, for assertions on sizes. */
  readonly chunks: Array<{ from: string; to: string; bytes: number }> = [];

  constructor(options: { startMs?: number; seed?: number } = {}) {
    this.time = options.startMs ?? Date.UTC(2026, 11, 15, 12);
    this.random = seeded(options.seed ?? 1);
  }

  /** The clock every node in this network should be given. */
  readonly now = (): number => this.time;

  /** A transport for the phone named `name`; pass it to that phone's MeshNode. */
  transport(name: string): MeshTransport {
    return {
      send: (peer, chunk) => {
        const edge = this.edge(name, peer);
        if (!edge?.up) return;
        this.chunks.push({ from: name, to: peer, bytes: chunk.length });
        if (chunk.length > edge.options.mtu) throw new Error(`a ${chunk.length}-byte chunk on a ${edge.options.mtu}-byte link`);
        if (this.random() < edge.options.loss) return;
        const copy = chunk.slice();
        this.at(edge.options.latencyMs, () => {
          if (edge.up) this.nodes.get(peer)?.frame(name, copy);
        });
      },
    };
  }

  add(name: string, node: MeshNode): void {
    this.nodes.set(name, node);
  }

  /** Brings a link up: `a` is the initiator (the BLE central, the TCP client). */
  connect(a: string, b: string, options: SimLinkOptions = {}): void {
    const edge: Edge = { a, b, options: { mtu: options.mtu ?? 512, latencyMs: options.latencyMs ?? 5, loss: options.loss ?? 0 }, up: true };
    this.edges.push(edge);
    this.at(0, () => {
      this.nodes.get(b)!.peerUp(a, { initiator: false, mtu: edge.options.mtu });
      this.nodes.get(a)!.peerUp(b, { initiator: true, mtu: edge.options.mtu });
    });
  }

  disconnect(a: string, b: string): void {
    const edge = this.edge(a, b);
    if (!edge) return;
    edge.up = false;
    this.at(0, () => {
      this.nodes.get(a)?.peerDown(b);
      this.nodes.get(b)?.peerDown(a);
    });
  }

  /** Schedules `run` after `delayMs` of virtual time. */
  at(delayMs: number, run: () => void): void {
    this.queue.push({ at: this.time + delayMs, seq: this.seq++, run });
  }

  /** Runs every event due within `forMs` of virtual time (default: until quiet). */
  run(forMs = 60_000): void {
    const until = this.time + forMs;
    for (;;) {
      this.queue.sort((x, y) => x.at - y.at || x.seq - y.seq);
      const next = this.queue[0];
      if (!next || next.at > until) break;
      this.queue.shift();
      this.time = next.at;
      next.run();
    }
    this.time = Math.max(this.time, until);
    for (const node of this.nodes.values()) node.tick();
  }

  private edge(x: string, y: string): Edge | undefined {
    return this.edges.find((e) => (e.a === x && e.b === y) || (e.a === y && e.b === x));
  }
}
