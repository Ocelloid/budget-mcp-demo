import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it, type TestContext } from "node:test";

import { InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { buildServer } from "../src/server.ts";
import { addDays, ids, isoDate } from "./support/demo-data.ts";
import { startInMemoryApi, type InMemoryApi } from "./support/in-memory-api.ts";
import { pinnedClient, REVISIONS } from "./support/protocol.ts";

const READ_TOOLS = [
  "accounts_get",
  "accounts_list",
  "categories_list",
  "categories_spending",
  "dashboard_category_limits",
  "dashboard_summary",
  "exchange_rates",
  "plans_list",
  "recurring_list",
  "recurring_upcoming",
  "settings_get",
  "transactions_list",
  "users_list",
];
const WRITE_TOOLS = [
  "accounts_create",
  "plans_create",
  "transactions_confirm",
  "transactions_create",
  "transactions_delete",
];

const NOW = new Date(2026, 4, 15, 12);
const MISSING_ID = "90000000-0000-4000-8000-000000000000";

for (const revision of REVISIONS) {
  describe(`protocol revision ${revision}`, () => {
    async function connect(
      apiUrl: string,
      options: { apiKey?: string; timeoutMs?: number; enforceScopes?: boolean } = {},
    ) {
      const { apiKey = "demo-key", timeoutMs = 5_000, enforceScopes = false } = options;
      const client = pinnedClient(revision);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      // The same entry point as in src/stdio.ts, only without a process: it serves both revisions.
      serveStdio(() => buildServer({ apiUrl, apiKey, timeoutMs }, { enforceScopes }), {
        transport: serverTransport,
      });
      await client.connect(clientTransport);

      const raw = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name, arguments: args });
        const [content] = result.content as { text: string }[];
        return { isError: result.isError === true, text: content!.text };
      };
      return {
        client,
        /** Calls a tool that must succeed and returns the parsed result. */
        async call(name: string, args?: Record<string, unknown>): Promise<any> {
          const { isError, text } = await raw(name, args);
          assert.equal(isError, false, text);
          return JSON.parse(text);
        },
        /** Calls a tool that must fail and returns the error text. */
        async fail(name: string, args?: Record<string, unknown>): Promise<string> {
          const { isError, text } = await raw(name, args);
          assert.equal(isError, true, `${name} should have failed, got: ${text}`);
          return text;
        },
      };
    }

    type Session = Awaited<ReturnType<typeof connect>>;

    describe("tool list", () => {
      it("has exactly 18 tools, each with a title, a description and annotations", async () => {
        const { client } = await connect("http://127.0.0.1:1");
        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((t) => t.name).sort(), [...READ_TOOLS, ...WRITE_TOOLS].sort());
        assert.equal(tools.length, 18);
        for (const tool of tools) {
          assert.ok(tool.title, `${tool.name} has no title`);
          assert.ok(tool.description, `${tool.name} has no description`);
          assert.equal(tool.annotations?.readOnlyHint, READ_TOOLS.includes(tool.name), tool.name);
          assert.equal(tool.annotations?.destructiveHint, tool.name === "transactions_delete", tool.name);
        }
      });

      it("describes IDs and dates by format only, without zod's regular expressions", async () => {
        const { client } = await connect("http://127.0.0.1:1");
        const { tools } = await client.listTools();

        const formats: string[] = [];
        const visit = (node: unknown): void => {
          if (typeof node !== "object" || node === null) return;
          if ("format" in node && typeof node.format === "string") {
            formats.push(node.format);
            assert.ok(!("pattern" in node), `a pattern repeats the format: ${JSON.stringify(node)}`);
          }
          Object.values(node).forEach(visit);
        };
        visit(tools.map((tool) => tool.inputSchema));
        assert.deepEqual([...new Set(formats)].sort(), ["date", "uuid"]);
        assert.equal(formats.length, 17);
      });
    });

    describe("tools against the in-memory API", () => {
      let api: InMemoryApi;
      let session: Session;

      beforeEach(async (t) => {
        api = await startInMemoryApi({ now: NOW });
        session = await connect(api.url);
        (t as TestContext).after(() => api.close());
      });

      const lastRequest = () => {
        const { method, path } = api.log.at(-1)!;
        return `${method} ${path}`;
      };

      it("accounts_list", async () => {
        const accounts = await session.call("accounts_list");
        assert.equal(lastRequest(), "GET /accounts");
        assert.deepEqual(
          accounts.map((a: any) => [a.name, a.balance]),
          [
            // 1500 + 4000 - 1350 - 81 - 13.5 - 270; the planned 300 does not count.
            ["Everyday card", 3785.5],
            ["Cash", 300],
            ["Credit card", -18],
          ],
        );
      });

      it("accounts_get", async () => {
        const account = await session.call("accounts_get", { id: ids.cash });
        assert.equal(lastRequest(), `GET /accounts/${ids.cash}`);
        assert.equal(account.name, "Cash");
        assert.equal(account.recentTransactions.length, 1);
      });

      it("accounts_create", async () => {
        const created = await session.call("accounts_create", {
          name: "Savings",
          type: "card",
          currency: "USD",
          ownerId: ids.user,
          initialBalance: 50,
        });
        assert.equal(lastRequest(), "POST /accounts");
        assert.equal(created.initialBalance, "50.00");
        const accounts = await session.call("accounts_list");
        assert.equal(accounts.find((a: any) => a.id === created.id).balance, 50);
      });

      it("transactions_list applies filters", async () => {
        const byCategory = await session.call("transactions_list", { categoryId: ids.groceries });
        assert.deepEqual(
          byCategory.items.map((t: any) => t.description).sort(),
          ["Online order", "Weekly groceries"],
        );
        const combined = await session.call("transactions_list", {
          type: "expense",
          status: "actual",
          accountId: ids.everydayCard,
          dateFrom: "2026-05-02",
          dateTo: "2026-05-31",
        });
        assert.deepEqual(
          combined.items.map((t: any) => t.description).sort(),
          ["Coffee and cake", "Weekly groceries"],
        );
      });

      it("transactions_list follows nextCursor through all pages", async () => {
        const all = await session.call("transactions_list");
        assert.equal(all.items.length, 7);
        assert.equal(all.nextCursor, null);

        const seen: string[] = [];
        let cursor: unknown;
        let pages = 0;
        do {
          const page = await session.call("transactions_list", { limit: 3, ...(cursor ? { cursor } : {}) });
          seen.push(...page.items.map((t: any) => t.id));
          cursor = page.nextCursor;
          pages++;
        } while (cursor && pages < 10);

        assert.equal(pages, 3);
        assert.deepEqual(seen, all.items.map((t: any) => t.id));
      });

      it("transactions_create", async () => {
        const created = await session.call("transactions_create", {
          type: "expense",
          fromAccountId: ids.cash,
          amount: 12.5,
          currency: "USD",
          date: "2026-05-15",
          description: "Book",
        });
        assert.equal(lastRequest(), "POST /transactions");
        assert.equal(created.amount, "12.50");
        assert.equal(created.status, "actual");
        assert.equal((await session.call("accounts_get", { id: ids.cash })).balance, 287.5);
      });

      it("transactions_confirm makes a planned transaction count", async () => {
        const confirmed = await session.call("transactions_confirm", { id: ids.planned });
        assert.equal(lastRequest(), `POST /transactions/${ids.planned}/confirm`);
        assert.equal(confirmed.status, "actual");
        assert.equal((await session.call("accounts_get", { id: ids.everydayCard })).balance, 3485.5);
        assert.equal((await session.call("plans_list"))[0].status, "completed");
      });

      it("transactions_delete", async () => {
        const result = await session.call("transactions_delete", { id: ids.planned });
        assert.equal(lastRequest(), `DELETE /transactions/${ids.planned}`);
        assert.deepEqual(result, { success: true });
        assert.equal((await session.call("transactions_list")).items.length, 6);
      });

      it("categories_list", async () => {
        const plain = await session.call("categories_list");
        assert.equal(lastRequest(), "GET /categories");
        assert.equal(plain.length, 4);
        assert.ok(plain.every((c: any) => c.limit === null));

        const withLimits = await session.call("categories_list", { month: "2026-05" });
        assert.equal(lastRequest(), "GET /categories?month=2026-05");
        assert.equal(withLimits.find((c: any) => c.id === ids.groceries).limit.limitAmount, "600.00");
      });

      it("categories_spending converts to USD and skips recurring payments", async () => {
        const spending = await session.call("categories_spending", { month: "2026-05" });
        const totals = Object.fromEntries(spending.map((s: any) => [s.categoryName, s.total]));
        // Groceries: 81 GEL / 2.7 + 18 EUR / 0.9. Rent is a recurring payment.
        assert.deepEqual(totals, { Groceries: 50, Cafes: 5 });
      });

      it("plans_list", async () => {
        const [plan] = await session.call("plans_list");
        assert.equal(lastRequest(), "GET /plans");
        assert.deepEqual([plan.name, plan.totalItems, plan.actualItems], ["Weekend trip", 1, 0]);
      });

      it("plans_create", async () => {
        const plan = await session.call("plans_create", {
          name: "New desk",
          plannedDate: "2026-06-01",
          items: [
            { fromAccountId: ids.cash, amount: 100, currency: "USD", description: "Desk" },
            { fromAccountId: ids.cash, amount: 20, currency: "USD", description: "Lamp" },
          ],
        });
        assert.equal(lastRequest(), "POST /plans");
        const listed = (await session.call("plans_list")).find((p: any) => p.id === plan.id);
        assert.equal(listed.totalItems, 2);
      });

      it("recurring_list", async () => {
        const [rent] = await session.call("recurring_list");
        assert.equal(lastRequest(), "GET /recurring");
        assert.equal(rent.nextOccurrence, "2026-06-01");
      });

      it("recurring_upcoming", async () => {
        const upcoming = await session.call("recurring_upcoming", { days: 60 });
        assert.equal(lastRequest(), "GET /recurring/upcoming?days=60");
        assert.deepEqual(upcoming.map((o: any) => o.date), ["2026-06-01", "2026-07-01"]);
      });

      it("dashboard_summary", async () => {
        const summary = await session.call("dashboard_summary");
        assert.equal(lastRequest(), "GET /dashboard");
        assert.equal(summary.accounts.length, 3);
        assert.equal(summary.recentTransactions.length, 5);
        assert.equal(summary.upcoming[0].date, isoDate(addDays(NOW, 7)));
        // 3785.5 GEL / 2.7 + 300 USD - 18 EUR / 0.9
        assert.equal(summary.totalUSD.toFixed(2), "1682.04");
      });

      it("dashboard_category_limits", async () => {
        const limits = await session.call("dashboard_category_limits");
        assert.equal(lastRequest(), "GET /dashboard/category-limits");
        const cafes = limits.find((l: any) => l.categoryId === ids.cafes);
        assert.deepEqual([cafes.limitAmount, cafes.spent], ["200.00", "13.50"]);
      });

      it("settings_get", async () => {
        const settings = await session.call("settings_get");
        assert.equal(lastRequest(), "GET /settings");
        assert.equal(settings.largeTxThresholdUSD, 1000);
      });

      it("users_list", async () => {
        const users = await session.call("users_list");
        assert.equal(lastRequest(), "GET /users");
        assert.equal(users[0].id, ids.user);
      });

      it("exchange_rates", async () => {
        const rates = await session.call("exchange_rates");
        assert.equal(lastRequest(), "GET /exchange/rates");
        assert.equal(rates.USD, 1);
      });

      it("rejects invalid input before calling the API", async () => {
        const expense = { type: "expense", fromAccountId: ids.cash, amount: 1, currency: "USD" };
        await session.fail("transactions_create", { ...expense, date: "15.05.2026" });
        await session.fail("transactions_create", { ...expense, date: "2026-02-30" });
        await session.fail("transactions_create", { ...expense, amount: -1, date: "2026-05-15" });
        await session.fail("transactions_list", { limit: 51 });
        await session.fail("transactions_list", { cursor: { date: "yesterday", id: ids.planned } });
        await session.fail("categories_spending", { month: "2026-13" });
        await session.fail("transactions_delete", { id: "../accounts" });
        assert.deepEqual(api.log, []);
      });

      it("rejects an argument it does not know instead of dropping it", async () => {
        const expense = { type: "expense", fromAccountId: ids.cash, amount: 1, currency: "USD", date: "2026-05-15" };
        // "statuses" used to be dropped, and the default status made this an actual expense.
        assert.match(
          await session.fail("transactions_create", { ...expense, statuses: "planned" }),
          /Unrecognized key: "statuses"/,
        );
        assert.match(await session.fail("transactions_list", { acountId: ids.cash }), /Unrecognized key: "acountId"/);
        const item = { fromAccountId: ids.cash, amount: 100, currency: "USD" };
        assert.match(
          await session.fail("plans_create", { name: "Desk", plannedDate: "2026-06-01", items: [{ ...item, note: "oak" }] }),
          /Unrecognized key: "note"/,
        );
        assert.deepEqual(api.log, []);

        // A cursor is the API's own value and goes back as it came: a field unknown here must not stop the next page.
        const first = await session.call("transactions_list", { limit: 1 });
        const second = await session.call("transactions_list", { limit: 1, cursor: { ...first.nextCursor, sort: "date" } });
        assert.notEqual(second.items[0].id, first.items[0].id);
      });

      it("passes API errors on with their code", async () => {
        assert.match(await session.fail("accounts_get", { id: MISSING_ID }), /NOT_FOUND/);
        const text = await session.fail("transactions_create", {
          type: "transfer",
          fromAccountId: ids.cash,
          amount: 1,
          currency: "USD",
          date: "2026-05-15",
        });
        assert.match(text, /BAD_REQUEST: A transfer needs toAccountId/);
      });

      it("reports a wrong API key without revealing it", async () => {
        const { fail } = await connect(api.url, { apiKey: "wrong-key-value" });
        const text = await fail("accounts_list");
        assert.match(text, /UNAUTHORIZED/);
        assert.doesNotMatch(text, /wrong-key-value/);
      });

      it("denies every tool when scopes are enforced and there is no token", async () => {
        const { fail } = await connect(api.url, { enforceScopes: true });
        assert.match(await fail("accounts_list"), /insufficient_scope/);
        assert.match(await fail("transactions_delete", { id: ids.planned }), /insufficient_scope/);
        assert.deepEqual(api.log, []);
      });
    });

    describe("broken API", () => {
      let respond: RequestListener;
      const server = createServer((req, res) => respond(req, res));
      let url: string;

      before(async () => {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      });
      after(() => {
        server.close();
        server.closeAllConnections();
      });

      it("explains a response that is not JSON", async () => {
        respond = (_req, res) => res.writeHead(502).end("<html>Bad gateway</html>");
        const { fail } = await connect(url);
        assert.match(
          await fail("accounts_list"),
          /INVALID_RESPONSE: GET \/accounts returned HTTP 502 with a body that is not a JSON object/,
        );
      });

      it("explains a JSON response without data", async () => {
        respond = (_req, res) => res.end("{}");
        const { fail } = await connect(url);
        assert.match(await fail("accounts_list"), /without a "data" field/);
      });

      it("times out when headers or the body never arrive", async () => {
        const { fail } = await connect(url, { timeoutMs: 100 });
        respond = () => {};
        assert.match(await fail("accounts_list"), /TIMEOUT: GET \/accounts did not finish within 100 ms/);
        respond = (_req, res) => void res.write('{"data":');
        assert.match(await fail("accounts_list"), /TIMEOUT/);
      });

      it("explains an unreachable API", async () => {
        // A port that was free a moment ago, so nothing listens on it.
        const closed = createServer();
        await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
        const { port } = closed.address() as AddressInfo;
        await new Promise((resolve) => closed.close(resolve));

        const { fail } = await connect(`http://127.0.0.1:${port}`);
        assert.match(await fail("accounts_list"), /NETWORK_ERROR/);
      });
    });
  });
}
