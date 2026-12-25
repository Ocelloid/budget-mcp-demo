#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { loadApiConfig } from "./config.ts";
import { buildServer } from "./server.ts";

// stdout belongs to the protocol, so everything for humans goes to stderr.
try {
  // Read outside the factory, so that a missing variable stops the process right away.
  const config = loadApiConfig(process.env);
  // The first message decides the protocol revision for the whole connection.
  serveStdio(() => buildServer(config, { enforceScopes: false }), {
    onerror: (error) => console.error(`MCP error: ${error.message}`),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
