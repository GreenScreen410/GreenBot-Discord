import type { ClientEventMap } from './gateway.js';

const EVENT_SYMBOL = Symbol.for('greenbot.core.event');

type EventMap = Record<string, unknown[]>;

export interface EventDefinition<App = unknown, EmitterName extends string = string, EventName extends string = string, Args extends unknown[] = unknown[]> {
  readonly [EVENT_SYMBOL]: true;
  readonly emitter: EmitterName;
  readonly event: EventName;
  readonly once: boolean;
  readonly execute: (app: App, ...args: Args) => void | Promise<void>;
}

interface DefineEventOptions {
  once?: boolean;
}

export function createEventFactory<App, ExternalEmitters extends Record<string, EventMap> = Record<never, never>>() {
  type AllEmitters = { client: ClientEventMap } & ExternalEmitters;

  function defineEvent<E extends keyof AllEmitters & string, K extends keyof AllEmitters[E] & string>(
    emitter: E,
    event: K,
    ...args:
      | [execute: (app: App, ...args: AllEmitters[E][K]) => void | Promise<void>]
      | [options: DefineEventOptions, execute: (app: App, ...args: AllEmitters[E][K]) => void | Promise<void>]
  ): EventDefinition<App, E, K, AllEmitters[E][K]> {
    const once = args.length === 2 && args[0].once === true;
    const execute = args.length === 2 ? args[1] : args[0];
    return { [EVENT_SYMBOL]: true, emitter, event, once, execute };
  }

  return defineEvent;
}

export function isEventDefinition(value: unknown): value is EventDefinition {
  return typeof value === 'object' && value !== null && EVENT_SYMBOL in value;
}
