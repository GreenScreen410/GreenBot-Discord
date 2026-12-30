import type { GatewayGuildCreateDispatchData, GatewayGuildUpdateDispatchData, Snowflake } from 'discord-api-types/v10';

export function guildShardId(guildId: Snowflake, shardCount: number): number {
  return Number((BigInt(guildId) >> 22n) % BigInt(shardCount));
}

export interface CachedGuild {
  id: Snowflake;
  name: string;
  memberCount: number;
  channelCount: number;
  systemChannelId: Snowflake | null;
  shardId: number;
}

export class GuildCache {
  private readonly guilds = new Map<Snowflake, CachedGuild>();

  upsertFromCreate(data: GatewayGuildCreateDispatchData, shardId: number): CachedGuild {
    const guild: CachedGuild = {
      id: data.id,
      name: data.name,
      memberCount: data.member_count,
      channelCount: data.channels.length,
      systemChannelId: data.system_channel_id,
      shardId
    };
    this.guilds.set(guild.id, guild);
    return guild;
  }

  updateFromGuildUpdate(data: GatewayGuildUpdateDispatchData): void {
    const existing = this.guilds.get(data.id);
    if (!existing) return;
    existing.name = data.name;
    existing.systemChannelId = data.system_channel_id;
  }

  adjustChannelCount(guildId: Snowflake | undefined, delta: number): void {
    if (!guildId) return;
    const existing = this.guilds.get(guildId);
    if (!existing) return;
    existing.channelCount = Math.max(0, existing.channelCount + delta);
  }

  removeMissing(shardId: number, expected: ReadonlySet<Snowflake>): void {
    for (const guild of this.guilds.values()) {
      if (guild.shardId === shardId && !expected.has(guild.id)) this.guilds.delete(guild.id);
    }
  }

  delete(guildId: Snowflake): void {
    this.guilds.delete(guildId);
  }

  get(guildId: Snowflake): CachedGuild | undefined {
    return this.guilds.get(guildId);
  }

  getShardId(guildId: Snowflake): number | undefined {
    return this.guilds.get(guildId)?.shardId;
  }

  get totalGuilds(): number {
    return this.guilds.size;
  }

  get totalMembers(): number {
    let total = 0;
    for (const guild of this.guilds.values()) total += guild.memberCount;
    return total;
  }

  get totalChannels(): number {
    let total = 0;
    for (const guild of this.guilds.values()) total += guild.channelCount;
    return total;
  }
}
