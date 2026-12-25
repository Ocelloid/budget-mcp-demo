/**
 * Fictional data for the in-memory budget API. Field names and types follow the real API:
 * database decimals are strings ("48.20"), calculated amounts are numbers.
 */

export type Currency = "RUB" | "USD" | "EUR" | "GEL";
type TransactionType = "income" | "expense" | "transfer";

export interface Account {
  id: string;
  name: string;
  type: "cash" | "card";
  currency: Currency;
  bank: string | null;
  ownerId: string;
  description: string | null;
  initialBalance: string;
  isCredit: boolean;
  creditLimit: string | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface Transaction {
  id: string;
  type: TransactionType;
  fromAccountId: string | null;
  toAccountId: string | null;
  amount: string;
  currency: Currency;
  toAmount: string | null;
  toCurrency: Currency | null;
  categoryId: string | null;
  date: string;
  description: string | null;
  status: "planned" | "actual";
  planId: string | null;
  recurringTemplateId: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string | null;
}

export interface Category {
  id: string;
  name: string;
  type: "expense" | "income";
  icon: string;
  color: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: string;
}

export interface Plan {
  id: string;
  name: string;
  plannedDate: string;
  description: string | null;
  status: "planned" | "partial" | "completed";
  createdById: string;
  createdAt: string;
  updatedAt: string | null;
}

export interface RecurringTemplate {
  id: string;
  name: string;
  type: TransactionType;
  fromAccountId: string | null;
  toAccountId: string | null;
  amount: string;
  currency: Currency;
  categoryId: string | null;
  startDate: string;
  endDate: string | null;
  /** The real API also has daily, weekly and yearly; the demo data only needs monthly. */
  frequency: "monthly";
  dayOfMonth: number;
  dayOfWeek: number | null;
  description: string | null;
  isActive: boolean;
  createdById: string;
  createdAt: string;
  updatedAt: string | null;
}

/** Readable fixed IDs: a group digit and a number, in a valid UUID v4 shape. */
const uuid = (group: number, n: number) =>
  `${group}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const ids = {
  user: "demo-user-1",
  everydayCard: uuid(1, 1),
  cash: uuid(1, 2),
  creditCard: uuid(1, 3),
  groceries: uuid(2, 1),
  cafes: uuid(2, 2),
  rent: uuid(2, 3),
  salary: uuid(2, 4),
  plan: uuid(3, 1),
  rentTemplate: uuid(4, 1),
  planned: uuid(5, 1),
};

export const rates: Record<Currency, number> = { USD: 1, RUB: 90, EUR: 0.9, GEL: 2.7 };

export function isoDate(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export function addDays(value: Date, days: number): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate() + days);
}

/** Dates are relative to `now`, so the monthly tools always have something to show. */
export function createDemoData(now: Date) {
  const createdAt = "2026-01-01T09:00:00.000Z";
  const monthStart = isoDate(new Date(now.getFullYear(), now.getMonth(), 1));
  const today = isoDate(now);
  const nextWeek = isoDate(addDays(now, 7));

  const users = [
    { id: ids.user, name: "Demo User", email: "user@example.com" },
    { id: "demo-user-2", name: "Second User", email: "second@example.com" },
  ];

  const account = (
    fields: Pick<Account, "id" | "name" | "type" | "currency" | "initialBalance"> & Partial<Account>,
  ): Account => ({
    bank: null,
    ownerId: ids.user,
    description: null,
    isCredit: false,
    creditLimit: null,
    createdAt,
    updatedAt: null,
    ...fields,
  });
  const accounts = [
    account({
      id: ids.everydayCard,
      name: "Everyday card",
      type: "card",
      currency: "GEL",
      bank: "Example Bank",
      initialBalance: "1500.00",
    }),
    account({ id: ids.cash, name: "Cash", type: "cash", currency: "USD", initialBalance: "200.00" }),
    account({
      id: ids.creditCard,
      name: "Credit card",
      type: "card",
      currency: "EUR",
      bank: "Example Bank",
      initialBalance: "0.00",
      isCredit: true,
      creditLimit: "1000.00",
    }),
  ];

  const category = (
    id: string,
    name: string,
    type: Category["type"],
    icon: string,
    color: string,
    sortOrder: number,
  ): Category => ({ id, name, type, icon, color, sortOrder, isDefault: true, createdAt });
  const categories = [
    category(ids.groceries, "Groceries", "expense", "shopping-cart", "#4caf50", 1),
    category(ids.cafes, "Cafes", "expense", "coffee", "#ff9800", 2),
    category(ids.rent, "Rent", "expense", "home", "#3f51b5", 3),
    category(ids.salary, "Salary", "income", "briefcase", "#009688", 1),
  ];

  const transaction = (
    n: number,
    fields: Pick<Transaction, "type" | "amount" | "currency" | "date"> & Partial<Transaction>,
  ): Transaction => ({
    id: uuid(5, n),
    fromAccountId: null,
    toAccountId: null,
    toAmount: null,
    toCurrency: null,
    categoryId: null,
    description: null,
    status: "actual",
    planId: null,
    recurringTemplateId: null,
    createdById: ids.user,
    createdAt,
    updatedAt: null,
    ...fields,
  });
  const card = ids.everydayCard;
  const transactions = [
    transaction(1, {
      type: "expense", amount: "300.00", currency: "GEL", date: nextWeek, fromAccountId: card,
      description: "Train tickets", status: "planned", planId: ids.plan,
    }),
    transaction(2, {
      type: "income", amount: "4000.00", currency: "GEL", date: monthStart, toAccountId: card,
      categoryId: ids.salary, description: "Monthly salary",
    }),
    transaction(3, {
      type: "expense", amount: "1350.00", currency: "GEL", date: monthStart, fromAccountId: card,
      categoryId: ids.rent, description: "Rent", recurringTemplateId: ids.rentTemplate,
    }),
    transaction(4, {
      type: "expense", amount: "81.00", currency: "GEL", date: today, fromAccountId: card,
      categoryId: ids.groceries, description: "Weekly groceries",
    }),
    transaction(5, {
      type: "expense", amount: "13.50", currency: "GEL", date: today, fromAccountId: card,
      categoryId: ids.cafes, description: "Coffee and cake",
    }),
    transaction(6, {
      type: "transfer", amount: "270.00", currency: "GEL", toAmount: "100.00", toCurrency: "USD",
      date: today, fromAccountId: card, toAccountId: ids.cash, description: "Cash exchange",
    }),
    transaction(7, {
      type: "expense", amount: "18.00", currency: "EUR", date: today, fromAccountId: ids.creditCard,
      categoryId: ids.groceries, description: "Online order",
    }),
  ];

  const plans: Plan[] = [
    {
      id: ids.plan, name: "Weekend trip", plannedDate: nextWeek, description: "Two days by the sea",
      status: "planned", createdById: ids.user, createdAt, updatedAt: null,
    },
  ];

  const recurring: RecurringTemplate[] = [
    {
      id: ids.rentTemplate, name: "Rent", type: "expense", fromAccountId: card, toAccountId: null,
      amount: "1350.00", currency: "GEL", categoryId: ids.rent, startDate: "2026-01-01",
      endDate: null, frequency: "monthly", dayOfMonth: 1, dayOfWeek: null, description: null,
      isActive: true, createdById: ids.user, createdAt, updatedAt: null,
    },
  ];

  /** The same limits apply to every month. */
  const limits = [
    { categoryId: ids.groceries, limitAmount: "600.00", currency: "GEL" as Currency },
    { categoryId: ids.cafes, limitAmount: "200.00", currency: "GEL" as Currency },
  ];

  const settings = { largeTxThresholdUSD: 1000, defaultMonthlySpendingUSD: 1200 };

  return { users, accounts, categories, transactions, plans, recurring, limits, settings };
}
