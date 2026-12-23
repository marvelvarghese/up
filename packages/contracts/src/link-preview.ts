/**
 * Link previews (up-media MD-5).
 *
 * A preview is made by the SENDER's device and travels inside the encrypted
 * message; a recipient's device never contacts the linked site. The sender's
 * browser cannot fetch the page itself (the page's policy lets it talk to
 * the edge only, and a direct fetch would show the site the member's
 * address), so it asks the edge:
 *
 *   POST /v1/link-preview         { url }  ->  { preview: LinkPreviewPage | null }
 *   POST /v1/link-preview/image   { url }  ->  the picture's bytes (image/*)
 *
 * The address is in the BODY, never in the path or the query, so it is not
 * in a request line. The edge keeps nothing and logs no address.
 */

export const LINK_PREVIEW_LIMITS = {
  /** The longest address accepted. */
  maxUrlLength: 2048,
  /** Redirects followed, each one checked like the first address. */
  maxRedirects: 3,
  /** All the time a preview may take, redirects included. */
  timeoutMs: 5000,
  /** How much of a page is read looking for its title. */
  maxHtmlBytes: 512 * 1024,
  /** The largest picture handed to the device (which shrinks it to a thumbnail). */
  maxImageBytes: 2 * 1024 * 1024,
  maxTitleLength: 200,
  maxDescriptionLength: 400,
  maxSiteLength: 80,
} as const;

export const LINK_PREVIEW_ERROR_CODES = {
  /** 400: not an address the edge will fetch (not http(s), an address literal, a local name, a port other than 80 or 443…). */
  LINK_NOT_ALLOWED: "link_not_allowed",
  /** 404 on the image route: nothing usable there (not a picture, too large, unreachable). */
  LINK_IMAGE_UNAVAILABLE: "link_image_unavailable",
} as const;

export interface LinkPreviewRequest {
  url: string;
}

/** What the edge read from the page. Text only; lengths capped. */
export interface LinkPreviewPage {
  /** The address the title belongs to: the last one after redirects. */
  url: string;
  title: string;
  description?: string;
  /** The site's own name, or its host. */
  site?: string;
  /** The page's picture, as an absolute address that passed the same checks; fetch it through the image route. */
  imageUrl?: string;
}

export interface LinkPreviewResponse {
  /** Null: the address was acceptable but there is nothing to show (not a page, no title, unreachable). */
  preview: LinkPreviewPage | null;
}
