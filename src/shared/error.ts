import type { APIActionRowComponent, APIButtonComponent } from 'discord-api-types/v10';
import type { BaseInteractionContext } from '@/core/index.js';
import { ui } from '@/core/index.js';
import type { TranslateFn, TranslationKey } from './i18n.js';
import { logger } from './logger.js';

type ErrorKey =
  | 'noPermission'
  | 'youHaveBeenBanned'
  | 'unknownError'
  | 'invalidArgument'
  | 'pleaseJoinVoiceChannel'
  | 'pleaseJoinSameVoiceChannel'
  | 'musicQueueIsEmpty'
  | 'canNotUseInDm'
  | 'allowanceOnceADay'
  | 'allowanceLimitExceeded'
  | 'canNotAfford'
  | 'moneyLimitExceeded'
  | 'tooFast';

export type ErrorHandler = Record<ErrorKey, (rows?: APIActionRowComponent<APIButtonComponent>[]) => Promise<unknown>>;

export function createErrorHandler(ctx: BaseInteractionContext, t: TranslateFn): ErrorHandler {
  return new Proxy({} as ErrorHandler, {
    get(_, key: string) {
      return (rows?: APIActionRowComponent<APIButtonComponent>[]) => {
        const children = [
          ui.text(`## ${t('error.title')}\n${t(`error.${key}` as TranslationKey)}`),
          ui.sep(true),
          ui.text(`${t('error.code')}: \`${key}\``),
          ...(rows ?? [])
        ];
        const payload = ui.v2([ui.container(children, 0xff0000)]);
        const delivery = ctx.deferred || ctx.replied ? ctx.editReply(payload) : ctx.reply(payload);

        return delivery.catch((error: unknown) => {
          logger.warn({ err: error, errorCode: key }, 'Failed to deliver error response to interaction');
        });
      };
    }
  });
}
