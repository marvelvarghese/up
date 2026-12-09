"use client";

import * as React from "react";
import {
  CryptoError,
  MESSAGE_TYPE,
  openCryptoStore,
  type Address,
  type CryptoClient,
  type PreKeyBundle,
} from "@saas/crypto";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/**
 * /lab/crypto — the UP1 proof (up-messenger design §3, plan "UP1").
 *
 * Two identities, Alice and Bob, each in its own crypto store: its own Web
 * Worker, its own WebAssembly instance of libsignal, its own encrypted record
 * in IndexedDB. The page plays the server: it carries Bob's public prekey
 * bundle to Alice and the ciphertexts between them, and sees nothing else.
 *
 * No sign-in and no network: nothing here calls the API. Reload the page and
 * both stores are read back, so the next message needs no handshake.
 *
 * UP3 removes this page when the real conversation view replaces it.
 */

const SOURCE_URL = "https://github.com/marvelvarghese/up";

type Who = "alice" | "bob";

const PARTY: Record<Who, { label: string; address: Address; storeName: string; peer: Who }> = {
  alice: { label: "Alice", address: { name: "alice", deviceId: 1 }, storeName: "lab-alice", peer: "bob" },
  bob: { label: "Bob", address: { name: "bob", deviceId: 1 }, storeName: "lab-bob", peer: "alice" },
};

interface Side {
  client: CryptoClient;
  hasSession: boolean;
  safetyNumber: string | null;
}

interface Exchange {
  n: number;
  from: Who;
  kind: "prekey" | "message";
  plaintextBytes: number;
  ciphertextBytes: number;
  decrypted: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function hex(bytes: Uint8Array, limit = bytes.length): string {
  return Array.from(bytes.slice(0, limit), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Sixty digits as twelve groups of five, the way a safety number is read out. */
function grouped(digits: string): string {
  return digits.match(/.{1,5}/g)?.join(" ") ?? digits;
}

function describe(error: unknown): string {
  if (error instanceof CryptoError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

/**
 * What the server will hold for a device in UP2, generated on the spot: a
 * signed prekey, a last-resort and a one-time Kyber prekey, a one-time EC
 * prekey. Only public halves leave the worker.
 */
async function publishBundle(owner: CryptoClient): Promise<PreKeyBundle> {
  const signedPreKey = await owner.generateSignedPreKey();
  await owner.generateKyberPreKeys(1, { lastResort: true });
  const [kyberPreKey] = await owner.generateKyberPreKeys(1);
  const [preKey] = await owner.generatePreKeys(1);
  if (!kyberPreKey || !preKey) throw new Error("the store returned no prekeys");
  return {
    address: owner.info.address,
    registrationId: owner.info.registrationId,
    identityKey: owner.info.identityKey,
    signedPreKey,
    kyberPreKey,
    preKey,
  };
}

function bundleBytes(bundle: PreKeyBundle): number {
  return (
    bundle.identityKey.length +
    bundle.signedPreKey.publicKey.length +
    bundle.signedPreKey.signature.length +
    bundle.kyberPreKey.publicKey.length +
    bundle.kyberPreKey.signature.length +
    (bundle.preKey?.publicKey.length ?? 0)
  );
}

async function inspect(client: CryptoClient, peer: Address): Promise<Side> {
  const hasSession = await client.hasSession(peer);
  const remoteIdentity = await client.remoteIdentity(peer);
  let safetyNumber: string | null = null;
  if (remoteIdentity) {
    const fingerprint = await client.fingerprint(
      encoder.encode(client.info.address.name),
      encoder.encode(peer.name),
      remoteIdentity,
    );
    safetyNumber = fingerprint.display;
  }
  return { client, hasSession, safetyNumber };
}

export default function CryptoLabPage() {
  const [sides, setSides] = React.useState<Record<Who, Side> | null>(null);
  const [status, setStatus] = React.useState("Starting two crypto workers…");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [exchanges, setExchanges] = React.useState<Exchange[]>([]);
  const [events, setEvents] = React.useState<string[]>([]);
  const [drafts, setDrafts] = React.useState<Record<Who, string>>({ alice: "Hello Bob", bob: "Hello Alice" });
  const [generation, setGeneration] = React.useState(0);
  const counter = React.useRef(0);

  const note = React.useCallback((line: string) => setEvents((previous) => [...previous, line]), []);

  // Open both stores. A reload lands here again and reads them back.
  React.useEffect(() => {
    let cancelled = false;
    const clients: CryptoClient[] = [];
    (async () => {
      try {
        const alice = await openCryptoStore({ storeName: PARTY.alice.storeName, address: PARTY.alice.address });
        clients.push(alice);
        const bob = await openCryptoStore({ storeName: PARTY.bob.storeName, address: PARTY.bob.address });
        clients.push(bob);
        if (cancelled) return;
        const next = {
          alice: await inspect(alice, PARTY.bob.address),
          bob: await inspect(bob, PARTY.alice.address),
        };
        if (cancelled) return;
        setSides(next);
        setStatus(
          alice.info.created
            ? "Two new identities, generated in WebAssembly and written to IndexedDB."
            : "Both identities were read back from IndexedDB.",
        );
        note(
          `${alice.info.created ? "created" : "restored"} Alice and Bob · libsignal ${alice.info.libsignal} · persistent storage ${
            alice.persisted ? "granted" : "not granted"
          }`,
        );
      } catch (caught) {
        if (!cancelled) {
          setError(describe(caught));
          setStatus("The crypto stores did not open.");
        }
      }
    })();
    return () => {
      cancelled = true;
      // Each worker finishes what it is doing, releases its lock, then ends.
      for (const client of clients) void client.close().catch(() => {});
    };
  }, [generation, note]);

  const refresh = React.useCallback(async (current: Record<Who, Side>) => {
    setSides({
      alice: await inspect(current.alice.client, PARTY.bob.address),
      bob: await inspect(current.bob.client, PARTY.alice.address),
    });
  }, []);

  /** `from` fetches `to`'s bundle (through the page, as through a server) and starts a session. */
  const handshake = React.useCallback(
    async (current: Record<Who, Side>, from: Who) => {
      const to = PARTY[from].peer;
      const bundle = await publishBundle(current[to].client);
      await current[from].client.processPreKeyBundle(bundle);
      note(
        `${PARTY[from].label} fetched ${PARTY[to].label}'s prekey bundle (${bundleBytes(bundle)} bytes of public keys and signatures, Kyber-1024 included) and ran PQXDH`,
      );
    },
    [note],
  );

  /** Encrypt in the sender's worker, hand the ciphertext across, decrypt in the receiver's. */
  const deliver = React.useCallback(
    async (current: Record<Who, Side>, from: Who, text: string): Promise<Exchange> => {
      const to = PARTY[from].peer;
      const sender = current[from].client;
      const receiver = current[to].client;
      if (!(await sender.hasSession(PARTY[to].address))) await handshake(current, from);
      const plaintext = encoder.encode(text);
      const ciphertext = await sender.encrypt(PARTY[to].address, plaintext);
      const decrypted = decoder.decode(await receiver.decrypt(PARTY[from].address, ciphertext));
      counter.current += 1;
      return {
        n: counter.current,
        from,
        kind: ciphertext.messageType === MESSAGE_TYPE.preKey ? "prekey" : "message",
        plaintextBytes: plaintext.length,
        ciphertextBytes: ciphertext.body.length,
        decrypted,
      };
    },
    [handshake],
  );

  const run = React.useCallback(
    async (work: (current: Record<Who, Side>) => Promise<void>) => {
      if (!sides || busy) return;
      setBusy(true);
      setError(null);
      try {
        await work(sides);
        await refresh(sides);
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setBusy(false);
      }
    },
    [sides, busy, refresh],
  );

  const send = (from: Who) =>
    run(async (current) => {
      const text = drafts[from].trim();
      if (!text) return;
      const exchange = await deliver(current, from, text);
      setExchanges((previous) => [...previous, exchange]);
    });

  const runHandshake = () =>
    run(async (current) => {
      await handshake(current, "alice");
    });

  const runTwenty = () =>
    run(async (current) => {
      const batch: Exchange[] = [];
      for (let i = 1; i <= 20; i++) {
        batch.push(await deliver(current, "alice", `Alice → Bob #${i}`));
        batch.push(await deliver(current, "bob", `Bob → Alice #${i}`));
      }
      setExchanges((previous) => [...previous, ...batch]);
      note("40 messages: 20 each way, interleaved, every one decrypted by the other side");
    });

  const reset = async () => {
    if (!sides || busy) return;
    setBusy(true);
    setError(null);
    try {
      await sides.alice.client.destroy();
      await sides.bob.client.destroy();
      setSides(null);
      setExchanges([]);
      setEvents([]);
      counter.current = 0;
      setStatus("Starting two crypto workers…");
      setGeneration((value) => value + 1);
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setBusy(false);
    }
  };

  const safetyMatch =
    sides?.alice.safetyNumber && sides.bob.safetyNumber
      ? sides.alice.safetyNumber === sides.bob.safetyNumber
      : null;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-4">
          <div>
            <div className="text-base font-semibold tracking-tight">Up · crypto lab</div>
            <div className="text-xs text-muted-foreground">
              The Signal Protocol in your browser: libsignal compiled to WebAssembly, in a Web Worker.
            </div>
          </div>
          <a
            href={SOURCE_URL}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-primary underline-offset-4 hover:underline"
            data-testid="source-link"
          >
            Source
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-6 py-8">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground" data-testid="status">
            {status}
          </p>
          {sides ? (
            <Badge variant={sides.alice.client.info.created ? "secondary" : "success"} data-testid="origin">
              {sides.alice.client.info.created ? "new identities" : "restored from IndexedDB"}
            </Badge>
          ) : null}
        </div>

        {error ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="error">
            {error}
          </p>
        ) : null}

        <div className="grid gap-4 md:grid-cols-2">
          {(["alice", "bob"] as const).map((who) => {
            const side = sides?.[who];
            const party = PARTY[who];
            return (
              <Card key={who} data-testid={`card-${who}`}>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between gap-2">
                    {party.label}
                    <Badge variant={side?.hasSession ? "success" : "outline"} data-testid={`session-${who}`}>
                      {side?.hasSession ? "session ready" : "no session"}
                    </Badge>
                  </CardTitle>
                  <CardDescription>
                    Store <code>{party.storeName}</code>, device {party.address.deviceId}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  <dl className="space-y-1">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Identity key</dt>
                      <dd className="font-mono text-xs" data-testid={`identity-${who}`}>
                        {side ? `${hex(side.client.info.identityKey, 12)}…` : "…"}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">Registration id</dt>
                      <dd className="font-mono text-xs">{side ? side.client.info.registrationId : "…"}</dd>
                    </div>
                  </dl>
                  <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void send(who);
                    }}
                  >
                    <Input
                      value={drafts[who]}
                      onChange={(event) => setDrafts((previous) => ({ ...previous, [who]: event.target.value }))}
                      aria-label={`Message from ${party.label}`}
                      data-testid={`draft-${who}`}
                    />
                    <Button type="submit" disabled={!sides || busy} data-testid={`send-${who}`}>
                      Send to {PARTY[party.peer].label}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            );
          })}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void runHandshake()} disabled={!sides || busy} data-testid="handshake">
            Run the handshake (Alice fetches Bob&apos;s bundle)
          </Button>
          <Button variant="outline" onClick={() => void runTwenty()} disabled={!sides || busy} data-testid="run-twenty">
            Send 20 messages each way
          </Button>
          <Button variant="ghost" onClick={() => void reset()} disabled={!sides || busy} data-testid="reset">
            Forget both identities
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between gap-2">
              Safety number
              {safetyMatch === null ? (
                <Badge variant="outline">after the first message</Badge>
              ) : (
                <Badge variant={safetyMatch ? "success" : "destructive"} data-testid="safety-match">
                  {safetyMatch ? "the same on both sides" : "MISMATCH"}
                </Badge>
              )}
            </CardTitle>
            <CardDescription>
              libsignal&apos;s fingerprint of the two identity keys, computed separately in each worker.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm md:grid-cols-2">
            {(["alice", "bob"] as const).map((who) => (
              <div key={who}>
                <div className="text-xs text-muted-foreground">{PARTY[who].label} sees</div>
                <div className="font-mono text-xs leading-relaxed" data-testid={`safety-${who}`}>
                  {sides?.[who].safetyNumber ? grouped(sides[who].safetyNumber) : "—"}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>What crossed the wire</CardTitle>
            <CardDescription>
              Each row was encrypted in one worker and decrypted in the other. The transcript lives in this page only;
              the keys are what survive a reload.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {exchanges.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
            ) : (
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-left text-sm" data-testid="exchanges">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-3 font-medium">#</th>
                      <th className="py-1 pr-3 font-medium">Direction</th>
                      <th className="py-1 pr-3 font-medium">Kind</th>
                      <th className="py-1 pr-3 font-medium">Plaintext</th>
                      <th className="py-1 pr-3 font-medium">Ciphertext</th>
                      <th className="py-1 font-medium">Decrypted on the other side</th>
                    </tr>
                  </thead>
                  <tbody>
                    {exchanges.map((exchange) => (
                      <tr key={exchange.n} className="border-t" data-testid="exchange" data-kind={exchange.kind}>
                        <td className="py-1 pr-3 font-mono text-xs">{exchange.n}</td>
                        <td className="py-1 pr-3">
                          {PARTY[exchange.from].label} → {PARTY[PARTY[exchange.from].peer].label}
                        </td>
                        <td className="py-1 pr-3">
                          <Badge variant={exchange.kind === "prekey" ? "warning" : "secondary"}>
                            {exchange.kind === "prekey" ? "prekey message" : "message"}
                          </Badge>
                        </td>
                        <td className="py-1 pr-3 font-mono text-xs">{exchange.plaintextBytes} B</td>
                        <td className="py-1 pr-3 font-mono text-xs">{exchange.ciphertextBytes} B</td>
                        <td className="py-1">{exchange.decrypted}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        {events.length > 0 ? (
          <ul className="space-y-1 text-xs text-muted-foreground" data-testid="events">
            {events.map((line, index) => (
              <li key={index}>· {line}</li>
            ))}
          </ul>
        ) : null}

        <footer className="border-t pt-4 text-xs text-muted-foreground">
          Up is free software under the GNU AGPL-3.0;{" "}
          <a href={SOURCE_URL} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            its source is public
          </a>
          . It uses libsignal (© Signal Messenger, LLC, AGPL-3.0). Up is not affiliated with or endorsed by Signal.
        </footer>
      </main>
    </div>
  );
}
