import { Routes, SeparatorSpacingSize } from 'discord-api-types/v10';
import { serializeReplyPayload, ui } from '@/core/index.js';
import { defineEvent } from '@/shared/events.js';
import { logger } from '@/shared/logger.js';

export default defineEvent('client', 'guildJoin', async (app, guild) => {
  logger.info(`Invited to ${guild.name}(${guild.id}), ${guild.memberCount} members`);
  if (!guild.systemChannelId) return;

  const totalGuilds = app.cache.totalGuilds.toLocaleString();
  const totalMembers = app.cache.totalMembers.toLocaleString();

  const payload = ui.v2([
    ui.container(
      [
        ui.text('## 🙇‍♂️ 초대해 주셔서 감사합니다!'),
        ui.text(`그린Bot은 **${totalGuilds}개의 서버, ${totalMembers}명의 유저**와 함께 하고 있습니다!`),
        ui.sep(true, SeparatorSpacingSize.Small),
        ui.text(
          '💌 [한국 디스코드 리스트](https://koreanbots.dev/bots/767371161083314236)\n' +
            '🆘 [디스코드 지원 서버](https://discord.gg/7znkdKNxm8)\n' +
            '🐱 [깃허브](https://github.com/GreenScreen410/GreenBot-Discord)\n' +
            '📄 [이용약관](https://github.com/GreenScreen410/GreenBot-Discord/blob/main/TERMS.md) · [개인정보 처리방침](https://github.com/GreenScreen410/GreenBot-Discord/blob/main/PRIVACY.md)'
        ),
        ui.sep(false, SeparatorSpacingSize.Small),
        ui.text('-# /언어 명령어로 언어를 변경할 수 있습니다.\n-# You can change the language with the /language command.')
      ],
      0x73c55c
    )
  ]);

  const { body } = serializeReplyPayload(payload);
  await app.rest.post(Routes.channelMessages(guild.systemChannelId), { body });
});
