/**
 * An attachment whose file is no longer on the server (up-actions AC-3/AC-4).
 *
 * A forward reuses the original upload (AC-3). When the original sender
 * deletes their message for everyone (AC-2), or it disappears on its timer,
 * their device deletes that upload, and a copy someone else forwarded can no
 * longer be fetched by anyone who had not opened it yet. That is not an
 * error to retry: the bubble says the file is no longer available.
 */
import { t } from "../../i18n";
export class AttachmentGone extends Error {
  constructor() {
    super("attachment_gone");
    this.name = "AttachmentGone";
  }
}

/** The error to throw for a failed download: `AttachmentGone` when the server says there is no such file. */
export function asGone(error: unknown): unknown {
  const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  return status === 404 || status === 410 ? new AttachmentGone() : error;
}

export function isGone(error: unknown): boolean {
  return error instanceof AttachmentGone;
}

export const goneText = () => t("actions.noLongerAvailable");
