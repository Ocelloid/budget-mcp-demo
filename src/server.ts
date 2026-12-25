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
    // Always the complete set: a client told to ask for budget:write alone would lose budget:read.
    const needed: [string, ...string[]] =
      tool.scope === READ_SCOPE ? [READ_SCOPE] : [READ_SCOPE, tool.scope];
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.object(tool.inputSchema),
        annotations: tool.annotations,
        // Over HTTP a missing scope is answered with 403 before the tool runs.
        scopeChallenge: requireScopes(...needed),
      },
      async (input, ctx) => {
        // requireScopes lets a request without auth info through and expects a gate in front.
        // This second check denies such a call, so a tool stays safe if the gate is missing.
        const granted = ctx.http?.authInfo?.scopes ?? [];
        if (options.enforceScopes && !needed.every((scope) => granted.includes(scope))) {
          throw new Error(`insufficient_scope: ${tool.name} requires ${needed.join(" ")}`);
        }
        const data = await tool.run(api, input as never);
        return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
      },
    );
  }

  return server;
}
