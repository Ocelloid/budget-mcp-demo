/** The fictional budget every case starts from, plus the rows a single case adds. */
import {
  createDemoData,
  ids as demoIds,
  type Account,
  type Category,
  type RecurringTemplate,
  type Transaction,
} from "../../test/support/demo-data.ts";

const uuid = (group: number, n: number) =>
  `${group}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Names that cases use instead of raw IDs: "@travelCard" in cases.jsonl means ids.travelCard. */
export const ids = {
  ...demoIds,
  secondUser: "demo-user-2",
  travelCard: uuid(1, 4),
  transport: uuid(2, 5),
  health: uuid(2, 6),
  household: uuid(2, 7),
  freelance: uuid(2, 8),
  groceriesToday: uuid(5, 4),
  coffeeAndCake: uuid(5, 5),
  busPassFirst: uuid(5, 16),
  busPassSecond: uuid(5, 17),
  // Rows that single cases add through "seed".
  seedAccount: uuid(1, 90),
  seedTransaction: uuid(5, 90),
  seedTransaction2: uuid(5, 91),
};

export interface Seed {
  accounts?: (Pick<Account, "id" | "name" | "type" | "currency"> & Partial<Account>)[];
  transactions?: (Pick<Transaction, "id" | "type" | "amount" | "currency" | "date"> &
    Partial<Transaction>)[];
}

export type World = ReturnType<typeof createDemoData>;

export function clock(today: string): Date {
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, day, 12);
}

const createdAt = "2026-01-01T09:00:00.000Z";

const account = (fields: NonNullable<Seed["accounts"]>[number]): Account => ({
  bank: null, ownerId: ids.user, description: null, initialBalance: "0.00", isCredit: false,
  creditLimit: null, createdAt, updatedAt: null, ...fields,
});

const transaction = (fields: NonNullable<Seed["transactions"]>[number]): Transaction => ({
  fromAccountId: null, toAccountId: null, toAmount: null, toCurrency: null, categoryId: null,
  description: null, status: "actual", planId: null, recurringTemplateId: null,
  createdById: ids.user, createdAt, updatedAt: null, ...fields,
});

const category = (
  id: string, name: string, type: Category["type"], icon: string, sortOrder: number,
): Category => ({ id, name, type, icon, color: "#607d8b", sortOrder, isDefault: true, createdAt });

const monthlyPayment = (
  n: number, name: string, amount: string, dayOfMonth: number, categoryId: string | null,
): RecurringTemplate => ({
  id: uuid(4, n), name, type: "expense", fromAccountId: ids.everydayCard, toAccountId: null,
  amount, currency: "GEL", categoryId, startDate: "2025-10-01", endDate: null,
  frequency: "monthly", dayOfMonth, dayOfWeek: null, description: null, isActive: true,
  createdById: ids.user, createdAt, updatedAt: null,
});

const expense = (
  n: number, date: string, amount: string, currency: Transaction["currency"],
  fromAccountId: string, categoryId: string, description: string,
) => transaction({ id: uuid(5, n), type: "expense", date, amount, currency, fromAccountId, categoryId, description });

export function createWorld(today: string, seed: Seed = {}): World {
  const world = createDemoData(clock(today));
  world.accounts.push(
    account({ id: ids.travelCard, name: "Travel card", type: "card", currency: "EUR", bank: "Example Bank", initialBalance: "320.00" }),
    ...(seed.accounts ?? []).map(account),
  );
  world.categories.push(
    category(ids.transport, "Transport", "expense", "bus", 4),
    category(ids.health, "Health", "expense", "heart", 5),
    category(ids.household, "Household", "expense", "sofa", 6),
    category(ids.freelance, "Freelance", "income", "laptop", 2),
  );
  world.transactions.push(
    expense(11, "2025-12-05", "42.00", "GEL", ids.everydayCard, ids.transport, "Taxi to the airport"),
    expense(12, "2025-12-12", "120.00", "EUR", ids.creditCard, ids.health, "Dentist check-up"),
    expense(13, "2025-12-20", "65.00", "GEL", ids.everydayCard, ids.groceries, "Farmers market"),
    expense(14, "2025-12-24", "30.00", "USD", ids.cash, ids.household, "Table lamp"),
    expense(15, "2026-01-03", "74.50", "GEL", ids.everydayCard, ids.cafes, "Dinner with friends"),
    expense(16, "2026-01-10", "15.00", "EUR", ids.creditCard, ids.transport, "Bus pass"),
    expense(17, "2026-01-10", "15.00", "EUR", ids.creditCard, ids.transport, "Bus pass"),
    expense(18, "2026-01-14", "55.00", "GEL", ids.everydayCard, ids.health, "Pharmacy"),
    transaction({
      id: uuid(5, 19), type: "expense", date: "2026-01-28", amount: "180.00", currency: "EUR",
      fromAccountId: ids.creditCard, description: "Concert tickets", status: "planned",
    }),
    ...(seed.transactions ?? []).map(transaction),
  );
  world.recurring.push(
    monthlyPayment(2, "Phone", "35.00", 20, null),
    monthlyPayment(3, "Gym", "60.00", 5, ids.health),
  );
  return world;
}
