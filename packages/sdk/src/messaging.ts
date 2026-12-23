import {
  MAILBOX_SUBPROTOCOL,
  MAILBOX_TICKET_SUBPROTOCOL_PREFIX,
  type AckEnvelopesResponse,
  type ApproveDeviceLinkRequest,
  type CreateDeviceLinkRequest,
  type CreateStatusRequest,
  type BackupTransferSlot,
  CreateAttachmentResponse,
  type CreateStatusResponse,
  type DeleteDeviceLinkResponse,
  type DeletePushSubscriptionResponse,
  type DeleteStatusResponse,
  type DeviceLinkResponse,
  type ListStatusResponse,
  type CallRelayCredentialsResponse,
  type PushConfigResponse,
  type PutPushSubscriptionRequest,
  type PutPushSubscriptionResponse,
  type StatusItemResponse,
  type ConversationResponse,
  type CreateConversationRequest,
  type ListConversationsResponse,
  type ListDevicesResponse,
  type PreKeyBundlesResponse,
  type PreKeyCountResponse,
  type RegisterDeviceRequest,
  type RegisterDeviceResponse,
  type ReplenishPreKeysRequest,
  type ReplenishPreKeysResponse,
  type RevokeDeviceResponse,
  type SendMessageRequest,
  type SendMessageResponse,
  type SocketTicketResponse,
  type UpdateConversationMembersRequest,
  type IssueMeshCredentialRequest,
  type MeshCredential,
  type OfflinePackResponse,
  type MeshBridgeRequest,
  type PutNativePushRequest,
  type PutNativePushResponse,
  type CreateReportRequest,
  type CreateReportResponse,
  type DeleteBlockResponse,
  type ListReportsResponse,
  type ResolveReportRequest,
  type ResolveReportResponse,
  type ListBlocksResponse,
  type ListConversationMutesResponse,
  type PutBlockResponse,
  type PutConversationMuteRequest,
  type PutConversationMuteResponse,
  type UpdateConversationRolesRequest,
  type ConversationInviteResponse,
  type GetConversationInviteResponse,
  type JoinConversationRequest,
  type MeshBridgeResponse,
} from "@saas/contracts/messaging";

import type { BinaryResponse, RequestOptions, Transport } from "./transport.js";

/**
 * Messaging resource client: devices, prekeys and prekey bundles;
 * conversations; sending; the device socket's ticket and acks.
 *
 * Backed by `apps/messaging-worker` via the api-edge `messaging-facade`. The
 * server is a key directory and a mailbox: every key that goes through this
 * client is a PUBLIC key (or a signature over one), and every message is
 * ciphertext, base64-encoded, produced by the crypto core in the browser.
 * Private keys and plaintext never leave it.
 *
 * Every call needs a session and membership of the workspace; device calls
 * also need the session's account to own the device, and conversation calls
 * need the account to be a current member of the conversation.
 */
export class MessagingClient {
  constructor(private readonly transport: Transport) {}

  // ── Status (UP7): end-to-end encrypted, gone after 24 hours ──
  //
  // The server stores and serves ciphertext only. Encrypt the item under a
  // fresh random key, post the ciphertext here, then send the key to every
  // member device as an ordinary envelope with `sendMessage`. The server
  // never sees the key and keeps no record of who viewed what.

  /**
   * POST /v1/organizations/:orgId/status — post one item. `409
   * status_limit_reached` at 30 live items; `403 author_device_invalid` when
   * `authorDeviceId` is not one of the caller's active devices here.
   */
  postStatus(orgId: string, body: CreateStatusRequest, opts: RequestOptions = {}): Promise<CreateStatusResponse> {
    return this.transport.request<CreateStatusResponse>(
      { method: "POST", path: `${base(orgId)}/status`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/status — every live item of every active member, newest first, without ciphertext. */
  listStatus(orgId: string, opts: RequestOptions = {}): Promise<ListStatusResponse> {
    return this.transport.request<ListStatusResponse>({ method: "GET", path: `${base(orgId)}/status` }, opts);
  }

  /** GET /v1/organizations/:orgId/status/:statusId — one live item with its ciphertext. */
  getStatus(orgId: string, statusId: string, opts: RequestOptions = {}): Promise<StatusItemResponse> {
    return this.transport.request<StatusItemResponse>(
      { method: "GET", path: `${base(orgId)}/status/${encodeURIComponent(statusId)}` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/attachments — store one attachment's
   * ciphertext (up-messenger UP5). The bytes are sealed in the browser; the
   * key never comes here. `413 attachment_too_large` over 25 MB, `503
   * attachments_unavailable` where the environment has no storage.
   */
  uploadAttachment(orgId: string, ciphertext: Uint8Array, opts: RequestOptions = {}): Promise<CreateAttachmentResponse> {
    return this.transport.request<CreateAttachmentResponse>(
      {
        method: "POST",
        path: `${base(orgId)}/attachments`,
        rawBody: { bytes: ciphertext, contentType: "application/octet-stream" },
      },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/backup-transfers — the new device opens a slot (up-backup BK-4). */
  openBackupTransfer(orgId: string, opts: RequestOptions = {}): Promise<BackupTransferSlot> {
    return this.transport.request<BackupTransferSlot>({ method: "POST", path: `${base(orgId)}/backup-transfers` }, opts);
  }

  /** PUT /v1/organizations/:orgId/backup-transfers/:id — the old device sends its sealed history, once. */
  sendBackupTransfer(orgId: string, transferId: string, ciphertext: Uint8Array, opts: RequestOptions = {}): Promise<{ sent: true; size: number }> {
    return this.transport.request<{ sent: true; size: number }>(
      {
        method: "PUT",
        path: `${base(orgId)}/backup-transfers/${encodeURIComponent(transferId)}`,
        rawBody: { bytes: ciphertext, contentType: "application/octet-stream" },
      },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/backup-transfers/:id — `409 transfer_waiting` until sent; then the bytes, once. */
  takeBackupTransfer(orgId: string, transferId: string, opts: RequestOptions = {}): Promise<BinaryResponse> {
    return this.transport.requestBinary({ path: `${base(orgId)}/backup-transfers/${encodeURIComponent(transferId)}` }, opts);
  }

  /** DELETE /v1/organizations/:orgId/backup-transfers/:id — either device cancels. */
  cancelBackupTransfer(orgId: string, transferId: string, opts: RequestOptions = {}): Promise<{ deleted: true }> {
    return this.transport.request<{ deleted: true }>(
      { method: "DELETE", path: `${base(orgId)}/backup-transfers/${encodeURIComponent(transferId)}` },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/attachments/:attachmentId — the ciphertext, as bytes. */
  getAttachment(orgId: string, attachmentId: string, opts: RequestOptions = {}): Promise<BinaryResponse> {
    return this.transport.requestBinary({ path: `${base(orgId)}/attachments/${encodeURIComponent(attachmentId)}` }, opts);
  }

  /**
   * DELETE /v1/organizations/:orgId/attachments/:attachmentId — its uploader
   * only (UP-20). Anyone else, and an attachment already gone, get `404`:
   * treat that as done.
   */
  deleteAttachment(orgId: string, attachmentId: string, opts: RequestOptions = {}): Promise<{ deleted: true }> {
    return this.transport.request<{ deleted: true }>(
      { method: "DELETE", path: `${base(orgId)}/attachments/${encodeURIComponent(attachmentId)}` },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/status/:statusId — the author only (403 for anyone else). */
  deleteStatus(orgId: string, statusId: string, opts: RequestOptions = {}): Promise<DeleteStatusResponse> {
    return this.transport.request<DeleteStatusResponse>(
      { method: "DELETE", path: `${base(orgId)}/status/${encodeURIComponent(statusId)}` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/devices
   *
   * Answers `409 identity_key_mismatch` when the member already has a device
   * with a different identity key, unless `body.replaceIdentity` is true.
   */
  registerDevice(
    orgId: string,
    body: RegisterDeviceRequest,
    opts: RequestOptions = {},
  ): Promise<RegisterDeviceResponse> {
    return this.transport.request<RegisterDeviceResponse>(
      { method: "POST", path: `${base(orgId)}/devices`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/devices — the caller's own active devices. */
  listDevices(orgId: string, opts: RequestOptions = {}): Promise<ListDevicesResponse> {
    return this.transport.request<ListDevicesResponse>({ method: "GET", path: `${base(orgId)}/devices` }, opts);
  }

  /** DELETE /v1/organizations/:orgId/devices/:deviceId */
  revokeDevice(orgId: string, deviceId: string, opts: RequestOptions = {}): Promise<RevokeDeviceResponse> {
    return this.transport.request<RevokeDeviceResponse>(
      { method: "DELETE", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}` },
      opts,
    );
  }

  // ── Device linking (UP4) ──────────────────────────────────

  /** POST /v1/organizations/:orgId/devices/links */
  createDeviceLink(
    orgId: string,
    body: CreateDeviceLinkRequest,
    opts: RequestOptions = {},
  ): Promise<DeviceLinkResponse> {
    return this.transport.request<DeviceLinkResponse>(
      { method: "POST", path: `${base(orgId)}/devices/links`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/devices/links/:code */
  getDeviceLink(orgId: string, code: string, opts: RequestOptions = {}): Promise<DeviceLinkResponse> {
    return this.transport.request<DeviceLinkResponse>(
      { method: "GET", path: `${base(orgId)}/devices/links/${encodeURIComponent(code)}` },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/devices/links/:code/approve */
  approveDeviceLink(
    orgId: string,
    code: string,
    body: ApproveDeviceLinkRequest,
    opts: RequestOptions = {},
  ): Promise<DeviceLinkResponse> {
    return this.transport.request<DeviceLinkResponse>(
      { method: "POST", path: `${base(orgId)}/devices/links/${encodeURIComponent(code)}/approve`, body },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/devices/links/:code */
  deleteDeviceLink(orgId: string, code: string, opts: RequestOptions = {}): Promise<DeleteDeviceLinkResponse> {
    return this.transport.request<DeleteDeviceLinkResponse>(
      { method: "DELETE", path: `${base(orgId)}/devices/links/${encodeURIComponent(code)}` },
      opts,
    );
  }

  /**
   * PUT /v1/organizations/:orgId/devices/:deviceId/prekeys
   *
   * Uploads more one-time keys and, when given, rotates the signed prekey and
   * the Kyber last-resort key. Answers with the counts after the upload.
   */
  replenishPreKeys(
    orgId: string,
    deviceId: string,
    body: ReplenishPreKeysRequest,
    opts: RequestOptions = {},
  ): Promise<ReplenishPreKeysResponse> {
    return this.transport.request<ReplenishPreKeysResponse>(
      { method: "PUT", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/prekeys`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/devices/:deviceId/prekeys/count */
  getPreKeyCount(orgId: string, deviceId: string, opts: RequestOptions = {}): Promise<PreKeyCountResponse> {
    return this.transport.request<PreKeyCountResponse>(
      { method: "GET", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/prekeys/count` },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/members/:userId/prekey-bundles
   *
   * `userId` is the member's subject id (`usr_…`, the members list's
   * `subjectId`). NOT IDEMPOTENT despite the verb: each call consumes one
   * one-time key of each kind per device, so call it only when a session has
   * to be started. Rate-limited to 60 a minute per account.
   */
  fetchPreKeyBundles(
    orgId: string,
    userId: string,
    opts: RequestOptions & {
      /**
       * Only when `userId` is the caller: the device that is asking
       * (`dev_…`). It is left out of the answer and none of its keys is
       * spent. This is how a device reaches the member's OTHER devices.
       */
      excludeDevice?: string;
    } = {},
  ): Promise<PreKeyBundlesResponse> {
    const { excludeDevice, ...rest } = opts;
    return this.transport.request<PreKeyBundlesResponse>(
      {
        method: "GET",
        path: `${base(orgId)}/members/${encodeURIComponent(userId)}/prekey-bundles`,
        ...(excludeDevice !== undefined ? { query: { excludeDevice } } : {}),
      },
      rest,
    );
  }

  // ── Conversations ─────────────────────────────────────────

  /**
   * POST /v1/organizations/:orgId/conversations
   *
   * `{ kind: "direct", userId }` is idempotent: the same two members always
   * get the same conversation. `{ kind: "group", userIds }` makes the caller
   * the group's admin.
   */
  createConversation(
    orgId: string,
    body: CreateConversationRequest,
    opts: RequestOptions = {},
  ): Promise<ConversationResponse> {
    return this.transport.request<ConversationResponse>(
      { method: "POST", path: `${base(orgId)}/conversations`, body },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/conversations
   *
   * One page of the caller's conversations, newest first, with their current
   * members. Pass the returned `cursor` back to get the next page; it is null
   * on the last one. The server has no last-message time to sort by: order
   * by latest activity from the browser's own store.
   */
  async listConversations(
    orgId: string,
    opts: RequestOptions & { limit?: number; cursor?: string } = {},
  ): Promise<ListConversationsResponse & { cursor: string | null }> {
    const { limit, cursor, ...rest } = opts;
    const { data, meta } = await this.transport.requestWithEnvelope<ListConversationsResponse>(
      { method: "GET", path: `${base(orgId)}/conversations`, query: { limit, cursor } },
      rest,
    );
    return { ...data, cursor: meta.cursor ?? null };
  }

  /** GET /v1/organizations/:orgId/conversations/:conversationId */
  getConversation(orgId: string, conversationId: string, opts: RequestOptions = {}): Promise<ConversationResponse> {
    return this.transport.request<ConversationResponse>(
      { method: "GET", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}` },
      opts,
    );
  }

  /**
   * PUT /v1/organizations/:orgId/conversations/:conversationId/members
   *
   * A group's admin adds and removes members; any member may put their own
   * id in `remove` to leave. Answers `409 direct_conversation_immutable` for
   * a direct conversation.
   */
  updateConversationMembers(
    orgId: string,
    conversationId: string,
    body: UpdateConversationMembersRequest,
    opts: RequestOptions = {},
  ): Promise<ConversationResponse> {
    return this.transport.request<ConversationResponse>(
      { method: "PUT", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/members`, body },
      opts,
    );
  }

  // ── Sending ───────────────────────────────────────────────

  /**
   * POST /v1/organizations/:orgId/conversations/:conversationId/messages
   *
   * One envelope per recipient device, and exactly the devices the server
   * expects: every active device of every current member, the sender's own
   * other devices included, `senderDeviceId` left out. Otherwise the call
   * rejects with code `device_list_mismatch` (409); `error.details` is a
   * `DeviceListMismatchDetails` with the list to encrypt to. Nothing was
   * stored: fetch bundles for the missing devices, drop the extra ones,
   * encrypt again and send again, WITH A NEW IDEMPOTENCY KEY (a repeated key
   * replays the stored 409).
   *
   * A `502 delivery_incomplete` means some mailboxes could not be reached;
   * send again. A device that already has the message sees a repeat its
   * ratchet rejects.
   */
  sendMessage(
    orgId: string,
    conversationId: string,
    body: SendMessageRequest,
    opts: RequestOptions = {},
  ): Promise<SendMessageResponse> {
    return this.transport.request<SendMessageResponse>(
      { method: "POST", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/messages`, body },
      opts,
    );
  }

  // ── The device socket ─────────────────────────────────────

  /**
   * POST /v1/organizations/:orgId/devices/:deviceId/socket-tickets
   *
   * A ticket good for one WebSocket connection within thirty seconds. Use it
   * at once with `socketProtocols`; never store it and never put it in a URL.
   */
  createSocketTicket(orgId: string, deviceId: string, opts: RequestOptions = {}): Promise<SocketTicketResponse> {
    return this.transport.request<SocketTicketResponse>(
      { method: "POST", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/socket-tickets` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/devices/:deviceId/acks
   *
   * Delete envelopes the device has processed. The same as an `ack` frame on
   * the socket. Unknown ids are ignored, so an ack can be repeated.
   */
  ackEnvelopes(orgId: string, deviceId: string, ids: string[], opts: RequestOptions = {}): Promise<AckEnvelopesResponse> {
    return this.transport.request<AckEnvelopesResponse>(
      { method: "POST", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/acks`, body: { ids } },
      opts,
    );
  }

  // ── Mesh (up-mesh MS-4) ───────────────────────────────────

  /** POST /v1/organizations/:orgId/devices/:deviceId/mesh-credential */
  issueMeshCredential(
    orgId: string,
    deviceId: string,
    body: IssueMeshCredentialRequest,
    opts: RequestOptions = {},
  ): Promise<MeshCredential> {
    return this.transport.request<MeshCredential>(
      { method: "POST", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/mesh-credential`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/mesh/offline-pack */
  getOfflinePack(orgId: string, opts: RequestOptions = {}): Promise<OfflinePackResponse> {
    return this.transport.request<OfflinePackResponse>({ method: "GET", path: `${base(orgId)}/mesh/offline-pack` }, opts);
  }

  /** POST /v1/organizations/:orgId/mesh/bridge (up-mesh MS-10): hand over envelopes the mesh carried for others. */
  bridgeMeshPackets(orgId: string, body: MeshBridgeRequest, opts: RequestOptions = {}): Promise<MeshBridgeResponse> {
    return this.transport.request<MeshBridgeResponse>({ method: "POST", path: `${base(orgId)}/mesh/bridge`, body }, opts);
  }

  /** PUT /v1/organizations/:orgId/conversations/:conversationId/mute (up-flow FL-2): mute for yourself until a time, "forever", or null to unmute. */
  putConversationMute(orgId: string, conversationId: string, body: PutConversationMuteRequest, opts: RequestOptions = {}): Promise<PutConversationMuteResponse> {
    return this.transport.request<PutConversationMuteResponse>(
      { method: "PUT", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/mute`, body },
      opts,
    );
  }

  /** PUT /v1/organizations/:orgId/blocks/:userId (up-safety SF-1): block a member, on all your devices. They are not told. */
  putBlock(orgId: string, userId: string, opts: RequestOptions = {}): Promise<PutBlockResponse> {
    return this.transport.request<PutBlockResponse>({ method: "PUT", path: `${base(orgId)}/blocks/${encodeURIComponent(userId)}` }, opts);
  }

  /** DELETE /v1/organizations/:orgId/blocks/:userId (up-safety SF-1): unblock. */
  deleteBlock(orgId: string, userId: string, opts: RequestOptions = {}): Promise<DeleteBlockResponse> {
    return this.transport.request<DeleteBlockResponse>({ method: "DELETE", path: `${base(orgId)}/blocks/${encodeURIComponent(userId)}` }, opts);
  }

  /** GET /v1/organizations/:orgId/blocks (up-safety SF-1): the people you have blocked. */
  listBlocks(orgId: string, opts: RequestOptions = {}): Promise<ListBlocksResponse> {
    return this.transport.request<ListBlocksResponse>({ method: "GET", path: `${base(orgId)}/blocks` }, opts);
  }

  /** POST /v1/organizations/:orgId/reports (up-safety SF-2): report a member to the workspace's owners. What you attach leaves end-to-end encryption. */
  createReport(orgId: string, body: CreateReportRequest, opts: RequestOptions = {}): Promise<CreateReportResponse> {
    return this.transport.request<CreateReportResponse>({ method: "POST", path: `${base(orgId)}/reports`, body }, opts);
  }

  /** GET /v1/organizations/:orgId/reports (up-safety SF-2): owners only; the workspace's reports, open ones first. */
  listReports(orgId: string, opts: RequestOptions = {}): Promise<ListReportsResponse> {
    return this.transport.request<ListReportsResponse>({ method: "GET", path: `${base(orgId)}/reports` }, opts);
  }

  /** PATCH /v1/organizations/:orgId/reports/:reportId (up-safety SF-2): owners only; dismiss an open report or mark it acted on. */
  resolveReport(orgId: string, reportId: string, body: ResolveReportRequest, opts: RequestOptions = {}): Promise<ResolveReportResponse> {
    return this.transport.request<ResolveReportResponse>(
      { method: "PATCH", path: `${base(orgId)}/reports/${encodeURIComponent(reportId)}`, body },
      opts,
    );
  }

  /** PUT /v1/organizations/:orgId/conversations/:conversationId/roles (up-groups GR-1): an admin makes members admins, or admins members; `409 last_admin` if none would be left. */
  updateConversationRoles(orgId: string, conversationId: string, body: UpdateConversationRolesRequest, opts: RequestOptions = {}): Promise<ConversationResponse> {
    return this.transport.request<ConversationResponse>(
      { method: "PUT", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/roles`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/conversations/:conversationId/invite (up-groups GR-3): the group's invite link, for an admin; `invite: null` when there is none. */
  getConversationInvite(orgId: string, conversationId: string, opts: RequestOptions = {}): Promise<GetConversationInviteResponse> {
    return this.transport.request<GetConversationInviteResponse>(
      { method: "GET", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/invite` },
      opts,
    );
  }

  /** PUT /v1/organizations/:orgId/conversations/:conversationId/invite (up-groups GR-3): make the link, or reset it (the old one stops working). */
  resetConversationInvite(orgId: string, conversationId: string, opts: RequestOptions = {}): Promise<ConversationInviteResponse> {
    return this.transport.request<ConversationInviteResponse>(
      { method: "PUT", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/invite`, body: {} },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/conversations/:conversationId/invite (up-groups GR-3): turn the link off. */
  deleteConversationInvite(orgId: string, conversationId: string, opts: RequestOptions = {}): Promise<{ removed: boolean }> {
    return this.transport.request<{ removed: boolean }>(
      { method: "DELETE", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/invite` },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/conversations/:conversationId/join (up-groups GR-3): join a group of your workspace with its invite link's token. */
  joinConversation(orgId: string, conversationId: string, body: JoinConversationRequest, opts: RequestOptions = {}): Promise<ConversationResponse> {
    return this.transport.request<ConversationResponse>(
      { method: "POST", path: `${base(orgId)}/conversations/${encodeURIComponent(conversationId)}/join`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/conversation-mutes (up-flow FL-2): your own mutes that have not ended. */
  listConversationMutes(orgId: string, opts: RequestOptions = {}): Promise<ListConversationMutesResponse> {
    return this.transport.request<ListConversationMutesResponse>({ method: "GET", path: `${base(orgId)}/conversation-mutes` }, opts);
  }

  /** PUT /v1/organizations/:orgId/devices/:deviceId/native-push (up-mesh MS-12): the app's APNs or FCM token. */
  putNativePush(orgId: string, deviceId: string, body: PutNativePushRequest, opts: RequestOptions = {}): Promise<PutNativePushResponse> {
    return this.transport.request<PutNativePushResponse>(
      { method: "PUT", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/native-push`, body },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/devices/:deviceId/native-push */
  deleteNativePush(orgId: string, deviceId: string, opts: RequestOptions = {}): Promise<{ removed: boolean }> {
    return this.transport.request<{ removed: boolean }>(
      { method: "DELETE", path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/native-push` },
      opts,
    );
  }

  // ── Calls (up-calls CL-1) ─────────────────────────────────

  /** POST /v1/organizations/:orgId/calls/relay-credentials: STUN, and short-lived TURN credentials when the environment has a relay. */
  createCallRelayCredentials(orgId: string, opts: RequestOptions = {}): Promise<CallRelayCredentialsResponse> {
    return this.transport.request<CallRelayCredentialsResponse>(
      { method: "POST", path: `${base(orgId)}/calls/relay-credentials` },
      opts,
    );
  }

  // ── Web Push (UP5) ────────────────────────────────────────

  /** GET /v1/organizations/:orgId/push/config */
  getPushConfig(orgId: string, opts: RequestOptions = {}): Promise<PushConfigResponse> {
    return this.transport.request<PushConfigResponse>(
      { method: "GET", path: `${base(orgId)}/push/config` },
      opts,
    );
  }

  /** PUT /v1/organizations/:orgId/devices/:deviceId/push-subscription */
  putPushSubscription(
    orgId: string,
    deviceId: string,
    body: PutPushSubscriptionRequest,
    opts: RequestOptions = {},
  ): Promise<PutPushSubscriptionResponse> {
    return this.transport.request<PutPushSubscriptionResponse>(
      {
        method: "PUT",
        path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/push-subscription`,
        body,
      },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/devices/:deviceId/push-subscription */
  deletePushSubscription(
    orgId: string,
    deviceId: string,
    opts: RequestOptions = {},
  ): Promise<DeletePushSubscriptionResponse> {
    return this.transport.request<DeletePushSubscriptionResponse>(
      {
        method: "DELETE",
        path: `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/push-subscription`,
      },
      opts,
    );
  }
}

/** The path of a device's socket, to append to the API's `wss://` origin. */
export function socketPath(orgId: string, deviceId: string): string {
  return `${base(orgId)}/devices/${encodeURIComponent(deviceId)}/socket`;
}

/**
 * The subprotocols to open a device's socket with:
 *
 *   new WebSocket(wssOrigin + socketPath(orgId, deviceId), socketProtocols(ticket))
 *
 * The server selects `up.v1`. The ticket rides in the second entry because a
 * browser cannot set an `Authorization` header on a WebSocket.
 */
export function socketProtocols(ticket: string): string[] {
  return [MAILBOX_SUBPROTOCOL, `${MAILBOX_TICKET_SUBPROTOCOL_PREFIX}${ticket}`];
}

function base(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}
