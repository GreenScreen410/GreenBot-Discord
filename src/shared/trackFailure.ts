import { Routes } from 'discord-api-types/v10';
import { eq } from 'drizzle-orm';
import type { Player, Track, UnresolvedTrack } from 'lavalink-client';
import { type BotApp, serializeReplyPayload, ui } from '@/core/index.js';
import { db } from '@/db/index.js';
import { users } from '@/db/schema/users.js';
import { createTranslator, type SupportedLocale } from './i18n.js';
import { logger } from './logger.js';

type FailureKey = 'trackFailed' | 'trackStuck';

async function resolveLocale(track: Track | UnresolvedTrack | null): Promise<SupportedLocale> {
  const requesterId = (track?.requester as { id?: string } | undefined)?.id;
  if (requesterId == null) return 'ko';

  try {
    const [user] = await db.select({ language: users.language }).from(users).where(eq(users.id, requesterId));
    return user?.language === 'en_US' ? 'en_US' : 'ko';
  } catch (error: unknown) {
    logger.warn({ err: error }, 'Failed to resolve requester locale for track failure notice');
    return 'ko';
  }
}

export async function reportTrackFailure(app: BotApp, player: Player, track: Track | UnresolvedTrack | null, key: FailureKey, detail: unknown): Promise<void> {
  const info = track?.info;
  const title = info?.title ?? 'unknown';

  logger.warn(
    {
      guildId: player.guildId,
      identifier: (info as { identifier?: string } | undefined)?.identifier,
      uri: info?.uri,
      sourceName: info?.sourceName,
      detail
    },
    `Track ${key}: ${title}`
  );

  if (player.textChannelId == null) return;

  const t = createTranslator(await resolveLocale(track));
  const payload = ui.v2([ui.container([ui.text(`## ${t('error.title')}\n${t(`error.${key}`, { title })}`)], 0xff0000)]);

  try {
    const { body } = serializeReplyPayload(payload);
    await app.rest.post(Routes.channelMessages(player.textChannelId), { body });
  } catch (error: unknown) {
    logger.warn({ err: error, guildId: player.guildId }, 'Failed to announce track failure');
  }
}
