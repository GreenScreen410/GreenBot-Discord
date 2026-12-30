import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GatewaySendPayload } from 'discord-api-types/v10';
import { LavalinkManager, type LavalinkNode, type LavalinkPlayer, type Player, type RepeatMode, type Track, type UnresolvedTrack } from 'lavalink-client';
import type { GreenBotApp } from './appContext.js';
import { logger } from './logger.js';

const RESUME_TIMEOUT_SECONDS = 180;
const VOLUME_DECREMENTER = 0.75;
const DEFAULT_STATE_PATH = join(process.cwd(), 'logs', 'lavalink-session.json');
const ORPHAN_GRACE_MS = 60_000;
const ORPHAN_EVIDENCE_GAP_MS = 30_000;

interface PersistedPlayerState {
  voiceChannelId: string;
  textChannelId?: string;
  repeatMode: RepeatMode;
  current?: Track | null;
  tracks: (Track | UnresolvedTrack)[];
  previous: Track[];
}

interface PersistedLavalinkState {
  sessionId: string;
  players: Record<string, PersistedPlayerState>;
}

interface OrphanCandidate {
  node: LavalinkNode;
  sessionId: string;
  firstAt: number;
  lastAt: number;
  packets: number;
  timer: ReturnType<typeof setTimeout>;
}

function getStatePath(): string {
  return process.env.LAVALINK_STATE_PATH || DEFAULT_STATE_PATH;
}

function loadLavalinkState(): PersistedLavalinkState | null {
  try {
    const raw = readFileSync(getStatePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedLavalinkState>;
    if (typeof parsed.sessionId !== 'string' || !parsed.sessionId) return null;
    return {
      sessionId: parsed.sessionId,
      players: parsed.players && typeof parsed.players === 'object' ? parsed.players : {}
    };
  } catch {
    return null;
  }
}

function writeLavalinkState(state: PersistedLavalinkState): void {
  const target = getStatePath();
  const tmp = `${target}.tmp`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(tmp, JSON.stringify(state), 'utf8');
    renameSync(tmp, target);
  } catch (error) {
    logger.warn({ err: error }, 'Failed to persist Lavalink session state');
  }
}

/**
 * Snapshots the active Lavalink sessionId and every player's queue/channels to disk
 * so a fast restart can resume without interrupting playback or losing queues.
 */
export function saveLavalinkState(lavalink: LavalinkManager): void {
  const node = lavalink.nodeManager.nodes.values().next().value;
  if (!node?.sessionId) return;

  const players: Record<string, PersistedPlayerState> = {};
  for (const [guildId, player] of lavalink.players) {
    if (!player.voiceChannelId) continue;
    players[guildId] = {
      voiceChannelId: player.voiceChannelId,
      ...(player.textChannelId ? { textChannelId: player.textChannelId } : {}),
      repeatMode: player.repeatMode,
      current: player.queue.current,
      tracks: [...player.queue.tracks],
      previous: [...player.queue.previous]
    };
  }

  writeLavalinkState({ sessionId: node.sessionId, players });
}

/**
 * Closes Lavalink WebSockets cleanly without destroying remote players so Lavalink keeps
 * streaming audio until the restarted bot process resumes the session.
 */
export function disconnectLavalinkForResume(lavalink: LavalinkManager): void {
  for (const node of lavalink.nodeManager.nodes.values()) {
    if (node.connected) {
      node.disconnect('GracefulShutdown');
    }
  }
}

function restoreQueue(player: Player, saved?: PersistedPlayerState): void {
  if (!saved) return;
  const { utils } = player.LavalinkManager;
  if (['off', 'queue', 'track'].includes(saved.repeatMode)) player.repeatMode = saved.repeatMode;
  if (Array.isArray(saved.previous)) {
    player.queue.previous.push(...saved.previous.filter((track) => track?.info?.title && utils.isTrack(track)));
  }
  if (!Array.isArray(saved.tracks)) return;
  for (const track of saved.tracks) {
    if (!track?.info?.title) continue;
    // JSON drops the resolve method on tracks that still need a lookup.
    player.queue.tracks.push(utils.isTrack(track) ? track : utils.buildUnresolvedTrack(track, track.requester));
  }
}

const pendingStarts = new WeakMap<Player, Promise<void>>();
export interface PendingPlay {
  readonly guildId: string;
  readonly voiceChannelId: string;
  player?: Player;
  cancelled: boolean;
  onCancel?: () => void;
}

const pendingPlays = new Map<string, Set<PendingPlay>>();
const stoppingGuilds = new Set<string>();

export function isGuildStopping(guildId: string): boolean {
  return stoppingGuilds.has(guildId);
}

export function beginGuildStop(guildId: string): boolean {
  if (stoppingGuilds.has(guildId)) return false;
  stoppingGuilds.add(guildId);
  return true;
}

export function endGuildStop(guildId: string): void {
  stoppingGuilds.delete(guildId);
}

export function beginPendingPlay(guildId: string, voiceChannelId: string, player?: Player): PendingPlay {
  const pending: PendingPlay = { guildId, voiceChannelId, player, cancelled: false };
  const guildPending = pendingPlays.get(guildId);
  if (guildPending) guildPending.add(pending);
  else pendingPlays.set(guildId, new Set([pending]));
  return pending;
}

export function endPendingPlay(pending: PendingPlay): void {
  const guildPending = pendingPlays.get(pending.guildId);
  if (!guildPending) return;
  guildPending.delete(pending);
  if (!guildPending.size) pendingPlays.delete(pending.guildId);
}

export function cancelPendingPlays(guildId: string, voiceChannelId: string | undefined, player?: Player): number {
  const guildPending = pendingPlays.get(guildId);
  if (!guildPending) return 0;
  let cancelled = 0;
  for (const pending of [...guildPending]) {
    const sameChannel = Boolean(voiceChannelId) && pending.voiceChannelId === voiceChannelId;
    const samePlayer = Boolean(player) && pending.player === player;
    if (!sameChannel && !samePlayer) continue;
    pending.cancelled = true;
    guildPending.delete(pending);
    pending.onCancel?.();
    cancelled++;
  }
  if (!guildPending.size) pendingPlays.delete(guildId);
  return cancelled;
}

export async function destroyEmptyPlayer(player: Player): Promise<void> {
  if (pendingStarts.has(player)) return;
  if (player.LavalinkManager.getPlayer(player.guildId) !== player) return;
  if (player.playing || player.paused || player.queue.current || player.queue.tracks.length || player.repeatMode !== 'off') return;
  if (!beginGuildStop(player.guildId)) return;
  try {
    await player.destroy('QueueEmpty');
  } catch (error) {
    logger.warn({ err: error, guildId: player.guildId }, 'Failed to clean up empty Lavalink player');
  } finally {
    endGuildStop(player.guildId);
  }
}

function getEndedTrack(lavalink: LavalinkManager, existing: Player | undefined, saved: PersistedPlayerState | undefined, hasCurrent: boolean): Track | null {
  if (hasCurrent) return null;
  if (existing) return existing.queue.current;
  const current = saved?.current;
  if (!current?.info?.title || !lavalink.utils.isTrack(current)) return null;
  return current;
}

function applyEndedTrackRepeat(player: Player, ended: Track | null): void {
  if (!ended || (player.repeatMode !== 'track' && player.repeatMode !== 'queue')) return;
  if (player.repeatMode === 'track') player.queue.tracks.unshift(ended);
  else player.queue.tracks.push(ended);
  if (player.queue.previous[0] !== ended) player.queue.previous.unshift(ended);
  const maxPrevious = player.queue.options.maxPreviousTracks;
  if (player.queue.previous.length > maxPrevious) player.queue.previous.splice(maxPrevious, player.queue.previous.length);
}

function isEmptyOffModeQueue(player: Player): boolean {
  return !player.paused && !player.queue.current && !player.queue.tracks.length && player.repeatMode === 'off' && !pendingStarts.has(player);
}

function getOrCreateRestoredPlayer(
  app: GreenBotApp,
  node: LavalinkNode,
  raw: LavalinkPlayer,
  saved: PersistedPlayerState | undefined,
  existing: Player | undefined,
  voiceChannelId: string
): Player {
  if (existing) return existing;
  return app.lavalink.createPlayer({
    guildId: raw.guildId,
    voiceChannelId,
    textChannelId: saved?.textChannelId,
    node,
    selfDeaf: true,
    selfMute: false,
    volume: Math.round(raw.volume / VOLUME_DECREMENTER),
    instaUpdateFiltersFix: true,
    applyVolumeAsFilter: false
  });
}

async function startPlayback(player: Player): Promise<void> {
  if (!player.connected) await player.connect();
  if (player.LavalinkManager.getPlayer(player.guildId) !== player || player.playing || player.paused) return;
  try {
    await player.play({ noReplace: true });
  } catch (error) {
    // play() moves a track to current before the request. Allow a failed start to be retried.
    if (!player.playing && !player.paused && player.queue.current) {
      player.queue.tracks.unshift(player.queue.current);
      player.queue.current = null;
    }
    throw error;
  }
}

// A second request may arrive before Discord confirms the join or Lavalink emits TrackStart.
export async function startQueuedPlayback(player: Player): Promise<void> {
  const pending = pendingStarts.get(player);
  if (pending) return pending;
  if (player.playing || player.paused || player.queue.current || !player.queue.tracks.length) return;

  const start = startPlayback(player);
  pendingStarts.set(player, start);
  try {
    await start;
  } finally {
    pendingStarts.delete(player);
  }
}

async function restorePlayer(app: GreenBotApp, node: LavalinkNode, raw: LavalinkPlayer, saved?: PersistedPlayerState): Promise<boolean> {
  const { guildId, state, voice } = raw;
  if (!state.connected) return false;

  const existing = app.lavalink.getPlayer(guildId);
  const voiceChannelId = app.voiceStates.getChannelId(guildId, app.user.id) ?? voice.channelId ?? existing?.voiceChannelId ?? saved?.voiceChannelId;
  if (!voiceChannelId) {
    logger.warn({ guildId }, 'Skipping resumed Lavalink player: unknown voiceChannelId');
    return false;
  }

  const current = raw.track ? app.lavalink.utils.buildTrack(raw.track, null) : null;
  const ended = getEndedTrack(app.lavalink, existing, saved, Boolean(current));
  const player = getOrCreateRestoredPlayer(app, node, raw, saved, existing, voiceChannelId);

  player.connected = state.connected;
  player.voice = voice;
  player.paused = raw.paused;
  player.playing = !raw.paused && Boolean(current);
  player.lastPosition = state.position;
  player.lastPositionChange = raw.paused ? null : Date.now();
  player.lavalinkVolume = raw.volume;
  player.queue.current = current;

  // A reconnect in the same process already has a live queue.
  if (!existing) restoreQueue(player, saved);
  applyEndedTrackRepeat(player, ended);
  if (isEmptyOffModeQueue(player)) {
    await player.destroy('QueueEmpty');
    return true;
  }
  if (!existing) await player.connect();
  // The previous track may have ended while the bot was offline.
  await startQueuedPlayback(player);
  return true;
}

async function restoreResumedPlayers(
  app: GreenBotApp,
  node: LavalinkNode,
  players: LavalinkPlayer[],
  saved: Record<string, PersistedPlayerState>,
  isCurrent: () => boolean
): Promise<void> {
  let restored = 0;
  for (const raw of players) {
    if (!isCurrent()) return;
    try {
      if (await restorePlayer(app, node, raw, saved[raw.guildId])) restored++;
    } catch (error) {
      logger.error({ err: error, guildId: raw.guildId }, 'Failed to restore resumed Lavalink player');
    }
  }
  logger.info(`Restored ${restored}/${players.length} active Lavalink player(s)`);
}

function clearExpiredPlayers(lavalink: LavalinkManager, node: LavalinkNode): void {
  // The remote players no longer exist. Avoid sending DELETE to the new session.
  for (const [guildId, player] of lavalink.players) {
    if (player.node !== node) continue;
    player.connected = false;
    lavalink.deletePlayer(guildId);
    void Promise.all([player.queue.utils.destroy(), player.disconnect()]).catch((err) => {
      logger.warn({ err, guildId }, 'Failed to clean up expired Lavalink player');
    });
  }
}

export function createLavalink(app: GreenBotApp): LavalinkManager {
  logger.info('Initializing Lavalink manager');
  const persisted = loadLavalinkState();
  let pendingSavedPlayers = persisted?.players ?? {};
  let resumeHandled = false;
  let awaitingResumed = false;
  let latestReadyPayload: object | null | undefined;
  let readyGeneration = 0;
  const orphanCandidates = new Map<string, OrphanCandidate>();
  const restoringGuilds = new Map<string, number>();

  const lavalink = new LavalinkManager({
    nodes: [
      {
        id: 'Local Node',
        host: process.env.SERVER_IP,
        port: 2333,
        authorization: process.env.LAVALINK_PASSWORD,
        ...(persisted?.sessionId ? { sessionId: persisted.sessionId } : {}),
        retryAmount: 30,
        retryDelay: 10_000,
        secure: false
      }
    ],
    sendToShard: (guildId, payload) => app.gateway.sendToGuildShard(guildId, payload as GatewaySendPayload),
    autoSkip: true,
    playerOptions: {
      clientBasedPositionUpdateInterval: 150,
      defaultSearchPlatform: 'ytsearch',
      volumeDecrementer: VOLUME_DECREMENTER,
      onDisconnect: {
        autoReconnect: false,
        destroyPlayer: true
      },
      onEmptyQueue: {
        destroyAfterMs: 0
      }
    },
    queueOptions: {
      maxPreviousTracks: 25
    }
  });

  const enableResuming = async (node: LavalinkNode) => {
    try {
      await node.updateSession(true, RESUME_TIMEOUT_SECONDS);
    } catch (error) {
      logger.warn({ err: error }, `Failed to enable Lavalink resuming on "${node.id}"`);
    }
  };

  const clearOrphanCandidate = (guildId: string) => {
    const candidate = orphanCandidates.get(guildId);
    if (!candidate) return;
    clearTimeout(candidate.timer);
    orphanCandidates.delete(guildId);
  };

  const clearNodeOrphans = (node: LavalinkNode) => {
    for (const [guildId, candidate] of orphanCandidates) {
      if (candidate.node === node) clearOrphanCandidate(guildId);
    }
  };

  const hasLocalOrPendingPlayer = (guildId: string) => Boolean(lavalink.getPlayer(guildId)) || restoringGuilds.has(guildId) || pendingPlays.has(guildId);

  const hasFreshOrphanEvidence = (node: LavalinkNode, candidate: OrphanCandidate, now: number) =>
    node.connected &&
    node.sessionId === candidate.sessionId &&
    candidate.packets >= 2 &&
    now - candidate.firstAt >= ORPHAN_GRACE_MS &&
    now - candidate.lastAt <= ORPHAN_EVIDENCE_GAP_MS;

  const destroyOrphan = async (node: LavalinkNode, guildId: string, candidate: OrphanCandidate) => {
    if (orphanCandidates.get(guildId) !== candidate) return;
    clearOrphanCandidate(guildId);
    if (!hasFreshOrphanEvidence(node, candidate, Date.now()) || hasLocalOrPendingPlayer(guildId)) return;
    if (!beginGuildStop(guildId)) return;
    try {
      await node.destroyPlayer(guildId);
    } catch (error) {
      logger.warn({ err: error, guildId }, 'Failed to destroy orphaned Lavalink player');
    } finally {
      endGuildStop(guildId);
    }
  };

  const isFreshCandidate = (candidate: OrphanCandidate | undefined, node: LavalinkNode, sessionId: string, now: number): candidate is OrphanCandidate =>
    candidate !== undefined && candidate.node === node && candidate.sessionId === sessionId && now - candidate.lastAt <= ORPHAN_EVIDENCE_GAP_MS;

  const recordOrphanUpdate = (node: LavalinkNode, guildId: string, sessionId: string, now: number) => {
    const existing = orphanCandidates.get(guildId);
    if (isFreshCandidate(existing, node, sessionId, now)) {
      existing.lastAt = now;
      existing.packets++;
      if (now - existing.firstAt >= ORPHAN_GRACE_MS) void destroyOrphan(node, guildId, existing);
      return;
    }
    clearOrphanCandidate(guildId);
    const candidate: OrphanCandidate = {
      node,
      sessionId,
      firstAt: now,
      lastAt: now,
      packets: 1,
      timer: setTimeout(() => void destroyOrphan(node, guildId, candidate), ORPHAN_GRACE_MS)
    };
    candidate.timer.unref();
    orphanCandidates.set(guildId, candidate);
  };

  const trackOrphan = (node: LavalinkNode, guildId: string) => {
    if (awaitingResumed || hasLocalOrPendingPlayer(guildId) || stoppingGuilds.has(guildId)) {
      clearOrphanCandidate(guildId);
      return;
    }
    const sessionId = node.sessionId;
    if (!node.connected || !sessionId) {
      clearOrphanCandidate(guildId);
      return;
    }
    recordOrphanUpdate(node, guildId, sessionId, Date.now());
  };

  const isCurrentReadyPayload = (payload: unknown) => {
    if (latestReadyPayload === null) return false;
    return latestReadyPayload === undefined || payload === latestReadyPayload;
  };

  const restoreResumed = async (node: LavalinkNode, players: LavalinkPlayer[], saved: Record<string, PersistedPlayerState>, generation: number) => {
    for (const raw of players) restoringGuilds.set(raw.guildId, generation);
    try {
      await restoreResumedPlayers(app, node, players, saved, () => generation === readyGeneration);
    } finally {
      for (const raw of players) {
        if (restoringGuilds.get(raw.guildId) === generation) restoringGuilds.delete(raw.guildId);
      }
    }
  };

  lavalink.on('playerCreate', (player) => clearOrphanCandidate(player.guildId));

  lavalink.nodeManager.on('error', (node, error) => {
    logger.error(error, `Lavalink node "${node.id}" error: ${error.message}`);
  });

  lavalink.nodeManager.on('connect', (node) => {
    logger.info(`Lavalink node "${node.id}" connected (session: ${node.sessionId ?? 'unknown'})`);
  });

  lavalink.nodeManager.on('raw', (node, payload) => {
    const packet = payload as { op: string; guildId?: string };
    if (packet.op === 'playerUpdate' && packet.guildId) trackOrphan(node, packet.guildId);
  });

  lavalink.nodeManager.on('raw', (node, payload) => {
    const packet = payload as { op: string; resumed?: boolean };
    if (packet.op !== 'ready') return;
    clearNodeOrphans(node);
    readyGeneration++;
    latestReadyPayload = packet;
    awaitingResumed = packet.resumed === true;
    resumeHandled = false;
    if (!packet.resumed) {
      pendingSavedPlayers = {};
      if (node.sessionId) clearExpiredPlayers(lavalink, node);
    }

    // lavalink-client emits raw before assigning sessionId and resuming.enabled.
    queueMicrotask(() => {
      node.options.sessionId = node.sessionId ?? undefined;
      void enableResuming(node);
    });
  });

  lavalink.nodeManager.on('resumed', async (node, payload, players) => {
    logger.info(`Lavalink node "${node.id}" resumed session ${payload.sessionId}`);
    if (!isCurrentReadyPayload(payload)) return;
    awaitingResumed = false;
    if (!Array.isArray(players) || resumeHandled) return;
    resumeHandled = true;
    const generation = readyGeneration;
    const saved = pendingSavedPlayers;
    pendingSavedPlayers = {};
    await restoreResumed(node, players, saved, generation);
  });

  lavalink.nodeManager.on('disconnect', (node, reason) => {
    readyGeneration++;
    latestReadyPayload = null;
    awaitingResumed = false;
    clearNodeOrphans(node);
    logger.warn(`Lavalink node "${node.id}" disconnected: ${JSON.stringify(reason)}`);
  });

  lavalink.nodeManager.on('reconnecting', (node) => {
    logger.info(`Lavalink node "${node.id}" reconnecting...`);
  });

  return lavalink;
}
