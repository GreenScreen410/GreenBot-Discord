import { sql } from 'drizzle-orm';
import { bigint, boolean, integer, pgTable, timestamp, varchar } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: varchar({ length: 20 }).primaryKey(),
  banned: boolean().notNull().default(false),
  appealedAt: timestamp(),
  appealRejectedAt: timestamp(),
  count: bigint({ mode: 'bigint' }).notNull().default(sql`0`),
  language: varchar({ length: 10 }).notNull().default('ko'),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp()
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`NOW()`)
});

export const activities = pgTable('activities', {
  id: varchar({ length: 20 })
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  flagquiz: bigint({ mode: 'bigint' }).notNull().default(sql`0`),
  money: bigint({ mode: 'bigint' }).notNull().default(sql`0`),
  lastClaim: timestamp(),
  winMoney: bigint({ mode: 'bigint' }).notNull().default(sql`0`),
  loseMoney: bigint({ mode: 'bigint' }).notNull().default(sql`0`),
  colorBest: integer()
});

export const statistics = pgTable('statistics', {
  command: varchar({ length: 255 }).primaryKey(),
  count: bigint({ mode: 'bigint' }).notNull().default(sql`0`)
});
