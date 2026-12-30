import { drizzle } from 'drizzle-orm/bun-sql';

export const db = drizzle({
  connection: process.env.DATABASE_URL,
  casing: 'snake_case'
});

export async function closeDb(): Promise<void> {
  await db.$client.close();
}
