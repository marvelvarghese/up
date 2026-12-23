"use client";

import { rich } from "@/lib/i18n/rich";
import { t } from "@/lib/i18n";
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
        t(how === "shared" ? "backup.madeShared" : "backup.madeDownloaded", { messages: summary.messages, chats: summary.conversations, file: file.name }),
      );
      setPassphrase("");
      setAgain("");
    } catch (err) {
      setProblem(t("backup.couldNotBeMade", { reason: (err as Error)?.message ?? t("common.unknownError") }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="backup-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        {rich("backup.about", { b: (words) => <strong className="text-foreground">{words}</strong> })}
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="backup-passphrase">{t("backup.passphrase")}</Label>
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
            <Wand2 /> {t("backup.suggest")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("backup.atLeastCharactersWriteItDown", { min: PASSPHRASE_MIN })}</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="backup-again">{t("backup.passphraseAgain")}</Label>
        <Input
          id="backup-again"
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          data-testid="backup-again"
        />
        {again && again !== passphrase && <p className="text-xs text-destructive">{t("backup.theTwoDontMatch")}</p>}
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
        {busy ? <Loader2 className="animate-spin" /> : <Download />} {t("backup.backUpChats")}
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
      if (pre.kdf !== "pbkdf2") throw new BackupError("not_a_backup", t("backup.thisFileIsADeviceTo"));
      const key = await passphraseKey(passphrase, pre.salt, pre.iterations);
      const opened = await readBackup(bytes, key);
      if (opened.header.userId !== messenger.userId) {
        throw new BackupError("not_a_backup", t("backup.thisBackupBelongsToAnotherUp"));
      }
      const outcome = await messenger.restoreBackup(opened.records);
      setDone(
        outcome.skipped
          ? t("backup.restoredSomeHere", { messages: outcome.messagesAdded, chats: outcome.conversationsAdded, skipped: outcome.skipped })
          : t("backup.restored", { messages: outcome.messagesAdded, chats: outcome.conversationsAdded }),
      );
      setPassphrase("");
    } catch (err) {
      setProblem(err instanceof BackupError ? err.message : t("backup.couldNotBeRestored", { reason: (err as Error)?.message ?? t("common.unknownError") }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="restore-panel">
      <p className="text-sm leading-relaxed text-muted-foreground">
        {t("backup.bringChatsBackFromABackup")}
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="restore-file">{t("backup.backupFile")}</Label>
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
        <Label htmlFor="restore-passphrase">{t("backup.itsPassphrase")}</Label>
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
        {busy ? <Loader2 className="animate-spin" /> : <Upload />} {t("backup.restoreChats")}
      </Button>
    </div>
  );
}
