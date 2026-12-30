import { type APIDMChannel, Routes, type Snowflake } from 'discord-api-types/v10';
import { and, eq, isNull, lte } from 'drizzle-orm';
import { type RestClient, ui } from '@/core/index.js';
import { db } from '@/db/index.js';
import { users } from '@/db/schema/users.js';
import { defineButton, defineModal } from '@/shared/bot.js';
import { createTranslator, type TranslationKey, tDefault } from '@/shared/i18n.js';
import { logger } from '@/shared/logger.js';

export type AppealDecision = 'approve' | 'reject' | 'permanent_reject';

const APPEAL_DECISIONS: Record<
  AppealDecision,
  {
    color: number;
    resolvedKey: TranslationKey;
    resultKey: TranslationKey;
    update: () => Partial<typeof users.$inferInsert>;
  }
> = {
  approve: {
    color: 0x00ff00,
    resolvedKey: 'appeal.resolvedApproved',
    resultKey: 'appeal.resultApproved',
    update: () => ({ banned: false, appealedAt: null, appealRejectedAt: null })
  },
  reject: {
    color: 0xff0000,
    resolvedKey: 'appeal.resolvedRejected',
    resultKey: 'appeal.resultRejected',
    update: () => ({ appealedAt: null })
  },
  permanent_reject: {
    color: 0x8b0000,
    resolvedKey: 'appeal.resolvedPermanentlyRejected',
    resultKey: 'appeal.resultPermanentlyRejected',
    update: () => ({ appealRejectedAt: new Date() })
  }
};

async function sendDm(rest: RestClient, recipientId: Snowflake, body: Record<string, unknown>): Promise<void> {
  const dm = await rest.post<APIDMChannel>(Routes.userChannels(), { body: { recipient_id: recipientId } });
  await rest.post(Routes.channelMessages(dm.id), { body });
}

async function notifyResult(rest: RestClient, targetId: Snowflake, language: string, resultKey: TranslationKey): Promise<boolean> {
  const t = createTranslator(language === 'en_US' ? 'en_US' : 'ko');
  try {
    await sendDm(rest, targetId, { content: t(resultKey) });
    return true;
  } catch (error: unknown) {
    logger.warn({ err: error, userId: targetId }, 'Failed to deliver an appeal result to the user');
    return false;
  }
}

export const openAppeal = defineButton('appeal:open', async (ctx) => {
  const t = ctx.t;
  await ctx.showModal(
    ui.modal('appeal:submit', t('appeal.modalTitle'), [
      ui.text(t('appeal.dmNotice')),
      ui.label({
        label: t('appeal.reasonLabel'),
        description: t('appeal.reasonDescription'),
        component: ui.textInput({
          custom_id: 'reason',
          style: 'paragraph',
          placeholder: t('appeal.reasonPlaceholder'),
          min_length: 10,
          max_length: 1000,
          required: true
        })
      })
    ])
  );
});

export const submitAppeal = defineModal('appeal:submit', async (ctx) => {
  const t = ctx.t;
  const reason = ctx.fields.get('reason')?.trim();
  await ctx.deferReply({ ephemeral: true });
  if (!reason || reason.length < 10 || reason.length > 1000) return ctx.error.invalidArgument();

  const submittedAt = new Date();
  const embed = ui.embed({
    color: 0xffa500,
    title: `🙋 ${tDefault('appeal.requestTitle')}`,
    thumbnail: { url: ctx.rest.userAvatar(ctx.user) },
    fields: [
      { name: tDefault('appeal.requestUser'), value: `${ctx.user.username}\n\`${ctx.user.id}\`` },
      { name: tDefault('appeal.requestReason'), value: reason }
    ],
    timestamp: submittedAt.toISOString()
  });

  const row = ui.row(
    ui.button({ custom_id: `appeal:approve:${ctx.user.id}`, emoji: '✅', label: tDefault('appeal.approve'), style: 'success' }),
    ui.button({ custom_id: `appeal:reject:${ctx.user.id}`, emoji: '❌', label: tDefault('appeal.reject'), style: 'secondary' }),
    ui.button({ custom_id: `appeal:permanent_reject:${ctx.user.id}`, emoji: '🚫', label: tDefault('appeal.permanentReject'), style: 'danger' })
  );

  // Keep the claim provisional until Discord accepts the DM. A process exit also rolls it back.
  const submitted = await db
    .transaction(async (tx) => {
      const [claimed] = await tx
        .update(users)
        .set({ appealedAt: submittedAt, appealRejectedAt: null })
        .where(and(eq(users.id, ctx.user.id), eq(users.banned, true), isNull(users.appealedAt), isNull(users.appealRejectedAt)))
        .returning({ id: users.id });

      if (!claimed) return false;
      await sendDm(ctx.rest, process.env.OWNER_ID, { embeds: [embed], components: [row] });
      return true;
    })
    .catch((error: unknown) => {
      logger.error({ err: error, userId: ctx.user.id }, 'Failed to submit an appeal to the owner');
      return null;
    });

  if (submitted === null) return ctx.editReply({ content: t('appeal.deliveryFailed') });
  if (submitted) return ctx.editReply({ content: t('appeal.submitted') });

  const [status] = await db.select({ banned: users.banned, rejectedAt: users.appealRejectedAt }).from(users).where(eq(users.id, ctx.user.id));
  if (!status?.banned) return ctx.editReply({ content: t('appeal.notBanned') });
  if (status.rejectedAt) return ctx.editReply({ content: t('appeal.resultPermanentlyRejected') });
  return ctx.editReply({ content: t('appeal.alreadySubmitted') });
});

export const resolveAppeal = defineButton('appeal:(approve|reject|permanent_reject):*', async (ctx, [action, targetId]) => {
  if (ctx.user.id !== process.env.OWNER_ID) {
    return ctx.reply({ content: ctx.t('appeal.notOwner'), ephemeral: true });
  }

  const decision = APPEAL_DECISIONS[action as AppealDecision];
  if (!decision) return;

  const t = ctx.t;
  await ctx.deferUpdate();

  const prev = ctx.message.embeds[0];
  if (!prev?.timestamp) return;
  const submittedAt = new Date(prev.timestamp);
  if (Number.isNaN(submittedAt.getTime())) return;

  // Older DMs were timestamped just after the claim. Never decide a later appeal with an old button.
  const [target] = await db
    .update(users)
    .set(decision.update())
    .where(and(eq(users.id, targetId), eq(users.banned, true), lte(users.appealedAt, submittedAt), isNull(users.appealRejectedAt)))
    .returning({ language: users.language });
  if (!target) return;

  const delivered = await notifyResult(ctx.rest, targetId, target.language, decision.resultKey);

  const embed = ui.embed({
    ...prev,
    color: decision.color,
    fields: [
      ...(prev.fields ?? []),
      {
        name: t('appeal.result'),
        value: [t(decision.resolvedKey), delivered ? null : t('appeal.dmDeliveryFailed')].filter(Boolean).join('\n')
      }
    ]
  });
  return ctx.editReply({ embeds: [embed], components: [] });
});
