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
  /**
   * Probability a chunk is lost. Real transports are reliable and ordered, so
   * a loss is a dropped connection: both phones see the link go, and it comes
   * back after `relinkMs`.
   */
  loss?: number;
  /** After a node drops the link, the radios connect again this much later (as the transports do). Default 500 ms. */
  relinkMs?: number;
}

interface Edge {
  a: string;
  b: string;
  options: Required<SimLinkOptions>;
  up: boolean;
  /** Still in range: a dropped link comes back. */
  wanted: boolean;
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
      disconnect: (peer) => {
        const edge = this.edge(name, peer);
        if (edge?.up) this.drop(edge);
      },
      send: (peer, chunk) => {
        const edge = this.edge(name, peer);
        if (!edge?.up) return;
        this.chunks.push({ from: name, to: peer, bytes: chunk.length });
        if (chunk.length > edge.options.mtu) throw new Error(`a ${chunk.length}-byte chunk on a ${edge.options.mtu}-byte link`);
        if (this.random() < edge.options.loss) {
          this.drop(edge);
          return;
        }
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
    const existing = this.edge(a, b);
    if (existing) this.edges.splice(this.edges.indexOf(existing), 1);
    const edge: Edge = {
      a,
      b,
      options: { mtu: options.mtu ?? 512, latencyMs: options.latencyMs ?? 5, loss: options.loss ?? 0, relinkMs: options.relinkMs ?? 500 },
      up: false,
      wanted: true,
    };
    this.edges.push(edge);
    this.bringUp(edge);
  }

  /** The connection drops; while the phones stay in range it comes back. */
  private drop(edge: Edge): void {
    edge.up = false;
    this.at(0, () => {
      this.nodes.get(edge.a)?.peerDown(edge.b);
      this.nodes.get(edge.b)?.peerDown(edge.a);
    });
    this.at(edge.options.relinkMs, () => {
      if (edge.wanted && !edge.up) this.bringUp(edge);
    });
  }

  private bringUp(edge: Edge): void {
    edge.up = true;
    this.at(0, () => {
      if (!edge.up) return;
      this.nodes.get(edge.b)!.peerUp(edge.a, { initiator: false, mtu: edge.options.mtu });
      this.nodes.get(edge.a)!.peerUp(edge.b, { initiator: true, mtu: edge.options.mtu });
    });
  }

  /** The two phones move out of range: the link goes and does not come back. */
  disconnect(a: string, b: string): void {
    const edge = this.edge(a, b);
    if (!edge) return;
    edge.wanted = false;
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

  /** Runs every event due within `forMs` of virtual time, ticking every phone each 5 s as the app does. */
  run(forMs = 60_000): void {
    const until = this.time + forMs;
    let nextTick = this.time + 5_000;
    for (;;) {
      this.queue.sort((x, y) => x.at - y.at || x.seq - y.seq);
      const next = this.queue[0];
      const due = next && next.at <= until ? next.at : Number.POSITIVE_INFINITY;
      if (nextTick <= until && nextTick <= due) {
        this.time = nextTick;
        nextTick += 5_000;
        for (const node of this.nodes.values()) node.tick();
        continue;
      }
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
