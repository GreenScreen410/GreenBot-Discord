import { expect, spyOn, test } from 'bun:test';
import { devNull } from 'node:os';
import { type APIInteraction, ApplicationCommandOptionType, InteractionResponseType, MessageFlags, Routes } from 'discord-api-types/v10';
import { compileCustomIdPattern, InvalidCommandOption, opt, parseCommandOptions, toApplicationCommandJSON } from '@/core/commands.js';
import { loadDirectories } from '@/core/loader.js';
import { VoiceStateStore } from '@/shared/voiceStates.js';
import { createTestApp } from './app.js';

test('the loader finds distinct commands and both Lavalink listeners', async () => {
  const { commands, events } = await loadDirectories({ commands: 'src/commands', components: 'src/components', events: 'src/events' });
  const names = commands.map((command) => toApplicationCommandJSON(command).name);
  expect(new Set(names).size).toBe(names.length);
  expect(names).toContain('play');
  expect(events.filter((event) => event.emitter === 'lavalink').map((event) => event.event)).toEqual(['trackError', 'trackStuck']);
});

test('a missing development guild cannot overwrite global commands', async () => {
  const app = createTestApp();
  const put = spyOn(app.rest, 'put').mockResolvedValue(undefined);
  await expect(app.registerCommands({ guildId: '' })).rejects.toThrow('GUILD_ID');
  expect(put).not.toHaveBeenCalled();
  await app.registerCommands({ guildId: '2' });
  await app.registerCommands();
  expect(put.mock.calls.map(([route]) => route)).toEqual([Routes.applicationGuildCommands('1', '2'), Routes.applicationCommands('1')]);
});

test('a startup failure exits with an error status', () => {
  const result = Bun.spawnSync([process.execPath, '--no-env-file', 'src/index.ts'], {
    env: {
      NODE_ENV: 'development',
      GUILD_ID: '',
      CLIENT_ID: '1',
      TOKEN: 'test',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/test',
      SERVER_IP: '127.0.0.1',
      LAVALINK_PASSWORD: 'test',
      LAVALINK_STATE_PATH: devNull
    },
    timeout: 5_000
  });
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString() + result.stderr.toString()).toContain('GUILD_ID is required');
});

test('button patterns capture only the expected fields', () => {
  const pattern = compileCustomIdPattern('appeal:(approve|reject|permanent_reject):*');
  expect(pattern.exec('appeal:reject:123')?.slice(1)).toEqual(['reject', '123']);
  expect(pattern.exec('appeal:permanent_reject:123')?.slice(1)).toEqual(['permanent_reject', '123']);
  expect(pattern.test('appeal:approve:123:extra')).toBe(false);
  expect(pattern.test('appeal:other:123')).toBe(false);
  expect(compileCustomIdPattern('a.b:(').test('axb:(')).toBe(false);
});

test('options preserve zero, reject missing users and enforce integer bounds', () => {
  const options = { level: opt.integer({ description: 'level', minValue: 0, maxValue: 6, required: true }) };
  const parse = (value: number) => parseCommandOptions(options, [{ name: 'level', type: ApplicationCommandOptionType.Integer, value }], undefined);
  expect(parse(0)).toEqual({ level: 0 });
  expect(() => parse(7)).toThrow(InvalidCommandOption);
  expect(() => parseCommandOptions(options, [], undefined)).toThrow(InvalidCommandOption);
  const requiredUser = { user: opt.user({ description: 'user', required: true }) };
  expect(() => parseCommandOptions(requiredUser, [{ name: 'user', type: ApplicationCommandOptionType.User, value: '123' }], {})).toThrow(InvalidCommandOption);
});

test('unavailable interactions reply privately without consuming another user’s game', async () => {
  const app = createTestApp();
  const post = spyOn(app.rest, 'post').mockResolvedValue(undefined);
  const wait = app.collectors.awaitComponent('9', { timeoutMs: 1000, filter: (ctx) => ctx.user.id === '12' });
  const send = (type: number, data: unknown, id = '13') =>
    app.handleInteraction({ type, data, id: '1', token: 'token', user: { id }, message: { id: '9' } } as APIInteraction);
  const button = { component_type: 2, custom_id: 'oddeven_odd' };
  await send(3, button);
  await send(3, button, '12');
  expect((await wait)?.user.id).toBe('12');
  await send(3, button, '12');
  await send(2, { type: 1, name: 'retired' });
  await send(5, { custom_id: 'retired', components: [] });
  expect(post).toHaveBeenCalledTimes(4);
  for (const [, request] of post.mock.calls) {
    expect(request?.body).toMatchObject({ type: InteractionResponseType.ChannelMessageWithSource, data: { flags: MessageFlags.Ephemeral } });
  }
});

test('a fresh READY drops only missing guilds on its shard and handles rejoining', () => {
  const app = createTestApp();
  const voices = new VoiceStateStore();
  const joined: string[] = [];
  app.gateway.on('raw', (packet) => voices.ingest(packet));
  app.gateway.on('guildJoin', (guild) => {
    joined.push(guild.id);
  });
  const gateway = app.gateway as unknown as { handleDispatch(payload: unknown, shardId: number): void };
  const ready = (shard: number, ids: string[]) =>
    gateway.handleDispatch({ t: 'READY', d: { user: { id: '1' }, guilds: ids.map((id) => ({ id })), shard: [shard, 2] } }, shard);
  const create = (shard: number, id: string) =>
    gateway.handleDispatch({ t: 'GUILD_CREATE', d: { id, member_count: 20, channels: [], voice_states: [{ user_id: '12', channel_id: '3' }] } }, shard);

  ready(0, ['2', '3']);
  ready(1, ['4194304']);
  create(0, '2');
  create(1, '4194304');
  gateway.handleDispatch({ t: 'GUILD_DELETE', d: { id: '3' } }, 0);
  create(0, '3');
  gateway.handleDispatch({ t: 'GUILD_DELETE', d: { id: '3', unavailable: true } }, 0);
  create(0, '3');
  expect(joined).toEqual(['3']);
  ready(0, ['3']);
  expect(app.cache.totalGuilds).toBe(2);
  expect(app.cache.totalMembers).toBe(40);
  expect(voices.getChannelId('2', '12')).toBeUndefined();
  expect(voices.getChannelId('3', '12')).toBe('3');
  expect(voices.getChannelId('4194304', '12')).toBe('3');
});
