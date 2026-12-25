/**
 * NOT FOR PRODUCTION. A minimal OAuth 2.1 authorization server for tests and the local demo.
 * It approves every request without asking anyone to sign in, and keeps everything in memory.
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { createMcpExpressApp } from "@modelcontextprotocol/express";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/server";
// Deprecated and frozen: SDK v2 has no authorization server of its own. Good enough for a test double.
import {
  createOAuthMetadata,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  mcpAuthRouter,
  UnsupportedGrantTypeError,
  type AuthorizationParams,
  type OAuthServerProvider,
} from "@modelcontextprotocol/server-legacy/auth";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";

import { ALL_SCOPES } from "../../src/tools.ts";

const KEY_ID = "test-key";

export interface TokenOptions {
  audience: string | string[];
  scope?: string;
  issuer?: string;
  /** Seconds from now; negative for an expired token, null for no "exp" claim at all. */
  expiresIn?: number | null;
  /** Sign with this key instead of the server's own, under the same key ID. */
  key?: CryptoKey;
}

export interface TestAuthServer {
  issuer: string;
  /** Issues a token directly, without the authorization flow. */
  issueToken(options: TokenOptions): Promise<string>;
  /** "METHOD /path" of every request, in order. */
  log: string[];
  close(): Promise<void>;
}

export async function startAuthServer(options: { port?: number } = {}): Promise<TestAuthServer> {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: KEY_ID, alg: "ES256", use: "sig" };

  const httpServer = createServer();
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  const issuerUrl = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/`);

  const issueToken = ({ audience, scope, issuer, expiresIn = 300, key }: TokenOptions) => {
    const now = Math.floor(Date.now() / 1000);
    const jwt = new SignJWT({ scope, client_id: "test-client" })
      .setProtectedHeader({ alg: "ES256", kid: KEY_ID, typ: "at+jwt" })
      .setIssuer(issuer ?? issuerUrl.href)
      .setSubject("test-user")
      .setAudience(audience)
      .setIssuedAt(now);
    if (expiresIn !== null) jwt.setExpirationTime(now + expiresIn);
    return jwt.sign(key ?? privateKey);
  };

  const clients = new Map<string, OAuthClientInformationFull>();
  const codes = new Map<string, { clientId: string; params: AuthorizationParams }>();
  const findCode = (client: OAuthClientInformationFull, code: string) => {
    const entry = codes.get(code);
    if (!entry || entry.clientId !== client.client_id) {
      throw new InvalidGrantError("Unknown authorization code");
    }
    return entry.params;
  };

  const provider: OAuthServerProvider = {
    clientsStore: {
      getClient: (clientId) => clients.get(clientId),
      registerClient: (client) => {
        const registered = { ...client, client_id: randomUUID() };
        clients.set(registered.client_id, registered);
        return registered;
      },
    },
    async authorize(client, params, res) {
      if (params.scopes?.some((scope) => !ALL_SCOPES.includes(scope))) {
        throw new InvalidScopeError("Unknown scope");
      }
      if (!params.resource) throw new InvalidTargetError("The resource parameter is required");
      const code = randomUUID();
      codes.set(code, { clientId: client.client_id, params });
      const target = new URL(params.redirectUri);
      target.searchParams.set("code", code);
      if (params.state) target.searchParams.set("state", params.state);
      res.redirect(302, target.href);
    },
    async challengeForAuthorizationCode(client, code) {
      return findCode(client, code).codeChallenge;
    },
    // The SDK's token handler has already checked the PKCE verifier at this point.
    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
      const params = findCode(client, code);
      codes.delete(code);
      if (redirectUri !== params.redirectUri) throw new InvalidGrantError("redirect_uri mismatch");
      if (resource?.href !== params.resource?.href) throw new InvalidTargetError("resource mismatch");
      const scope = params.scopes?.join(" ") ?? "";
      const accessToken = await issueToken({ audience: params.resource!.href, scope });
      return { access_token: accessToken, token_type: "Bearer", expires_in: 300, scope };
    },
    async exchangeRefreshToken() {
      throw new UnsupportedGrantTypeError("Refresh tokens are not supported");
    },
    async verifyAccessToken() {
      throw new Error("Not used: the resource server verifies tokens itself");
    },
  };

  const app = createMcpExpressApp();
  const log: string[] = [];
  app.use((req, _res, next) => {
    log.push(`${req.method} ${req.path}`);
    next();
  });
  // The SDK's own metadata has no jwks_uri, so this route has to come before its router.
  app.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.json({
      ...createOAuthMetadata({ provider, issuerUrl, scopesSupported: ALL_SCOPES }),
      grant_types_supported: ["authorization_code"],
      jwks_uri: new URL("/jwks", issuerUrl).href,
    });
  });
  app.get("/jwks", (_req, res) => {
    res.json({ keys: [jwk] });
  });
  app.use(mcpAuthRouter({ provider, issuerUrl, scopesSupported: ALL_SCOPES }));
  httpServer.on("request", app);

  return {
    issuer: issuerUrl.href,
    issueToken,
    log,
    close: () =>
      new Promise((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
      }),
  };
}
