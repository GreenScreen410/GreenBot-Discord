import { defineEvent } from '@/shared/events.js';
import { reportTrackFailure } from '@/shared/trackFailure.js';

export default defineEvent('lavalink', 'trackError', async (app, player, track, payload) => {
  await reportTrackFailure(app, player, track, 'trackFailed', payload?.exception);
});
