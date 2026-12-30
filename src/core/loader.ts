import { resolve } from 'node:path';
import { Glob } from 'bun';
import { type AnyTopLevelCommand, type ComponentDefinition, isComponentDefinition, isTopLevelCommand } from './commands.js';
import { type EventDefinition, isEventDefinition } from './events.js';

export interface LoadDirectories {
  commands: string;
  components: string;
  events: string;
}

interface LoadedModules {
  commands: AnyTopLevelCommand[];
  components: ComponentDefinition[];
  events: EventDefinition[];
}

function collectExports<T>(mod: Record<string, unknown>, guard: (value: unknown) => value is T): T[] {
  return Object.values(mod).filter(guard);
}

async function scanFiles(dir: string, pattern: string): Promise<string[]> {
  const files: string[] = [];
  for await (const rel of new Glob(pattern).scan(dir)) files.push(resolve(dir, rel));
  return files.sort();
}

export async function loadDirectories(dirs: LoadDirectories): Promise<LoadedModules> {
  const commands: AnyTopLevelCommand[] = [];
  const components: ComponentDefinition[] = [];
  const events: EventDefinition[] = [];

  for (const file of await scanFiles(dirs.commands, '*/*.ts')) {
    commands.push(...collectExports(await import(file), isTopLevelCommand));
  }
  for (const file of await scanFiles(dirs.components, '*.ts')) {
    components.push(...collectExports(await import(file), isComponentDefinition));
  }
  for (const file of await scanFiles(dirs.events, '*/*.ts')) {
    events.push(...collectExports(await import(file), isEventDefinition));
  }
  return { commands, components, events };
}
