import { Locale, type Snowflake } from 'discord-api-types/v10';
import { eq, sql } from 'drizzle-orm';
import type { LavalinkManager } from 'lavalink-client';
import {
  type BaseInteractionContext,
  type ButtonContext,
  COMMAND_SYMBOL,
  COMPONENT_SYMBOL,
  CommandContext,
  type CommandDefinition,
  type ComponentDefinition,
  compileCustomIdPattern,
  type InferOptions,
  InvalidCommandOption,
  type LocalizedText,
  type ModalContext,
  type OptionDef,
  SUBCOMMAND_SYMBOL,
  type SubcommandDefinition,
  ui
} from '@/core/index.js';
import { db } from '@/db/index.js';
import { statistics, users } from '@/db/schema/users.js';
import type { GreenBotApp } from './appContext.js';
import { createErrorHandler, type ErrorHandler } from './error.js';
import { createTranslator, type SupportedLocale, type TranslateFn } from './i18n.js';
import { logger } from './logger.js';

const COMMAND_COOLDOWN_MS = 1_000;
const commandCooldowns = new Map<string, number>();

function consumeCommandCooldown(userId: string): boolean {
  const now = Date.now();
  if (commandCooldowns.size > 10_000) {
    for (const [id, at] of commandCooldowns) {
      if (now - at >= COMMAND_COOLDOWN_MS) commandCooldowns.delete(id);
    }
  }
  const lastUsed = commandCooldowns.get(userId);
  if (lastUsed !== undefined && now - lastUsed < COMMAND_COOLDOWN_MS) return false;
  commandCooldowns.set(userId, now);
  return true;
}

const userColumns = {
  language: users.language,
  banned: users.banned,
  appealedAt: users.appealedAt,
  appealRejectedAt: users.appealRejectedAt
};
type UserRecord = Pick<typeof users.$inferSelect, keyof typeof userColumns>;

interface BotExtras {
  app: GreenBotApp;
  lavalink: LavalinkManager;
  userLocale: SupportedLocale;
  t: TranslateFn;
  error: ErrorHandler;
}

type BotContext<Ctx> = Ctx & BotExtras;

type GuildCommandContext<Opts extends Record<string, OptionDef>> = BotContext<Omit<CommandContext, 'options'>> & {
  guildId: Snowflake;
  channelId: Snowflake;
  options: InferOptions<Opts>;
};

export function appealButtonRow(t: TranslateFn, user: Pick<UserRecord, 'appealedAt' | 'appealRejectedAt'>) {
  const disabled = user.appealRejectedAt !== null || user.appealedAt !== null;
  let label: 'appeal.button' | 'appeal.buttonPending' | 'appeal.buttonPermanentlyRejected' = 'appeal.button';
  if (user.appealRejectedAt !== null) label = 'appeal.buttonPermanentlyRejected';
  else if (user.appealedAt !== null) label = 'appeal.buttonPending';
  return ui.row(
    ui.button({
      custom_id: 'appeal:open',
      label: t(label),
      style: 'danger',
      disabled
    })
  );
}

function defaultLocale(ctx: BaseInteractionContext): SupportedLocale {
  return [ctx.locale, ctx.guildLocale].includes(Locale.Korean) ? 'ko' : 'en_US';
}

export function unavailableMessage(ctx: BaseInteractionContext): string {
  return createTranslator(defaultLocale(ctx))('error.unavailableInteraction');
}

export async function upsertUser(ctx: CommandContext | ButtonContext): Promise<UserRecord> {
  const [row] = await db
    .insert(users)
    .values({ id: ctx.user.id, language: defaultLocale(ctx) })
    .onConflictDoUpdate({ target: users.id, set: { updatedAt: sql`NOW()` } })
    .returning(userColumns);
  return row;
}

async function selectComponentUser(ctx: BaseInteractionContext): Promise<UserRecord | undefined> {
  const [row] = await db.select(userColumns).from(users).where(eq(users.id, ctx.user.id));
  return row;
}

function attachContextHelpers(ctx: BaseInteractionContext, language: string) {
  const userLocale = language === 'en_US' ? 'en_US' : 'ko';
  const t = createTranslator(userLocale);
  const error = createErrorHandler(ctx, t);
  const app = ctx.app as GreenBotApp;
  Object.assign(ctx, { lavalink: app.lavalink, userLocale, t, error });
  return { t, error };
}

async function checkComponentAccess(isAppeal: boolean, dbUser: UserRecord | undefined, t: TranslateFn, error: ErrorHandler): Promise<boolean> {
  if (!isAppeal && dbUser?.banned) {
    await error.youHaveBeenBanned([appealButtonRow(t, dbUser)]);
    return false;
  }
  return true;
}

async function checkCommandAccess(ctx: CommandContext, dbUser: UserRecord, t: TranslateFn, error: ErrorHandler): Promise<boolean> {
  if (!ctx.guildId || !ctx.channelId) {
    await error.canNotUseInDm();
    return false;
  }
  if (dbUser.banned) {
    await error.youHaveBeenBanned([appealButtonRow(t, dbUser)]);
    return false;
  }
  if (!consumeCommandCooldown(ctx.user.id)) {
    await error.tooFast();
    return false;
  }
  return true;
}

export async function prepareInteraction(ctx: CommandContext | ButtonContext | ModalContext): Promise<boolean> {
  if (ctx instanceof CommandContext) {
    const dbUser = await upsertUser(ctx);
    const { t, error } = attachContextHelpers(ctx, dbUser.language);
    return checkCommandAccess(ctx, dbUser, t, error);
  }

  const { customId } = ctx;
  const isAppeal = customId.startsWith('appeal:');
  const isColorOpen = customId.startsWith('colortest:open:');
  // Opening appeal/color modals must be the first response - a database round-trip can exceed the 3s window.
  // Color submit/replay/leaderboard still read the user and enforce bans before scoring or ranking.
  const dbUser = customId === 'appeal:open' || isColorOpen ? undefined : await selectComponentUser(ctx);
  const { t, error } = attachContextHelpers(ctx, dbUser?.language ?? defaultLocale(ctx));
  return checkComponentAccess(isAppeal, dbUser, t, error);
}

export async function recordCommand(rawCtx: CommandContext): Promise<void> {
  const ctx = rawCtx as GuildCommandContext<Record<string, OptionDef>>;
  // Keep the user's count and both statistics counters in one PostgreSQL statement.
  const incrementUser = db.$with('increment_user').as(
    db
      .update(users)
      .set({ count: sql`${users.count} + 1` })
      .where(eq(users.id, ctx.user.id))
  );
  await db
    .with(incrementUser)
    .insert(statistics)
    .values([
      { command: 'total_command', count: 1n },
      { command: ctx.commandName, count: 1n }
    ])
    .onConflictDoUpdate({ target: statistics.command, set: { count: sql`${statistics.count} + 1` } });

  const guildName = ctx.app.cache.get(ctx.guildId)?.name ?? ctx.guildId;
  const args = ctx.rawOptions.length > 0 ? ` (${ctx.rawOptions.map((option) => `${option.name}: ${String(option.value)}`).join(', ')})` : '';
  logger.info(`${guildName}(${ctx.guildId}): ${ctx.user.username}(${ctx.user.id}) executed ${ctx.commandName}${args}`);
}

export async function handleInteractionError(ctx: BaseInteractionContext, error: unknown): Promise<void> {
  const handler = (ctx as unknown as { error?: ErrorHandler }).error ?? createErrorHandler(ctx, createTranslator('ko'));
  if (error instanceof InvalidCommandOption) {
    await handler.invalidArgument();
    return;
  }
  logger.error(error);
  await handler.unknownError().catch((deliveryError: unknown) => {
    logger.warn({ err: deliveryError }, 'Failed to deliver error response');
  });
}

export function defineCommand<const Opts extends Record<string, OptionDef> = Record<never, never>>(def: {
  name: LocalizedText;
  description: LocalizedText;
  defaultMemberPermissions?: bigint | string;
  options?: Opts;
  execute: (ctx: GuildCommandContext<Opts>) => Promise<unknown>;
  modal?: (ctx: BotContext<ModalContext>) => Promise<unknown>;
}): CommandDefinition {
  return { [COMMAND_SYMBOL]: true, ...def };
}

export function defineSubcommand<const Opts extends Record<string, OptionDef> = Record<never, never>>(def: {
  name: LocalizedText;
  description: LocalizedText;
  options?: Opts;
  execute: (ctx: GuildCommandContext<Opts>) => Promise<unknown>;
}): SubcommandDefinition {
  return { [SUBCOMMAND_SYMBOL]: true, ...def };
}

export function defineButton(pattern: string, execute: (ctx: BotContext<ButtonContext>, params: string[]) => Promise<unknown>): ComponentDefinition {
  return {
    [COMPONENT_SYMBOL]: true,
    kind: 'button',
    pattern,
    regex: compileCustomIdPattern(pattern),
    execute
  };
}

export function defineModal(pattern: string, execute: (ctx: BotContext<ModalContext>, params: string[]) => Promise<unknown>): ComponentDefinition {
  return {
    [COMPONENT_SYMBOL]: true,
    kind: 'modal',
    pattern,
    regex: compileCustomIdPattern(pattern),
    execute
  };
}
