import type {
  BotResponse,
  CreateBotRequest,
  CreateBotResponse,
  ListBotsResponse,
  PublicBotResponse,
  RotateBotTokenResponse,
  SearchBotsResponse,
  SetBotCommandsRequest,
  UpdateBotRequest,
  BotCommand,
  BotCallbackRequest,
  UpdateBotChatRequest,
  UpdateBotChatResponse,
  BotChatMessage,
  BotChatMessagesResponse,
  ListBotChatsResponse,
  SendBotMessageRequest,
  StartBotChatRequest,
  BotWebhookInfo,
  BotAiView,
  UpdateBotAiRequest,
  BotAccessView,
  BotMcpView,
  McpPreset,
  McpToolInfo,
} from "@saas/contracts/bots";
import type { BinaryResponse, RequestOptions, Transport } from "./transport.js";

/**
 * Bots (up-bots BT-2): the registry. Owners make and edit their bots here
 * (Bot Studio uses this client); anyone signed in finds a bot by name.
 * A bot's token is in `create` and `rotateToken`'s answers, and nowhere else.
 */
export class BotsClient {
  constructor(private readonly transport: Transport) {}

  create(input: CreateBotRequest, opts: RequestOptions = {}): Promise<CreateBotResponse> {
    return this.transport.request<CreateBotResponse>({ method: "POST", path: "/v1/bots", body: input }, opts);
  }

  listMine(opts: RequestOptions = {}): Promise<ListBotsResponse> {
    return this.transport.request<ListBotsResponse>({ method: "GET", path: "/v1/bots" }, opts);
  }

  get(botId: string, opts: RequestOptions = {}): Promise<BotResponse> {
    return this.transport.request<BotResponse>({ method: "GET", path: `/v1/bots/${encodeURIComponent(botId)}` }, opts);
  }

  update(botId: string, input: UpdateBotRequest, opts: RequestOptions = {}): Promise<BotResponse> {
    return this.transport.request<BotResponse>(
      { method: "PATCH", path: `/v1/bots/${encodeURIComponent(botId)}`, body: input },
      opts,
    );
  }

  delete(botId: string, opts: RequestOptions = {}): Promise<{ deleted: true }> {
    return this.transport.request<{ deleted: true }>({ method: "DELETE", path: `/v1/bots/${encodeURIComponent(botId)}` }, opts);
  }

  rotateToken(botId: string, opts: RequestOptions = {}): Promise<RotateBotTokenResponse> {
    return this.transport.request<RotateBotTokenResponse>(
      { method: "POST", path: `/v1/bots/${encodeURIComponent(botId)}/token` },
      opts,
    );
  }

  setCommands(botId: string, input: SetBotCommandsRequest, opts: RequestOptions = {}): Promise<{ commands: BotCommand[] }> {
    return this.transport.request<{ commands: BotCommand[] }>(
      { method: "PUT", path: `/v1/bots/${encodeURIComponent(botId)}/commands`, body: input },
      opts,
    );
  }

  setPhoto(
    botId: string,
    bytes: Uint8Array | ArrayBuffer | Blob,
    contentType: "image/webp" | "image/jpeg",
    opts: RequestOptions = {},
  ): Promise<BotResponse> {
    return this.transport.request<BotResponse>(
      { method: "PUT", path: `/v1/bots/${encodeURIComponent(botId)}/photo`, rawBody: { bytes, contentType } },
      opts,
    );
  }

  deletePhoto(botId: string, opts: RequestOptions = {}): Promise<BotResponse> {
    return this.transport.request<BotResponse>({ method: "DELETE", path: `/v1/bots/${encodeURIComponent(botId)}/photo` }, opts);
  }

  byUsername(username: string, opts: RequestOptions = {}): Promise<PublicBotResponse> {
    return this.transport.request<PublicBotResponse>(
      { method: "GET", path: `/v1/bots/by-username/${encodeURIComponent(username.replace(/^@/, ""))}` },
      opts,
    );
  }

  search(query: string, opts: RequestOptions = {}): Promise<SearchBotsResponse> {
    return this.transport.request<SearchBotsResponse>(
      { method: "GET", path: `/v1/bots/search?q=${encodeURIComponent(query)}` },
      opts,
    );
  }

  /** The bot's photo, by the URL its profile gives (`/v1/bots/{id}/photo?v=…`). */
  photo(path: string, opts: RequestOptions = {}): Promise<BinaryResponse> {
    const [base, search] = path.split("?");
    const query: Record<string, string> = {};
    new URLSearchParams(search ?? "").forEach((value, key) => {
      query[key] = value;
    });
    return this.transport.requestBinary({ path: base!, ...(search ? { query } : {}) }, opts);
  }

  // ── Bot chats (BT-3). Not end-to-end encrypted. ─────────────

  listChats(opts: RequestOptions = {}): Promise<ListBotChatsResponse> {
    return this.transport.request<ListBotChatsResponse>({ method: "GET", path: "/v1/bots/chats" }, opts);
  }

  startChat(botId: string, input: StartBotChatRequest = {}, opts: RequestOptions = {}): Promise<{ message: BotChatMessage }> {
    return this.transport.request<{ message: BotChatMessage }>(
      { method: "POST", path: `/v1/bots/chats/${encodeURIComponent(botId)}/start`, body: input },
      opts,
    );
  }

  /** A page of the chat (`before`), what's newer than `after`, or every change after revision `since`; held up to `wait` seconds. */
  messages(
    botId: string,
    query: { after?: number; before?: number; limit?: number; wait?: number; since?: number; signal?: number } = {},
    opts: RequestOptions = {},
  ): Promise<BotChatMessagesResponse> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    const qs = params.toString();
    return this.transport.request<BotChatMessagesResponse>(
      { method: "GET", path: `/v1/bots/chats/${encodeURIComponent(botId)}/messages${qs ? `?${qs}` : ""}` },
      opts,
    );
  }

  send(botId: string, input: SendBotMessageRequest, opts: RequestOptions = {}): Promise<{ message: BotChatMessage }> {
    return this.transport.request<{ message: BotChatMessage }>(
      { method: "POST", path: `/v1/bots/chats/${encodeURIComponent(botId)}/messages`, body: input },
      opts,
    );
  }

  press(botId: string, input: BotCallbackRequest, opts: RequestOptions = {}): Promise<{ callbackId: string }> {
    return this.transport.request<{ callbackId: string }>(
      { method: "POST", path: `/v1/bots/chats/${encodeURIComponent(botId)}/callback`, body: input },
      opts,
    );
  }

  /** BT-10: pin, mute, archive or mark a bot chat read. */
  updateChat(botId: string, input: UpdateBotChatRequest, opts: RequestOptions = {}): Promise<UpdateBotChatResponse> {
    return this.transport.request<UpdateBotChatResponse>(
      { method: "PATCH", path: `/v1/bots/chats/${encodeURIComponent(botId)}`, body: input },
      opts,
    );
  }

  leaveChat(botId: string, opts: RequestOptions = {}): Promise<{ left: true }> {
    return this.transport.request<{ left: true }>({ method: "DELETE", path: `/v1/bots/chats/${encodeURIComponent(botId)}` }, opts);
  }

  /** The bot's webhook, as its owner sets it in Studio (BT-5). The secret is never read back. */
  getWebhook(botId: string, opts: RequestOptions = {}): Promise<BotWebhookInfo> {
    return this.transport.request<BotWebhookInfo>({ method: "GET", path: `/v1/bots/${encodeURIComponent(botId)}/webhook` }, opts);
  }

  setWebhook(
    botId: string,
    input: { url: string | null; secretToken?: string; dropPending?: boolean },
    opts: RequestOptions = {},
  ): Promise<BotWebhookInfo> {
    return this.transport.request<BotWebhookInfo>(
      { method: "PUT", path: `/v1/bots/${encodeURIComponent(botId)}/webhook`, body: input },
      opts,
    );
  }

  // ── AI bots (BT-6) ──────────────────────────────────────────

  getAi(botId: string, opts: RequestOptions = {}): Promise<{ ai: BotAiView }> {
    return this.transport.request<{ ai: BotAiView }>({ method: "GET", path: `/v1/bots/${encodeURIComponent(botId)}/ai` }, opts);
  }

  setAi(botId: string, input: UpdateBotAiRequest, opts: RequestOptions = {}): Promise<{ ai: BotAiView }> {
    return this.transport.request<{ ai: BotAiView }>({ method: "PUT", path: `/v1/bots/${encodeURIComponent(botId)}/ai`, body: input }, opts);
  }

  /** The owner's Anthropic API key: checked with Anthropic, stored wrapped, never returned. */
  setAiKey(botId: string, apiKey: string, opts: RequestOptions = {}): Promise<{ ai: BotAiView }> {
    return this.transport.request<{ ai: BotAiView }>(
      { method: "PUT", path: `/v1/bots/${encodeURIComponent(botId)}/ai/key`, body: { apiKey } },
      opts,
    );
  }

  deleteAiKey(botId: string, opts: RequestOptions = {}): Promise<{ ai: BotAiView }> {
    return this.transport.request<{ ai: BotAiView }>({ method: "DELETE", path: `/v1/bots/${encodeURIComponent(botId)}/ai/key` }, opts);
  }

  playground(botId: string, messages: { from: "user" | "bot"; text: string }[], opts: RequestOptions = {}): Promise<{ reply: string }> {
    return this.transport.request<{ reply: string }>(
      { method: "POST", path: `/v1/bots/${encodeURIComponent(botId)}/ai/playground`, body: { messages } },
      opts,
    );
  }

  // ── Tools and limits (BT-7) ─────────────────────────────────

  listMcp(botId: string, opts: RequestOptions = {}): Promise<{ connections: BotMcpView[]; presets: McpPreset[] }> {
    return this.transport.request({ method: "GET", path: `/v1/bots/${encodeURIComponent(botId)}/mcp` }, opts);
  }

  addMcp(
    botId: string,
    input: { name?: string; url?: string; preset?: string; token?: string; allowedTools?: string[] },
    opts: RequestOptions = {},
  ): Promise<{ connection: BotMcpView }> {
    return this.transport.request({ method: "POST", path: `/v1/bots/${encodeURIComponent(botId)}/mcp`, body: input }, opts);
  }

  updateMcp(
    botId: string,
    mcpId: string,
    input: { name?: string; url?: string; token?: string | null; allowedTools?: string[]; enabled?: boolean },
    opts: RequestOptions = {},
  ): Promise<{ connection: BotMcpView }> {
    return this.transport.request(
      { method: "PATCH", path: `/v1/bots/${encodeURIComponent(botId)}/mcp/${encodeURIComponent(mcpId)}`, body: input },
      opts,
    );
  }

  removeMcp(botId: string, mcpId: string, opts: RequestOptions = {}): Promise<{ removed: true }> {
    return this.transport.request({ method: "DELETE", path: `/v1/bots/${encodeURIComponent(botId)}/mcp/${encodeURIComponent(mcpId)}` }, opts);
  }

  /** The server's tools, as Up's bots worker lists them (read-only ones marked). */
  listMcpTools(botId: string, mcpId: string, opts: RequestOptions = {}): Promise<{ tools: McpToolInfo[] }> {
    return this.transport.request(
      { method: "POST", path: `/v1/bots/${encodeURIComponent(botId)}/mcp/${encodeURIComponent(mcpId)}/tools` },
      opts,
    );
  }

  getAccess(botId: string, opts: RequestOptions = {}): Promise<BotAccessView> {
    return this.transport.request({ method: "GET", path: `/v1/bots/${encodeURIComponent(botId)}/access` }, opts);
  }

  setAccess(botId: string, input: BotAccessView, opts: RequestOptions = {}): Promise<BotAccessView> {
    return this.transport.request({ method: "PUT", path: `/v1/bots/${encodeURIComponent(botId)}/access`, body: input }, opts);
  }

  /**
   * POST /v1/bots/:botId/suspension (up-safety SF-2): a workspace's owner suspends a bot that one of
   * the workspace's members owns. `403` with `reason: "bot_owner_not_a_member"` for anyone else's bot.
   */
  suspendForWorkspace(botId: string, orgId: string, opts: RequestOptions = {}): Promise<{ bot: { id: string; status: "suspended" } }> {
    return this.transport.request<{ bot: { id: string; status: "suspended" } }>(
      { method: "POST", path: `/v1/bots/${encodeURIComponent(botId)}/suspension`, body: { orgId } },
      opts,
    );
  }

  /** DELETE /v1/bots/:botId/suspension?orgId= (up-safety SF-2): an owner lifts a suspension their own workspace made. `403` for anyone else's. */
  liftWorkspaceSuspension(botId: string, orgId: string, opts: RequestOptions = {}): Promise<{ bot: { id: string; status: "active" } }> {
    return this.transport.request<{ bot: { id: string; status: "active" } }>(
      { method: "DELETE", path: `/v1/bots/${encodeURIComponent(botId)}/suspension`, query: { orgId } },
      opts,
    );
  }

  block(botId: string, opts: RequestOptions = {}): Promise<{ blocked: boolean }> {
    return this.transport.request({ method: "POST", path: `/v1/bots/chats/${encodeURIComponent(botId)}/block` }, opts);
  }

  unblock(botId: string, opts: RequestOptions = {}): Promise<{ blocked: boolean }> {
    return this.transport.request({ method: "DELETE", path: `/v1/bots/chats/${encodeURIComponent(botId)}/block` }, opts);
  }

  report(botId: string, reason: string, opts: RequestOptions = {}): Promise<{ reported: true }> {
    return this.transport.request(
      { method: "POST", path: `/v1/bots/chats/${encodeURIComponent(botId)}/report`, body: { reason } },
      opts,
    );
  }
}
