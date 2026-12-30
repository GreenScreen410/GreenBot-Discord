import { Routes } from 'discord-api-types/v10';
import type { Player } from 'lavalink-client';
import type { GreenBotApp } from './appContext.js';

const POLL_INTERVAL_MS = 1_000;
const COOLDOWN_MS = 120_000;
const REQUIRED_MISSES = 2;

interface VoiceIdentity {
  guildId: string;
  channelId: string | null;
  lavalinkChannelId: string | undefined;
  sessionId: string | undefined;
  nodeSessionId: string | undefined;
}

interface VoiceAuditResult {
  identity: VoiceIdentity;
  misses: number;
  muted: boolean;
}

interface VoiceStateResponse {
  channel_id?: string | null;
  session_id?: string;
  mute?: boolean;
  self_mute?: boolean;
  suppress?: boolean;
}

let results = new WeakMap<Player, VoiceAuditResult>();

function identityOf(player: Player): VoiceIdentity {
  return {
    guildId: player.guildId,
    channelId: player.voiceChannelId,
    lavalinkChannelId: player.voice?.channelId,
    sessionId: player.voice?.sessionId,
    nodeSessionId: player.node?.sessionId ?? undefined
  };
}

function sameIdentity(left: VoiceIdentity, right: VoiceIdentity): boolean {
  return (
    left.guildId === right.guildId &&
    left.channelId === right.channelId &&
    left.lavalinkChannelId === right.lavalinkChannelId &&
    left.sessionId === right.sessionId &&
    left.nodeSessionId === right.nodeSessionId
  );
}

function isCurrentPlayer(app: GreenBotApp, player: Player): boolean {
  return app.lavalink.players.get(player.guildId) === player;
}

function isCurrentIdentity(app: GreenBotApp, player: Player, identity: VoiceIdentity): boolean {
  return isCurrentPlayer(app, player) && sameIdentity(identity, identityOf(player));
}

function isDefinitiveAbsence(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { status?: unknown; code?: unknown; rawError?: { code?: unknown } };
  if (candidate.status !== 404) return false;
  const code = candidate.code ?? candidate.rawError?.code;
  return code === 10065 || code === 10004 || code === '10065' || code === '10004';
}

function responseMatches(identity: VoiceIdentity, state: VoiceStateResponse | null | undefined): state is VoiceStateResponse {
  if (!state || typeof state !== 'object') return false;
  if ('channel_id' in state && state.channel_id !== identity.channelId) return false;
  if (typeof state.session_id === 'string' && identity.sessionId !== undefined && state.session_id !== identity.sessionId) return false;
  return true;
}

function responseMuted(state: VoiceStateResponse): boolean {
  return state.mute === true || state.self_mute === true || state.suppress === true;
}

function currentResult(player: Player): VoiceAuditResult | undefined {
  const result = results.get(player);
  if (!result) return undefined;
  if (!sameIdentity(result.identity, identityOf(player))) {
    results.delete(player);
    return undefined;
  }
  return result;
}

export function discordVoiceMissing(player: Player): boolean {
  const result = currentResult(player);
  return result !== undefined && result.misses >= REQUIRED_MISSES;
}

export function discordVoiceUnavailable(player: Player): boolean {
  const result = currentResult(player);
  return result !== undefined && (result.misses > 0 || result.muted);
}

export function startVoiceAudit(app: GreenBotApp): () => void {
  const store = new WeakMap<Player, VoiceAuditResult>();
  results = store;
  const lastPolled = new WeakMap<Player, number>();
  let stopped = false;
  let inFlight = false;

  const isEligible = (player: Player, now: number): boolean => {
    if (!player.voiceChannelId || !isCurrentPlayer(app, player)) return false;
    const last = lastPolled.get(player);
    return last === undefined || now - last >= COOLDOWN_MS;
  };

  const pickPlayer = (now: number): Player | undefined => {
    let picked: Player | undefined;
    let pickedAt = Number.POSITIVE_INFINITY;
    for (const player of app.lavalink.players.values()) {
      if (!isEligible(player, now)) continue;
      const last = lastPolled.get(player) ?? Number.NEGATIVE_INFINITY;
      if (picked !== undefined && last >= pickedAt) continue;
      picked = player;
      pickedAt = last;
    }
    return picked;
  };

  const recordState = (player: Player, identity: VoiceIdentity, state: VoiceStateResponse) => {
    if (responseMatches(identity, state)) {
      store.set(player, { identity, misses: 0, muted: responseMuted(state) });
    } else {
      store.set(player, { identity, misses: 0, muted: true });
    }
  };

  const recordError = (player: Player, identity: VoiceIdentity, error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      store.delete(player);
      return;
    }
    const previous = store.get(player);
    const same = previous && sameIdentity(previous.identity, identity) ? previous : undefined;
    const misses = (same?.misses ?? 0) + 1;
    store.set(player, { identity, misses, muted: false });
  };

  const poll = async (player: Player, identity: VoiceIdentity): Promise<void> => {
    const canApply = () => !stopped && isCurrentIdentity(app, player, identity);
    try {
      const state = await app.rest.get<VoiceStateResponse>(Routes.guildVoiceState(identity.guildId));
      if (canApply()) recordState(player, identity, state);
    } catch (error) {
      if (canApply()) recordError(player, identity, error);
    }
  };

  const timer = setInterval(() => {
    if (stopped || inFlight) return;
    const now = Date.now();
    const player = pickPlayer(now);
    if (!player) return;
    lastPolled.set(player, now);
    inFlight = true;
    void poll(player, identityOf(player)).finally(() => {
      inFlight = false;
    });
  }, POLL_INTERVAL_MS);
  timer.unref();

  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
}
