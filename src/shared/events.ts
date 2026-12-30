import type { LavalinkManagerEvents } from 'lavalink-client';
import { createEventFactory } from '@/core/index.js';
import type { GreenBotApp } from './appContext.js';

type ToEventMap<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => unknown ? A : never;
};

type LavalinkEventMap = ToEventMap<LavalinkManagerEvents>;

export const defineEvent = createEventFactory<GreenBotApp, { lavalink: LavalinkEventMap }>();
