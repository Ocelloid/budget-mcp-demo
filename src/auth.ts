import { discoverAuthorizationServerMetadata } from "@modelcontextprotocol/client";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/express";
import {
  OAuthError,
  OAuthErrorCode,
  type AuthorizationServerMetadata,
} from "@modelcontextprotocol/server";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";

import { assertHttpsOrLoopback, ConfigError } from "./config.ts";

/** Asymmetric algorithms only: "none" and HMAC ("HS256") tokens are always rejected. */
const ALGORITHMS = ["RS256", "ES256"];

export interface AuthorizationServer {
  metadata: AuthorizationServerMetadata;
  jwksUrl: URL;
}

/** Reads the metadata of the configured issuer (RFC 8414 or OpenID Connect discovery). */
export async function discoverIssuer(issuer: URL): Promise<AuthorizationServer> {
  const metadata = await discoverAuthorizationServerMetadata(issuer);
  if (!metadata) throw new ConfigError("OAUTH_ISSUER does not publish authorization server metadata");
  if (new URL(metadata.issuer).href !== issuer.href) {
    throw new ConfigError("The issuer in the metadata does not match OAUTH_ISSUER");
  }
  if (typeof metadata.jwks_uri !== "string") {
    throw new ConfigError("The authorization server metadata has no jwks_uri");
  }
  const jwksUrl = new URL(metadata.jwks_uri);
  assertHttpsOrLoopback(jwksUrl, "jwks_uri");
  return { metadata, jwksUrl };
}

/**
 * Verifies JWT access tokens: signature, algorithm, issuer and expiry. The audience is only
 * reported here, as `resource`. requireBearerAuth compares it with its `expectedResource`,
 * and without that option nobody checks it.
 */
export function createTokenVerifier(options: {
  issuer: string;
  jwksUrl: URL;
  /** URL of this MCP endpoint, to find in the token's "aud". */
  resource: string;
}): OAuthTokenVerifier {
  const keys = createRemoteJWKSet(options.jwksUrl);

  return {
    async verifyAccessToken(token) {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          algorithms: ALGORITHMS,
          issuer: options.issuer,
          requiredClaims: ["exp"],
        }));
      } catch (error) {
        const reason = rejectionReason(error);
        // Anything else, such as unreachable signing keys, is our failure: the SDK answers 500.
        if (!reason) throw error;
        throw new OAuthError(OAuthErrorCode.InvalidToken, reason);
      }

      return {
        token,
        clientId: firstString(payload.client_id, payload.azp, payload.sub) ?? "unknown",
        scopes: typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : [],
        expiresAt: payload.exp,
        resource: audienceOf(payload, options.resource),
      };
    },
  };
}

/**
 * This server's entry in "aud", or undefined when there is none. The value has to come from the
 * token: returning the configured URL would make the expectedResource comparison always succeed.
 * The match is exact, while expectedResource alone would also accept an extra trailing slash.
 */
function audienceOf(payload: JWTPayload, resource: string): URL | undefined {
  const match = [payload.aud].flat().find((audience) => audience === resource);
  return match === undefined ? undefined : new URL(match);
}

function rejectionReason(error: unknown): string | undefined {
  if (error instanceof errors.JWTExpired) return "Token has expired";
  if (error instanceof errors.JWTClaimValidationFailed) {
    return `Token claim ${error.claim} is missing or not accepted`;
  }
  if (error instanceof errors.JOSEAlgNotAllowed) return "Token signing algorithm is not accepted";
  if (
    error instanceof errors.JWSSignatureVerificationFailed ||
    error instanceof errors.JWKSNoMatchingKey
  ) {
    return "Token signature is not valid";
  }
  if (
    error instanceof errors.JWSInvalid ||
    error instanceof errors.JWTInvalid ||
    error instanceof errors.JOSENotSupported
  ) {
    return "Token is malformed";
  }
  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string");
}
