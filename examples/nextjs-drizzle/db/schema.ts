import { integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { defineDataFestPgSchema } from "@datafest/adapter-drizzle";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  plan: text("plan").notNull().default("free"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("paid"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const datafestSchema = defineDataFestPgSchema({
  tablePrefix: "df_",
  includeAuthUsers: false,
});

export const schema = {
  users,
  orders,
  ...datafestSchema,
};
