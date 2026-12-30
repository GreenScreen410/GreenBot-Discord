import type { ChannelDeletePacket, VoicePacket, VoiceServer, VoiceState } from 'lavalink-client';
import { defineEvent } from '@/shared/events.js';

export default defineEvent('client', 'raw', (app, packet) => {
  app.voiceStates.ingest(packet);
  return app.lavalink.sendRawData(packet as unknown as VoicePacket | VoiceServer | VoiceState | ChannelDeletePacket);
});
