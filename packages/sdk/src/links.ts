import type { LinkPreviewResponse } from "@saas/contracts/link-preview";
import type { BinaryResponse, RequestOptions, Transport } from "./transport.js";

/**
 * Link previews (up-media MD-5). The sender's device asks the edge what a
 * page calls itself, so the browser never contacts the linked site; the
 * preview then travels inside the encrypted message. The address goes in the
 * request's BODY: it is never part of a path or a query.
 */
export class LinksClient {
  constructor(private readonly transport: Transport) {}

  /** POST /v1/link-preview — the page's title, description, site and picture address; `preview: null` when there is nothing to show. `400 link_not_allowed` for an address the edge will not fetch. */
  preview(url: string, opts: RequestOptions = {}): Promise<LinkPreviewResponse> {
    return this.transport.request<LinkPreviewResponse>({ method: "POST", path: "/v1/link-preview", body: { url } }, opts);
  }

  /** POST /v1/link-preview/image — a page's picture as bytes (at most 2 MiB), for the device to shrink. `404 link_image_unavailable` when there is none. */
  image(url: string, opts: RequestOptions = {}): Promise<BinaryResponse> {
    return this.transport.requestBinary({ method: "POST", path: "/v1/link-preview/image", body: { url } }, opts);
  }
}
