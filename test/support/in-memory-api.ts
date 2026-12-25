/**
 * An in-memory stand-in for the budget API, for demos and tests. It implements only the
 * routes this MCP server calls, and records every request so tests can inspect them.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

import {
  addDays,
  createDemoData,
  isoDate,
  rates,
  type Account,
  type Currency,
  type Plan,
  type RecurringTemplate,
  type Transaction,
} from "./demo-data.ts";

export interface LoggedRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  /** HTTP status of the answer; a change happened only if this is 2xx. */
  status: number;
}

export interface InMemoryApi {
  url: string;
  apiKey: string;
  log: LoggedRequest[];
  close(): Promise<void>;
}

class RouteError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | undefined;

  constructor(status: number, code: string, message = code, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

const toUsd = (amount: number, currency: Currency) => amount / rates[currency];

function occurrences(template: RecurringTemplate, from: Date, to: Date) {
  const result = [];
  for (let offset = 0; ; offset++) {
    const lastDay = new Date(from.getFullYear(), from.getMonth() + offset + 1, 0).getDate();
    const day = Math.min(template.dayOfMonth, lastDay);
    const date = new Date(from.getFullYear(), from.getMonth() + offset, day);
    if (date > to) return result;
    if (date < from) continue;
    result.push({
      templateId: template.id,
      date: isoDate(date),
      amount: Number(template.amount),
      currency: template.currency,
      name: template.name,
      type: template.type,
      fromAccountId: template.fromAccountId ?? undefined,
      toAccountId: template.toAccountId ?? undefined,
      categoryId: template.categoryId ?? undefined,
    });
  }
}

function createRoutes(now: Date, data: ReturnType<typeof createDemoData>) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const thisMonth = isoDate(today).slice(0, 7);

  const balanceOf = (account: Account) =>
    data.transactions
      .filter((t) => t.status === "actual")
      .reduce((balance, t) => {
        if (t.fromAccountId === account.id) balance -= Number(t.amount);
        if (t.toAccountId === account.id) balance += Number(t.toAmount ?? t.amount);
        return balance;
      }, Number(account.initialBalance));

  const categoryFields = (id: string | null) => {
    const category = data.categories.find((c) => c.id === id);
    return {
      categoryName: category?.name ?? null,
      categoryIcon: category?.icon ?? null,
      categoryColor: category?.color ?? null,
    };
  };
  const listItem = ({ recurringTemplateId, createdById, updatedAt, ...t }: Transaction) => ({
    ...t,
    ...categoryFields(t.categoryId),
  });
  const withAccounts = (t: Transaction) => {
    const from = data.accounts.find((a) => a.id === t.fromAccountId);
    const to = data.accounts.find((a) => a.id === t.toAccountId);
    return {
      ...listItem(t),
      fromAccountName: from?.name ?? null,
      fromAccountCurrency: from?.currency ?? null,
      toAccountName: to?.name ?? null,
      toAccountCurrency: to?.currency ?? null,
    };
  };

  /** Actual transactions of a month, without those made by recurring payments. */
  const monthly = (month: string) =>
    data.transactions.filter(
      (t) => t.status === "actual" && !t.recurringTemplateId && t.date.startsWith(month),
    );
  const newestFirst = (a: Transaction, b: Transaction) =>
    b.date.localeCompare(a.date) || b.id.localeCompare(a.id);

  function insertTransaction(input: Partial<Transaction>, amount: number, toAmount?: number) {
    const row: Transaction = {
      id: randomUUID(),
      type: input.type!,
      fromAccountId: input.fromAccountId ?? null,
      toAccountId: input.toAccountId ?? null,
      amount: amount.toFixed(2),
      currency: input.currency!,
      toAmount: toAmount?.toFixed(2) ?? null,
      toCurrency: input.toCurrency ?? null,
      categoryId: input.categoryId ?? null,
      date: input.date!,
      description: input.description ?? null,
      status: input.status ?? "actual",
      planId: input.planId ?? null,
      recurringTemplateId: null,
      createdById: data.users[0]!.id,
      createdAt: new Date().toISOString(),
      updatedAt: null,
    };
    data.transactions.push(row);
    return row;
  }

  type Handler = (request: { id: string; query: URLSearchParams; body: any }) => unknown;

  const routes: Record<string, Handler> = {
    "GET /accounts": () =>
      data.accounts.map(({ updatedAt, ...account }) => {
        const balance = balanceOf(account as Account);
        const balanceUSD = toUsd(balance, account.currency);
        return {
          ...account,
          balance,
          balanceUSD,
          balanceRUB: balanceUSD * rates.RUB,
          creditLimit: account.creditLimit === null ? null : Number(account.creditLimit),
        };
      }),

    "GET /accounts/:id": ({ id }) => {
      const account = data.accounts.find((a) => a.id === id);
      if (!account) throw new RouteError(404, "NOT_FOUND");
      return {
        ...account,
        balance: balanceOf(account),
        recentTransactions: data.transactions
          .filter((t) => t.fromAccountId === id || t.toAccountId === id)
          .sort(newestFirst)
          .slice(0, 20),
        creditLimit: account.creditLimit === null ? null : Number(account.creditLimit),
      };
    },

    "POST /accounts": ({ body }) => {
      if (body.isCredit && !body.creditLimit) {
        throw new RouteError(400, "BAD_REQUEST", "A credit account needs a credit limit");
      }
      const account: Account = {
        id: randomUUID(),
        name: body.name,
        type: body.type,
        currency: body.currency,
        bank: body.bank ?? null,
        ownerId: body.ownerId,
        description: body.description ?? null,
        initialBalance: (body.initialBalance ?? 0).toFixed(2),
        isCredit: body.isCredit ?? false,
        creditLimit: body.creditLimit?.toFixed(2) ?? null,
        createdAt: new Date().toISOString(),
        updatedAt: null,
      };
      data.accounts.push(account);
      return account;
    },

    "GET /transactions": ({ query }) => {
      const limit = Number(query.get("limit") ?? 20);
      if (!(limit >= 1 && limit <= 50)) {
        throw new RouteError(400, "VALIDATION_ERROR", "limit must be between 1 and 50", "limit");
      }
      let cursor: { date: string; id: string } | undefined;
      const rawCursor = query.get("cursor");
      if (rawCursor) {
        try {
          cursor = JSON.parse(rawCursor);
        } catch {
          throw new RouteError(400, "VALIDATION_ERROR", "cursor must be JSON { date, id }", "cursor");
        }
      }
      const matches = (key: "type" | "status" | "categoryId", t: Transaction) =>
        !query.get(key) || query.get(key) === t[key];
      const accountId = query.get("accountId");
      const rows = data.transactions
        .filter(
          (t) =>
            matches("type", t) &&
            matches("status", t) &&
            matches("categoryId", t) &&
            (!accountId || t.fromAccountId === accountId || t.toAccountId === accountId) &&
            t.date >= (query.get("dateFrom") ?? "") &&
            t.date <= (query.get("dateTo") ?? "9999") &&
            (!cursor || t.date < cursor.date || (t.date === cursor.date && t.id < cursor.id)),
        )
        .sort(newestFirst);
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return {
        items: items.map(withAccounts),
        nextCursor: rows.length > limit && last ? { date: last.date, id: last.id } : null,
      };
    },

    "POST /transactions": ({ body }) => {
      if (body.type !== "income" && !body.fromAccountId) {
        throw new RouteError(400, "BAD_REQUEST", `A ${body.type} needs fromAccountId`);
      }
      if (body.type !== "expense" && !body.toAccountId) {
        throw new RouteError(400, "BAD_REQUEST", `A ${body.type} needs toAccountId`);
      }
      if (body.type === "transfer" && body.fromAccountId === body.toAccountId) {
        throw new RouteError(400, "BAD_REQUEST", "A transfer needs two different accounts");
      }
      return insertTransaction(body, body.amount, body.toAmount);
    },

    "POST /transactions/:id/confirm": ({ id }) => {
      const row = data.transactions.find((t) => t.id === id && t.status === "planned");
      if (!row) throw new RouteError(404, "NOT_FOUND");
      row.status = "actual";
      const plan = data.plans.find((p) => p.id === row.planId);
      if (plan) {
        const items = data.transactions.filter((t) => t.planId === plan.id);
        plan.status = items.every((t) => t.status === "actual") ? "completed" : "partial";
      }
      return row;
    },

    // Like the real API, deleting an unknown ID also reports success.
    "DELETE /transactions/:id": ({ id }) => {
      const index = data.transactions.findIndex((t) => t.id === id);
      if (index >= 0) data.transactions.splice(index, 1);
      return { success: true };
    },

    "GET /categories": ({ query }) => {
      const month = query.get("month");
      return data.categories.map((category) => {
        const limit = month && data.limits.find((l) => l.categoryId === category.id);
        return { ...category, limit: limit ? { id: `${category.id}:${month}`, month, ...limit } : null };
      });
    },

    "GET /categories/spending": ({ query }) => {
      const month = query.get("month");
      if (!month) {
        throw new RouteError(400, "VALIDATION_ERROR", "Query param month is required (YYYY-MM)", "month");
      }
      const totals = new Map<string, number>();
      for (const t of monthly(month)) {
        if (t.type !== "expense" || !t.categoryId) continue;
        const usd = toUsd(Number(t.amount), t.currency);
        totals.set(t.categoryId, (totals.get(t.categoryId) ?? 0) + usd);
      }
      return [...totals].map(([categoryId, total]) => ({
        categoryId,
        totalAmount: total,
        total,
        currency: "USD",
        ...categoryFields(categoryId),
        type: "expense",
      }));
    },

    "GET /plans": () =>
      data.plans.map(({ createdById, updatedAt, ...plan }) => {
        const items = data.transactions.filter((t) => t.planId === plan.id);
        return {
          ...plan,
          totalItems: items.length,
          actualItems: items.filter((t) => t.status === "actual").length,
        };
      }),

    "POST /plans": ({ body }) => {
      const plan: Plan = {
        id: randomUUID(),
        name: body.name,
        plannedDate: body.plannedDate,
        description: body.description ?? null,
        status: "planned",
        createdById: data.users[0]!.id,
        createdAt: new Date().toISOString(),
        updatedAt: null,
      };
      data.plans.push(plan);
      for (const { amount, ...item } of body.items) {
        insertTransaction(
          { ...item, type: "expense", date: plan.plannedDate, status: "planned", planId: plan.id },
          amount,
        );
      }
      return plan;
    },

    "GET /recurring": () =>
      data.recurring.map((template) => ({
        ...template,
        nextOccurrence: occurrences(template, today, addDays(today, 62))[0]?.date ?? null,
      })),

    "GET /recurring/upcoming": ({ query }) =>
      data.recurring.flatMap((template) =>
        occurrences(template, today, addDays(today, Number(query.get("days") ?? 30))),
      ),

    "GET /dashboard": () => {
      const accounts = data.accounts.map((account) => {
        const balance = balanceOf(account);
        return { ...account, balance, balanceUSD: toUsd(balance, account.currency) };
      });
      const stats = new Map<string, { t: Transaction; total: number }>();
      for (const t of monthly(thisMonth)) {
        const key = `${t.categoryId}:${t.type}`;
        stats.set(key, { t, total: (stats.get(key)?.total ?? 0) + Number(t.amount) });
      }
      return {
        totalUSD: accounts.reduce((sum, a) => sum + a.balanceUSD, 0),
        accounts,
        categoryStats: [...stats.values()].map(({ t, total }) => ({
          categoryId: t.categoryId,
          ...categoryFields(t.categoryId),
          totalAmount: total.toFixed(2),
          type: t.type,
        })),
        recentTransactions: data.transactions
          .filter((t) => t.status === "actual")
          .sort(newestFirst)
          .slice(0, 5)
          .map(listItem),
        upcoming: data.transactions
          .filter((t) => t.status === "planned" && t.date >= isoDate(today))
          .sort((a, b) => a.date.localeCompare(b.date))
          .slice(0, 5)
          .map(listItem),
        recurringOccurrences: data.recurring
          .flatMap((template) => occurrences(template, today, addDays(today, 30)))
          .slice(0, 10),
      };
    },

    "GET /dashboard/category-limits": () =>
      data.limits.map(({ categoryId, limitAmount }) => ({
        categoryId,
        limitAmount,
        ...categoryFields(categoryId),
        // Like the real API, this adds up amounts without converting currencies.
        spent: monthly(thisMonth)
          .filter((t) => t.type === "expense" && t.categoryId === categoryId)
          .reduce((sum, t) => sum + Number(t.amount), 0)
          .toFixed(2),
      })),

    "GET /settings": () => data.settings,
    "GET /users": () => data.users,
    "GET /exchange/rates": () => rates,
  };

  return (method: string, path: string) => {
    for (const [route, handler] of Object.entries(routes)) {
      const [routeMethod, template] = route.split(" ") as [string, string];
      const pattern = new RegExp(`^${template.replace(":id", "(?<id>[0-9a-f-]{36})")}$`);
      const match = routeMethod === method && pattern.exec(path);
      if (match) return { handler, id: match.groups?.id ?? "" };
    }
    throw new RouteError(404, "NOT_FOUND", `Unknown route: ${method} ${path}`);
  };
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of request.setEncoding("utf8")) text += chunk;
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new RouteError(400, "INVALID_JSON", "Invalid JSON body");
  }
}

export async function startInMemoryApi(
  options: {
    apiKey?: string;
    port?: number;
    now?: Date;
    data?: ReturnType<typeof createDemoData>;
  } = {},
): Promise<InMemoryApi> {
  const { apiKey = "demo-key", port = 0, now = new Date() } = options;
  const findRoute = createRoutes(now, options.data ?? createDemoData(now));
  const log: LoggedRequest[] = [];

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const method = request.method ?? "GET";
    const path = url.pathname.replace(/^\/api\/agent\/v1/, "");
    const { authorization } = request.headers;
    const entry: LoggedRequest = { method, path: path + url.search, authorization, status: 0 };
    log.push(entry);

    let status = 200;
    let payload: unknown;
    try {
      if (authorization !== `Bearer ${apiKey}`) {
        throw new RouteError(401, "UNAUTHORIZED", "Invalid or missing API key");
      }
      const { handler, id } = findRoute(method, path);
      payload = { data: handler({ id, query: url.searchParams, body: await readBody(request) }) };
      if (method === "POST" && !path.endsWith("/confirm")) status = 201;
    } catch (error) {
      const known = error instanceof RouteError;
      if (!known) console.error(error);
      status = known ? error.status : 500;
      payload = {
        error: known
          ? { code: error.code, message: error.message, field: error.field }
          : { code: "INTERNAL_ERROR", message: "Internal server error" },
      };
    }
    entry.status = status;
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    apiKey,
    log,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
