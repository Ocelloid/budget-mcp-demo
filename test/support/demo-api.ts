import { startInMemoryApi } from "./in-memory-api.ts";

const api = await startInMemoryApi({ port: Number(process.env.PORT ?? 0) });
console.log(`In-memory budget API with fictional data. Set these variables for the MCP server:

export BUDGET_API_URL=${api.url}
export BUDGET_API_KEY=${api.apiKey}

Press Ctrl+C to stop.`);
