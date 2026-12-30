import en_US from '@/locales/en_US.json' with { type: 'json' };
import ko from '@/locales/ko.json' with { type: 'json' };

export type SupportedLocale = 'ko' | 'en_US';

type LeafPaths<T, Prefix extends string = ''> = T extends string
  ? Prefix
  : T extends Record<string, unknown>
    ? {
        [K in keyof T & string]: LeafPaths<T[K], Prefix extends '' ? K : `${Prefix}.${K}`>;
      }[keyof T & string]
    : never;

export type TranslationKey = LeafPaths<typeof ko>;
export type TranslateFn = (key: TranslationKey, params?: Record<string, string | number>) => string;

function flatten(obj: Record<string, unknown>, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out[path] = v;
    } else if (v && typeof v === 'object') {
      flatten(v as Record<string, unknown>, path, out);
    }
  }
  return out;
}

const dictionaries: Record<SupportedLocale, Record<string, string>> = {
  ko: flatten(ko as Record<string, unknown>),
  en_US: flatten(en_US as Record<string, unknown>)
};

export function createTranslator(locale: SupportedLocale): TranslateFn {
  const primary = dictionaries[locale];
  return (key, params) => {
    const template = primary[key] ?? key;
    if (!params) return template;
    return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
  };
}

export const tDefault = createTranslator('ko');
