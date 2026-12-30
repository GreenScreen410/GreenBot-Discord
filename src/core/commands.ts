import {
  type APIApplicationCommandBasicOption,
  type APIApplicationCommandInteractionDataBasicOption,
  type APIApplicationCommandOptionChoice,
  type APIApplicationCommandSubcommandOption,
  type APIInteractionDataResolved,
  type APIInteractionDataResolvedGuildMember,
  type APIUser,
  ApplicationCommandOptionType,
  ApplicationCommandType,
  type Locale,
  type RESTPostAPIChatInputApplicationCommandsJSONBody
} from 'discord-api-types/v10';
import type { ButtonContext, CommandContext, ModalContext } from './context.js';

export const COMMAND_SYMBOL = Symbol.for('greenbot.core.command');
export const COMMAND_GROUP_SYMBOL = Symbol.for('greenbot.core.commandGroup');
export const SUBCOMMAND_SYMBOL = Symbol.for('greenbot.core.subcommand');
export const COMPONENT_SYMBOL = Symbol.for('greenbot.core.component');

export type LocalizedText = string | ({ en: string } & Partial<Record<`${Locale}`, string>>);

export function resolveLocalized(text: LocalizedText): { base: string; localizations?: Partial<Record<`${Locale}`, string>> } {
  if (typeof text === 'string') return { base: text };
  const { en, ...rest } = text;
  const entries = Object.entries(rest).filter(([, value]) => value !== undefined);
  return {
    base: en,
    ...(entries.length > 0 ? { localizations: Object.fromEntries(entries) as Partial<Record<`${Locale}`, string>> } : {})
  };
}

type OptionKind = 'string' | 'integer' | 'user';

interface OptionChoiceDef {
  name: LocalizedText;
  value: string | number;
}

export interface OptionDef<K extends OptionKind = OptionKind, R extends boolean = boolean> {
  readonly kind: K;
  readonly name?: LocalizedText;
  readonly description: LocalizedText;
  readonly required?: R;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly maxLength?: number;
  readonly choices?: readonly OptionChoiceDef[];
}

interface ResolvedUserOption {
  user: APIUser;
  member?: APIInteractionDataResolvedGuildMember;
}

type OptionValueMap = {
  string: string;
  integer: number;
  user: ResolvedUserOption;
};

export type InferOptions<T extends Record<string, OptionDef>> = {
  [K in keyof T]: T[K] extends OptionDef<infer Kind, true>
    ? OptionValueMap[Kind]
    : T[K] extends OptionDef<infer Kind, boolean>
      ? OptionValueMap[Kind] | undefined
      : never;
};

export const opt = {
  string: <const R extends boolean = false>(def: Omit<OptionDef<'string', R>, 'kind'>): OptionDef<'string', R> => ({ kind: 'string', ...def }),
  integer: <const R extends boolean = false>(def: Omit<OptionDef<'integer', R>, 'kind'>): OptionDef<'integer', R> => ({ kind: 'integer', ...def }),
  user: <const R extends boolean = false>(def: Omit<OptionDef<'user', R>, 'kind'>): OptionDef<'user', R> => ({ kind: 'user', ...def })
};

const OPTION_TYPE_MAP: Record<OptionKind, ApplicationCommandOptionType> = {
  string: ApplicationCommandOptionType.String,
  integer: ApplicationCommandOptionType.Integer,
  user: ApplicationCommandOptionType.User
};

function optionDefToJSON(key: string, def: OptionDef): APIApplicationCommandBasicOption {
  const name = def.name ? resolveLocalized(def.name) : { base: key };
  const desc = resolveLocalized(def.description);
  const json: Record<string, unknown> = {
    type: OPTION_TYPE_MAP[def.kind],
    name: name.base,
    description: desc.base,
    required: def.required === true
  };
  if (name.localizations) json.name_localizations = name.localizations;
  if (desc.localizations) json.description_localizations = desc.localizations;
  if (def.minValue !== undefined) json.min_value = def.minValue;
  if (def.maxValue !== undefined) json.max_value = def.maxValue;
  if (def.maxLength !== undefined) json.max_length = def.maxLength;
  if (def.choices) {
    json.choices = def.choices.map<APIApplicationCommandOptionChoice>((choice) => {
      const localized = resolveLocalized(choice.name);
      return {
        name: localized.base,
        ...(localized.localizations ? { name_localizations: localized.localizations } : {}),
        value: choice.value
      };
    });
  }
  return json as unknown as APIApplicationCommandBasicOption;
}

export class InvalidCommandOption extends Error {}

function integerOption({ minValue = Number.MIN_SAFE_INTEGER, maxValue = Number.MAX_SAFE_INTEGER }: OptionDef, value: string | number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minValue && value <= maxValue ? value : undefined;
}

function optionValue(def: OptionDef, raw: APIApplicationCommandInteractionDataBasicOption, resolved?: APIInteractionDataResolved) {
  if (raw.type !== OPTION_TYPE_MAP[def.kind]) return undefined;
  if (def.choices && !def.choices.some((choice) => choice.value === raw.value)) return undefined;
  switch (raw.type) {
    case ApplicationCommandOptionType.Integer:
      return integerOption(def, raw.value);
    case ApplicationCommandOptionType.String:
      return def.maxLength === undefined || raw.value.length <= def.maxLength ? raw.value : undefined;
    case ApplicationCommandOptionType.User: {
      const user = resolved?.users?.[raw.value];
      return user ? { user, member: resolved?.members?.[raw.value] } : undefined;
    }
  }
}

export function parseCommandOptions(
  optionDefs: Record<string, OptionDef> | undefined,
  rawOptions: APIApplicationCommandInteractionDataBasicOption[],
  resolved: APIInteractionDataResolved | undefined
): Record<string, unknown> {
  if (!optionDefs) return {};
  const byName = new Map(rawOptions.map((option) => [option.name, option]));
  const result: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(optionDefs)) {
    const discordName = def.name ? resolveLocalized(def.name).base : key;
    const raw = byName.get(discordName);
    const value = raw && optionValue(def, raw, resolved);
    if (value === undefined && (def.required || raw)) throw new InvalidCommandOption(discordName);
    result[key] = value;
  }
  return result;
}

export interface CommandDefinition {
  readonly [COMMAND_SYMBOL]: true;
  readonly name: LocalizedText;
  readonly description: LocalizedText;
  readonly defaultMemberPermissions?: bigint | string;
  readonly options?: Record<string, OptionDef>;
  execute(ctx: CommandContext): Promise<unknown>;
  modal?(ctx: ModalContext): Promise<unknown>;
}

export interface SubcommandDefinition {
  readonly [SUBCOMMAND_SYMBOL]: true;
  readonly name: LocalizedText;
  readonly description: LocalizedText;
  readonly options?: Record<string, OptionDef>;
  execute(ctx: CommandContext): Promise<unknown>;
}

interface CommandGroupDefinition {
  readonly [COMMAND_GROUP_SYMBOL]: true;
  readonly name: LocalizedText;
  readonly description: LocalizedText;
  readonly defaultMemberPermissions?: bigint | string;
  readonly subcommands: readonly SubcommandDefinition[];
}

export type AnyTopLevelCommand = CommandDefinition | CommandGroupDefinition;

type ComponentKind = 'button' | 'modal';

export interface ComponentDefinition {
  readonly [COMPONENT_SYMBOL]: true;
  readonly kind: ComponentKind;
  readonly pattern: string;
  readonly regex: RegExp;
  execute(ctx: ButtonContext | ModalContext, params: string[]): Promise<unknown>;
}

/** Compiles `appeal:open` and `appeal:(approve|reject|permanent_reject):*` into an anchored RegExp. */
export function compileCustomIdPattern(pattern: string): RegExp {
  const parts = pattern.split(':').map((part) => {
    if (part === '*') return '([^:]+)';
    if (part.startsWith('(') && part.endsWith(')')) {
      return `(${part.slice(1, -1).split('|').map(RegExp.escape).join('|')})`;
    }
    return RegExp.escape(part);
  });
  return new RegExp(`^${parts.join(':')}$`);
}

export function defineCommandGroup(def: {
  name: LocalizedText;
  description: LocalizedText;
  defaultMemberPermissions?: bigint | string;
  subcommands: readonly SubcommandDefinition[];
}): CommandGroupDefinition {
  return { [COMMAND_GROUP_SYMBOL]: true, ...def };
}

export function toApplicationCommandJSON(cmd: AnyTopLevelCommand): RESTPostAPIChatInputApplicationCommandsJSONBody {
  const name = resolveLocalized(cmd.name);
  const desc = resolveLocalized(cmd.description);
  const json: Record<string, unknown> = {
    type: ApplicationCommandType.ChatInput,
    name: name.base,
    description: desc.base
  };
  if (name.localizations) json.name_localizations = name.localizations;
  if (desc.localizations) json.description_localizations = desc.localizations;
  if (cmd.defaultMemberPermissions !== undefined) {
    json.default_member_permissions = typeof cmd.defaultMemberPermissions === 'bigint' ? cmd.defaultMemberPermissions.toString() : cmd.defaultMemberPermissions;
  }

  if (COMMAND_GROUP_SYMBOL in cmd) {
    json.options = cmd.subcommands.map<APIApplicationCommandSubcommandOption>((sub) => {
      const subName = resolveLocalized(sub.name);
      const subDesc = resolveLocalized(sub.description);
      const subJson: Record<string, unknown> = {
        type: ApplicationCommandOptionType.Subcommand,
        name: subName.base,
        description: subDesc.base
      };
      if (subName.localizations) subJson.name_localizations = subName.localizations;
      if (subDesc.localizations) subJson.description_localizations = subDesc.localizations;
      if (sub.options && Object.keys(sub.options).length > 0) {
        subJson.options = Object.entries(sub.options).map(([key, value]) => optionDefToJSON(key, value));
      }
      return subJson as unknown as APIApplicationCommandSubcommandOption;
    });
  } else if (cmd.options && Object.keys(cmd.options).length > 0) {
    json.options = Object.entries(cmd.options).map(([key, value]) => optionDefToJSON(key, value));
  }
  return json as unknown as RESTPostAPIChatInputApplicationCommandsJSONBody;
}

export function isTopLevelCommand(value: unknown): value is AnyTopLevelCommand {
  return typeof value === 'object' && value !== null && (COMMAND_SYMBOL in value || COMMAND_GROUP_SYMBOL in value);
}

export function isComponentDefinition(value: unknown): value is ComponentDefinition {
  return typeof value === 'object' && value !== null && COMPONENT_SYMBOL in value;
}
