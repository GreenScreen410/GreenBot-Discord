import { randomUUID } from 'node:crypto';
import { type BaseInteractionContext, ui } from '@/core/index.js';
import type { ReplyPayload } from '@/core/ui.js';
import { colorScore, colorSwatch } from '@/lib/color.js';
import * as colorScores from '@/lib/colorScores.js';
import { defineButton, defineModal } from '@/shared/bot.js';
import { createTranslator, type SupportedLocale, type TranslateFn, type TranslationKey } from '@/shared/i18n.js';
import { logger } from '@/shared/logger.js';

export const COLOR_REVEAL_MS = 3_000;
export const COLOR_ROUND_TTL_MS = 5 * 60_000;
export const COLOR_RESULT_TTL_MS = 10 * 60_000;
const SHOWING_TTL_MS = 30_000;
const MAX_ROUNDS = 1_000;
const MAX_RGB = 0xffffff;
const COLOR_FIELD = 'color';
const SWATCH_FILENAME = 'swatch.png';

type RoundStatus = 'showing' | 'ready' | 'open' | 'saving' | 'replaying' | 'done';

interface ColorRound {
  id: string;
  userId: string;
  target: number;
  status: RoundStatus;
  language: SupportedLocale;
  expiresAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

type ColorTestContext = BaseInteractionContext & { t: TranslateFn; userLocale?: SupportedLocale };

const rounds = new Map<string, ColorRound>();

function clearRoundTimer(round: ColorRound): void {
  if (round.timer !== undefined) clearTimeout(round.timer);
  round.timer = undefined;
}

function deleteRound(id: string): void {
  const round = rounds.get(id);
  if (!round) return;
  clearRoundTimer(round);
  rounds.delete(id);
}

function scheduleExpiry(round: ColorRound, ttlMs: number): void {
  clearRoundTimer(round);
  round.expiresAt = Date.now() + ttlMs;
  const timer = setTimeout(() => {
    if (rounds.get(round.id) === round) deleteRound(round.id);
  }, ttlMs);
  (timer as { unref?: () => void }).unref?.();
  round.timer = timer;
}

function pruneRounds(now = Date.now()): void {
  for (const [id, round] of rounds) {
    if (round.expiresAt <= now) deleteRound(id);
  }
  while (rounds.size >= MAX_ROUNDS) {
    const oldest = rounds.keys().next().value;
    if (oldest === undefined) break;
    deleteRound(oldest);
  }
}

function createRound(userId: string, target: number, status: RoundStatus, language: SupportedLocale): ColorRound {
  pruneRounds();
  const round: ColorRound = { id: randomUUID(), userId, target, status, language, expiresAt: 0 };
  rounds.set(round.id, round);
  scheduleExpiry(round, status === 'showing' ? SHOWING_TTL_MS : COLOR_ROUND_TTL_MS);
  return round;
}

function getRound(id: string): ColorRound | undefined {
  const round = rounds.get(id);
  if (!round) return undefined;
  if (round.expiresAt <= Date.now()) {
    deleteRound(id);
    return undefined;
  }
  return round;
}

function formatHex(rgb: number): string {
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

function formatAccuracy(score: number): string {
  return (score / 10).toFixed(1);
}

function parseGuess(value: number | undefined): number | null {
  if (value === undefined || !Number.isInteger(value) || value < 0 || value > MAX_RGB) return null;
  return value;
}

function noMentions(payload: ReplyPayload): ReplyPayload {
  payload.allowed_mentions = { parse: [] };
  return payload;
}

function swatchPayload(target: number, t: TranslateFn): ReplyPayload {
  const payload = ui.v2([
    ui.container([
      ui.text(`## ${t('command.colortest.watchTitle')}`),
      ui.text(t('command.colortest.watchDescription')),
      ui.gallery([`attachment://${SWATCH_FILENAME}`])
    ])
  ]);
  payload.files = [{ name: SWATCH_FILENAME, data: colorSwatch(target), contentType: 'image/png' }];
  payload.attachments = [{ id: 0, filename: SWATCH_FILENAME }];
  return payload;
}

function readyPayload(roundId: string, t: TranslateFn): ReplyPayload {
  const payload = ui.v2([
    ui.container([
      ui.text(`## ${t('command.colortest.watchTitle')}`),
      ui.text(t('command.colortest.pickColor')),
      ui.row(ui.button({ custom_id: `colortest:open:${roundId}`, label: t('command.colortest.guessButton'), style: 'primary' }))
    ])
  ]);
  payload.attachments = [];
  return payload;
}

function resultPayload(round: ColorRound, guess: number, score: number, best: number, t: TranslateFn): ReplyPayload {
  const payload = ui.v2([
    ui.container(
      [ui.text(`## ${t('command.colortest.resultTitle')}`), ui.text(`${t('command.colortest.targetColor')}: **${formatHex(round.target)}**`)],
      round.target
    ),
    ui.container(
      [
        ui.text(`${t('command.colortest.yourColor')}: **${formatHex(guess)}**`),
        ui.text(`${t('command.colortest.accuracy')}: **${formatAccuracy(score)}%**`),
        ui.text(`${t('command.colortest.personalBest')}: **${formatAccuracy(best)}%**`),
        ui.sep(true),
        ui.row(
          ui.button({ custom_id: `colortest:replay:${round.id}`, label: t('command.colortest.replay'), style: 'primary' }),
          ui.button({ custom_id: `colortest:leaderboard:${round.id}`, label: t('command.colortest.leaderboardButton'), style: 'secondary' })
        )
      ],
      guess
    )
  ]);
  return noMentions(payload);
}

export async function colorTestLeaderboardPayload(t: TranslateFn): Promise<ReplyPayload> {
  const entries = await colorScores.topColorScores();
  const lines: string[] = [];
  let previousScore: number | undefined;
  let rank = 0;
  for (const [index, entry] of entries.entries()) {
    if (entry.score !== previousScore) rank = index + 1;
    previousScore = entry.score;
    lines.push(`**${rank}.** <@${entry.id}> - ${formatAccuracy(entry.score)}%`);
  }
  const payload = ui.v2([
    ui.container(
      [ui.text(`## ${t('command.colortest.leaderboardTitle')}`), ui.text(lines.length > 0 ? lines.join('\n') : t('command.colortest.leaderboardEmpty'))],
      0x5865f2
    )
  ]);
  noMentions(payload);
  return payload;
}

async function replyPrivateError(ctx: ColorTestContext, key: TranslationKey): Promise<void> {
  await ctx.reply({ content: ctx.t(key), ephemeral: true, allowed_mentions: { parse: [] } });
}

function resetSaving(round: ColorRound): void {
  if (rounds.get(round.id) === round && round.status === 'saving') round.status = 'ready';
}

async function restoreAfterSaveFailure(ctx: ColorTestContext, round: ColorRound, error: unknown): Promise<void> {
  resetSaving(round);
  logger.error({ err: error, userId: round.userId }, 'Failed to save color test score');
  await ctx.editReply(readyPayload(round.id, ctx.t)).catch((editError: unknown) => {
    logger.warn({ err: editError, userId: round.userId }, 'Failed to restore color test prompt');
  });
}

export async function startColorTestRound(ctx: ColorTestContext): Promise<void> {
  const target = Math.min(MAX_RGB, Math.floor(Math.random() * (MAX_RGB + 1)));
  const language: SupportedLocale = ctx.userLocale ?? (ctx.locale.toLowerCase().startsWith('ko') ? 'ko' : 'en_US');
  const round = createRound(ctx.user.id, target, 'showing', language);
  try {
    await ctx.editReply(swatchPayload(target, ctx.t));
  } catch (error) {
    deleteRound(round.id);
    throw error;
  }
  scheduleExpiry(round, SHOWING_TTL_MS);
  await new Promise((resolve) => setTimeout(resolve, COLOR_REVEAL_MS));
  if (rounds.get(round.id) !== round || round.status !== 'showing' || round.expiresAt <= Date.now()) {
    deleteRound(round.id);
    return;
  }
  try {
    await ctx.editReply(readyPayload(round.id, ctx.t));
  } catch (error) {
    deleteRound(round.id);
    throw error;
  }
  if (rounds.get(round.id) === round) {
    round.status = 'ready';
    scheduleExpiry(round, COLOR_ROUND_TTL_MS);
  }
}

export const colorTestOpen = defineButton('colortest:open:*', async (ctx, [roundId]) => {
  const round = getRound(roundId);
  if (!round) return replyPrivateError(ctx, 'command.colortest.errorExpired');
  if (round.userId !== ctx.user.id) return replyPrivateError(ctx, 'command.colortest.errorWrongUser');
  ctx.t = createTranslator(round.language);
  if (round.status !== 'ready' && round.status !== 'open') return replyPrivateError(ctx, 'command.colortest.errorExpired');

  const previousStatus = round.status;
  round.status = 'open';
  try {
    await ctx.showModal(
      ui.modal(`colortest:submit:${round.id}`, ctx.t('command.colortest.modalTitle'), [
        ui.label({
          label: ctx.t('command.colortest.modalLabel'),
          description: ctx.t('command.colortest.modalDescription'),
          component: ui.colorPicker(COLOR_FIELD)
        })
      ])
    );
  } catch (error) {
    if (rounds.get(round.id) === round && round.status === 'open') {
      round.status = previousStatus;
    }
    throw error;
  }
});

export const colorTestSubmit = defineModal('colortest:submit:*', async (ctx, [roundId]) => {
  const round = getRound(roundId);
  if (!round) return replyPrivateError(ctx, 'command.colortest.errorExpired');
  if (round.userId !== ctx.user.id) return replyPrivateError(ctx, 'command.colortest.errorWrongUser');
  if (round.status !== 'open') return replyPrivateError(ctx, 'command.colortest.errorExpired');

  const guess = parseGuess(ctx.colors.get(COLOR_FIELD));
  if (guess === null) {
    round.status = 'ready';
    return replyPrivateError(ctx, 'command.colortest.errorInvalidColor');
  }

  const score = colorScore(round.target, guess);
  round.status = 'saving';
  try {
    await ctx.deferUpdate();
  } catch (error) {
    resetSaving(round);
    throw error;
  }
  let best: number;
  try {
    best = await colorScores.saveColorScore(round.userId, score);
  } catch (error) {
    await restoreAfterSaveFailure(ctx, round, error);
    return;
  }
  round.status = 'done';
  if (rounds.get(round.id) === round) scheduleExpiry(round, COLOR_RESULT_TTL_MS);
  await ctx.editReply(resultPayload(round, guess, score, best, ctx.t));
});

export const colorTestReplay = defineButton('colortest:replay:*', async (ctx, [roundId]) => {
  const round = getRound(roundId);
  if (!round) return replyPrivateError(ctx, 'command.colortest.errorExpired');
  if (round.userId !== ctx.user.id) return replyPrivateError(ctx, 'command.colortest.errorWrongUser');
  if (round.status !== 'done') return replyPrivateError(ctx, 'command.colortest.errorExpired');

  round.status = 'replaying';
  try {
    await ctx.deferUpdate();
  } catch (error) {
    if (rounds.get(round.id) === round && round.status === 'replaying') round.status = 'done';
    throw error;
  }
  deleteRound(round.id);
  await startColorTestRound(ctx);
});

export const colorTestLeaderboard = defineButton('colortest:leaderboard:*', async (ctx, [roundId]) => {
  const round = getRound(roundId);
  if (!round) return replyPrivateError(ctx, 'command.colortest.errorExpired');
  if (round.userId !== ctx.user.id) return replyPrivateError(ctx, 'command.colortest.errorWrongUser');
  if (round.status !== 'done') return replyPrivateError(ctx, 'command.colortest.errorExpired');

  await ctx.deferReply({ ephemeral: true });
  await ctx.editReply(await colorTestLeaderboardPayload(ctx.t));
});
