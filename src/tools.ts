import { z, type ZodRawShape } from "zod";

import type { ApiClient } from "./api-client.ts";

export const READ_SCOPE = "budget:read";
export const WRITE_SCOPE = "budget:write";
export const ALL_SCOPES = [READ_SCOPE, WRITE_SCOPE];

export interface Tool {
  name: string;
  title: string;
  description: string;
  scope: typeof READ_SCOPE | typeof WRITE_SCOPE;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  inputSchema: ZodRawShape;
  run(api: ApiClient, input: never): Promise<unknown>;
}

type Spec<S extends ZodRawShape> = {
  name: string;
  title: string;
  description: string;
  inputSchema: S;
  run(api: ApiClient, input: z.infer<z.ZodObject<S>>): Promise<unknown>;
};

function readTool<S extends ZodRawShape>(spec: Spec<S>): Tool {
  return {
    ...spec,
    scope: READ_SCOPE,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  };
}

function writeTool<S extends ZodRawShape>(
  spec: Spec<S> & { destructive?: boolean; idempotent?: boolean },
): Tool {
  const { destructive = false, idempotent = false, ...rest } = spec;
  return {
    ...rest,
    scope: WRITE_SCOPE,
    annotations: {
      readOnlyHint: false,
      destructiveHint: destructive,
      idempotentHint: idempotent,
      openWorldHint: false,
    },
  };
}

/**
 * Checks the value with `schema`, but publishes only its format. By itself zod 4 also puts the
 * regular expression into the JSON Schema. Six of the 18 tools take an ID or a date, and that alone
 * made the input schemas almost half as long again: 7,021 characters instead of 4,787.
 */
const published = (format: "uuid" | "date", schema: z.ZodType<string>, message: string) =>
  z.string().refine((value) => schema.safeParse(value).success, message).meta({ format });

/**
 * An object that rejects keys it does not know. A plain z.object drops them silently: a call with
 * `statuses: "planned"` created an actual transaction, because `status` has a default.
 * The published schema stays as it was. `additionalProperties: false` would change all 18 tool
 * definitions, and the recorded eval answers are tied to them.
 */
const strict = <S extends ZodRawShape>(shape: S) =>
  z.strictObject(shape).meta({ additionalProperties: undefined });

/** What the arguments of a call are checked against, by the server and by the eval grader. */
export const argumentsOf = (tool: Tool) => strict(tool.inputSchema);

// Any 8-4-4-4-12 hex ID. In zod 4 z.uuid() also checks the version digit, which zod 3 did not.
const id = published("uuid", z.guid(), "Expected an ID in UUID format");
const currency = z.enum(["RUB", "USD", "EUR", "GEL"]);
const transactionType = z.enum(["income", "expense", "transfer"]);
const transactionStatus = z.enum(["planned", "actual"]);
// Also rejects dates that do not exist, such as 2026-02-30.
const date = published("date", z.iso.date(), "Expected an existing date as YYYY-MM-DD");
const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expected a month as YYYY-MM")
  .describe("Month as YYYY-MM");

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const tools: Tool[] = [
  readTool({
    name: "accounts_list",
    title: "List accounts",
    description: "List all accounts with current balances and their USD and RUB equivalents.",
    inputSchema: {},
    run: (api) => api.request("GET", "/accounts"),
  }),
  readTool({
    name: "accounts_get",
    title: "Get account",
    description: "Get one account by ID with its balance and up to 20 most recent transactions.",
    inputSchema: { id: id.describe("Account ID from accounts_list") },
    run: (api, input) => api.request("GET", `/accounts/${input.id}`),
  }),
  writeTool({
    name: "accounts_create",
    title: "Create account",
    description: "Create a cash or card account. A credit account also needs creditLimit.",
    inputSchema: {
      name: z.string().min(1).max(100),
      type: z.enum(["cash", "card"]),
      currency,
      bank: z.string().max(100).optional(),
      ownerId: z.string().describe("Owner's user ID from users_list"),
      description: z.string().optional(),
      initialBalance: z.number().default(0),
      isCredit: z.boolean().default(false),
      creditLimit: z.number().positive().nullable().optional(),
    },
    run: (api, input) => api.request("POST", "/accounts", input),
  }),
  readTool({
    name: "transactions_list",
    title: "List transactions",
    description:
      "List transactions, newest first, with optional filters. When the result has a non-null " +
      "nextCursor, pass it back as cursor with the same filters to get the next page.",
    inputSchema: {
      limit: z.number().int().min(1).max(50).default(20),
      // Not strict: the cursor is the API's own value, so a field unknown here is not the caller's mistake.
      cursor: z
        .object({ date, id })
        .optional()
        .describe("nextCursor from the previous page, unchanged"),
      dateFrom: date.optional().describe("First day to include, YYYY-MM-DD"),
      dateTo: date.optional().describe("Last day to include, YYYY-MM-DD"),
      type: transactionType.optional(),
      accountId: id.optional().describe("Matches either side of a transfer"),
      categoryId: id.optional(),
      status: transactionStatus.optional(),
    },
    run: (api, { cursor, ...filters }) =>
      api.request(
        "GET",
        `/transactions${query({ ...filters, cursor: cursor && JSON.stringify(cursor) })}`,
      ),
  }),
  writeTool({
    name: "transactions_create",
    title: "Create transaction",
    description:
      "Record an expense (needs fromAccountId), an income (needs toAccountId) or a transfer " +
      "(needs both, and toAmount with toCurrency when the currencies differ).",
    inputSchema: {
      type: transactionType,
      fromAccountId: id.optional(),
      toAccountId: id.optional(),
      amount: z.number().positive(),
      currency,
      toAmount: z.number().positive().optional(),
      toCurrency: currency.optional(),
      categoryId: id.optional(),
      date: date.describe("YYYY-MM-DD"),
      description: z.string().max(500).optional(),
      status: transactionStatus.default("actual"),
      planId: id.optional(),
    },
    run: (api, input) => api.request("POST", "/transactions", input),
  }),
  writeTool({
    name: "transactions_confirm",
    title: "Confirm planned transaction",
    description: "Mark a planned transaction as actual, which makes it count towards balances.",
    idempotent: true,
    inputSchema: { id: id.describe("ID of a transaction with status planned") },
    run: (api, input) => api.request("POST", `/transactions/${input.id}/confirm`),
  }),
  writeTool({
    name: "transactions_delete",
    title: "Delete transaction",
    description: "Permanently delete a transaction. This cannot be undone.",
    destructive: true,
    idempotent: true,
    inputSchema: { id: id.describe("Transaction ID from transactions_list") },
    run: (api, input) => api.request("DELETE", `/transactions/${input.id}`),
  }),
  readTool({
    name: "categories_list",
    title: "List categories",
    description: "List income and expense categories. With month, include that month's limits.",
    inputSchema: { month: month.optional() },
    run: (api, input) => api.request("GET", `/categories${query(input)}`),
  }),
  readTool({
    name: "categories_spending",
    title: "Spending by category",
    description:
      "Actual expenses per category for one month, converted to USD. Transactions made by " +
      "recurring payments are not included.",
    inputSchema: { month },
    run: (api, input) => api.request("GET", `/categories/spending${query(input)}`),
  }),
  readTool({
    name: "plans_list",
    title: "List spending plans",
    description: "List spending plans with the number of items in total and already paid.",
    inputSchema: {},
    run: (api) => api.request("GET", "/plans"),
  }),
  writeTool({
    name: "plans_create",
    title: "Create spending plan",
    description: "Create a spending plan. Each item becomes a planned expense on plannedDate.",
    inputSchema: {
      name: z.string().min(1).max(200),
      plannedDate: date.describe("YYYY-MM-DD"),
      description: z.string().max(500).optional(),
      items: z
        .array(
          strict({
            fromAccountId: id,
            categoryId: id.optional(),
            amount: z.number().positive(),
            currency,
            description: z.string().max(500).optional(),
          }),
        )
        .min(1),
    },
    run: (api, input) => api.request("POST", "/plans", input),
  }),
  readTool({
    name: "recurring_list",
    title: "List recurring payments",
    description: "List recurring payment templates with their next occurrence.",
    inputSchema: {},
    run: (api) => api.request("GET", "/recurring"),
  }),
  readTool({
    name: "recurring_upcoming",
    title: "Upcoming recurring payments",
    description: "List occurrences of active recurring payments for the next days.",
    inputSchema: { days: z.number().int().min(1).max(365).default(30) },
    run: (api, input) => api.request("GET", `/recurring/upcoming${query(input)}`),
  }),
  readTool({
    name: "dashboard_summary",
    title: "Dashboard summary",
    description:
      "Total balance in USD, all accounts, this month's totals by category, recent and upcoming transactions.",
    inputSchema: {},
    run: (api) => api.request("GET", "/dashboard"),
  }),
  readTool({
    name: "dashboard_category_limits",
    title: "Category limits",
    description: "This month's category limits and the amount already spent against each.",
    inputSchema: {},
    run: (api) => api.request("GET", "/dashboard/category-limits"),
  }),
  readTool({
    name: "settings_get",
    title: "Get settings",
    description: "Get application settings: large transaction threshold and default monthly spending.",
    inputSchema: {},
    run: (api) => api.request("GET", "/settings"),
  }),
  readTool({
    name: "users_list",
    title: "List users",
    description: "List users. Use a user's ID as ownerId in accounts_create.",
    inputSchema: {},
    run: (api) => api.request("GET", "/users"),
  }),
  readTool({
    name: "exchange_rates",
    title: "Exchange rates",
    description: "Current exchange rates as units of each currency per 1 USD.",
    inputSchema: {},
    run: (api) => api.request("GET", "/exchange/rates"),
  }),
];
