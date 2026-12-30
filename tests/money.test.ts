import { expect, test } from 'bun:test';
import { evaluateBet, exactReward, fitsMoneyLimit, MAX_MONEY, settleBet } from '@/lib/money.js';

const state = (money: bigint, winMoney = 0n, loseMoney = 0n) => ({ money, winMoney, loseMoney });

test('a bet is rejected when either outcome cannot fit, regardless of the draw', () => {
  const wager = 5_000_000_000_000_000_000n;
  expect(evaluateBet(state(wager), wager, wager)).toBe('limit');

  const smallWager = 100n;
  const reward = 150n;
  expect(evaluateBet(state(smallWager, MAX_MONEY - reward + 1n, 0n), smallWager, reward)).toBe('limit');
  expect(evaluateBet(state(smallWager, 0n, MAX_MONEY - smallWager + 1n), smallWager, reward)).toBe('limit');
});

test('boundaries compare against the maximum minus the potential payout or wager', () => {
  const wager = 100n;
  const reward = 150n;
  expect(evaluateBet(state(MAX_MONEY - reward), wager, reward)).toBe('ok');
  expect(evaluateBet(state(MAX_MONEY - reward + 1n), wager, reward)).toBe('limit');
  expect(evaluateBet(state(wager, MAX_MONEY - reward, 0n), wager, reward)).toBe('ok');
  expect(evaluateBet(state(wager, 0n, MAX_MONEY - wager), wager, reward)).toBe('ok');
  expect(evaluateBet(state(wager, 0n, MAX_MONEY - wager + 1n), wager, reward)).toBe('limit');
  expect(evaluateBet(state(wager - 1n), wager, reward)).toBe('insufficient');
});

test('ladder uses the exact potential reward for the limit check', () => {
  expect(exactReward(1001n, 5)).toBe(500n);
  expect(exactReward(5_000_000_000_000_000_000n, 30)).toBe(15_000_000_000_000_000_000n);
  const reward = exactReward(5_000_000_000_000_000_000n, 30);
  expect(reward > MAX_MONEY).toBe(true);
  expect(evaluateBet(state(5_000_000_000_000_000_000n), 5_000_000_000_000_000_000n, reward)).toBe('limit');
});

test('allowance and invalid bets never cross the maximum', () => {
  expect(fitsMoneyLimit(MAX_MONEY - 200000n, 200000n)).toBe(true);
  expect(fitsMoneyLimit(MAX_MONEY - 200000n + 1n, 200000n)).toBe(false);
  expect(evaluateBet(state(MAX_MONEY), 1n, 1n)).toBe('limit');
  expect(evaluateBet(state(1n), 0n, 0n)).toBe('limit');
  expect(evaluateBet(state(1n), MAX_MONEY + 1n, 1n)).toBe('limit');
  expect(evaluateBet(state(1n), 1n, MAX_MONEY + 1n)).toBe('limit');
});

test('unrepresentable settlements are refused before SQL runs', async () => {
  expect(await settleBet('1', { wager: MAX_MONEY + 1n, reward: 1n, delta: -1n })).toBeNull();
  expect(await settleBet('1', { wager: 1n, reward: MAX_MONEY + 1n, delta: 1n })).toBeNull();
  expect(await settleBet('1', { wager: 1n, reward: 1n, delta: 2n })).toBeNull();
  expect(await settleBet('1', { wager: 1n, reward: 1n, delta: -2n })).toBeNull();
});
