"use client";

import * as React from "react";
import { Download, Loader2, Upload, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BackupError,
  PBKDF2_ITERATIONS,
  passphraseKey,
  readBackup,
  readPreamble,
  suggestPassphrase,
  writeBackup,
} from "@/lib/up/backup/format";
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

  const ready = passphrase.length >= PASSPHRASE_MIN && passphrase === again && !!messenger;

  const backUp = async () => {
    if (!messenger || !ready) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await passphraseKey(passphrase, salt);
      const parts: Uint8Array[] = [];
      const summary = await writeBackup(
        {
          key,
          kdf: "pbkdf2",
          salt,
          iterations: PBKDF2_ITERATIONS,
          header: { userId: messenger.userId, createdAt: new Date().toISOString(), app: "up", includesAttachments: false },
        },
        messenger.backupHistory(),
        (piece) => {
          parts.push(piece);
        },
      );
      const file = new File(parts as BlobPart[], backupFileName(), { type: "application/octet-stream" });
      const how = await deliver(file);
      setDone(
        `${summary.messages.toLocaleString()} messages in ${summary.conversations.toLocaleString()} chats, ${
          how === "shared" ? "shared" : "downloaded"
        } as “${file.name}”.`,
      );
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
        recovered</strong>. Photos and files stay links to Up's copy, which is kept for a limited time.
      </p>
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

  const restore = async () => {
    if (!messenger || !file) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pre = readPreamble(bytes);
      if (pre.kdf !== "pbkdf2") throw new BackupError("not_a_backup", "This file is a device-to-device transfer, not a backup.");
      const key = await passphraseKey(passphrase, pre.salt, pre.iterations);
      const opened = await readBackup(bytes, key);
      if (opened.header.userId !== messenger.userId) {
        throw new BackupError("not_a_backup", "This backup belongs to another Up account.");
      }
      const outcome = await messenger.restoreBackup(opened.records);
      setDone(
        `Restored ${outcome.messagesAdded.toLocaleString()} messages in ${outcome.conversationsAdded.toLocaleString()} new chats` +
          (outcome.skipped ? ` (${outcome.skipped.toLocaleString()} were already here).` : "."),
      );
      setPassphrase("");
    } catch (err) {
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
