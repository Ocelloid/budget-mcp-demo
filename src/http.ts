#!/usr/bin/env node
import { loadHttpConfig } from "./config.ts";
import { startHttpServer } from "./http-server.ts";

try {
  const { url } = await startHttpServer(loadHttpConfig(process.env));
  console.error(`MCP server listening on ${url.href}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
