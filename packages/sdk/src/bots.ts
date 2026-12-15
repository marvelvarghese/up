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
} from "@saas/contracts/bots";
import type { RequestOptions, Transport } from "./transport.js";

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
}
