import {
  MAX_PREVIEW_PIXELS,
  declaredImageSize,
  firstWebLink,
  linkify,
  previewHost,
  previewImageDecodable,
  readLinkPreviewsPref,
  safeWebHref,
  shownSite,
  validateLinkPreview,
  writeLinkPreviewsPref,
  type LinkPreview,
} from "@web-console-next/lib/up/media/links";
import { decodePayload, encodePayload, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, settle, stopAll, thread } from "./chat-harness";

// up-media MD-5: what in a message's text is a link, and the preview a
// message carries. The route that makes previews is in
// tests/api-edge/src/link-preview.test.ts; the screens in
// e2e/media-links.spec.ts.

afterEach(() => stopAll());

const links = (text: string) => linkify(text).filter((s) => s.type === "link").map((s) => (s.type === "link" ? [s.kind, s.text, s.href] : []));

describe("MD-5 links in text", () => {
  it("finds web addresses, with or without a scheme, and leaves the sentence's punctuation out", () => {
    expect(links("See https://example.com/a?b=1#c, then www.example.org.")).toEqual([
      ["web", "https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
      ["web", "www.example.org", "https://www.example.org/"],
    ]);
    expect(links("(https://example.com/wiki/Harbour_(disambiguation))")).toEqual([
      ["web", "https://example.com/wiki/Harbour_(disambiguation)", "https://example.com/wiki/Harbour_(disambiguation)"],
    ]);
    expect(links("Is it http://example.com/x?! “https://example.com/y”")).toEqual([
      ["web", "http://example.com/x", "http://example.com/x"],
      ["web", "https://example.com/y", "https://example.com/y"],
    ]);
  });

  it("gives back exactly the text it was given", () => {
    for (const text of ["", "plain", "a https://example.com b", "mail asha@example.com or call +44 20 7946 0958.", "line\nhttps://example.com\nline", "🙂 www.example.com 🙂"]) {
      expect(linkify(text).map((s) => s.text).join("")).toBe(text);
    }
  });

  it("only ever makes http, https, mailto and tel targets", () => {
    const hostile = [
      "javascript:alert(1)",
      "JAVASCRIPT://example.com/%0aalert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "ftp://example.com/x",
      "blob:https://example.com/1",
      "intent://scan/#Intent;scheme=zxing;end",
      "<a href=\"https://example.com\">x</a>",
      "<img src=x onerror=alert(1)>",
      "https://user:pass@example.com/",
      "https://localhost/",
      "http://",
      "www.",
    ];
    for (const text of hostile) {
      for (const segment of linkify(`look ${text} here`)) {
        if (segment.type !== "link") continue;
        expect(segment.href).toMatch(/^(https?:\/\/[a-z0-9.-]+\.[a-z0-9-]+[/:?#]|mailto:|tel:)/i);
        expect(segment.href).not.toMatch(/javascript|data:|vbscript|file:|@.*@/i);
      }
    }
    expect(links("javascript:alert(1)")).toEqual([]);
    expect(links("https://user:pass@example.com/")).toEqual([]);
    // Markup is text: the address inside it is a link, the tag is not.
    expect(linkify('<a href="https://example.com">x</a>')[0]).toEqual({ type: "text", text: '<a href="' });
    expect(safeWebHref("javascript:alert(1)")).toBeNull();
    expect(safeWebHref("https://example.com")).toBe("https://example.com/");
  });

  it("finds email addresses and phone numbers, and does not take dates, times or version numbers for phones", () => {
    expect(links("Write to asha.rao+up@example.co.uk.")).toEqual([["email", "asha.rao+up@example.co.uk", "mailto:asha.rao+up@example.co.uk"]]);
    expect(links("Call +44 20 7946 0958 or (020) 7946-0958, ext 12.")).toEqual([
      ["phone", "+44 20 7946 0958", "tel:+442079460958"],
      ["phone", "(020) 7946-0958", "tel:02079460958"],
    ]);
    for (const text of ["on 2026-12-23 at 07:30", "23/12/2026 10:15", "version 1.2.3.4567890", "room 1234567", "£1,234,567.89", "id 12345", "3.14159265358979"]) {
      expect([text, links(text).filter(([kind]) => kind === "phone")]).toEqual([text, []]);
    }
    expect(links("me@localhost and @asha and a@b")).toEqual([]);
  });

  it("the first web address is the one a preview is made for", () => {
    expect(firstWebLink("mail a@example.com, then www.example.org and https://example.com")).toBe("https://www.example.org/");
    expect(firstWebLink("no links, +44 20 7946 0958")).toBeNull();
  });
});

describe("MD-5 the preview a message carries", () => {
  const jpeg = (size: number) => {
    const bytes = Buffer.alloc(size, 0x11);
    bytes.set([0xff, 0xd8, 0xff, 0xe0]);
    return bytes.toString("base64");
  };
  const preview: LinkPreview = {
    url: "https://example.com/story",
    title: "Harbour reopens",
    description: "The long wait is over.",
    site: "The Harbour Times",
    image: jpeg(9000),
  };

  it("travels inside the encrypted text payload", () => {
    const payload: TextPayload = {
      v: 1,
      kind: "text",
      id: "0123456789abcdef0123456789abcdef",
      conversationId: "cnv_0123456789abcdef0123456789abcdef",
      sentAt: "2026-12-23T00:00:00.000Z",
      body: "Look: https://example.com/story",
      preview,
    };
    expect(decodePayload(encodePayload(payload))).toEqual(payload);
  });

  it("is checked on the way in: a bad one is dropped and the message kept", () => {
    const base = { v: 1, kind: "text", id: "0123456789abcdef0123456789abcdef", conversationId: "cnv_0123456789abcdef0123456789abcdef", sentAt: "2026-12-23T00:00:00.000Z", body: "hi" };
    const bad = [
      { ...preview, url: "javascript:alert(1)" },
      { ...preview, url: "data:text/html,x" },
      { ...preview, url: "www.example.com" },
      { ...preview, url: "https://user:pass@example.com/" },
      { ...preview, url: `https://example.com/${"a".repeat(3000)}` },
      { ...preview, title: "" },
      { ...preview, title: "   " },
      { ...preview, title: 12 },
      { url: preview.url },
      "https://example.com",
      [],
      null,
    ];
    for (const value of bad) {
      const decoded = decodePayload(encodePayload({ ...base, preview: value } as unknown as TextPayload)) as TextPayload;
      expect(decoded.preview).toBeUndefined();
      expect(decoded.body).toBe("hi");
    }
  });

  it("is made safe to show: one line each, capped, no direction tricks, and only a small JPEG or WebP for a picture", () => {
    const checked = validateLinkPreview({
      url: "https://example.com/story",
      title: `Free\u202e gnp.exe\u0000\n\n  prize ${"t".repeat(400)}`,
      description: "d".repeat(900),
      site: "s".repeat(300),
      image: Buffer.from("<svg onload=alert(1)>").toString("base64"),
      extra: "ignored",
    })!;
    expect(checked.title.startsWith("Free gnp.exe prize t")).toBe(true);
    expect(checked.title).toHaveLength(200);
    expect(checked.description).toHaveLength(400);
    expect(checked.site).toHaveLength(80);
    expect(checked.image).toBeUndefined();
    expect(Object.keys(checked).sort()).toEqual(["description", "site", "title", "url"]);
    expect(validateLinkPreview({ ...preview, image: jpeg(17_000) })!.image).toBeUndefined();
    expect(validateLinkPreview(preview)).toEqual(preview);
    expect(previewHost("https://www.example.com/x")).toBe("example.com");
  });

  it("goes with the message to the recipient, and with a retry", async () => {
    const server = new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    ]);
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    const sent = await asha.messenger.sendText(conv.id, "Look: https://example.com/story", { preview });
    expect(sent.preview).toEqual(preview);
    // A preview the sender's own code got wrong is not sent at all.
    const plain = await asha.messenger.sendText(conv.id, "And https://example.org", { preview: { url: "javascript:alert(1)", title: "x" } });
    expect(plain.preview).toBeUndefined();
    await settle([asha, ben]);
    const received = await thread(ben, conv.id);
    expect(received.map((m) => m.preview)).toEqual([preview, undefined]);
    expect(received[0]!.body).toBe("Look: https://example.com/story");
  });
});

describe("MD-5 what a card says about where a link goes", () => {
  it("shows a site's name, never a name that reads as some other host", () => {
    const url = "https://news.example.com/story";
    expect(shownSite({ url, site: "The Harbour Times" })).toBe("The Harbour Times");
    expect(shownSite({ url, site: "Harbour Times, Ltd." })).toBe("Harbour Times, Ltd.");
    // Its own host again adds nothing.
    for (const site of ["news.example.com", "www.news.example.com", "NEWS.EXAMPLE.COM", "https://news.example.com/"]) expect([site, shownSite({ url, site })]).toEqual([site, undefined]);
    // A claim to be somewhere else: dropped, and the card shows the real host alone.
    for (const site of ["paypal.com", "www.paypal.com", "PayPal.com", "accounts.google.com", "https://paypal.com", "paypal.com/signin", "secure-login.bank.co.uk", "user@paypal.com", "paypal.com:443", "xn--pypal-4ve.com"]) {
      expect([site, shownSite({ url, site })]).toEqual([site, undefined]);
    }
    expect(shownSite({ url })).toBeUndefined();
    expect(shownSite({ url, site: "   " })).toBeUndefined();
  });
});

describe("MD-5 a page's picture is measured before it is opened", () => {
  const png = (width: number, height: number) => {
    const b = new Uint8Array(33);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, width);
    new DataView(b.buffer).setUint32(20, height);
    return b;
  };
  const jpeg = (width: number, height: number) =>
    new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0]);
  const gif = (width: number, height: number) => new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, width & 0xff, width >> 8, height & 0xff, height >> 8, 0, 0, 0]);
  const webpX = (width: number, height: number) => {
    const b = new Uint8Array(30);
    b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0]);
    const w = width - 1;
    const h = height - 1;
    b.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 24);
    return b;
  };

  it("reads the size a PNG, JPEG, GIF or WebP declares, without decoding it", () => {
    expect(declaredImageSize(png(1200, 630))).toEqual({ width: 1200, height: 630 });
    expect(declaredImageSize(jpeg(1200, 630))).toEqual({ width: 1200, height: 630 });
    expect(declaredImageSize(gif(480, 270))).toEqual({ width: 480, height: 270 });
    expect(declaredImageSize(webpX(1600, 900))).toEqual({ width: 1600, height: 900 });
    for (const junk of [new Uint8Array(0), new Uint8Array(40), new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]) {
      expect(declaredImageSize(junk)).toBeNull();
    }
  });

  it("a small file that declares an enormous picture is not opened; nor is one whose size cannot be read", () => {
    expect(MAX_PREVIEW_PIXELS).toBe(24_000_000);
    expect(previewImageDecodable(png(1200, 630))).toBe(true);
    expect(previewImageDecodable(jpeg(4000, 6000))).toBe(true); // 24 megapixels exactly
    // Each of these fits in a few bytes and would take gigabytes to decode.
    for (const bomb of [png(50_000, 50_000), png(0xffffffff, 0xffffffff), png(4001, 6000), jpeg(65_535, 65_535), gif(65_535, 65_535), webpX(16_777_216, 16_777_216)]) {
      expect(previewImageDecodable(bomb)).toBe(false);
    }
    expect(previewImageDecodable(png(0, 100))).toBe(false);
    expect(previewImageDecodable(new Uint8Array(64))).toBe(false);
    // A 2 MiB file (the most the edge hands on) is judged by its first bytes alone.
    const large = new Uint8Array(2 * 1024 * 1024);
    large.set(png(60_000, 60_000));
    const started = performance.now();
    expect(previewImageDecodable(large)).toBe(false);
    expect(performance.now() - started).toBeLessThan(20);
  });
});

describe("MD-5 the switch", () => {
  it("is off until turned on, per account, and stays off when storage throws", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    expect(readLinkPreviewsPref("usr_a", storage)).toBe(false);
    writeLinkPreviewsPref("usr_a", true, storage);
    expect(readLinkPreviewsPref("usr_a", storage)).toBe(true);
    expect(readLinkPreviewsPref("usr_b", storage)).toBe(false);
    writeLinkPreviewsPref("usr_a", false, storage);
    expect(readLinkPreviewsPref("usr_a", storage)).toBe(false);
    // Anything but a clear "on" is off.
    kept.set("up.link-previews.usr_c", "yes");
    expect(readLinkPreviewsPref("usr_c", storage)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readLinkPreviewsPref("usr_a", broken)).toBe(false);
    expect(() => writeLinkPreviewsPref("usr_a", false, broken)).not.toThrow();
  });
});
