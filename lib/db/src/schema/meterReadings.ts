import { pgTable, serial, integer, numeric, date, timestamp } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const meterReadingsTable = pgTable("meter_readings", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  reading: numeric("reading", { precision: 12, scale: 2 }).notNull(), // cumulative kWh shown on the meter
  readDate: date("read_date").notNull(), // "YYYY-MM-DD"
  unitsSinceLast: numeric("units_since_last", { precision: 10, scale: 2 }),
  daysSinceLast: integer("days_since_last"),
  estimatedBill: numeric("estimated_bill", { precision: 10, scale: 2 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type MeterReading = typeof meterReadingsTable.$inferSelect;