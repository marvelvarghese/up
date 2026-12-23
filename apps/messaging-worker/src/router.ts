import { handleCancelTransfer, handleFillTransfer, handleOpenTransfer, handleTakeTransfer } from "./handlers/backup-transfers.js";
import { emitMetric, sendOutcome } from "./metrics.js";
import type { Env } from "./env.js";
import { handleHealth } from "./handlers/health.js";
import { handleRegisterDevice } from "./handlers/register-device.js";
import { handleListDevices } from "./handlers/list-devices.js";
import { handleRevokeDevice } from "./handlers/revoke-device.js";
import { handleReplenishPreKeys } from "./handlers/replenish-prekeys.js";
import { handlePreKeyCount } from "./handlers/prekey-count.js";
import { handlePreKeyBundles } from "./handlers/prekey-bundles.js";
import {
  handleCreateConversation,
  handleGetConversation,
  handleListConversations,
  handleUpdateConversationMembers,
} from "./handlers/conversations.js";
import { handleDeleteMyMessagingData } from "./handlers/account.js";
import { handleSendMessage } from "./handlers/send-message.js";
import { handleAckEnvelopes, handleCreateSocketTicket, handleOpenSocket } from "./handlers/device-socket.js";
import {
  handleApproveDeviceLink,
  handleCreateDeviceLink,
  handleDeleteDeviceLink,
  handleGetDeviceLink,
} from "./handlers/device-links.js";
import { handleCreateStatus, handleDeleteStatus, handleGetStatus, handleListStatus } from "./handlers/status.js";
import {
  handleDeletePushSubscription,
  handleGetPushConfig,
  handlePutPushSubscription,
} from "./handlers/push.js";
import { handleCreateAttachment, handleDeleteAttachment, handleGetAttachment } from "./handlers/attachments.js";
import { handleIssueMeshCredential, handleOfflinePack } from "./handlers/mesh.js";
import { handleMeshBridge } from "./handlers/mesh-bridge.js";
import { handleMemberRemoved } from "./handlers/member-removed.js";
import { handleDeleteNativePush, handlePutNativePush } from "./handlers/native-push.js";
import { handleListConversationMutes, handlePutConversationMute } from "./handlers/mutes.js";
import { handleDeleteBlock, handleListBlocks, handlePutBlock } from "./handlers/blocks.js";
import { handleCreateReport, handleListReports, handleResolveReport, parseReportPublicId } from "./handlers/reports.js";
import { handleUpdateConversationRoles } from "./handlers/roles.js";
import { handleCallRelayCredentials } from "./handlers/calls.js";
import { handleDeleteConversationInvite, handleGetConversationInvite, handleJoinConversation, handlePutConversationInvite } from "./handlers/invites.js";
import { errorResponse, notFound, methodNotAllowed } from "./http.js";
import {
  generateRequestId,
  isAttachmentPublicId,
  isSubjectId,
  parseConversationPublicId,
  parseDevicePublicId,
  parseOrgPublicId,
  parseStatusPublicId,
} from "./ids.js";

const REQUEST_ID_RE = /^[\w-]{1,128}$/;

export interface ActorContext {
  subjectId: string;
  subjectType: string;
}

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

/** The actor api-edge resolved from the session and forwarded as headers.
 *  This Worker is reachable only over a service binding, so the headers are
 *  the edge's word, not the browser's. */
function resolveActor(request: Request): ActorContext | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType };
}

// ── Route patterns ──────────────────────────────────────────
const DEVICES_RE = /^\/v1\/organizations\/([^/]+)\/devices$/;
/** The caller's own messaging data, every workspace: account deletion (LN-4). */
const MY_MESSAGING_DATA_RE = /^\/v1\/me\/messaging-data$/;
const DEVICE_LINKS_RE = /^\/v1\/organizations\/([^/]+)\/devices\/links$/;
const DEVICE_LINK_RE = /^\/v1\/organizations\/([^/]+)\/devices\/links\/([^/]+)$/;
const DEVICE_LINK_APPROVE_RE = /^\/v1\/organizations\/([^/]+)\/devices\/links\/([^/]+)\/approve$/;
const DEVICE_RE = /^\/v1\/organizations\/([^/]+)\/devices\/([^/]+)$/;
const DEVICE_PREKEYS_RE = /^\/v1\/organizations\/([^/]+)\/devices\/([^/]+)\/prekeys$/;
const DEVICE_PREKEY_COUNT_RE = /^\/v1\/organizations\/([^/]+)\/devices\/([^/]+)\/prekeys\/count$/;
const DEVICE_SUB_RE = /^\/v1\/organizations\/([^/]+)\/devices\/([^/]+)\/(socket|socket-tickets|acks|push-subscription|mesh-credential|native-push)$/;
const PUSH_CONFIG_RE = /^\/v1\/organizations\/([^/]+)\/push\/config$/;
// Mesh (up-mesh MS-4): the offline pack. The credential is a DEVICE_SUB_RE route.
const MESH_PACK_RE = /^\/v1\/organizations\/([^/]+)\/mesh\/offline-pack$/;
const MESH_BRIDGE_RE = /^\/v1\/organizations\/([^/]+)\/mesh\/bridge$/;
const MEMBER_BUNDLES_RE = /^\/v1\/organizations\/([^/]+)\/members\/([^/]+)\/prekey-bundles$/;
const CONVERSATIONS_RE = /^\/v1\/organizations\/([^/]+)\/conversations$/;
const CONVERSATION_RE = /^\/v1\/organizations\/([^/]+)\/conversations\/([^/]+)$/;
const CONVERSATION_SUB_RE = /^\/v1\/organizations\/([^/]+)\/conversations\/([^/]+)\/(members|messages)$/;
// Muted conversations (up-flow FL-2): a member's own mutes.
const CONVERSATION_MUTE_RE = /^\/v1\/organizations\/([^/]+)\/conversations\/([^/]+)\/mute$/;
const CONVERSATION_MUTES_RE = /^\/v1\/organizations\/([^/]+)\/conversation-mutes$/;
// Blocked people (up-safety SF-1): a member's own block list.
const BLOCK_RE = /^\/v1\/organizations\/([^/]+)\/blocks\/([^/]+)$/;
const BLOCKS_RE = /^\/v1\/organizations\/([^/]+)\/blocks$/;
// Reports (up-safety SF-2): a member reports another to the workspace's owners; owners review.
const REPORTS_RE = /^\/v1\/organizations\/([^/]+)\/reports$/;
const REPORT_RE = /^\/v1\/organizations\/([^/]+)\/reports\/([^/]+)$/;
// Group roles (up-groups GR-1): who a group's admins are.
const CONVERSATION_ROLES_RE = /^\/v1\/organizations\/([^/]+)\/conversations\/([^/]+)\/roles$/;
// Calls (up-calls CL-1): short-lived credentials for the media relay.
const CALL_RELAY_RE = /^\/v1\/organizations\/([^/]+)\/calls\/relay-credentials$/;
// Group invite links (up-groups GR-3): an admin's link, and joining with it.
const CONVERSATION_INVITE_RE = /^\/v1\/organizations\/([^/]+)\/conversations\/([^/]+)\/invite$/;
const CONVERSATION_JOIN_RE = /^\/v1\/organizations\/([^/]+)\/conversations\/([^/]+)\/join$/;
// Status (UP7): updates that disappear after 24 hours.
const STATUS_RE = /^\/v1\/organizations\/([^/]+)\/status$/;
const STATUS_ITEM_RE = /^\/v1\/organizations\/([^/]+)\/status\/([^/]+)$/;
// Attachments (UP5): encrypted images, files and voice notes in R2.
const ATTACHMENTS_RE = /^\/v1\/organizations\/([^/]+)\/attachments$/;
const ATTACHMENT_RE = /^\/v1\/organizations\/([^/]+)\/attachments\/([^/]+)$/;
// Backup transfer (up-backup BK-4): one person's two devices, by QR code.
const TRANSFERS_RE = /^\/v1\/organizations\/([^/]+)\/backup-transfers$/;
const TRANSFER_RE = /^\/v1\/organizations\/([^/]+)\/backup-transfers\/([^/]+)$/;

// Internal (HD-8): membership-worker says a person's membership has ended.
// api-edge forwards no path under /v1/internal/.
const INTERNAL_MEMBER_REMOVED_RE = /^\/v1\/internal\/organizations\/([^/]+)\/members\/([^/]+)\/removed$/;

type Matched =
  | { route: "devices"; orgId: string }
  | { route: "device-links"; orgId: string }
  | { route: "device-link"; orgId: string; code: string }
  | { route: "device-link-approve"; orgId: string; code: string }
  | { route: "device"; orgId: string; deviceId: string }
  | { route: "prekeys"; orgId: string; deviceId: string }
  | { route: "prekey-count"; orgId: string; deviceId: string }
  | { route: "socket" | "socket-tickets" | "acks" | "push-subscription" | "mesh-credential" | "native-push"; orgId: string; deviceId: string }
  | { route: "mesh-pack"; orgId: string }
  | { route: "mesh-bridge"; orgId: string }
  | { route: "push-config"; orgId: string }
  | { route: "bundles"; orgId: string; userId: string }
  | { route: "conversations"; orgId: string }
  | { route: "conversation"; orgId: string; conversationId: string }
  | { route: "conversation-members" | "conversation-messages"; orgId: string; conversationId: string }
  | { route: "conversation-mute"; orgId: string; conversationId: string }
  | { route: "conversation-mutes"; orgId: string }
  | { route: "block"; orgId: string; userId: string }
  | { route: "blocks"; orgId: string }
  | { route: "reports"; orgId: string }
  | { route: "report"; orgId: string; reportId: string }
  | { route: "conversation-roles"; orgId: string; conversationId: string }
  | { route: "call-relay"; orgId: string }
  | { route: "conversation-invite" | "conversation-join"; orgId: string; conversationId: string }
  | { route: "status"; orgId: string }
  | { route: "status-item"; orgId: string; statusId: string }
  | { route: "attachments"; orgId: string }
  | { route: "attachment"; orgId: string; attachmentId: string }
  | { route: "transfers"; orgId: string }
  | { route: "transfer"; orgId: string; transferId: string }
  | { route: "internal-member-removed"; orgId: string; userId: string }
  | { route: "my-messaging-data" };

/** `undefined`: no messaging route has this shape. `null`: the shape matched
 *  but an id in it is not one, which is a 404 like any unknown resource. */
function matchRoute(pathname: string): Matched | null | undefined {
  if (MY_MESSAGING_DATA_RE.test(pathname)) return { route: "my-messaging-data" };

  const internal = pathname.match(INTERNAL_MEMBER_REMOVED_RE);
  if (internal) {
    const orgId = parseOrgPublicId(internal[1]!);
    const userId = internal[2]!;
    return orgId && isSubjectId(userId) ? { route: "internal-member-removed", orgId, userId } : null;
  }

  let t = pathname.match(TRANSFERS_RE);
  if (t) {
    const orgId = parseOrgPublicId(t[1]!);
    return orgId ? { route: "transfers", orgId } : null;
  }
  t = pathname.match(TRANSFER_RE);
  if (t) {
    const orgId = parseOrgPublicId(t[1]!);
    return orgId ? { route: "transfer", orgId, transferId: decodeURIComponent(t[2]!) } : null;
  }

  let m = pathname.match(DEVICES_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "devices", orgId } : null;
  }

  m = pathname.match(DEVICE_LINKS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "device-links", orgId } : null;
  }

  m = pathname.match(DEVICE_LINK_APPROVE_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "device-link-approve", orgId, code: decodeURIComponent(m[2]!) } : null;
  }

  m = pathname.match(DEVICE_LINK_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "device-link", orgId, code: decodeURIComponent(m[2]!) } : null;
  }

  m = pathname.match(DEVICE_PREKEY_COUNT_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const deviceId = parseDevicePublicId(m[2]!);
    return orgId && deviceId ? { route: "prekey-count", orgId, deviceId } : null;
  }

  m = pathname.match(DEVICE_PREKEYS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const deviceId = parseDevicePublicId(m[2]!);
    return orgId && deviceId ? { route: "prekeys", orgId, deviceId } : null;
  }

  m = pathname.match(DEVICE_SUB_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const deviceId = parseDevicePublicId(m[2]!);
    const route = m[3] as "socket" | "socket-tickets" | "acks" | "push-subscription" | "mesh-credential" | "native-push";
    return orgId && deviceId ? { route, orgId, deviceId } : null;
  }

  m = pathname.match(PUSH_CONFIG_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "push-config", orgId } : null;
  }

  m = pathname.match(MESH_PACK_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "mesh-pack", orgId } : null;
  }

  m = pathname.match(MESH_BRIDGE_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "mesh-bridge", orgId } : null;
  }

  m = pathname.match(CONVERSATIONS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "conversations", orgId } : null;
  }

  m = pathname.match(CONVERSATION_SUB_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const conversationId = parseConversationPublicId(m[2]!);
    const route = m[3] === "members" ? "conversation-members" : "conversation-messages";
    return orgId && conversationId ? { route, orgId, conversationId } : null;
  }

  m = pathname.match(CONVERSATION_MUTE_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const conversationId = parseConversationPublicId(m[2]!);
    return orgId && conversationId ? { route: "conversation-mute", orgId, conversationId } : null;
  }

  m = pathname.match(CONVERSATION_ROLES_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const conversationId = parseConversationPublicId(m[2]!);
    return orgId && conversationId ? { route: "conversation-roles", orgId, conversationId } : null;
  }

  m = pathname.match(CONVERSATION_INVITE_RE) ?? pathname.match(CONVERSATION_JOIN_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const conversationId = parseConversationPublicId(m[2]!);
    const route = pathname.endsWith("/invite") ? ("conversation-invite" as const) : ("conversation-join" as const);
    return orgId && conversationId ? { route, orgId, conversationId } : null;
  }

  m = pathname.match(CONVERSATION_MUTES_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "conversation-mutes", orgId } : null;
  }

  m = pathname.match(BLOCK_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const userId = m[2]!;
    return orgId && isSubjectId(userId) ? { route: "block", orgId, userId } : null;
  }

  m = pathname.match(BLOCKS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "blocks", orgId } : null;
  }

  m = pathname.match(REPORTS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "reports", orgId } : null;
  }

  m = pathname.match(REPORT_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const reportId = parseReportPublicId(m[2]!);
    return orgId && reportId ? { route: "report", orgId, reportId } : null;
  }

  m = pathname.match(CALL_RELAY_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "call-relay", orgId } : null;
  }

  m = pathname.match(CONVERSATION_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const conversationId = parseConversationPublicId(m[2]!);
    return orgId && conversationId ? { route: "conversation", orgId, conversationId } : null;
  }

  m = pathname.match(DEVICE_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const deviceId = parseDevicePublicId(m[2]!);
    return orgId && deviceId ? { route: "device", orgId, deviceId } : null;
  }

  m = pathname.match(STATUS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "status", orgId } : null;
  }

  m = pathname.match(STATUS_ITEM_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const statusId = parseStatusPublicId(m[2]!);
    return orgId && statusId ? { route: "status-item", orgId, statusId } : null;
  }

  m = pathname.match(ATTACHMENTS_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId ? { route: "attachments", orgId } : null;
  }

  m = pathname.match(ATTACHMENT_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    return orgId && isAttachmentPublicId(m[2]!) ? { route: "attachment", orgId, attachmentId: m[2]! } : null;
  }

  m = pathname.match(MEMBER_BUNDLES_RE);
  if (m) {
    const orgId = parseOrgPublicId(m[1]!);
    const userId = m[2]!;
    return orgId && isSubjectId(userId) ? { route: "bundles", orgId, userId } : null;
  }

  return undefined;
}

export async function route(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    const matched = matchRoute(url.pathname);
    if (matched === undefined) return notFound(requestId, url.pathname);

    // The socket upgrade is the one route with no session: a browser cannot
    // put one on a WebSocket. Its credential is a single-use ticket, checked
    // by the handler and redeemed by the device's Mailbox. Any refusal is 401.
    if (matched?.route === "socket") {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return await handleOpenSocket(request, env, requestId, matched.orgId, matched.deviceId);
    }

    // The fleet's own route: no session, a named internal caller (checked by
    // the handler, which answers 404 to anything else).
    if (matched?.route === "internal-member-removed") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return await handleMemberRemoved(request, env, requestId, matched.orgId, matched.userId);
    }

    const actor = resolveActor(request);
    if (!actor) {
      return errorResponse("unauthenticated", "Authentication required", 401, requestId);
    }
    if (matched === null) return errorResponse("not_found", "Not found", 404, requestId);

    switch (matched.route) {
      case "transfers":
        if (request.method === "POST") return handleOpenTransfer(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "transfer":
        if (request.method === "PUT") return handleFillTransfer(request, env, requestId, actor, matched.orgId, matched.transferId);
        if (request.method === "GET") return handleTakeTransfer(env, requestId, actor, matched.orgId, matched.transferId);
        if (request.method === "DELETE") return handleCancelTransfer(env, requestId, actor, matched.orgId, matched.transferId);
        return methodNotAllowed(requestId);
      case "my-messaging-data":
        if (request.method === "DELETE") return handleDeleteMyMessagingData(env, requestId, actor);
        return methodNotAllowed(requestId);
      case "devices":
        if (request.method === "POST") return handleRegisterDevice(request, env, requestId, actor, matched.orgId);
        if (request.method === "GET") return handleListDevices(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "device-links":
        if (request.method === "POST") return handleCreateDeviceLink(request, env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "device-link":
        if (request.method === "GET") return handleGetDeviceLink(env, requestId, actor, matched.orgId, matched.code);
        if (request.method === "DELETE") return handleDeleteDeviceLink(env, requestId, actor, matched.orgId, matched.code);
        return methodNotAllowed(requestId);
      case "device-link-approve":
        if (request.method === "POST") {
          return handleApproveDeviceLink(request, env, requestId, actor, matched.orgId, matched.code);
        }
        return methodNotAllowed(requestId);
      case "device":
        if (request.method === "DELETE") {
          return handleRevokeDevice(env, requestId, actor, matched.orgId, matched.deviceId);
        }
        return methodNotAllowed(requestId);
      case "prekeys":
        if (request.method === "PUT") {
          return handleReplenishPreKeys(request, env, requestId, actor, matched.orgId, matched.deviceId);
        }
        return methodNotAllowed(requestId);
      case "prekey-count":
        if (request.method === "GET") {
          return handlePreKeyCount(env, requestId, actor, matched.orgId, matched.deviceId);
        }
        return methodNotAllowed(requestId);
      case "bundles":
        if (request.method === "GET") {
          return handlePreKeyBundles(env, requestId, actor, matched.orgId, matched.userId, url);
        }
        return methodNotAllowed(requestId);
      case "socket-tickets":
        if (request.method === "POST") {
          return handleCreateSocketTicket(env, requestId, actor, matched.orgId, matched.deviceId);
        }
        return methodNotAllowed(requestId);
      case "acks":
        if (request.method === "POST") {
          return handleAckEnvelopes(request, env, requestId, actor, matched.orgId, matched.deviceId);
        }
        return methodNotAllowed(requestId);
      case "push-subscription":
        if (request.method === "PUT") {
          return handlePutPushSubscription(request, env, requestId, actor, matched.orgId, matched.deviceId);
        }
        if (request.method === "DELETE") {
          return handleDeletePushSubscription(env, requestId, actor, matched.orgId, matched.deviceId);
        }
        return methodNotAllowed(requestId);
      case "native-push":
        if (request.method === "PUT") {
          return handlePutNativePush(request, env, requestId, actor, matched.orgId, matched.deviceId);
        }
        if (request.method === "DELETE") return handleDeleteNativePush(env, requestId, actor, matched.orgId, matched.deviceId);
        return methodNotAllowed(requestId);
      case "mesh-credential":
        if (request.method === "POST") {
          return handleIssueMeshCredential(request, env, requestId, actor, matched.orgId, matched.deviceId);
        }
        return methodNotAllowed(requestId);
      case "mesh-pack":
        if (request.method === "GET") return handleOfflinePack(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "mesh-bridge":
        if (request.method === "POST") return handleMeshBridge(request, env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "push-config":
        if (request.method === "GET") {
          return handleGetPushConfig(env, requestId, actor, matched.orgId);
        }
        return methodNotAllowed(requestId);
      case "call-relay":
        if (request.method === "POST") return handleCallRelayCredentials(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "conversations":
        if (request.method === "POST") {
          return handleCreateConversation(request, env, requestId, actor, matched.orgId);
        }
        if (request.method === "GET") return handleListConversations(env, requestId, actor, matched.orgId, url);
        return methodNotAllowed(requestId);
      case "conversation":
        if (request.method === "GET") {
          return handleGetConversation(env, requestId, actor, matched.orgId, matched.conversationId);
        }
        return methodNotAllowed(requestId);
      case "conversation-members":
        if (request.method === "PUT") {
          return handleUpdateConversationMembers(
            request,
            env,
            requestId,
            actor,
            matched.orgId,
            matched.conversationId,
          );
        }
        return methodNotAllowed(requestId);
      case "conversation-messages":
        if (request.method === "POST") {
          return refusedSendMetric(await handleSendMessage(request, env, requestId, actor, matched.orgId, matched.conversationId, ctx));
        }
        return methodNotAllowed(requestId);
      case "conversation-mute":
        if (request.method === "PUT") {
          return handlePutConversationMute(request, env, requestId, actor, matched.orgId, matched.conversationId);
        }
        return methodNotAllowed(requestId);
      case "conversation-roles":
        if (request.method === "PUT") {
          return handleUpdateConversationRoles(request, env, requestId, actor, matched.orgId, matched.conversationId);
        }
        return methodNotAllowed(requestId);
      case "conversation-invite":
        if (request.method === "GET") return handleGetConversationInvite(env, requestId, actor, matched.orgId, matched.conversationId);
        if (request.method === "PUT") return handlePutConversationInvite(env, requestId, actor, matched.orgId, matched.conversationId);
        if (request.method === "DELETE") return handleDeleteConversationInvite(env, requestId, actor, matched.orgId, matched.conversationId);
        return methodNotAllowed(requestId);
      case "conversation-join":
        if (request.method === "POST") {
          return handleJoinConversation(request, env, requestId, actor, matched.orgId, matched.conversationId);
        }
        return methodNotAllowed(requestId);
      case "conversation-mutes":
        if (request.method === "GET") return handleListConversationMutes(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "block":
        if (request.method === "PUT") return handlePutBlock(env, requestId, actor, matched.orgId, matched.userId);
        if (request.method === "DELETE") return handleDeleteBlock(env, requestId, actor, matched.orgId, matched.userId);
        return methodNotAllowed(requestId);
      case "blocks":
        if (request.method === "GET") return handleListBlocks(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "reports":
        if (request.method === "POST") return handleCreateReport(request, env, requestId, actor, matched.orgId);
        if (request.method === "GET") return handleListReports(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "report":
        if (request.method === "PATCH") return handleResolveReport(request, env, requestId, actor, matched.orgId, matched.reportId);
        return methodNotAllowed(requestId);
      case "status":
        if (request.method === "POST") return handleCreateStatus(request, env, requestId, actor, matched.orgId);
        if (request.method === "GET") return handleListStatus(env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "status-item":
        if (request.method === "GET") return handleGetStatus(env, requestId, actor, matched.orgId, matched.statusId);
        if (request.method === "DELETE") {
          return handleDeleteStatus(env, requestId, actor, matched.orgId, matched.statusId);
        }
        return methodNotAllowed(requestId);
      case "attachments":
        if (request.method === "POST") return handleCreateAttachment(request, env, requestId, actor, matched.orgId);
        return methodNotAllowed(requestId);
      case "attachment":
        if (request.method === "GET") return handleGetAttachment(env, requestId, actor, matched.orgId, matched.attachmentId);
        if (request.method === "DELETE") {
          return handleDeleteAttachment(env, requestId, actor, matched.orgId, matched.attachmentId);
        }
        return methodNotAllowed(requestId);
    }
  } catch {
    // Never echo the error: a driver message can quote a bound value.
    return errorResponse("internal_error", "Internal error", 500, requestId);
  }
}

/**
 * A send the handler refused before delivering (HD-4): count it by outcome.
 * Sends that reached the mailboxes (201, or 502 delivery_incomplete) are
 * counted by the handler, which knows how many envelopes went live.
 */
async function refusedSendMetric(response: Response): Promise<Response> {
  if (response.status < 400 || response.status === 502) return response;
  let code: string | undefined;
  try {
    const body = (await response.clone().json()) as { error?: { code?: unknown } };
    if (typeof body.error?.code === "string") code = body.error.code;
  } catch {
    // not JSON: counted by status alone
  }
  emitMetric("send", { outcome: sendOutcome(response.status, code), road: "server" });
  return response;
}
