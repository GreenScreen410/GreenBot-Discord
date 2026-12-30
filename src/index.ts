import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GatewayIntentBits } from 'discord-api-types/v10';
import { createApp, type GenericEventEmitter } from '@/core/index.js';
import { closeDb } from '@/db/index.js';
import type { GreenBotApp } from '@/shared/appContext.js';
import { handleInteractionError, prepareInteraction, recordCommand, unavailableMessage } from '@/shared/bot.js';
import { startKoreanbotsSync } from '@/shared/koreanbots.js';
import { createLavalink, disconnectLavalinkForResume, saveLavalinkState } from '@/shared/lavalink.js';
import { logger } from '@/shared/logger.js';
import { startPlaybackSweep } from '@/shared/playback.js';
import { startVoiceAudit } from '@/shared/voiceAudit.js';
import { VoiceStateStore } from '@/shared/voiceStates.js';

function createGreenBotApp(): GreenBotApp {
  const app = createApp({
    token: process.env.TOKEN,
    applicationId: process.env.CLIENT_ID,
    intents: GatewayIntentBits.Guilds | GatewayIntentBits.GuildVoiceStates,
    onError: (error, context) => logger.error({ err: error }, `Unhandled error in ${context}`),
    hooks: {
      prepare: prepareInteraction,
      unavailableMessage,
      afterCommand: recordCommand,
      onInteractionError: handleInteractionError
    }
  }) as GreenBotApp;

  app.voiceStates = new VoiceStateStore();
  app.lavalink = createLavalink(app);
  app.attachEmitter('lavalink', app.lavalink as unknown as GenericEventEmitter);
  return app;
}

async function main() {
  // Clear any readiness marker left by a previous process before restarting.
  const readyFile = process.env.GREENBOT_READY_FILE;
  if (readyFile) rmSync(readyFile, { force: true });
  process.on('unhandledRejection', (reason: unknown) => logger.error({ err: reason }, 'Unhandled promise rejection - process kept alive'));
  process.on('uncaughtException', (error: unknown) => logger.error({ err: error }, 'Uncaught exception - process kept alive'));

  const srcDir = dirname(fileURLToPath(import.meta.url));
  const app = createGreenBotApp();

  let shuttingDown = false;
  let stopBackgroundTasks: (() => void) | undefined;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopBackgroundTasks?.();
    logger.info(`Received ${signal}, shutting down gracefully...`);
    const forceExitTimer = setTimeout(() => {
      logger.warn('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, 8_000);
    forceExitTimer.unref();

    try {
      saveLavalinkState(app.lavalink);
      disconnectLavalinkForResume(app.lavalink);
      await app.stop();
      await closeDb();
      logger.info('Graceful shutdown complete');
      process.exit(0);
    } catch (error: unknown) {
      logger.error({ err: error }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.load({
    commands: join(srcDir, 'commands'),
    components: join(srcDir, 'components'),
    events: join(srcDir, 'events')
  });

  logger.info(`Loaded ${app.commands.size} commands and ${app.components.length} components`);

  const isProd = process.env.NODE_ENV === 'production';
  const count = await app.registerCommands(isProd ? undefined : { guildId: process.env.GUILD_ID });
  logger.info(`Registered ${count} ${isProd ? 'global' : 'guild'} commands`);

  await app.start();
  const stopVoiceAudit = startVoiceAudit(app);
  const stopPlayback = startPlaybackSweep(app);
  const stopKoreanbotsSync = startKoreanbotsSync(app);
  stopBackgroundTasks = () => {
    stopVoiceAudit();
    stopPlayback();
    stopKoreanbotsSync();
  };
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    logger.fatal({ err: error }, 'Failed to start GreenBot');
    process.exit(1);
  });
}
