import { rmSync, writeFileSync } from 'node:fs';
import { defineEvent } from '@/shared/events.js';
import { logger } from '@/shared/logger.js';

export default defineEvent('client', 'ready', { once: true }, async (app, user) => {
  const readyFile = process.env.GREENBOT_READY_FILE;
  if (readyFile) {
    // lavalink-client's init resolves before the node WebSocket connects, so wait for its real ready packet.
    app.lavalink.nodeManager.on('raw', (_node, payload) => {
      if ((payload as { op?: string }).op === 'ready') writeFileSync(readyFile, '');
    });
    app.lavalink.nodeManager.on('disconnect', () => {
      rmSync(readyFile, { force: true });
    });
  }
  await app.lavalink.init({ id: user.id });
  logger.info(`Successfully logged in as ${user.username} (${user.id})`);
});
