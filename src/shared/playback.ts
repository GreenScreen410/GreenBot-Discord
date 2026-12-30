import { DestroyReasons, type Player } from 'lavalink-client';
import type { GreenBotApp } from './appContext.js';
import { beginGuildStop, cancelPendingPlays, endGuildStop } from './lavalink.js';
import { logger } from './logger.js';
import { discordVoiceMissing, discordVoiceUnavailable } from './voiceAudit.js';

const SWEEP_INTERVAL_MS = 10_000;
const CLEANUP_DELAY_MS = 60_000;

type CleanupReason = 'empty' | 'botAbsent' | 'disconnected' | 'discordMissing';

interface PendingCleanup {
  reason: CleanupReason;
  channelId: string | null;
  voiceSessionId: string | undefined;
  nodeSessionId: string | undefined;
  since: number;
}

const pendingCleanups = new WeakMap<Player, PendingCleanup>();
let activeStop: (() => void) | undefined;

function getCleanupReason(app: GreenBotApp, player: Player): CleanupReason | undefined {
  if (discordVoiceMissing(player)) return 'discordMissing';
  if (!player.connected) return 'disconnected';
  const guildId = player.guildId;
  if (!app.voiceStates.isAvailable(guildId)) return undefined;
  const botId = app.user?.id;
  if (!botId) return undefined;
  const channelId = player.voiceChannelId;
  if (!channelId || app.voiceStates.getChannelId(guildId, botId) !== channelId) return 'botAbsent';
  if (app.voiceStates.hasListeners(guildId, channelId, botId) === false) return 'empty';
  return undefined;
}

function isCountedPlayer(app: GreenBotApp, player: Player, botId: string): boolean {
  if (!player.node?.connected || !player.connected) return false;
  if (!player.playing || player.paused || !player.queue.current) return false;
  if (player.volume <= 0 || player.lavalinkVolume <= 0 || !player.voiceChannelId) return false;
  if (discordVoiceMissing(player) || discordVoiceUnavailable(player)) return false;
  if (!app.voiceStates.isAvailable(player.guildId)) return false;
  if (!app.voiceStates.isAudible(player.guildId, botId, player.voiceChannelId)) return false;
  return app.voiceStates.hasListeners(player.guildId, player.voiceChannelId, botId, true) === true;
}

/** Number of players actively streaming to at least one confirmed listener. */
export function countActivePlayers(app: GreenBotApp): number {
  const botId = app.user?.id;
  if (!botId) return 0;
  let count = 0;
  for (const player of app.lavalink.players.values()) {
    if (isCountedPlayer(app, player, botId)) count++;
  }
  return count;
}

function stillSameCleanupTarget(app: GreenBotApp, player: Player, pending: PendingCleanup): boolean {
  if (app.lavalink.getPlayer(player.guildId) !== player) return false;
  if (player.node?.connected !== true) return false;
  if ((player.voiceChannelId ?? null) !== pending.channelId) return false;
  if ((player.voice?.sessionId ?? undefined) !== pending.voiceSessionId) return false;
  if ((player.node.sessionId ?? undefined) !== pending.nodeSessionId) return false;
  return getCleanupReason(app, player) === pending.reason;
}

function resetFailedDestroy(player: Player): void {
  player.setData('internal_destroystatus', false);
  if (player.getData('internal_destroywithoutdisconnect') === true) player.setData('internal_destroywithoutdisconnect', false);
}

function abortCleanup(app: GreenBotApp, player: Player, pending: PendingCleanup): boolean {
  if (!stillSameCleanupTarget(app, player, pending)) {
    pendingCleanups.delete(player);
    return true;
  }
  return player.getData('internal_destroystatus') === true;
}

function handleCleanupFailure(app: GreenBotApp, player: Player, pending: PendingCleanup, error: unknown): void {
  logger.warn({ err: error, guildId: player.guildId, reason: pending.reason }, 'Failed to clean up inactive Lavalink player');
  if (app.lavalink.getPlayer(player.guildId) === player) resetFailedDestroy(player);
  else pendingCleanups.delete(player);
}

async function cleanupPlayer(app: GreenBotApp, player: Player, pending: PendingCleanup): Promise<void> {
  if (abortCleanup(app, player, pending)) return;
  if (!beginGuildStop(player.guildId)) return;
  try {
    cancelPendingPlays(player.guildId, player.voiceChannelId ?? undefined, player);
    if (abortCleanup(app, player, pending)) return;
    const disconnect = pending.reason !== 'discordMissing' && pending.reason !== 'botAbsent';
    await player.destroy(DestroyReasons.Disconnected, disconnect);
    pendingCleanups.delete(player);
  } catch (error) {
    handleCleanupFailure(app, player, pending, error);
  } finally {
    endGuildStop(player.guildId);
  }
}

async function sweepPlayer(app: GreenBotApp, player: Player, now: number): Promise<void> {
  if (!player.node?.connected) {
    pendingCleanups.delete(player);
    return;
  }
  const reason = getCleanupReason(app, player);
  if (!reason) {
    pendingCleanups.delete(player);
    return;
  }
  const channelId = player.voiceChannelId ?? null;
  const voiceSessionId = player.voice?.sessionId ?? undefined;
  const nodeSessionId = player.node.sessionId ?? undefined;
  const pending = pendingCleanups.get(player);
  if (
    !pending ||
    pending.reason !== reason ||
    pending.channelId !== channelId ||
    pending.voiceSessionId !== voiceSessionId ||
    pending.nodeSessionId !== nodeSessionId
  ) {
    pendingCleanups.set(player, { reason, channelId, voiceSessionId, nodeSessionId, since: now });
    return;
  }
  if (now - pending.since >= CLEANUP_DELAY_MS) await cleanupPlayer(app, player, pending);
}

/** Advances the inactivity timers once and destroys players that stayed inactive long enough. */
export async function sweepPlayers(app: GreenBotApp, now: number): Promise<void> {
  for (const player of [...app.lavalink.players.values()]) await sweepPlayer(app, player, now);
}

/** Starts the lazy playback sweep once and returns an idempotent stop function. */
export function startPlaybackSweep(app: GreenBotApp): () => void {
  if (activeStop) return activeStop;
  let sweeping = false;
  const timer = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    void sweepPlayers(app, Date.now())
      .catch((error) => {
        logger.warn({ err: error }, 'Playback sweep failed');
      })
      .finally(() => {
        sweeping = false;
      });
  }, SWEEP_INTERVAL_MS);
  timer.unref();
  const stop = () => {
    clearInterval(timer);
    if (activeStop === stop) activeStop = undefined;
  };
  activeStop = stop;
  return stop;
}
