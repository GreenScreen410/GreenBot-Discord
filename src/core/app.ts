import {
  type APIChatInputApplicationCommandInteraction,
  type APIInteraction,
  type APIMessageComponentButtonInteraction,
  type APIMessageComponentInteraction,
  type APIModalSubmitInteraction,
  type APIUser,
  ApplicationCommandType,
  ComponentType,
  InteractionType,
  Routes,
  type Snowflake
} from 'discord-api-types/v10';
import { GuildCache } from './cache.js';
import { ComponentCollectorManager } from './collector.js';
import {
  type AnyTopLevelCommand,
  COMMAND_GROUP_SYMBOL,
  type CommandDefinition,
  type ComponentDefinition,
  parseCommandOptions,
  resolveLocalized,
  type SubcommandDefinition,
  toApplicationCommandJSON
} from './commands.js';
import { BaseInteractionContext, ButtonContext, CommandContext, type ContextAppRef, ModalContext } from './context.js';
import type { EventDefinition } from './events.js';
import { type ClientEventMap, GatewayClient } from './gateway.js';
import { type LoadDirectories, loadDirectories } from './loader.js';
import { RestClient } from './rest.js';

export interface GenericEventEmitter {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface AppHooks {
  unavailableMessage?: (ctx: BaseInteractionContext) => string;
  prepare: (ctx: CommandContext | ButtonContext | ModalContext) => Promise<boolean>;
  afterCommand: (ctx: CommandContext) => Promise<void>;
  onInteractionError: (ctx: CommandContext | ButtonContext | ModalContext, error: unknown) => Promise<void>;
}

interface CreateAppOptions {
  token: string;
  applicationId: Snowflake;
  intents: number;
  onError: (error: unknown, context: string) => void;
  hooks: AppHooks;
}

export class BotApp implements ContextAppRef {
  readonly applicationId: Snowflake;
  readonly rest: RestClient;
  readonly cache: GuildCache;
  readonly gateway: GatewayClient;
  readonly collectors = new ComponentCollectorManager();
  readonly commands = new Map<string, AnyTopLevelCommand>();
  readonly components: ComponentDefinition[] = [];
  private readonly events: EventDefinition[] = [];
  private readonly emitters = new Map<string, GenericEventEmitter>();
  private readonly onError: (error: unknown, context: string) => void;
  private readonly hooks: AppHooks;

  constructor(options: CreateAppOptions) {
    this.applicationId = options.applicationId;
    this.onError = options.onError;
    this.hooks = options.hooks;
    this.rest = new RestClient(options.token);
    this.cache = new GuildCache();
    this.gateway = new GatewayClient({
      token: options.token,
      intents: options.intents,
      rest: this.rest,
      cache: this.cache,
      onError: this.onError
    });
    this.gateway.on('interaction', (interaction) => {
      void this.handleInteraction(interaction).catch((error) => this.onError(error, 'interaction'));
    });
  }

  get user(): APIUser {
    return this.gateway.user;
  }

  attachEmitter(name: string, emitter: GenericEventEmitter): this {
    this.emitters.set(name, emitter);
    return this;
  }

  async load(dirs: LoadDirectories): Promise<this> {
    const loaded = await loadDirectories(dirs);
    for (const command of loaded.commands) this.commands.set(resolveLocalized(command.name).base, command);
    this.components.push(...loaded.components);
    this.events.push(...loaded.events);
    return this;
  }

  async registerCommands(options?: { guildId: Snowflake }): Promise<number> {
    const body = [...this.commands.values()].map(toApplicationCommandJSON);
    if (options) {
      if (!options.guildId) throw new Error('GUILD_ID is required to register guild commands');
      await this.rest.put(Routes.applicationGuildCommands(this.applicationId, options.guildId), { body });
    } else {
      await this.rest.put(Routes.applicationCommands(this.applicationId), { body });
    }
    return body.length;
  }

  async start(): Promise<void> {
    for (const event of this.events) this.bindEvent(event);
    await this.gateway.connect();
  }

  async stop(): Promise<void> {
    this.collectors.clearAll();
    await this.gateway.destroy();
  }

  private bindEvent(event: EventDefinition): void {
    const wrapped = (...args: unknown[]) => {
      try {
        const result = event.execute(this, ...args);
        if (result instanceof Promise) result.catch((error: unknown) => this.onError(error, `event:${event.emitter}:${event.event}`));
      } catch (error: unknown) {
        this.onError(error, `event:${event.emitter}:${event.event}`);
      }
    };
    if (event.emitter === 'client') {
      this.gateway.on(event.event as keyof ClientEventMap, wrapped, event.once);
      return;
    }
    const target = this.emitters.get(event.emitter);
    if (!target) throw new Error(`Missing emitter for ${event.emitter}:${event.event}`);
    if (event.once) target.once(event.event, wrapped);
    else target.on(event.event, wrapped);
  }

  async handleInteraction(raw: APIInteraction): Promise<void> {
    switch (raw.type) {
      case InteractionType.ApplicationCommand:
        if (raw.data.type === ApplicationCommandType.ChatInput) await this.handleChatInput(raw as APIChatInputApplicationCommandInteraction);
        return;
      case InteractionType.MessageComponent:
        await this.handleComponent(raw);
        return;
      case InteractionType.ModalSubmit:
        await this.handleModal(raw as APIModalSubmitInteraction);
        return;
    }
  }

  private resolveTargetCommand(name: string, subcommandName?: string): CommandDefinition | SubcommandDefinition | undefined {
    const top = this.commands.get(name);
    if (!top) return undefined;
    if (COMMAND_GROUP_SYMBOL in top) {
      return top.subcommands.find((sub) => resolveLocalized(sub.name).base === subcommandName);
    }
    return top;
  }

  private async reportError(ctx: CommandContext | ButtonContext | ModalContext, error: unknown): Promise<void> {
    try {
      await this.hooks.onInteractionError(ctx, error);
    } catch (hookError: unknown) {
      this.onError(hookError, 'interaction:error');
    }
  }

  private replyUnavailable(ctx: BaseInteractionContext): Promise<void> {
    const content = this.hooks.unavailableMessage?.(ctx) ?? 'This interaction is unavailable. Please run the command again.';
    return ctx.reply({ content, ephemeral: true });
  }

  private async handleChatInput(raw: APIChatInputApplicationCommandInteraction): Promise<void> {
    const ctx = new CommandContext(this, raw);
    const target = this.resolveTargetCommand(ctx.commandName, ctx.subcommandName);
    if (!target) return this.replyUnavailable(ctx);
    try {
      if (!(await this.hooks.prepare(ctx))) return;
      ctx.options = parseCommandOptions(target.options, ctx.rawOptions, ctx.resolved);
      await target.execute(ctx);
    } catch (error: unknown) {
      await this.reportError(ctx, error);
      return;
    }
    try {
      await this.hooks.afterCommand(ctx);
    } catch (error: unknown) {
      this.onError(error, 'interaction:afterCommand');
    }
  }

  private async runPrepared(ctx: CommandContext | ButtonContext | ModalContext, execute: () => Promise<unknown>): Promise<void> {
    try {
      if (!(await this.hooks.prepare(ctx))) return;
      await execute();
    } catch (error: unknown) {
      await this.reportError(ctx, error);
    }
  }

  private async dispatchComponent(ctx: ButtonContext | ModalContext, kind: 'button' | 'modal'): Promise<boolean> {
    for (const component of this.components) {
      if (component.kind !== kind) continue;
      const match = component.regex.exec(ctx.customId);
      if (!match) continue;
      await this.runPrepared(ctx, () => component.execute(ctx, match.slice(1)));
      return true;
    }
    return false;
  }

  private async handleComponent(raw: APIMessageComponentInteraction): Promise<void> {
    if (raw.data.component_type !== ComponentType.Button) return this.replyUnavailable(new BaseInteractionContext(this, raw));
    const ctx = new ButtonContext(this, raw as APIMessageComponentButtonInteraction);
    if (this.collectors.dispatch(ctx)) return;
    if (!(await this.dispatchComponent(ctx, 'button'))) await this.replyUnavailable(ctx);
  }

  private async handleModal(raw: APIModalSubmitInteraction): Promise<void> {
    const ctx = new ModalContext(this, raw);
    if (await this.dispatchComponent(ctx, 'modal')) return;
    const command = this.commands.get(ctx.customId);
    if (!command || COMMAND_GROUP_SYMBOL in command || !command.modal) return this.replyUnavailable(ctx);
    const modal = command.modal;
    await this.runPrepared(ctx, () => modal(ctx));
  }
}

export function createApp(options: CreateAppOptions): BotApp {
  return new BotApp(options);
}
