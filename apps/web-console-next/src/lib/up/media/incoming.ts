/**
 * Files that arrive without the picker (up-media MD-2): pasted into the
 * composer, or dragged onto the chat. Pure functions over the parts of a
 * DataTransfer they read, so they are tested under Node.
 */

export interface TransferItemLike {
  kind: string;
  type: string;
  getAsFile(): File | null;
  /** Chromium, WebKit and Firefox all have it: tells a folder from a file. */
  webkitGetAsEntry?: () => { isDirectory: boolean } | null;
}

export interface TransferLike {
  types?: ArrayLike<string> | undefined;
  files?: ArrayLike<File> | undefined;
  items?: ArrayLike<TransferItemLike> | undefined;
}

/** True while what is being dragged is files (and not text or a link from a page). */
export function dragHasFiles(data: TransferLike | null | undefined): boolean {
  return Array.from(data?.types ?? []).includes("Files");
}

function filesOf(data: TransferLike): File[] {
  const items = Array.from(data.items ?? []);
  if (items.length > 0) {
    const out: File[] = [];
    for (const item of items) {
      if (item.kind !== "file") continue;
      // A folder has no bytes to send.
      if (item.webkitGetAsEntry?.()?.isDirectory) continue;
      const file = item.getAsFile();
      if (file) out.push(file);
    }
    return out;
  }
  return Array.from(data.files ?? []);
}

/**
 * What a paste brings to send. A paste that also has plain text is a text
 * paste: copying from a document or a spreadsheet puts a picture of the text
 * on the clipboard beside it, and that picture is not what the member means.
 */
export function pastedFiles(data: TransferLike | null | undefined): File[] {
  if (!data) return [];
  if (Array.from(data.types ?? []).includes("text/plain")) return [];
  return filesOf(data);
}

/** The files of a drop, folders left out. */
export function droppedFiles(data: TransferLike | null | undefined): File[] {
  if (!data || !dragHasFiles(data)) return [];
  return filesOf(data);
}
