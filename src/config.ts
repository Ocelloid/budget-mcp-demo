export interface ApiConfig {
  /** Base URL of the budget API, without a trailing slash. */
  apiUrl: string;
  apiKey: string;
  timeoutMs: number;
}

export interface HttpConfig {
  api: ApiConfig;
  /** 0 means "any free port". */
  port: number;
  /** Issuer identifier of the authorization server whose tokens are accepted. */
  issuer: URL;
}

type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Bearer tokens and signing keys must not travel in clear text, except on this machine. */
export function assertHttpsOrLoopback(url: URL, label: string): void {
  const ok =
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!ok) {
    throw new ConfigError(`${label} must use https (plain http is allowed for localhost only)`);
  }
}

function requiredUrl(env: Env, name: string): URL {
  const raw = env[name];
  if (!raw) throw new ConfigError(`${name} is required`);
  if (!URL.canParse(raw)) throw new ConfigError(`${name} is not a valid URL`);
  const url = new URL(raw);
  assertHttpsOrLoopback(url, name);
  return url;
}

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function loadApiConfig(env: Env): ApiConfig {
  const url = requiredUrl(env, "BUDGET_API_URL");
  if (!env.BUDGET_API_KEY) throw new ConfigError("BUDGET_API_KEY is required");
  return {
    apiUrl: url.href.replace(/\/+$/, ""),
    apiKey: env.BUDGET_API_KEY,
    timeoutMs: integer(env, "BUDGET_API_TIMEOUT_MS", 10_000, 1, 300_000),
  };
}

export function loadHttpConfig(env: Env): HttpConfig {
  return {
    api: loadApiConfig(env),
    port: integer(env, "PORT", 0, 0, 65_535),
    issuer: requiredUrl(env, "OAUTH_ISSUER"),
  };
}
