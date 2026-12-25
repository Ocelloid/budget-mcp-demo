/** Helpers for running the same checks in both protocol revisions, over raw HTTP and the SDK client. */
import { Client } from "@modelcontextprotocol/client";

export const REVISIONS = ["2025-11-25", "2026-07-28"] as const;
export type Revision = (typeof REVISIONS)[number];

/** A client that speaks exactly one revision and never falls back to the other. */
export function pinnedClient(revision: Revision): Client {
  return new Client(
    { name: "test", version: "0.0.0" },
    revision === "2025-11-25"
      ? { supportedProtocolVersions: [revision], versionNegotiation: { mode: "legacy" } }
      : { versionNegotiation: { mode: { pin: revision } } },
  );
}

export interface RpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

/** Turns a plain JSON-RPC request into the body and headers of the given revision. */
export function encodeRequest(message: RpcRequest, revision: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": revision,
  };
  if (revision === "2025-11-25") return { headers, body: message };

  // 2026-07-28 has no handshake: each request describes the client, and headers mirror the body.
  headers["Mcp-Method"] = message.method;
  if (typeof message.params?.name === "string") headers["Mcp-Name"] = message.params.name;
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": revision,
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "0.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  return { headers, body: { ...message, params: { ...message.params, _meta } } };
}

/** The handler answers with plain JSON or, for 2025-11-25 requests, with one server-sent event. */
export async function readMessage(response: Response): Promise<any> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.startsWith("text/event-stream")) return JSON.parse(text);
  const data = text.split("\n").find((line) => line.startsWith("data: {"));
  if (!data) throw new Error(`No message in the event stream: ${text}`);
  return JSON.parse(data.slice("data: ".length));
}
