import { startAuthServer } from "./auth-server.ts";

const auth = await startAuthServer({ port: Number(process.env.PORT ?? 0) });
console.log(`TEST authorization server: it approves everyone, never use it for real data.
Set this variable for the MCP server:

export OAUTH_ISSUER=${auth.issuer}

Press Ctrl+C to stop.`);
