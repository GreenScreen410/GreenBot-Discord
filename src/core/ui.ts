import {
  type APIActionRowComponent,
  type APIAllowedMentions,
  type APIButtonComponent,
  type APIButtonComponentWithCustomId,
  type APICollapsibleComponent,
  type APIColorPickerComponent,
  type APIComponentInCollapsibleItem,
  type APIContainerComponent,
  type APIEmbed,
  type APILabelComponent,
  type APIMediaGalleryComponent,
  type APIMessageTopLevelComponent,
  type APIModalInteractionResponseCallbackData,
  type APISectionComponent,
  type APISeparatorComponent,
  type APITextDisplayComponent,
  type APITextInputComponent,
  type APIThumbnailComponent,
  ButtonStyle,
  ComponentType,
  MessageFlags,
  type RESTAPIAttachment,
  SeparatorSpacingSize,
  type Snowflake,
  TextInputStyle,
  UserFlags
} from 'discord-api-types/v10';

type ButtonStyleName = 'primary' | 'secondary' | 'success' | 'danger';
type TextInputStyleName = 'short' | 'paragraph';

const BUTTON_STYLES: Record<ButtonStyleName, APIButtonComponentWithCustomId['style']> = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger
};

const TEXT_INPUT_STYLES: Record<TextInputStyleName, TextInputStyle> = {
  short: TextInputStyle.Short,
  paragraph: TextInputStyle.Paragraph
};

export interface ReplyFile {
  name: string;
  data: Buffer | Uint8Array;
  contentType?: string;
  key?: string;
}

interface V2MessagePayload {
  readonly __v2: true;
  components: APIMessageTopLevelComponent[];
  flags: number;
  allowed_mentions?: APIAllowedMentions;
  files?: ReplyFile[];
  attachments?: RESTAPIAttachment[];
  content?: never;
  embeds?: never;
}

interface LegacyMessagePayload {
  content?: string;
  embeds?: APIEmbed[];
  components?: APIActionRowComponent<APIButtonComponent>[];
  flags?: number;
  ephemeral?: boolean;
  allowed_mentions?: APIAllowedMentions;
  files?: ReplyFile[];
  attachments?: RESTAPIAttachment[];
}

export type ReplyPayload = V2MessagePayload | LegacyMessagePayload;
export type ContainerChild = APIContainerComponent['components'][number];
type ModalComponent = APIModalInteractionResponseCallbackData['components'][number];

export const ui = {
  v2(components: APIMessageTopLevelComponent[]): V2MessagePayload {
    return { __v2: true, components, flags: MessageFlags.IsComponentsV2 };
  },

  container(components: ContainerChild[], accentColor?: number): APIContainerComponent {
    return { type: ComponentType.Container, ...(accentColor !== undefined ? { accent_color: accentColor } : {}), components };
  },

  collapsible(label: string, components: APIComponentInCollapsibleItem[]): APICollapsibleComponent {
    return { type: ComponentType.Collapsible, items: [{ label, expanded: false, components }] };
  },

  text(content: string): APITextDisplayComponent {
    return { type: ComponentType.TextDisplay, content };
  },

  sep(divider = true, spacing: SeparatorSpacingSize = SeparatorSpacingSize.Small): APISeparatorComponent {
    return { type: ComponentType.Separator, divider, spacing };
  },

  thumbnail(url: string): APIThumbnailComponent {
    return { type: ComponentType.Thumbnail, media: { url } };
  },

  section(texts: string[], accessory: APIThumbnailComponent | APIButtonComponent): APISectionComponent {
    return { type: ComponentType.Section, components: texts.map((text) => ui.text(text)), accessory };
  },

  gallery(urls: string[]): APIMediaGalleryComponent {
    return { type: ComponentType.MediaGallery, items: urls.map((url) => ({ media: { url } })) };
  },

  button(opts: { custom_id: string; label?: string; emoji?: string; style?: ButtonStyleName; disabled?: boolean }): APIButtonComponentWithCustomId {
    const emoji = opts.emoji && (parseEmoji(opts.emoji) ?? { name: opts.emoji });
    return {
      type: ComponentType.Button,
      style: BUTTON_STYLES[opts.style ?? 'primary'],
      custom_id: opts.custom_id,
      ...(opts.label ? { label: opts.label } : {}),
      ...(emoji ? { emoji } : {}),
      ...(opts.disabled !== undefined ? { disabled: opts.disabled } : {})
    };
  },

  row(...components: APIButtonComponent[]): APIActionRowComponent<APIButtonComponent> {
    return { type: ComponentType.ActionRow, components };
  },

  textInput(opts: {
    custom_id: string;
    style?: TextInputStyleName;
    placeholder?: string;
    min_length?: number;
    max_length?: number;
    required?: boolean;
  }): APITextInputComponent {
    return {
      type: ComponentType.TextInput,
      custom_id: opts.custom_id,
      style: opts.style ? TEXT_INPUT_STYLES[opts.style] : TextInputStyle.Short,
      ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
      ...(opts.min_length !== undefined ? { min_length: opts.min_length } : {}),
      ...(opts.max_length !== undefined ? { max_length: opts.max_length } : {}),
      ...(opts.required !== undefined ? { required: opts.required } : {})
    };
  },

  label(opts: { label: string; description?: string; component: APILabelComponent['component'] }): APILabelComponent {
    return {
      type: ComponentType.Label,
      label: opts.label,
      ...(opts.description ? { description: opts.description } : {}),
      component: opts.component
    };
  },

  colorPicker(customId: string): APIColorPickerComponent {
    return { type: ComponentType.ColorPicker, custom_id: customId };
  },

  modal(customId: string, title: string, components: ModalComponent[]): APIModalInteractionResponseCallbackData {
    return { custom_id: customId, title, components };
  },

  embed(embed: APIEmbed): APIEmbed {
    return embed;
  },

  randomColor(): number {
    return Math.floor(Math.random() * 0xffffff);
  }
};

type TimestampStyle = 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R';

export function time(dateOrUnix: Date | number, style?: TimestampStyle): string {
  const unix = dateOrUnix instanceof Date ? Math.floor(dateOrUnix.getTime() / 1000) : Math.floor(dateOrUnix);
  return style ? `<t:${unix}:${style}>` : `<t:${unix}>`;
}

const DISCORD_EPOCH = 1420070400000n;

export function snowflakeToDate(id: Snowflake): Date {
  return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH));
}

export function parseEmoji(input: string): { animated: boolean; name: string; id: Snowflake } | null {
  const match = /^<(a?):([a-zA-Z0-9_]+):(\d+)>$/.exec(input.trim());
  if (!match) return null;
  return { animated: match[1] === 'a', name: match[2], id: match[3] };
}

export function escapeMarkdown(text: string): string {
  return text.replace(/([\\*_~`|[\]()>#-])/g, '\\$1');
}

const USER_FLAG_ENTRIES = Object.entries(UserFlags).filter((entry): entry is [string, number] => typeof entry[1] === 'number');

export function decodeUserFlags(bitfield: number | undefined): string[] {
  if (!bitfield) return [];
  return USER_FLAG_ENTRIES.filter(([, bit]) => (bitfield & bit) === bit).map(([name]) => name);
}
