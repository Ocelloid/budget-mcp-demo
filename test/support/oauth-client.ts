import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";

/**
 * An OAuth client that keeps its state in memory. Where a real client opens a browser, this one
 * requests the authorization URL itself and reads the callback parameters from the redirect.
 */
export class HeadlessOAuthProvider implements OAuthClientProvider {
  readonly redirectUrl = "http://127.0.0.1/callback";
  readonly clientMetadata = {
    client_name: "Headless test client",
    redirect_uris: [this.redirectUrl],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };

  authorizationUrl: URL | undefined;
  /** The query of the callback URL. It carries "iss" next to "code", and the SDK checks both. */
  callback = new URLSearchParams();
  #client: StoredOAuthClientInformation | undefined;
  #tokens: StoredOAuthTokens | undefined;
  #verifier = "";
  #discovery: OAuthDiscoveryState | undefined;

  clientInformation() {
    return this.#client;
  }
  saveClientInformation(client: StoredOAuthClientInformation) {
    this.#client = client;
  }
  tokens() {
    return this.#tokens;
  }
  saveTokens(tokens: StoredOAuthTokens) {
    this.#tokens = tokens;
  }
  codeVerifier() {
    return this.#verifier;
  }
  saveCodeVerifier(verifier: string) {
    this.#verifier = verifier;
  }

  /** Lets the SDK check that the code goes to the same authorization server that was asked for it. */
  discoveryState() {
    return this.#discovery;
  }
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.#discovery = state;
  }

  async redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
    const response = await fetch(url, { redirect: "manual" });
    const location = response.headers.get("location");
    this.callback = new URLSearchParams(location ? new URL(location).searchParams : undefined);
  }
}
