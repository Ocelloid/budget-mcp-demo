import { McpServer, requireScopes } from "@modelcontextprotocol/server";
import { z } from "zod";

import { createApiClient } from "./api-client.ts";
import type { ApiConfig } from "./config.ts";
import { READ_SCOPE, tools } from "./tools.ts";

export interface ServerOptions {
  /**
   * Check the caller's OAuth scopes before every tool call. On for HTTP; off for
   * stdio, where the client starts the process itself and there is no token.
   */
  enforceScopes: boolean;
}

/** Protocol revisions are the caller's business: serveStdio and createMcpHandler pick one. */
export function buildServer(config: ApiConfig, options: ServerOptions): McpServer {
  const api = createApiClient(config);
  const server = new McpServer({ name: "budget", version: "0.2.0" });

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.object(tool.inputSchema),
        annotations: tool.annotations,
        // Over HTTP a missing scope is answered with 403 before the tool runs. The challenge must
        // name the complete set: a client that asks for budget:write alone would lose budget:read.
        scopeChallenge:
          tool.scope === READ_SCOPE
            ? requireScopes(READ_SCOPE)
            : requireScopes(READ_SCOPE, tool.scope),
      },
      async (input, ctx) => {
        // requireScopes lets a request without auth info through and expects a gate in front.
        // This second check denies such a call, so a tool stays safe if the gate is missing.
        if (options.enforceScopes && !ctx.http?.authInfo?.scopes.includes(tool.scope)) {
          throw new Error(`insufficient_scope: ${tool.name} requires ${tool.scope}`);
        }
        const data = await tool.run(api, input as never);
        return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
      },
    );
  }

  return server;
}
