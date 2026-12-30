import { createApp } from '@/core/app.js';

export function createTestApp() {
  return createApp({
    applicationId: '1',
    token: 'test',
    intents: 0,
    onError: (error) => {
      throw error;
    },
    hooks: { prepare: async () => true, afterCommand: async () => {}, onInteractionError: async () => {} }
  });
}
