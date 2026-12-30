import type { Snowflake } from 'discord-api-types/v10';
import type { ButtonContext } from './context.js';

export interface CollectorOptions {
  timeoutMs: number;
  filter?: (interaction: ButtonContext) => boolean;
}

interface PendingCollector {
  messageId: Snowflake;
  filter?: (interaction: ButtonContext) => boolean;
  resolve: (interaction: ButtonContext | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ComponentCollectorManager {
  private readonly active = new Map<Snowflake, Set<PendingCollector>>();

  dispatch(interaction: ButtonContext): boolean {
    const set = this.active.get(interaction.message.id);
    if (!set?.size) return false;
    let matched = false;
    for (const entry of [...set]) {
      if (entry.filter && !entry.filter(interaction)) continue;
      matched = true;
      this.remove(entry, interaction);
    }
    return matched;
  }

  awaitComponent(messageId: Snowflake, options: CollectorOptions): Promise<ButtonContext | null> {
    return new Promise((resolve) => {
      const entry: PendingCollector = {
        messageId,
        filter: options.filter,
        resolve,
        timer: setTimeout(() => this.remove(entry), options.timeoutMs)
      };
      this.add(entry);
    });
  }

  clearAll(): void {
    for (const set of [...this.active.values()]) {
      for (const entry of [...set]) this.remove(entry);
    }
  }

  private add(entry: PendingCollector): void {
    let set = this.active.get(entry.messageId);
    if (!set) {
      set = new Set();
      this.active.set(entry.messageId, set);
    }
    set.add(entry);
  }

  private remove(entry: PendingCollector, interaction: ButtonContext | null = null): void {
    clearTimeout(entry.timer);
    const set = this.active.get(entry.messageId);
    if (!set?.delete(entry)) return;
    if (set.size === 0) this.active.delete(entry.messageId);
    entry.resolve(interaction);
  }
}
