import {
  GatewayDispatchEvents,
  type GatewayDispatchPayload,
  type GatewayGuildCreateDispatchData,
  type GatewayReadyDispatchData,
  type GatewayVoiceStateUpdateDispatchData,
  type Snowflake
} from 'discord-api-types/v10';
import { guildShardId } from '@/core/cache.js';

interface VoiceUserState {
  channelId: Snowflake;
  isBot?: boolean;
  mute: boolean;
  deaf: boolean;
  selfMute: boolean;
  selfDeaf: boolean;
  suppress: boolean;
}

interface GuildVoiceState {
  available: boolean;
  users: Map<Snowflake, VoiceUserState>;
}

interface VoiceFlags {
  mute?: boolean;
  deaf?: boolean;
  self_mute?: boolean;
  self_deaf?: boolean;
  suppress?: boolean;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Minimal voice channel state store keyed by guildId -> (userId -> voice state).
 * Seeds from `GUILD_CREATE.voice_states[]` on boot and updates live on `VOICE_STATE_UPDATE`.
 */
export class VoiceStateStore {
  private readonly guilds = new Map<Snowflake, GuildVoiceState>();

  ingest(payload: GatewayDispatchPayload): void {
    switch (payload.t) {
      case GatewayDispatchEvents.Ready:
        this.removeMissing(payload.d);
        return;
      case GatewayDispatchEvents.GuildCreate:
        this.ingestGuildCreate(payload.d);
        return;
      case GatewayDispatchEvents.VoiceStateUpdate:
        this.ingestVoiceState(payload.d);
        return;
      case GatewayDispatchEvents.GuildDelete:
        this.ingestGuildDelete(payload.d.id, payload.d.unavailable === true);
        return;
    }
  }

  private ingestGuildCreate(data: GatewayGuildCreateDispatchData): void {
    if (data.unavailable || !Array.isArray(data.voice_states)) {
      this.markUnavailable(data.id);
      return;
    }
    this.guilds.set(data.id, { available: true, users: this.snapshotUsers(data) });
  }

  private snapshotUsers(data: GatewayGuildCreateDispatchData): Map<Snowflake, VoiceUserState> {
    const memberBots = new Map<Snowflake, boolean>();
    for (const member of data.members ?? []) {
      if (member.user?.id) memberBots.set(member.user.id, member.user.bot === true);
    }
    const users = new Map<Snowflake, VoiceUserState>();
    for (const voice of data.voice_states) {
      if (!voice.channel_id) continue;
      const memberUser = voice.member?.user;
      const isBot = memberUser ? memberUser.bot === true : memberBots.get(voice.user_id);
      users.set(voice.user_id, this.userState(voice, voice.channel_id, isBot));
    }
    return users;
  }

  private userState(voice: VoiceFlags, channelId: Snowflake, isBot: boolean | undefined, previous?: VoiceUserState): VoiceUserState {
    return {
      channelId,
      isBot,
      mute: flag(voice.mute, previous?.mute ?? false),
      deaf: flag(voice.deaf, previous?.deaf ?? false),
      selfMute: flag(voice.self_mute, previous?.selfMute ?? false),
      selfDeaf: flag(voice.self_deaf, previous?.selfDeaf ?? false),
      suppress: flag(voice.suppress, previous?.suppress ?? false)
    };
  }

  private ingestVoiceState(data: GatewayVoiceStateUpdateDispatchData): void {
    if (!data.guild_id) return;
    let guild = this.guilds.get(data.guild_id);
    if (!guild) {
      guild = { available: false, users: new Map() };
      this.guilds.set(data.guild_id, guild);
    }
    const previous = guild.users.get(data.user_id);
    const memberUser = data.member?.user;
    const isBot = memberUser ? memberUser.bot === true : previous?.isBot;
    if (!data.channel_id) {
      guild.users.delete(data.user_id);
      return;
    }
    guild.users.set(data.user_id, this.userState(data, data.channel_id, isBot, previous));
  }

  private markUnavailable(guildId: Snowflake): void {
    const existing = this.guilds.get(guildId);
    if (existing) existing.available = false;
  }

  private ingestGuildDelete(guildId: Snowflake, unavailable: boolean): void {
    if (!unavailable) {
      this.guilds.delete(guildId);
      return;
    }
    this.markUnavailable(guildId);
  }

  private removeMissing(data: GatewayReadyDispatchData): void {
    const [shardId, shardCount] = data.shard ?? [0, 1];
    const expected = new Set(data.guilds.map((guild) => guild.id));
    for (const [id, guild] of this.guilds) {
      if (guildShardId(id, shardCount) !== shardId) continue;
      if (expected.has(id)) guild.available = false;
      else this.guilds.delete(id);
    }
  }

  getChannelId(guildId: Snowflake, userId: Snowflake): Snowflake | undefined {
    return this.guilds.get(guildId)?.users.get(userId)?.channelId;
  }

  isInSameChannel(guildId: Snowflake, userId: Snowflake, botUserId: Snowflake): boolean {
    const botChannel = this.getChannelId(guildId, botUserId);
    const userChannel = this.getChannelId(guildId, userId);
    return botChannel == null || botChannel === userChannel;
  }

  isAvailable(guildId: Snowflake): boolean {
    return this.guilds.get(guildId)?.available === true;
  }

  hasListeners(guildId: Snowflake, channelId: Snowflake, botUserId: Snowflake, hearingOnly = false): boolean | undefined {
    const guild = this.guilds.get(guildId);
    if (!guild?.available) return undefined;
    let uncertain = false;
    for (const [userId, state] of guild.users) {
      if (userId === botUserId || state.channelId !== channelId) continue;
      const kind = this.listenerKind(state, hearingOnly);
      if (kind === 'human') return true;
      if (kind === 'uncertain') uncertain = true;
    }
    return uncertain ? undefined : false;
  }

  private listenerKind(state: VoiceUserState, hearingOnly: boolean): 'human' | 'uncertain' | 'none' {
    if (hearingOnly && (state.deaf || state.selfDeaf)) return 'none';
    if (state.isBot === undefined) return 'uncertain';
    return state.isBot ? 'none' : 'human';
  }

  isAudible(guildId: Snowflake, userId: Snowflake, channelId: Snowflake): boolean {
    const guild = this.guilds.get(guildId);
    if (!guild?.available) return false;
    const state = guild.users.get(userId);
    if (!state || state.channelId !== channelId) return false;
    return !state.mute && !state.selfMute && !state.suppress;
  }
}
