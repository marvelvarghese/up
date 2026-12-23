import { dragHasFiles, droppedFiles, pastedFiles, type TransferItemLike, type TransferLike } from "@web-console-next/lib/up/media/incoming";

// up-media MD-2: what a paste or a drop brings to the preview.

const file = (name: string, type = "image/png") => new File([new Uint8Array([1, 2, 3])], name, { type });

const item = (value: File | string, options: { directory?: boolean } = {}): TransferItemLike =>
  typeof value === "string"
    ? { kind: "string", type: value, getAsFile: () => null }
    : { kind: "file", type: value.type, getAsFile: () => value, webkitGetAsEntry: () => ({ isDirectory: Boolean(options.directory) }) };

describe("MD-2 pasted and dropped files", () => {
  it("a copied picture is a file to send", () => {
    const shot = file("image.png");
    const data: TransferLike = { types: ["Files"], items: [item(shot)], files: [shot] };
    expect(pastedFiles(data)).toEqual([shot]);
  });

  it("a paste with plain text is a text paste, whatever picture came with it", () => {
    const rendering = file("image.png");
    const data: TransferLike = { types: ["text/plain", "text/html", "Files"], items: [item("text/plain"), item("text/html"), item(rendering)], files: [rendering] };
    expect(pastedFiles(data)).toEqual([]);
  });

  it("a picture copied from a web page (with markup but no plain text) is a file", () => {
    const picture = file("image.png");
    expect(pastedFiles({ types: ["text/html", "Files"], items: [item("text/html"), item(picture)], files: [picture] })).toEqual([picture]);
  });

  it("nothing to paste is nothing", () => {
    expect(pastedFiles(null)).toEqual([]);
    expect(pastedFiles({ types: [], items: [], files: [] })).toEqual([]);
  });

  it("a drag is of files only when the browser says Files", () => {
    expect(dragHasFiles({ types: ["Files"] })).toBe(true);
    expect(dragHasFiles({ types: ["text/uri-list", "text/plain"] })).toBe(false);
    expect(dragHasFiles(null)).toBe(false);
    expect(dragHasFiles({})).toBe(false);
  });

  it("a drop gives its files in order and leaves folders out", () => {
    const a = file("a.png");
    const b = file("b.pdf", "application/pdf");
    const folder = file("Holiday", "");
    const data: TransferLike = { types: ["Files"], items: [item(a), item(folder, { directory: true }), item(b)], files: [a, folder, b] };
    expect(droppedFiles(data)).toEqual([a, b]);
  });

  it("a drop without an item list falls back to its files; a dragged link is not a drop of files", () => {
    const a = file("a.png");
    expect(droppedFiles({ types: ["Files"], files: [a] })).toEqual([a]);
    expect(droppedFiles({ types: ["text/uri-list"], items: [item("text/uri-list")], files: [] })).toEqual([]);
  });
});
