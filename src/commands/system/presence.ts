import { ActivityType, PresenceUpdateStatus } from 'discord-api-types/v10';
import { opt, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

const statusLabels: Record<PresenceUpdateStatus, string> = {
  [PresenceUpdateStatus.Online]: '🟢 온라인',
  [PresenceUpdateStatus.Idle]: '🟡 자리비움',
  [PresenceUpdateStatus.DoNotDisturb]: '🔴 다른 용무 중',
  [PresenceUpdateStatus.Invisible]: '⚫ 오프라인',
  [PresenceUpdateStatus.Offline]: '⚫ 오프라인'
};

const activityLabels: Record<number, string> = {
  [ActivityType.Playing]: '🎮 플레이 중',
  [ActivityType.Listening]: '🎧 듣는 중',
  [ActivityType.Watching]: '👀 시청 중',
  [ActivityType.Competing]: '🏆 경쟁 중'
};

export default defineCommand({
  name: { en: 'presence', ko: '프리센스' },
  description: { en: '[Admin Only] Change the bot presence.', ko: '[관리자] 봇의 프리센스를 변경합니다.' },
  defaultMemberPermissions: '0',
  options: {
    status: opt.string({
      name: { en: 'status', ko: '상태' },
      description: { en: 'Online status of the bot.', ko: '봇의 온라인 상태를 선택합니다.' },
      choices: [
        { name: { en: 'Online', ko: '온라인' }, value: 'online' },
        { name: { en: 'Idle', ko: '자리비움' }, value: 'idle' },
        { name: { en: 'Do Not Disturb', ko: '다른 용무 중' }, value: 'dnd' },
        { name: { en: 'Invisible', ko: '오프라인' }, value: 'invisible' }
      ],
      required: true
    }),
    activity_type: opt.integer({
      name: { en: 'activity_type', ko: '활동유형' },
      description: {
        en: 'Type of activity to display. Omit both activity fields to clear the activity.',
        ko: '표시할 활동 유형. 두 활동 옵션 모두 비워두면 활동이 제거됩니다.'
      },
      choices: [
        { name: { en: 'Playing', ko: '플레이 중' }, value: ActivityType.Playing },
        { name: { en: 'Listening', ko: '듣는 중' }, value: ActivityType.Listening },
        { name: { en: 'Watching', ko: '시청 중' }, value: ActivityType.Watching },
        { name: { en: 'Competing', ko: '경쟁 중' }, value: ActivityType.Competing }
      ]
    }),
    activity_text: opt.string({
      name: { en: 'activity_text', ko: '활동내용' },
      description: { en: 'Text shown next to the activity type.', ko: '활동 유형 옆에 표시될 내용입니다.' },
      maxLength: 128
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    if (ctx.user.id !== process.env.OWNER_ID) return ctx.error.noPermission();
    const status = ctx.options.status as PresenceUpdateStatus;
    const activityType = ctx.options.activity_type;
    const activityText = ctx.options.activity_text;

    if ((activityType === undefined) !== (activityText === undefined)) return ctx.error.invalidArgument();

    const hasActivity = activityType !== undefined && activityText !== undefined;
    await ctx.app.gateway.setPresence({
      since: null,
      afk: false,
      status,
      activities: hasActivity ? [{ type: activityType, name: activityText }] : []
    });

    const activityLabel = hasActivity ? `${activityLabels[activityType]} **${activityText}**` : '없음';
    await ctx.editReply(ui.v2([ui.container([ui.text('## ✅ 프리센스가 변경되었습니다.'), ui.text(`상태: ${statusLabels[status]}\n활동: ${activityLabel}`)])]));
  }
});
