// Listing an MCP server's tools (up-bots BT-7), so the owner ticks boxes in
// Bot Studio instead of typing names. Streamable HTTP: initialize, the
// initialized notification, tools/list. Tool CALLS never go through here:
// they go through Anthropic's MCP connector during a reply.

import { looksReadOnly, type McpToolInfo } from "@saas/contracts/bots";

const PROTOCOL = "2025-06-18";

/** A JSON-RPC answer from a JSON body or a text/event-stream one. */
async function readRpc(response: Response, id: number): Promise<Record<string, unknown> | null> {
  const type = response.headers.get("content-type") ?? "";
  const text = await response.text();
  const candidates = type.includes("text/event-stream")
    ? text
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
    : [text];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (parsed.id === id) return parsed;
    } catch {
      /* not this one */
    }
  }
  return null;
}

export async function listMcpTools(
  url: string,
  token: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; tools: McpToolInfo[] } | { ok: false; problem: string }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    fetchImpl(url, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body), redirect: "manual" });
  try {
    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "up-bot-studio", version: "1" } },
    });
    if (init.status === 401 || init.status === 403) return { ok: false, problem: "The server refused the token" };
    if (!init.ok) return { ok: false, problem: `The server answered ${init.status}` };
    const session = init.headers.get("mcp-session-id");
    const sessionHeader: Record<string, string> = session ? { "mcp-session-id": session } : {};
    if (!(await readRpc(init, 1))) return { ok: false, problem: "That isn't an MCP server" };
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeader).catch(() => undefined);
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const listed = await post({ jsonrpc: "2.0", id: 2 + page, method: "tools/list", params: cursor ? { cursor } : {} }, sessionHeader);
      if (!listed.ok) return { ok: false, problem: `The server answered ${listed.status} to tools/list` };
      const answer = await readRpc(listed, 2 + page);
      const result = answer?.result as { tools?: { name?: unknown; description?: unknown; annotations?: { readOnlyHint?: unknown } }[]; nextCursor?: unknown } | undefined;
      if (!result || !Array.isArray(result.tools)) return { ok: false, problem: "The server sent no tool list" };
      for (const tool of result.tools) {
        if (typeof tool.name !== "string") continue;
        const hinted = tool.annotations?.readOnlyHint;
        tools.push({
          name: tool.name,
          description: typeof tool.description === "string" ? tool.description.slice(0, 300) : "",
          // The server's own hint wins; otherwise the name decides.
          readOnly: typeof hinted === "boolean" ? hinted && looksReadOnly(tool.name) : looksReadOnly(tool.name),
        });
      }
      cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return { ok: true, tools };
  } catch {
    return { ok: false, problem: "Couldn't reach the server" };
  }
}
