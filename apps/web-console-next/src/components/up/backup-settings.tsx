"use client";

import * as React from "react";
import { Download, Loader2, Upload, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { formatBytes } from "@/lib/up/attachments";
import {
  BackupError,
  PBKDF2_ITERATIONS,
  passphraseKey,
  readBackupStream,
  readPreamble,
  suggestPassphrase,
  writeBackup,
  type BackupRecord,
} from "@/lib/up/backup/format";
import { AttachmentAssembler } from "@/lib/up/backup/history";
import { useAttachmentCiphertext, useKeptMedia } from "./media/auto-load";
import { useMessenger } from "./messenger-provider";

/** The file the browser saves, or the phone hands to the share sheet. */
export function backupFileName(now = new Date()): string {
  return `Up-backup-${now.toISOString().slice(0, 10)}.upbackup`;
}

export const PASSPHRASE_MIN = 8;

/** Hands the file over: the share sheet where there is one (phones: Drive, iCloud, Files…), else a download. */
async function deliver(file: File): Promise<"shared" | "downloaded"> {
  const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
  if (typeof nav.share === "function" && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: file.name });
      return "shared";
    } catch (err) {
      // The person closed the sheet: offer the download instead.
      if ((err as Error)?.name !== "AbortError") throw err;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return "downloaded";
}

/**
 * Back up your chats (up-backup BK-2): the whole history, encrypted with a
 * passphrase you choose, as one file that goes wherever you send it. Up
 * keeps no copy; a forgotten passphrase can't be recovered.
 */
export function BackupPanel() {
  const { messenger } = useMessenger();
  const [passphrase, setPassphrase] = React.useState("");
  const [again, setAgain] = React.useState("");
  const [shown, setShown] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  // Photos and files inside the backup (up-media MD-7): off unless asked for.
  const [withMedia, setWithMedia] = React.useState(false);
  const [totals, setTotals] = React.useState<{ count: number; bytes: number } | null>(null);
  const [progress, setProgress] = React.useState<{ written: number; missing: number } | null>(null);
  const ciphertextOf = useAttachmentCiphertext();

  React.useEffect(() => {
    if (!withMedia || !messenger) return;
    let live = true;
    void messenger.backupAttachmentTotals().then((found) => live && setTotals(found));
    return () => {
      live = false;
    };
  }, [withMedia, messenger]);

  const ready = passphrase.length >= PASSPHRASE_MIN && passphrase === again && !!messenger;

  const backUp = async () => {
    if (!messenger || !ready) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await passphraseKey(passphrase, salt);
      // Each sealed piece (about a megabyte) becomes a Blob as it is made: the browser holds Blobs
      // outside the page's memory, on disk when they are large, so the backup is never in memory whole.
      const parts: Blob[] = [];
      let missing = 0;
      setProgress(withMedia ? { written: 0, missing: 0 } : null);
      const summary = await writeBackup(
        {
          key,
          kdf: "pbkdf2",
          salt,
          iterations: PBKDF2_ITERATIONS,
          header: { userId: messenger.userId, createdAt: new Date().toISOString(), app: "up", includesAttachments: withMedia },
        },
        messenger.backupHistory(
          withMedia
            ? {
                attachment: ciphertextOf,
                onAttachment: (now) => {
                  missing = now.missing;
                  setProgress({ written: now.written, missing: now.missing });
                },
              }
            : undefined,
        ),
        (piece) => {
          parts.push(new Blob([piece as BlobPart]));
        },
      );
      const file = new File(parts, backupFileName(), { type: "application/octet-stream" });
      const how = await deliver(file);
      const media = withMedia
        ? ` and ${(summary.attachments ?? 0).toLocaleString()} photos and files${
            missing ? ` (${missing.toLocaleString()} could not be fetched any more and were left out)` : ""
          }`
        : "";
      setDone(
        `${summary.messages.toLocaleString()} messages in ${summary.conversations.toLocaleString()} chats${media}, ${
          how === "shared" ? "shared" : "downloaded"
        } as “${file.name}” (${formatBytes(file.size)}).`,
      );
      setProgress(null);
      setPassphrase("");
      setAgain("");
    } catch (err) {
      setProblem(`The backup couldn't be made: ${(err as Error)?.message ?? "unknown error"}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="backup-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        Saves every chat on this device into one file, encrypted with a passphrase you choose. Send it to Google Drive, iCloud, Files or anywhere
        you like, and restore it on another device. Up keeps no copy, and <strong className="text-foreground">a lost passphrase can't be
        recovered</strong>. Unless you include them below, photos and files stay links to Up's copy, which is kept for a limited time.
      </p>
      <label className="flex items-start gap-3 rounded-lg border p-3">
        <Switch checked={withMedia} onCheckedChange={setWithMedia} disabled={busy} aria-label="Include photos and files" data-testid="backup-include-media" />
        <span className="min-w-0 text-sm">
          <span className="block font-medium">Include photos and files</span>
          <span className="block text-xs text-muted-foreground" data-testid="backup-media-size">
            {!withMedia
              ? "Photos, videos, voice notes and files go into the backup too, so a restore shows them even after Up's copy is gone. The file is larger."
              : totals === null
                ? "Adding them up…"
                : totals.count === 0
                  ? "There are none in your chats yet."
                  : `${totals.count.toLocaleString()} photos and files, about ${formatBytes(totals.bytes)} more. Any not on this device are downloaded first.`}
          </span>
        </span>
      </label>
      <div className="space-y-1.5">
        <Label htmlFor="backup-passphrase">Passphrase</Label>
        <div className="flex gap-2">
          <Input
            id="backup-passphrase"
            type={shown ? "text" : "password"}
            autoComplete="new-password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            data-testid="backup-passphrase"
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              const suggested = suggestPassphrase();
              setPassphrase(suggested);
              setAgain(suggested);
              setShown(true);
            }}
            data-testid="backup-suggest"
          >
            <Wand2 /> Suggest
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">At least {PASSPHRASE_MIN} characters. Write it down: you need it to restore.</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="backup-again">Passphrase again</Label>
        <Input
          id="backup-again"
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          data-testid="backup-again"
        />
        {again && again !== passphrase && <p className="text-xs text-destructive">The two don't match.</p>}
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive" data-testid="backup-problem">
          {problem}
        </p>
      )}
      {done && (
        <p className="text-sm" data-testid="backup-done">
          {done}
        </p>
      )}
      {busy && progress && (
        <p className="text-xs text-muted-foreground" role="status" data-testid="backup-progress">
          {progress.written.toLocaleString()}
          {totals ? ` of ${totals.count.toLocaleString()}` : ""} photos and files written…
        </p>
      )}
      <Button type="button" disabled={!ready || busy} onClick={() => void backUp()} data-testid="backup-start">
        {busy ? <Loader2 className="animate-spin" /> : <Download />} Back up chats
      </Button>
    </div>
  );
}

/**
 * Restore chats from a backup file (up-backup BK-3): pick the file (on a
 * phone the picker reaches Drive, iCloud and Files), type its passphrase.
 * What's missing is added; nothing here is replaced or deleted.
 */
export function RestorePanel() {
  const { messenger } = useMessenger();
  const [file, setFile] = React.useState<File | null>(null);
  const [passphrase, setPassphrase] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const kept = useKeptMedia();

  const restore = async () => {
    if (!messenger || !file) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    // Photos and files are put on this device as they are read (up-media MD-7); if the file turns
    // out damaged further on, they are taken off again, so nothing of a bad backup stays.
    const placed: string[] = [];
    try {
      const pre = readPreamble(new Uint8Array(await file.slice(0, 26).arrayBuffer()));
      if (pre.kdf !== "pbkdf2") throw new BackupError("not_a_backup", "This file is a device-to-device transfer, not a backup.");
      const key = await passphraseKey(passphrase, pre.salt, pre.iterations);
      const records: BackupRecord[] = [];
      const pieces = new AttachmentAssembler();
      // The file is read a piece at a time: only the history's text is held, never the photos.
      await readBackupStream(
        file,
        key,
        async (record) => {
          if (record.t !== "attachment") {
            records.push(record);
            return;
          }
          const whole = pieces.add(record.v);
          if (!whole) return;
          await kept.put(whole.id, whole.bytes);
          placed.push(whole.id);
        },
        (header) => {
          if (header.userId !== messenger.userId) throw new BackupError("not_a_backup", "This backup belongs to another Up account.");
        },
      );
      const outcome = await messenger.restoreBackup(records);
      setDone(
        `Restored ${outcome.messagesAdded.toLocaleString()} messages in ${outcome.conversationsAdded.toLocaleString()} new chats` +
          (placed.length ? `, with ${placed.length.toLocaleString()} photos and files` : "") +
          (outcome.skipped ? ` (${outcome.skipped.toLocaleString()} were already here).` : "."),
      );
      setPassphrase("");
    } catch (err) {
      await kept.delete(placed).catch(() => undefined);
      setProblem(err instanceof BackupError ? err.message : `The backup couldn't be restored: ${(err as Error)?.message ?? "unknown error"}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="restore-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        Bring chats back from a backup you made on this or another device. Chats and messages already here stay as they are; only what's missing
        is added.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="restore-file">Backup file</Label>
        <Input
          id="restore-file"
          type="file"
          accept=".upbackup,application/octet-stream"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setProblem(null);
            setDone(null);
          }}
          data-testid="restore-file"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="restore-passphrase">Its passphrase</Label>
        <Input
          id="restore-passphrase"
          type="password"
          autoComplete="off"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          data-testid="restore-passphrase"
        />
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive" data-testid="restore-problem">
          {problem}
        </p>
      )}
      {done && (
        <p className="text-sm" data-testid="restore-done">
          {done}
        </p>
      )}
      <Button type="button" disabled={!file || !passphrase || busy || !messenger} onClick={() => void restore()} data-testid="restore-start">
        {busy ? <Loader2 className="animate-spin" /> : <Upload />} Restore chats
      </Button>
    </div>
  );
}
