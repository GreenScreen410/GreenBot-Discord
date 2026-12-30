import { performance } from 'node:perf_hooks';
import { ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'ping', ko: '핑' },
  description: { en: 'Check the message response speed.', ko: '메시지 반응 속도를 확인합니다.' },

  async execute(ctx) {
    const start = performance.now();
    await ctx.deferReply();
    const rtt = Math.round(performance.now() - start);
    const wsPing = ctx.app.gateway.ping;

    await ctx.editReply(
      ui.v2([
        ui.container([
          ui.text(`## ${ctx.t('command.ping.title')}`),
          ui.sep(true),
          ui.text(`🌐 WebSocket: **${wsPing === -1 ? 'N/A' : `${wsPing}ms`}**\n⚡ API: **${rtt}ms**`)
        ])
      ])
    );
  }
});
