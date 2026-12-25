import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import {
  createMcpExpressApp,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  requireBearerAuth,
} from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type OAuthMetadata } from "@modelcontextprotocol/server";
import type { ErrorRequestHandler } from "express";

import { createTokenVerifier, discoverIssuer } from "./auth.ts";
import type { HttpConfig } from "./config.ts";
import { buildServer } from "./server.ts";
import { ALL_SCOPES, READ_SCOPE } from "./tools.ts";

const HOST = "127.0.0.1";

export interface RunningServer {
  /** The MCP endpoint. Also the OAuth resource identifier, i.e. the expected "aud". */
  url: URL;
  close(): Promise<void>;
}

export async function startHttpServer(config: HttpConfig): Promise<RunningServer> {
  const { metadata, jwksUrl } = await discoverIssuer(config.issuer);

  // Listen first: the resource URL contains the port, which may be chosen by the OS.
  const httpServer = createServer();
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(config.port, HOST, resolve);
  });
  const url = new URL(`http://${HOST}:${(httpServer.address() as AddressInfo).port}/mcp`);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(url);

  // Validates the Host and Origin headers against localhost names (DNS rebinding protection).
  const app = createMcpExpressApp({ host: HOST });

  app.use(
    mcpAuthMetadataRouter({
      oauthMetadata: metadata as OAuthMetadata,
      resourceServerUrl: url,
      scopesSupported: ALL_SCOPES,
      resourceName: "Budget MCP demo",
    }),
  );

  app.use(
    "/mcp",
    requireBearerAuth({
      verifier: createTokenVerifier({ issuer: metadata.issuer, jwksUrl, resource: url.href }),
      requiredScopes: [READ_SCOPE],
      resourceMetadataUrl,
      expectedResource: url,
    }),
  );

  // Serves both protocol revisions, statelessly: every request gets its own server.
  // It checks neither Host nor Origin nor tokens, so it has to stay behind the lines above.
  const handler = createMcpHandler(() => buildServer(config.api, { enforceScopes: true }), {
    onerror: (error) => console.error(`MCP error: ${error.message}`),
  });
  const nodeHandler = toNodeHandler(handler);
  app.post("/mcp", (req, res) => void nodeHandler(req, res, req.body));

  app.all("/mcp", (_req, res) => {
    res.set("Allow", "POST").status(405).json(rpcError(-32000, "Method not allowed"));
  });

  app.use(errorHandler);
  httpServer.on("request", app);

  return {
    url,
    close: async () => {
      await handler.close();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
        httpServer.closeAllConnections();
      });
    },
  };
}

/** Replaces Express's default error page, which includes a stack trace. */
const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    res.status(status).json(rpcError(-32700, "The request body could not be parsed"));
    return;
  }
  console.error("Request failed:", error);
  res.status(500).json(rpcError(-32603, "Internal server error"));
};

function rpcError(code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}
