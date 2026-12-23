"use client";

import * as React from "react";
import { Camera, Loader2, QrCode, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BackupError, rawKey, readBackup, readPreamble, writeBackup } from "@/lib/up/backup/format";
import { formatTransferCode, newTransferKey, parseTransferCode, qrDetector } from "@/lib/up/backup/transfer";
import { captureProblem } from "@/lib/up/media/capture-errors";
import { upPlatform } from "@/lib/up/platform";
import { encodeQr, qrPath } from "@/lib/up/qr";
import { useSession } from "@/lib/session";
import { useMessenger } from "./messenger-provider";
import { useWorkspace } from "./workspace-context";

const POLL_MS = 2000;

function errorCode(err: unknown): string | null {
  const e = err as { code?: string; body?: { error?: { code?: string } }; status?: number };
  return e?.code ?? e?.body?.error?.code ?? null;
}

/**
 * Move chats between your own devices (up-backup BK-4). On the NEW device:
 * a QR code to show; the history arrives here once the old device sends it.
 */
export function ReceiveTransferPanel() {
  const { client } = useSession();
  const { org } = useWorkspace();
  const { messenger } = useMessenger();
  const [code, setCode] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const slotRef = React.useRef<string | null>(null);

  const cancel = React.useCallback(() => {
    const id = slotRef.current;
    slotRef.current = null;
    setCode(null);
    if (id) void client.messaging.cancelBackupTransfer(org.id, id).catch(() => {});
  }, [client, org.id]);

  React.useEffect(() => () => cancel(), [cancel]);

  const start = async () => {
    if (!messenger) return;
    setProblem(null);
    setDone(null);
    setBusy(true);
    try {
      const slot = await client.messaging.openBackupTransfer(org.id);
      const keyBytes = newTransferKey();
      slotRef.current = slot.id;
      setCode(formatTransferCode({ transferId: slot.id, key: keyBytes }));
      const key = await rawKey(keyBytes);
      const deadline = Date.parse(slot.expiresAt);
      while (slotRef.current === slot.id) {
        if (Date.now() > deadline) throw new Error("expired");
        let bytes: Uint8Array | null = null;
        try {
          bytes = new Uint8Array((await client.messaging.takeBackupTransfer(org.id, slot.id)).bytes!);
        } catch (err) {
          if (errorCode(err) !== "transfer_waiting") throw err;
        }
        if (bytes) {
          slotRef.current = null;
          setCode(null);
          if (readPreamble(bytes).kdf !== "raw") throw new BackupError("not_a_backup", "That wasn't a transfer from Up.");
          const opened = await readBackup(bytes, key);
          if (opened.header.userId !== messenger.userId) throw new BackupError("not_a_backup", "That came from another Up account.");
          const outcome = await messenger.restoreBackup(opened.records);
          setDone(
            `Moved ${outcome.messagesAdded.toLocaleString()} messages in ${outcome.conversationsAdded.toLocaleString()} new chats` +
              (outcome.skipped ? ` (${outcome.skipped.toLocaleString()} were already here).` : "."),
          );
          return;
        }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } catch (err) {
      cancel();
      setProblem(
        err instanceof BackupError
          ? err.message
          : (err as Error)?.message === "expired" || errorCode(err) === "not_found"
            ? "The code expired. Start again."
            : `The chats couldn't be moved: ${(err as Error)?.message ?? "unknown error"}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const qr = React.useMemo(() => (code ? encodeQr(new TextEncoder().encode(code)) : null), [code]);

  return (
    <div className="space-y-4" data-testid="receive-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        On a new phone or computer: show a code here, then on your old device open Settings → Chat backup → Send to my new device and scan it.
        Your chats travel encrypted with a key that only these two devices see; Up keeps nothing once they arrive.
      </p>
      {code && qr ? (
        <div className="flex flex-col items-center gap-3">
          <svg
            viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`}
            className="h-52 w-52 rounded-lg bg-white p-1 shadow-sm"
            shapeRendering="crispEdges"
            role="img"
            aria-label="Transfer QR code"
            data-testid="receive-qr"
          >
            <path d={qrPath(qr)} fill="#000" />
          </svg>
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Waiting for your other device…
          </p>
          <details className="w-full text-xs text-muted-foreground">
            <summary className="cursor-pointer">Can't scan? Copy the code instead</summary>
            <code className="mt-2 block break-all rounded-md bg-up-row p-2 select-all" data-testid="receive-code">
              {code}
            </code>
          </details>
          <Button type="button" variant="ghost" size="sm" onClick={cancel} data-testid="receive-cancel">
            Cancel
          </Button>
        </div>
      ) : (
        <Button type="button" disabled={busy || !messenger} onClick={() => void start()} data-testid="receive-start">
          {busy ? <Loader2 className="animate-spin" /> : <QrCode />} Receive chats on this device
        </Button>
      )}
      {problem && (
        <p role="alert" className="text-sm text-destructive" data-testid="receive-problem">
          {problem}
        </p>
      )}
      {done && (
        <p className="text-sm" data-testid="receive-done">
          {done}
        </p>
      )}
    </div>
  );
}

/** On the OLD device: scan (or paste) the new device's code; the history is sealed for it and sent. */
export function SendTransferPanel() {
  const { client } = useSession();
  const { org } = useWorkspace();
  const { messenger } = useMessenger();
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [scanning, setScanning] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const canScan = typeof window !== "undefined" && qrDetector() !== null && !!navigator.mediaDevices?.getUserMedia;

  const stopCamera = React.useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setScanning(false);
  }, []);
  React.useEffect(() => stopCamera, [stopCamera]);

  const send = async (raw: string) => {
    if (!messenger) return;
    const code = parseTransferCode(raw);
    if (!code) {
      setProblem("That isn't a code from Up's “Receive chats” screen.");
      return;
    }
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const parts: Uint8Array[] = [];
      const summary = await writeBackup(
        {
          key: await rawKey(code.key),
          kdf: "raw",
          salt: new Uint8Array(16),
          iterations: 0,
          header: { userId: messenger.userId, createdAt: new Date().toISOString(), app: "up", includesAttachments: false },
        },
        messenger.backupHistory(),
        (piece) => {
          parts.push(piece);
        },
      );
      const bytes = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
      await client.messaging.sendBackupTransfer(org.id, code.transferId, bytes);
      setText("");
      setDone(`Sent ${summary.messages.toLocaleString()} messages in ${summary.conversations.toLocaleString()} chats. Your new device is opening them.`);
    } catch (err) {
      const c = errorCode(err);
      setProblem(
        c === "not_found"
          ? "That code has expired or was used. Show a new one on the new device."
          : c === "transfer_too_large"
            ? "This history is too large to move this way. Make a backup file instead."
            : c === "transfer_already_sent"
              ? "Something was already sent to that code."
              : `The chats couldn't be sent: ${(err as Error)?.message ?? "unknown error"}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const scan = async () => {
    const detector = qrDetector();
    if (!detector) return;
    setProblem(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      setScanning(true);
      await new Promise((r) => setTimeout(r, 0));
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play();
      while (streamRef.current === stream) {
        const found = await detector.detect(video).catch(() => []);
        const hit = found.find((f) => parseTransferCode(f.rawValue));
        if (hit) {
          stopCamera();
          await send(hit.rawValue);
          return;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch (error) {
      stopCamera();
      setProblem(`${captureProblem("camera", error, upPlatform())} You can paste the code instead.`);
    }
  };

  return (
    <div className="space-y-4" data-testid="send-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        On this, your old device: scan the code your new device shows under “Receive chats on this device”.
      </p>
      {scanning && <video ref={videoRef} className="w-full max-w-xs rounded-lg bg-black" muted playsInline data-testid="send-video" />}
      {canScan && !scanning && (
        <Button type="button" disabled={busy || !messenger} onClick={() => void scan()} data-testid="send-scan">
          <Camera /> Scan the code
        </Button>
      )}
      {scanning && (
        <Button type="button" variant="ghost" size="sm" onClick={stopCamera}>
          Stop the camera
        </Button>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="send-code">{canScan ? "Or paste the code" : "Paste the code"}</Label>
        <div className="flex gap-2">
          <Input id="send-code" value={text} onChange={(e) => setText(e.target.value)} placeholder="UPMOVE:…" autoComplete="off" data-testid="send-code" />
          <Button type="button" disabled={!text.trim() || busy || !messenger} onClick={() => void send(text)} data-testid="send-start">
            {busy ? <Loader2 className="animate-spin" /> : <Send />} Send
          </Button>
        </div>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive" data-testid="send-problem">
          {problem}
        </p>
      )}
      {done && (
        <p className="text-sm" data-testid="send-done">
          {done}
        </p>
      )}
    </div>
  );
}
