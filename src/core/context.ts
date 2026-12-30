import {
  type APIApplicationCommandInteractionDataBasicOption,
  type APIChatInputApplicationCommandInteraction,
  type APIInteraction,
  type APIInteractionDataResolved,
  type APIMessage,
  type APIMessageComponentButtonInteraction,
  type APIModalInteractionResponseCallbackData,
  type APIModalSubmitInteraction,
  type APIUser,
  ApplicationCommandOptionType,
  InteractionResponseType,
  MessageFlags,
  Routes,
  type Snowflake
} from 'discord-api-types/v10';
import type { GuildCache } from './cache.js';
import type { CollectorOptions, ComponentCollectorManager } from './collector.js';
import type { RestClient } from './rest.js';
import type { ReplyFile, ReplyPayload } from './ui.js';

export interface ContextAppRef {
  readonly applicationId: Snowflake;
  readonly rest: RestClient;
  readonly cache: GuildCache;
  readonly collectors: ComponentCollectorManager;
}

function serializeV2Body(payload: Extract<ReplyPayload, { __v2: true }>): Record<string, unknown> {
  const body: Record<string, unknown> = { components: payload.components, flags: payload.flags };
  if (payload.attachments !== undefined) body.attachments = payload.attachments;
  if (payload.allowed_mentions) body.allowed_mentions = payload.allowed_mentions;
  return body;
}

function serializeLegacyBody(payload: Exclude<ReplyPayload, { __v2: true }>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  let flags = payload.flags ?? 0;
  if (payload.ephemeral) flags |= MessageFlags.Ephemeral;
  if (payload.content !== undefined) body.content = payload.content;
  if (payload.embeds !== undefined) body.embeds = payload.embeds;
  if (payload.components !== undefined) body.components = payload.components;
  if (payload.attachments !== undefined) body.attachments = payload.attachments;
  if (flags !== 0) body.flags = flags;
  if (payload.allowed_mentions) body.allowed_mentions = payload.allowed_mentions;
  return body;
}

export function serializeReplyPayload(payload: ReplyPayload): { body: Record<string, unknown>; files?: ReplyFile[] } {
  const body = '__v2' in payload ? serializeV2Body(payload) : serializeLegacyBody(payload);
  const files = payload.files?.length ? payload.files : undefined;
  return files ? { body, files } : { body };
}

export class BaseInteractionContext<Raw extends APIInteraction = APIInteraction> {
  readonly app: ContextAppRef;
  readonly rest: RestClient;
  readonly cache: GuildCache;
  readonly id: Snowflake;
  readonly token: string;
  readonly guildId: Snowflake | undefined;
  readonly channelId: Snowflake | undefined;
  readonly user: APIUser;
  readonly locale: string;
  readonly guildLocale: string | undefined;

  deferred = false;
  replied = false;

  constructor(app: ContextAppRef, raw: Raw) {
    this.app = app;
    this.rest = app.rest;
    this.cache = app.cache;
    this.id = raw.id;
    this.token = raw.token;
    this.guildId = raw.guild_id;
    this.channelId = raw.channel?.id ?? ('channel_id' in raw ? raw.channel_id : undefined);
    const user = raw.member?.user ?? raw.user;
    if (!user) throw new Error(`Interaction ${raw.id} has no user`);
    this.user = user;
    this.locale = 'locale' in raw ? raw.locale : 'en-US';
    this.guildLocale = raw.guild_locale;
  }

  async deferReply(options?: { ephemeral?: boolean }): Promise<void> {
    await this.rest.post(Routes.interactionCallback(this.id, this.token), {
      body: {
        type: InteractionResponseType.DeferredChannelMessageWithSource,
        ...(options?.ephemeral ? { data: { flags: MessageFlags.Ephemeral } } : {})
      }
    });
    this.deferred = true;
  }

  async reply(payload: ReplyPayload): Promise<void> {
    const { body, files } = serializeReplyPayload(payload);
    await this.rest.post(Routes.interactionCallback(this.id, this.token), {
      body: { type: InteractionResponseType.ChannelMessageWithSource, data: body },
      ...(files ? { files } : {})
    });
    this.replied = true;
  }

  async editReply(payload: ReplyPayload): Promise<APIMessage> {
    const { body, files } = serializeReplyPayload(payload);
    const message = await this.rest.patch<APIMessage>(Routes.webhookMessage(this.app.applicationId, this.token, '@original'), {
      body,
      ...(files ? { files } : {})
    });
    this.replied = true;
    return message;
  }

  async deferUpdate(): Promise<void> {
    await this.rest.post(Routes.interactionCallback(this.id, this.token), {
      body: { type: InteractionResponseType.DeferredMessageUpdate }
    });
    this.deferred = true;
  }

  async showModal(modal: APIModalInteractionResponseCallbackData): Promise<void> {
    await this.rest.post(Routes.interactionCallback(this.id, this.token), {
      body: { type: InteractionResponseType.Modal, data: modal }
    });
    this.replied = true;
  }

  awaitComponent(messageId: Snowflake, options: CollectorOptions): Promise<ButtonContext | null> {
    return this.app.collectors.awaitComponent(messageId, options);
  }
}

function unwrapSubcommandOptions(options: APIChatInputApplicationCommandInteraction['data']['options']): {
  subcommandName?: string;
  basicOptions: APIApplicationCommandInteractionDataBasicOption[];
} {
  if (!options || options.length === 0) return { basicOptions: [] };
  const first = options[0];
  if (first.type === ApplicationCommandOptionType.Subcommand) {
    return { subcommandName: first.name, basicOptions: first.options ?? [] };
  }
  return {
    basicOptions: options.filter(
      (option): option is APIApplicationCommandInteractionDataBasicOption =>
        option.type !== ApplicationCommandOptionType.Subcommand && option.type !== ApplicationCommandOptionType.SubcommandGroup
    )
  };
}

export class CommandContext extends BaseInteractionContext<APIChatInputApplicationCommandInteraction> {
  options: Record<string, unknown> = {};
  readonly commandName: string;
  readonly subcommandName: string | undefined;
  readonly rawOptions: APIApplicationCommandInteractionDataBasicOption[];
  readonly resolved: APIInteractionDataResolved | undefined;

  constructor(app: ContextAppRef, raw: APIChatInputApplicationCommandInteraction) {
    super(app, raw);
    this.commandName = raw.data.name;
    const unwrapped = unwrapSubcommandOptions(raw.data.options);
    this.subcommandName = unwrapped.subcommandName;
    this.rawOptions = unwrapped.basicOptions;
    this.resolved = raw.data.resolved;
  }
}

export class ButtonContext extends BaseInteractionContext<APIMessageComponentButtonInteraction> {
  readonly customId: string;
  readonly message: APIMessage;

  constructor(app: ContextAppRef, raw: APIMessageComponentButtonInteraction) {
    super(app, raw);
    this.customId = raw.data.custom_id;
    this.message = raw.message;
  }
}

export class ModalContext extends BaseInteractionContext<APIModalSubmitInteraction> {
  readonly customId: string;
  readonly fields: Map<string, string>;
  readonly colors: Map<string, number>;

  constructor(app: ContextAppRef, raw: APIModalSubmitInteraction) {
    super(app, raw);
    this.customId = raw.data.custom_id;
    this.fields = new Map();
    this.colors = new Map();
    for (const row of raw.data.components) {
      const children = modalRowChildren(row);
      for (const child of children) {
        addModalField(this.fields, this.colors, child);
      }
    }
  }
}

function modalRowChildren(row: APIModalSubmitInteraction['data']['components'][number]): unknown[] {
  if ('component' in row && row.component) return [row.component];
  if ('components' in row && Array.isArray(row.components)) return row.components;
  return [];
}

function addModalField(fields: Map<string, string>, colors: Map<string, number>, child: unknown): void {
  if (!child || typeof child !== 'object') return;
  const input = child as { custom_id?: string; value?: unknown };
  if (!input.custom_id) return;
  if (typeof input.value === 'string') fields.set(input.custom_id, input.value);
  else if (typeof input.value === 'number' && Number.isFinite(input.value)) colors.set(input.custom_id, input.value);
}
