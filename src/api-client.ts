import type { ApiConfig } from "./config.ts";

export type HttpMethod = "GET" | "POST" | "DELETE";

/**
 * Calls the budget API. It only ever sends the server's own API key:
 * there is deliberately no way to pass the MCP client's token through it.
 */
export interface ApiClient {
  request(method: HttpMethod, path: string, body?: unknown): Promise<unknown>;
}

export class ApiError extends Error {
  override name = "ApiError";
}

interface Envelope {
  data?: unknown;
  error?: { code?: string; message?: string; field?: string };
}

export function createApiClient(config: ApiConfig): ApiClient {
  return {
    async request(method, path, body) {
      const call = `${method} ${path.split("?")[0]}`;

      let status: number;
      let ok: boolean;
      let text: string;
      try {
        const response = await fetch(`${config.apiUrl}/api/agent/v1${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          // Also covers reading the body, so a stalled response cannot hang a tool call.
          signal: AbortSignal.timeout(config.timeoutMs),
        });
        ({ status, ok } = response);
        text = await response.text();
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") {
          throw new ApiError(`TIMEOUT: ${call} did not finish within ${config.timeoutMs} ms`);
        }
        throw new ApiError(`NETWORK_ERROR: ${call} failed, the budget API is unreachable`);
      }

      const envelope = parseEnvelope(text);
      if (!envelope) {
        throw new ApiError(
          `INVALID_RESPONSE: ${call} returned HTTP ${status} with a body that is not a JSON object`,
        );
      }
      if (!ok) {
        const { code = String(status), message = "Request failed", field } = envelope.error ?? {};
        throw new ApiError(`${code}: ${message}${field ? ` (field: ${field})` : ""}`);
      }
      if (!("data" in envelope)) {
        throw new ApiError(`INVALID_RESPONSE: ${call} returned HTTP ${status} without a "data" field`);
      }
      return envelope.data;
    },
  };
}

function parseEnvelope(text: string): Envelope | undefined {
  try {
    const json: unknown = JSON.parse(text);
    return typeof json === "object" && json !== null && !Array.isArray(json) ? json : undefined;
  } catch {
    return undefined;
  }
}
