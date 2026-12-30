import type { LavalinkManager } from 'lavalink-client';
import type { BotApp } from '@/core/index.js';
import type { VoiceStateStore } from './voiceStates.js';

export interface GreenBotApp extends BotApp {
  lavalink: LavalinkManager;
  voiceStates: VoiceStateStore;
}
