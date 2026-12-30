import { WebSocketManager, WebSocketShardEvents } from '@discordjs/ws';
import {
  type APIInteraction,
  type APIUser,
  GatewayDispatchEvents,
  type GatewayDispatchPayload,
  type GatewayGuildCreateDispatchData,
  GatewayOpcodes,
  type GatewayPresenceUpdateData,
  type GatewaySendPayload,
  type Snowflake
} from 'discord-api-types/v10';
import { type CachedGuild, type GuildCache, guildShardId } from './cache.js';
import type { RestClient } from './rest.js';

export interface ClientEventMap {
  ready: [user: APIUser];
  guildJoin: [guild: CachedGuild];
  interaction: [interaction: APIInteraction];
  raw: [payload: GatewayDispatchPayload];
}

type Listener<Args extends unknown[]> = (...args: Args) => void | Promise<void>;

type ClientListeners = {
  [K in keyof ClientEventMap]: Set<{ fn: Listener<ClientEventMap[K]>; once: boolean }>;
};

interface GatewayOptions {
  token: string;
  intents: number;
  rest: RestClient;
  cache: GuildCache;
  onError: (error: unknown, context: string) => void;
}

export class GatewayClient {
  private readonly manager: WebSocketManager;
  private readonly cache: GuildCache;
  private readonly onError: (error: unknown, context: string) => void;
  private readonly listeners: ClientListeners = { ready: new Set(), guildJoin: new Set(), interaction: new Set(), raw: new Set() };
  private readonly expectedGuilds = new Map<number, Set<Snowflake>>();
  private readonly readyShards = new Set<number>();
  private readonly shardPings = new Map<number, number>();
  private readyEmitted = false;
  private expectedShardCount = 1;
  private botUser: APIUser | null = null;

  constructor(options: GatewayOptions) {
    this.cache = options.cache;
    this.onError = options.onError;
    this.manager = new WebSocketManager({
      token: options.token,
      intents: options.intents,
      rest: options.rest.raw as never
    });

    this.manager.on(WebSocketShardEvents.Dispatch, ({ data, shardId }) => {
      this.handleDispatch(data as unknown as GatewayDispatchPayload, shardId);
    });
    this.manager.on(WebSocketShardEvents.Error, ({ error }) => this.onError(error, 'gateway'));
    this.manager.on(WebSocketShardEvents.HeartbeatComplete, ({ latency, shardId }) => {
      this.shardPings.set(shardId, latency);
    });
  }

  get user(): APIUser {
    return this.botUser as APIUser;
  }

  get ping(): number {
    if (this.shardPings.size === 0) return -1;
    let total = 0;
    for (const ms of this.shardPings.values()) total += ms;
    return Math.round(total / this.shardPings.size);
  }

  get shardCount(): number {
    return this.expectedShardCount;
  }

  on<K extends keyof ClientEventMap>(event: K, fn: Listener<ClientEventMap[K]>, once = false): void {
    this.listeners[event].add({ fn, once });
  }

  emit<K extends keyof ClientEventMap>(event: K, ...args: ClientEventMap[K]): void {
    const set = this.listeners[event];
    for (const entry of [...set]) {
      if (entry.once) set.delete(entry);
      try {
        const result = entry.fn(...args);
        if (result instanceof Promise) result.catch((error: unknown) => this.onError(error, `client:${String(event)}`));
      } catch (error: unknown) {
        this.onError(error, `client:${String(event)}`);
      }
    }
  }

  async connect(): Promise<void> {
    this.expectedShardCount = await this.manager.getShardCount();
    await this.manager.connect();
  }

  async destroy(): Promise<void> {
    await this.manager.destroy();
  }

  async sendToGuildShard(guildId: Snowflake, payload: GatewaySendPayload): Promise<void> {
    // Guilds may not be cached yet during resume right after READY; Discord's default shard formula still resolves the shard.
    const shardId = this.cache.getShardId(guildId) ?? guildShardId(guildId, this.expectedShardCount);
    await this.manager.send(shardId, payload as never);
  }

  async setPresence(presence: GatewayPresenceUpdateData): Promise<void> {
    const shardIds = await this.manager.getShardIds();
    await Promise.all(shardIds.map((shardId) => this.manager.send(shardId, { op: GatewayOpcodes.PresenceUpdate, d: presence } as never)));
  }

  private handleDispatch(payload: GatewayDispatchPayload, shardId: number): void {
    this.emit('raw', payload);
    switch (payload.t) {
      case GatewayDispatchEvents.Ready:
        this.handleReady(payload.d, shardId);
        return;
      case GatewayDispatchEvents.GuildCreate:
        this.handleGuildCreate(payload.d, shardId);
        return;
      case GatewayDispatchEvents.GuildUpdate:
        this.cache.updateFromGuildUpdate(payload.d);
        return;
      case GatewayDispatchEvents.GuildDelete:
        this.handleGuildDelete(payload.d.id, payload.d.unavailable === true, shardId);
        return;
      case GatewayDispatchEvents.ChannelCreate:
        this.cache.adjustChannelCount(payload.d.guild_id, 1);
        return;
      case GatewayDispatchEvents.ChannelDelete:
        this.cache.adjustChannelCount(payload.d.guild_id, -1);
        return;
      case GatewayDispatchEvents.InteractionCreate:
        this.emit('interaction', payload.d);
        return;
      default:
        return;
    }
  }

  private handleReady(data: { user: APIUser; guilds: Array<{ id: Snowflake }>; shard?: [number, number] }, shardId: number): void {
    this.botUser = data.user;
    if (data.shard) this.expectedShardCount = data.shard[1];
    const expected = new Set(data.guilds.map((guild) => guild.id));
    this.cache.removeMissing(shardId, expected);
    this.expectedGuilds.set(shardId, expected);
    this.readyShards.add(shardId);
    if (!this.readyEmitted && this.readyShards.size >= this.expectedShardCount) {
      this.readyEmitted = true;
      this.emit('ready', data.user);
    }
  }

  private handleGuildCreate(data: GatewayGuildCreateDispatchData, shardId: number): void {
    if (data.unavailable) {
      this.expectedGuilds.get(shardId)?.add(data.id);
      return;
    }
    const guild = this.cache.upsertFromCreate(data, shardId);
    if (this.expectedGuilds.get(shardId)?.delete(data.id)) return;
    this.emit('guildJoin', guild);
  }

  private handleGuildDelete(guildId: Snowflake, unavailable: boolean, shardId: number): void {
    if (unavailable) {
      this.expectedGuilds.get(shardId)?.add(guildId);
      return;
    }
    this.expectedGuilds.get(shardId)?.delete(guildId);
    this.cache.delete(guildId);
  }
}
