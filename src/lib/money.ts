import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { db } from '@/db/index.js';
import { activities, users } from '@/db/schema/users.js';

export const MAX_MONEY = 9223372036854775807n;

interface MoneyState {
  money: bigint;
  winMoney: bigint;
  loseMoney: bigint;
}

export type BetCheck = 'ok' | 'insufficient' | 'limit';
export type BetFailure = 'banned' | 'insufficient' | 'limit';
export type BetErrorKey = 'canNotAfford' | 'moneyLimitExceeded' | 'youHaveBeenBanned' | 'tooFast';

interface BetOutcome {
  /** Amount that had to be available before the bet could be settled. */
  wager: bigint;
  /** Potential winning payout, checked even when the actual draw loses. */
  reward: bigint;
  /** Signed balance change: positive on a win, negative on a loss. */
  delta: bigint;
}

export function formatChange(delta: bigint): string {
  return delta >= 0n ? `+ ${delta.toLocaleString()}₩` : `- ${(-delta).toLocaleString()}₩`;
}

export function fitsMoneyLimit(balance: bigint, gain: bigint): boolean {
  return gain >= 0n && balance <= MAX_MONEY - gain;
}

export function exactReward(wager: bigint, tenths: number): bigint {
  return (wager * BigInt(tenths)) / 10n;
}

export function evaluateBet(state: Partial<MoneyState> | undefined, wager: bigint, reward: bigint): BetCheck {
  if (wager <= 0n || wager > MAX_MONEY || reward < 0n || reward > MAX_MONEY) return 'limit';
  const money = state?.money ?? 0n;
  const winMoney = state?.winMoney ?? 0n;
  const loseMoney = state?.loseMoney ?? 0n;
  if (money < wager) return 'insufficient';
  if (!fitsMoneyLimit(money, reward) || !fitsMoneyLimit(winMoney, reward) || !fitsMoneyLimit(loseMoney, wager)) return 'limit';
  return 'ok';
}

export function betErrorKey(result: Exclude<BetCheck, 'ok'> | BetFailure): BetErrorKey {
  if (result === 'insufficient') return 'canNotAfford';
  if (result === 'banned') return 'youHaveBeenBanned';
  return 'moneyLimitExceeded';
}

/** Check the current ban and balance in the same statement that settles the bet. */
export async function settleBet(id: string, { wager, reward, delta }: BetOutcome): Promise<bigint | null> {
  const gain = delta > 0n ? delta : 0n;
  const loss = delta < 0n ? -delta : 0n;
  if (wager <= 0n || wager > MAX_MONEY || reward < 0n || reward > MAX_MONEY || gain > reward || loss > wager) return null;

  const [row] = await db
    .update(activities)
    .set({
      money: sql`${activities.money} + ${delta}`,
      winMoney: sql`${activities.winMoney} + ${gain}`,
      loseMoney: sql`${activities.loseMoney} + ${loss}`
    })
    .from(users)
    .where(
      and(
        eq(activities.id, id),
        eq(users.id, activities.id),
        eq(users.banned, false),
        gte(activities.money, wager),
        lte(activities.money, MAX_MONEY - reward),
        lte(activities.winMoney, MAX_MONEY - reward),
        lte(activities.loseMoney, MAX_MONEY - wager)
      )
    )
    .returning({ money: activities.money });

  return row?.money ?? null;
}

export async function checkBet(id: string, wager: bigint, reward: bigint): Promise<BetCheck | 'banned'> {
  const [row] = await db
    .select({
      banned: users.banned,
      money: activities.money,
      winMoney: activities.winMoney,
      loseMoney: activities.loseMoney
    })
    .from(users)
    .leftJoin(activities, eq(users.id, activities.id))
    .where(eq(users.id, id));

  if (row?.banned) return 'banned';
  return evaluateBet(row ? { money: row.money ?? 0n, winMoney: row.winMoney ?? 0n, loseMoney: row.loseMoney ?? 0n } : undefined, wager, reward);
}

export async function settleBetWithFailure(id: string, outcome: BetOutcome): Promise<{ balance: bigint } | { error: BetErrorKey }> {
  const balance = await settleBet(id, outcome);
  if (balance !== null) return { balance };
  const check = await checkBet(id, outcome.wager, outcome.reward);
  if (check === 'ok') return { error: 'tooFast' };
  return { error: betErrorKey(check) };
}
