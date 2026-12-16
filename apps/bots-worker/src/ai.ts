// AI bots (up-bots BT-6, design §5): a bot that answers with Claude, on its
// owner's own Anthropic API key.
//
// The key is wrapped with AES-256-GCM under BOT_SECRETS_KEY (a 32-byte
// runtime secret, base64), with the bot's id as associated data, and kept
// only as ciphertext. It is unwrapped for the length of one reply.
//
// A reply: the persona and the knowledge as the system prompt (the knowledge
// cached, so every turn after the first reads it at a tenth of the price),
// the chat's last `memoryTurns` messages, adaptive thinking at the owner's
// effort, streamed and shown as it grows (edits of one message).

import Anthropic from "@anthropic-ai/sdk";
import type { BotAi } from "@saas/db/bots";
import type { BotChatMessage } from "@saas/contracts/bots";

export const AI_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] as const;
export type AiModel = (typeof AI_MODELS)[number];

export const AI_LIMITS = {
  systemPromptMax: 20_000,
  greetingMax: 4_096,
  knowledgeMax: 200_000,
  maxTokens: 4_096,
  /** How often the growing reply is written to the chat. */
  editEveryMs: 700,
} as const;

function b64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const b of view) binary += String.fromCharCode(b);
  return btoa(binary);
}

function unb64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = unb64(secret);
  if (raw.length !== 32) throw new Error("BOT_SECRETS_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function wrapApiKey(secret: string, botId: string, apiKey: string): Promise<{ ciphertext: string; iv: string; last4: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`up-bot-key:${botId}`) },
    await aesKey(secret),
    new TextEncoder().encode(apiKey),
  );
  return { ciphertext: b64(sealed), iv: b64(iv), last4: apiKey.slice(-4) };
}

export async function unwrapApiKey(secret: string, botId: string, key: { ciphertext: string; iv: string }): Promise<string> {
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(key.iv), additionalData: new TextEncoder().encode(`up-bot-key:${botId}`) },
    await aesKey(secret),
    unb64(key.ciphertext),
  );
  return new TextDecoder().decode(opened);
}

/** The Messages API request for one reply. Exported so the tests can read it. */
export interface McpForReply {
  name: string;
  url: string;
  token: string | null;
  allowedTools: string[];
}

/** A name the MCP connector accepts, unique within the request. */
function serverName(name: string, taken: Set<string>): string {
  let base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "server";
  let candidate = base;
  for (let i = 2; taken.has(candidate); i++) candidate = `${base}-${i}`;
  taken.add(candidate);
  return candidate;
}

export function buildRequest(
  ai: BotAi,
  displayName: string,
  history: BotChatMessage[],
  mcp: McpForReply[] = [],
): Anthropic.Beta.Messages.MessageCreateParamsStreaming {
  const system: Anthropic.Beta.Messages.BetaTextBlockParam[] = [
    {
      type: "text",
      text:
        `You are ${displayName}, a bot people talk to in Up, a messenger. Reply in plain text (no Markdown tables or headings), ` +
        "briefly, as a chat message.\n\n" +
        (ai.systemPrompt.trim() || "Be helpful and friendly."),
    },
  ];
  if (ai.knowledge.trim()) {
    system.push({
      type: "text",
      text: `What you know (answer from this when it applies; say so when it doesn't cover a question):\n\n${ai.knowledge}`,
      cache_control: { type: "ephemeral" },
    });
  }

  // The chat as alternating turns, starting with the person: consecutive
  // messages from one side are joined, and anything before the person's
  // first message is dropped.
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [];
  for (const m of history) {
    const role = m.from === "user" ? "user" : "assistant";
    if (messages.length === 0 && role === "assistant") continue;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content = `${last.content as string}\n\n${m.text}`;
    else messages.push({ role, content: m.text });
  }
  while (messages.length > 0 && messages[messages.length - 1]!.role === "assistant") messages.pop();

  const fallbackable = ai.model !== "claude-haiku-5-5";
  // MCP tools (BT-7): each connection is a server the connector reaches, and
  // only the owner's allowed tools exist on it (the rest are disabled).
  const taken = new Set<string>();
  const servers = mcp.map((m) => ({ ...m, as: serverName(m.name, taken) }));
  const betas = [
    ...(fallbackable ? ["server-side-fallback-2026-07-01"] : []),
    ...(servers.length > 0 ? ["mcp-client-2025-11-20"] : []),
  ];
  return {
    model: ai.model,
    max_tokens: AI_LIMITS.maxTokens,
    stream: true,
    system,
    messages,
    thinking: { type: "adaptive" },
    output_config: { effort: ai.effort },
    ...(betas.length > 0 ? { betas } : {}),
    // A refused turn is retried on the model's own default fallback, server-side.
    ...(fallbackable ? { fallbacks: "default" as const } : {}),
    ...(servers.length > 0
      ? {
          mcp_servers: servers.map((m) => ({
            type: "url" as const,
            url: m.url,
            name: m.as,
            ...(m.token ? { authorization_token: m.token } : {}),
          })),
          tools: servers.map((m) => ({
            type: "mcp_toolset" as const,
            mcp_server_name: m.as,
            default_config: { enabled: false },
            configs: Object.fromEntries(m.allowedTools.map((tool) => [tool, { enabled: true }])),
          })),
        }
      : {}),
  };
}

export type ReplyOutcome =
  | { kind: "answered"; text: string }
  | { kind: "refused" }
  | { kind: "failed"; error: string };

export interface StreamingClient {
  beta: { messages: { stream(params: Anthropic.Beta.Messages.MessageCreateParamsStreaming): AsyncIterable<unknown> & { finalMessage(): Promise<{ stop_reason: string | null; content: unknown[] }> } } };
}

export function anthropicClient(apiKey: string): StreamingClient {
  return new Anthropic({ apiKey, maxRetries: 1 }) as unknown as StreamingClient;
}

/** Runs one reply, calling `onText` with the text so far as it grows. */
export async function streamReply(
  client: StreamingClient,
  request: Anthropic.Beta.Messages.MessageCreateParamsStreaming,
  onText: (text: string) => Promise<void>,
): Promise<ReplyOutcome> {
  let text = "";
  let lastWrite = 0;
  try {
    const stream = client.beta.messages.stream(request);
    for await (const event of stream as AsyncIterable<{ type: string; delta?: { type: string; text?: string } }>) {
      if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text) {
        text += event.delta.text;
        if (Date.now() - lastWrite >= AI_LIMITS.editEveryMs) {
          lastWrite = Date.now();
          await onText(text);
        }
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") return { kind: "refused" };
    const full = final.content
      .filter((b): b is { type: "text"; text: string } => (b as { type?: string }).type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    return full ? { kind: "answered", text: full } : { kind: "failed", error: "Claude answered with no text" };
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return { kind: "failed", error: "The API key was refused (401). Paste a working key in Bot Studio." };
    if (err instanceof Anthropic.PermissionDeniedError) return { kind: "failed", error: "The API key can't use this model (403)." };
    if (err instanceof Anthropic.RateLimitError) return { kind: "failed", error: "Anthropic's rate limit for this key was reached (429)." };
    if (err instanceof Anthropic.APIError) return { kind: "failed", error: `Anthropic answered ${err.status ?? "an error"}: ${err.message}`.slice(0, 300) };
    return { kind: "failed", error: "Couldn't reach Anthropic." };
  }
}

/** Checks a key with one cheap call before it is stored. */
export async function checkApiKey(apiKey: string, fetchImpl?: typeof fetch): Promise<"ok" | "refused" | "unreachable"> {
  try {
    const client = new Anthropic({ apiKey, maxRetries: 0, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
    await client.models.list({ limit: 1 });
    return "ok";
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return "refused";
    return "unreachable";
  }
}
