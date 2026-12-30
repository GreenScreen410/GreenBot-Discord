import { expect, test } from 'bun:test';
import { ApplicationCommandOptionType } from 'discord-api-types/v10';
import { createFlagQuizOptions } from '@/commands/activity/flagquiz.js';
import ladder from '@/commands/money/ladder.js';
import { InvalidCommandOption, parseCommandOptions } from '@/core/commands.js';
import { COUNTRY_CODES } from '@/data/country-codes.js';

test('flag quiz offers three distinct countries', () => {
  const { codes, answerIndex } = createFlagQuizOptions(() => 0.5);
  const countries = new Set<string>(COUNTRY_CODES);
  expect(codes).toHaveLength(3);
  expect(new Set(codes).size).toBe(3);
  for (const code of codes) expect(countries.has(code)).toBe(true);
  expect(answerIndex).toBeGreaterThanOrEqual(0);
  expect(answerIndex).toBeLessThan(3);
});

test('flag quiz chooses the answer index with one draw', () => {
  expect(createFlagQuizOptions(() => 0).answerIndex).toBe(0);
  expect(createFlagQuizOptions(() => 0.4).answerIndex).toBe(1);
  expect(createFlagQuizOptions(() => 0.999999).answerIndex).toBe(2);
});

test('ladder enforces the minimum wager through real option parsing', () => {
  const options = ladder.options;
  expect(options?.money.minValue).toBe(10);
  const parse = (money: number) =>
    parseCommandOptions(
      options,
      [
        { name: 'money', type: ApplicationCommandOptionType.Integer, value: money },
        { name: 'level', type: ApplicationCommandOptionType.Integer, value: 1 }
      ],
      undefined
    );
  expect(() => parse(9)).toThrow(InvalidCommandOption);
  expect(parse(10)).toEqual({ money: 10, level: 1 });
});
