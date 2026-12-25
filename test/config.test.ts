import assert from "node:assert/strict";
import { it } from "node:test";

import { loadApiConfig, loadHttpConfig } from "../src/config.ts";

const env = {
  BUDGET_API_URL: "https://budget.example/",
  BUDGET_API_KEY: "demo-key",
  OAUTH_ISSUER: "https://login.example",
};

it("applies defaults and drops the trailing slash", () => {
  assert.deepEqual(loadHttpConfig(env), {
    api: { apiUrl: "https://budget.example", apiKey: "demo-key", timeoutMs: 10_000 },
    port: 0,
    issuer: new URL("https://login.example"),
  });
});

it("rejects missing and invalid values", () => {
  assert.throws(() => loadApiConfig({ ...env, BUDGET_API_URL: undefined }), /BUDGET_API_URL is required/);
  assert.throws(() => loadApiConfig({ ...env, BUDGET_API_URL: "budget" }), /not a valid URL/);
  assert.throws(() => loadApiConfig({ ...env, BUDGET_API_TIMEOUT_MS: "soon" }), /BUDGET_API_TIMEOUT_MS/);
  assert.throws(() => loadHttpConfig({ ...env, OAUTH_ISSUER: undefined }), /OAUTH_ISSUER is required/);
  assert.throws(() => loadHttpConfig({ ...env, PORT: "70000" }), /PORT/);
});

it("allows plain http for localhost only", () => {
  assert.throws(() => loadApiConfig({ ...env, BUDGET_API_URL: "http://budget.example" }), /must use https/);
  assert.throws(() => loadHttpConfig({ ...env, OAUTH_ISSUER: "http://login.example" }), /must use https/);
  assert.doesNotThrow(() => loadApiConfig({ ...env, BUDGET_API_URL: "http://localhost:3000" }));
});
