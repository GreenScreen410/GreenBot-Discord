import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/db/index.js';
import { activities, users } from '@/db/schema/users.js';

const MAX_COLOR_SCORE = 1000;

export async function saveColorScore(userId: string, score: number): Promise<number> {
  if (!userId) throw new RangeError('userId is required');
  if (!Number.isInteger(score) || score < 0 || score > MAX_COLOR_SCORE) {
    throw new RangeError(`Color score must be an integer between 0 and ${MAX_COLOR_SCORE}`);
  }

  const [row] = await db
    .insert(activities)
    .values({ id: userId, colorBest: score })
    .onConflictDoUpdate({
      target: activities.id,
      set: { colorBest: sql`GREATEST(${activities.colorBest}, excluded.color_best)` }
    })
    .returning({ colorBest: activities.colorBest });

  return row?.colorBest ?? score;
}

export async function topColorScores(): Promise<{ id: string; score: number }[]> {
  const rows = await db
    .select({ id: activities.id, score: activities.colorBest })
    .from(activities)
    .innerJoin(users, eq(users.id, activities.id))
    .where(and(isNotNull(activities.colorBest), eq(users.banned, false)))
    .orderBy(desc(activities.colorBest), asc(activities.id))
    .limit(10);

  return rows.map(({ id, score }) => ({ id, score: score ?? 0 }));
}
