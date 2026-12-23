"use client";

import { t } from "@/lib/i18n";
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
          if (readPreamble(bytes).kdf !== "raw") throw new BackupError("not_a_backup", t("transfer.thatWasntATransferFromUp"));
          const opened = await readBackup(bytes, key);
          if (opened.header.userId !== messenger.userId) throw new BackupError("not_a_backup", t("transfer.thatCameFromAnotherUpAccount"));
          const outcome = await messenger.restoreBackup(opened.records);
          setDone(
            outcome.skipped
          ? t("transfer.movedSomeHere", { messages: outcome.messagesAdded, chats: outcome.conversationsAdded, skipped: outcome.skipped })
          : t("transfer.moved", { messages: outcome.messagesAdded, chats: outcome.conversationsAdded }),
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
            ? t("transfer.theCodeExpiredStartAgain")
            : t("transfer.couldNotBeMoved", { reason: (err as Error)?.message ?? t("common.unknownError") }),
      );
    } finally {
      setBusy(false);
    }
  };

  const qr = React.useMemo(() => (code ? encodeQr(new TextEncoder().encode(code)) : null), [code]);

  return (
    <div className="space-y-4" data-testid="receive-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        {t("transfer.onANewPhoneOrComputer")}
      </p>
      {code && qr ? (
        <div className="flex flex-col items-center gap-3">
          <svg
            viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`}
            className="h-52 w-52 rounded-lg bg-white p-1 shadow-sm"
            shapeRendering="crispEdges"
            role="img"
            aria-label={t("transfer.transferQrCode")}
            data-testid="receive-qr"
          >
            <path d={qrPath(qr)} fill="#000" />
          </svg>
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> {t("transfer.waitingForYourOtherDevice")}
          </p>
          <details className="w-full text-xs text-muted-foreground">
            <summary className="cursor-pointer">{t("transfer.cantScanCopyTheCodeInstead")}</summary>
            <code className="mt-2 block break-all rounded-md bg-up-row p-2 select-all" data-testid="receive-code">
              {code}
            </code>
          </details>
          <Button type="button" variant="ghost" size="sm" onClick={cancel} data-testid="receive-cancel">
            {t("common.cancel")}
          </Button>
        </div>
      ) : (
        <Button type="button" disabled={busy || !messenger} onClick={() => void start()} data-testid="receive-start">
          {busy ? <Loader2 className="animate-spin" /> : <QrCode />} {t("transfer.receiveChatsOnThisDevice")}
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
      setProblem(t("transfer.thatIsntACodeFromUps"));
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
      setDone(t("transfer.sentMessagesInChatsYourNew", { messages: summary.messages, chats: summary.conversations }));
    } catch (err) {
      const c = errorCode(err);
      setProblem(
        c === "not_found"
          ? t("transfer.thatCodeHasExpiredOrWas")
          : c === "transfer_too_large"
            ? t("transfer.thisHistoryIsTooLargeTo")
            : c === "transfer_already_sent"
              ? t("transfer.somethingWasAlreadySentToThat")
              : t("transfer.couldNotBeSent", { reason: (err as Error)?.message ?? t("common.unknownError") }),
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
      setProblem(t("transfer.youCanPasteTheCodeInstead", { problem: captureProblem("camera", error, upPlatform()) }));
    }
  };

  return (
    <div className="space-y-4" data-testid="send-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        {t("transfer.onThisYourOldDeviceScan")}
      </p>
      {scanning && <video ref={videoRef} className="w-full max-w-xs rounded-lg bg-black" muted playsInline data-testid="send-video" />}
      {canScan && !scanning && (
        <Button type="button" disabled={busy || !messenger} onClick={() => void scan()} data-testid="send-scan">
          <Camera /> {t("transfer.scanTheCode")}
        </Button>
      )}
      {scanning && (
        <Button type="button" variant="ghost" size="sm" onClick={stopCamera}>
          {t("transfer.stopTheCamera")}
        </Button>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="send-code">{canScan ? t("transfer.orPasteTheCode") : t("transfer.pasteTheCode")}</Label>
        <div className="flex gap-2">
          <Input id="send-code" value={text} onChange={(e) => setText(e.target.value)} placeholder="UPMOVE:…" autoComplete="off" data-testid="send-code" />
          <Button type="button" disabled={!text.trim() || busy || !messenger} onClick={() => void send(text)} data-testid="send-start">
            {busy ? <Loader2 className="animate-spin" /> : <Send />} {t("common.send")}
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
