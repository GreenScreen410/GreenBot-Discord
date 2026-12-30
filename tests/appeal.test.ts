import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import {
  type APIActionRowComponent,
  type APIButtonComponentWithCustomId,
  type APIEmbed,
  type APIInteraction,
  type APIMessage,
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
  Routes
} from 'discord-api-types/v10';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { openAppeal, resolveAppeal, submitAppeal } from '@/components/appeal.js';
import { createApp } from '@/core/app.js';
import { db } from '@/db/index.js';
import { appealButtonRow } from '@/shared/bot.js';
import { createTranslator, type SupportedLocale } from '@/shared/i18n.js';

const OWNER_ID = '999';
const TARGET_ID = '100';
const OTHER_ID = '200';
const dialect = new PgDialect({ casing: 'snake_case' });

const originalOwnerId = process.env.OWNER_ID;
let sequence = 0;

beforeEach(() => {
  process.env.OWNER_ID = OWNER_ID;
});

afterEach(() => {
  if (originalOwnerId === undefined) Reflect.deleteProperty(process.env, 'OWNER_ID');
  else process.env.OWNER_ID = originalOwnerId;
});

function createAppealApp(locale: SupportedLocale = 'ko') {
  const app = createApp({
    applicationId: '1',
    token: 'test',
    intents: 0,
    onError: (error) => {
      throw error;
    },
    hooks: {
      prepare: async (ctx) => {
        Object.assign(ctx, { t: createTranslator(locale), userLocale: locale });
        return true;
      },
      afterCommand: async () => {},
      onInteractionError: async (_ctx, error) => {
        throw error;
      }
    }
  });
  app.components.push(openAppeal, submitAppeal, resolveAppeal);
  return app;
}

function submitModalRaw(userId: string, reason: string): APIInteraction {
  const id = `interaction-${++sequence}`;
  return {
    id,
    token: `token-${id}`,
    application_id: '1',
    version: 1,
    type: InteractionType.ModalSubmit,
    user: { id: userId, username: `user-${userId}`, discriminator: '0', avatar: null },
    locale: 'ko',
    data: {
      custom_id: 'appeal:submit',
      components: [
        {
          type: ComponentType.Label,
          id: 1,
          component: { type: ComponentType.TextInput, id: 2, custom_id: 'reason', value: reason }
        }
      ]
    }
  } as unknown as APIInteraction;
}

function decisionButtonRaw(userId: string, customId: string, embed: APIEmbed): APIInteraction {
  const id = `interaction-${++sequence}`;
  return {
    id,
    token: `token-${id}`,
    application_id: '1',
    version: 1,
    type: InteractionType.MessageComponent,
    user: { id: userId, username: `user-${userId}`, discriminator: '0', avatar: null },
    locale: 'ko',
    data: { component_type: ComponentType.Button, custom_id: customId },
    message: { id: 'dm-msg-1', embeds: [embed], attachments: [] }
  } as unknown as APIInteraction;
}

function makeRequestEmbed(timestamp: string): APIEmbed {
  return {
    color: 0xffa500,
    title: '🙋 차단 항소 요청',
    fields: [
      { name: '유저', value: `user-${TARGET_ID}\n\`${TARGET_ID}\`` },
      { name: '항소 사유', value: '억울하게 차단당했습니다. 다시 확인해 주세요.' }
    ],
    timestamp
  };
}

function setupRest(app: ReturnType<typeof createAppealApp>, failDmRecipient?: string) {
  const dmMessages: { recipientId: string; body: Record<string, unknown> }[] = [];
  const post = spyOn(app.rest, 'post').mockImplementation((async (route: string, init?: { body?: unknown }) => {
    const body = (init?.body ?? {}) as Record<string, unknown>;
    if (route === Routes.userChannels()) {
      const recipientId = String(body.recipient_id);
      if (failDmRecipient && recipientId === failDmRecipient) throw new Error('DM closed');
      return { id: `dm-${recipientId}` };
    }
    const dmMatch = /^\/channels\/dm-(.+)\/messages$/.exec(route);
    if (dmMatch) {
      dmMessages.push({ recipientId: dmMatch[1], body });
      return { id: `sent-${dmMessages.length}` };
    }
    return undefined;
  }) as unknown as typeof app.rest.post);
  const patch = spyOn(app.rest, 'patch').mockResolvedValue({ id: 'edited' } as unknown as APIMessage);
  return { post, patch, dmMessages };
}

function mockUpdateChain(result: unknown[]) {
  let capturedSet: Record<string, unknown> | undefined;
  let capturedWhereSql = '';
  const chain = {
    set(values: Record<string, unknown>) {
      capturedSet = values;
      return chain;
    },
    where(condition: SQL | undefined) {
      if (condition) capturedWhereSql = dialect.sqlToQuery(condition).sql;
      return chain;
    },
    returning() {
      return Promise.resolve(result);
    }
  };
  return {
    chain,
    getSet: () => capturedSet,
    getWhereSql: () => capturedWhereSql
  };
}

function mockSelectChain(result: unknown[]) {
  const chain = {
    from() {
      return chain;
    },
    where() {
      return Promise.resolve(result);
    }
  };
  return chain;
}

test('appealButtonRow enables re-appeal when soft-rejected and disables pending or permanently rejected users', () => {
  const ko = createTranslator('ko');
  const en = createTranslator('en_US');

  const buttonOf = (row: ReturnType<typeof appealButtonRow>) => row.components[0] as APIButtonComponentWithCustomId;

  const openKo = buttonOf(appealButtonRow(ko, { appealedAt: null, appealRejectedAt: null }));
  expect(openKo.disabled).toBe(false);
  expect(openKo.label).toBe(ko('appeal.button'));

  const pendingKo = buttonOf(appealButtonRow(ko, { appealedAt: new Date(), appealRejectedAt: null }));
  expect(pendingKo.disabled).toBe(true);
  expect(pendingKo.label).toBe(ko('appeal.buttonPending'));

  const permKo = buttonOf(appealButtonRow(ko, { appealedAt: new Date(), appealRejectedAt: new Date() }));
  expect(permKo.disabled).toBe(true);
  expect(permKo.label).toBe(ko('appeal.buttonPermanentlyRejected'));

  const permNullAppealedEn = buttonOf(appealButtonRow(en, { appealedAt: null, appealRejectedAt: new Date() }));
  expect(permNullAppealedEn.disabled).toBe(true);
  expect(permNullAppealedEn.label).toBe(en('appeal.buttonPermanentlyRejected'));
});

test('submitAppeal sends owner DM with approve, reject, and permanent_reject buttons and checks appealRejectedAt IS NULL', async () => {
  const app = createAppealApp('ko');
  const { patch, dmMessages } = setupRest(app);
  const update = mockUpdateChain([{ id: TARGET_ID }]);
  const txSpy = spyOn(db, 'transaction').mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ update: () => update.chain })) as unknown as typeof db.transaction);

  try {
    await app.handleInteraction(submitModalRaw(TARGET_ID, '오해가 있어서 차단되었습니다. 다시 한 번 검토 부탁드립니다.'));

    expect(update.getWhereSql()).toContain('"appeal_rejected_at" is null');
    expect(update.getWhereSql()).toContain('"appealed_at" is null');
    expect(dmMessages).toHaveLength(1);
    expect(dmMessages[0]?.recipientId).toBe(OWNER_ID);

    const rows = dmMessages[0]?.body.components as APIActionRowComponent<APIButtonComponentWithCustomId>[];
    expect(rows).toHaveLength(1);
    const buttons = rows[0]?.components ?? [];
    expect(buttons.map((b) => b.custom_id)).toEqual([`appeal:approve:${TARGET_ID}`, `appeal:reject:${TARGET_ID}`, `appeal:permanent_reject:${TARGET_ID}`]);
    expect(buttons.map((b) => b.style)).toEqual([ButtonStyle.Success, ButtonStyle.Secondary, ButtonStyle.Danger]);
    expect(buttons.map((b) => b.label)).toEqual(['승인', '거절', '영구 거절']);

    const replyBody = patch.mock.calls[0]?.[1]?.body as { content?: string };
    expect(replyBody?.content).toBe(createTranslator('ko')('appeal.submitted'));
  } finally {
    txSpy.mockRestore();
  }
});

test('submitAppeal reports permanent rejection, pending, and unbanned statuses when claim does not match', async () => {
  const app = createAppealApp('ko');
  const { patch, dmMessages } = setupRest(app);
  const ko = createTranslator('ko');

  const txSpy = spyOn(db, 'transaction').mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ update: () => mockUpdateChain([]).chain })) as unknown as typeof db.transaction);

  const statuses = [
    { banned: true, rejectedAt: new Date() },
    { banned: true, rejectedAt: null },
    { banned: false, rejectedAt: null }
  ];
  let idx = 0;
  const selectSpy = spyOn(db, 'select').mockImplementation((() => mockSelectChain([statuses[idx++]])) as unknown as typeof db.select);

  try {
    for (let i = 0; i < statuses.length; i++) {
      await app.handleInteraction(submitModalRaw(TARGET_ID, '다시 한 번만 확인해 주시면 감사하겠습니다.'));
    }

    expect(dmMessages).toHaveLength(0);
    expect(patch.mock.calls.map((call) => (call[1]?.body as { content?: string })?.content)).toEqual([
      ko('appeal.resultPermanentlyRejected'),
      ko('appeal.alreadySubmitted'),
      ko('appeal.notBanned')
    ]);
  } finally {
    txSpy.mockRestore();
    selectSpy.mockRestore();
  }
});

test('resolveAppeal rejects non-owners before touching the database', async () => {
  const app = createAppealApp('ko');
  const { post } = setupRest(app);
  const updateSpy = spyOn(db, 'update');

  try {
    await app.handleInteraction(decisionButtonRaw(OTHER_ID, `appeal:reject:${TARGET_ID}`, makeRequestEmbed('2026-12-30T05:00:00.000Z')));

    expect(updateSpy).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]?.body).toEqual({
      type: InteractionResponseType.ChannelMessageWithSource,
      data: { content: createTranslator('ko')('appeal.notOwner'), flags: MessageFlags.Ephemeral }
    });
  } finally {
    updateSpy.mockRestore();
  }
});

test('resolveAppeal approve lifts the ban and clears appeal timestamps', async () => {
  const app = createAppealApp('ko');
  const { patch, dmMessages } = setupRest(app);
  const update = mockUpdateChain([{ language: 'en_US' }]);
  const updateSpy = spyOn(db, 'update').mockImplementation((() => update.chain) as unknown as typeof db.update);

  try {
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:approve:${TARGET_ID}`, makeRequestEmbed('2026-12-30T05:00:00.000Z')));

    expect(update.getSet()).toEqual({ banned: false, appealedAt: null, appealRejectedAt: null });
    expect(dmMessages).toEqual([{ recipientId: TARGET_ID, body: { content: createTranslator('en_US')('appeal.resultApproved') } }]);

    const edited = patch.mock.calls[0]?.[1]?.body as { embeds?: APIEmbed[]; components?: unknown[] };
    expect(edited.components).toEqual([]);
    expect(edited.embeds?.[0]?.color).toBe(0x00ff00);
    expect(edited.embeds?.[0]?.fields?.at(-1)).toEqual({
      name: createTranslator('ko')('appeal.result'),
      value: createTranslator('ko')('appeal.resolvedApproved')
    });
  } finally {
    updateSpy.mockRestore();
  }
});

test('resolveAppeal reject clears appealedAt without setting appealRejectedAt so the user can appeal again', async () => {
  const app = createAppealApp('ko');
  const { patch, dmMessages } = setupRest(app);
  const update = mockUpdateChain([{ language: 'ko' }]);
  const updateSpy = spyOn(db, 'update').mockImplementation((() => update.chain) as unknown as typeof db.update);

  try {
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:reject:${TARGET_ID}`, makeRequestEmbed('2026-12-30T05:00:00.000Z')));

    expect(update.getSet()).toEqual({ appealedAt: null });
    expect(dmMessages).toEqual([{ recipientId: TARGET_ID, body: { content: createTranslator('ko')('appeal.resultRejected') } }]);

    const edited = patch.mock.calls[0]?.[1]?.body as { embeds?: APIEmbed[]; components?: unknown[] };
    expect(edited.components).toEqual([]);
    expect(edited.embeds?.[0]?.color).toBe(0xff0000);
    expect(edited.embeds?.[0]?.fields?.at(-1)).toEqual({
      name: createTranslator('ko')('appeal.result'),
      value: createTranslator('ko')('appeal.resolvedRejected')
    });
  } finally {
    updateSpy.mockRestore();
  }
});

test('resolveAppeal permanent_reject sets appealRejectedAt and notifies user of permanent rejection', async () => {
  const app = createAppealApp('ko');
  const { patch, dmMessages } = setupRest(app);
  const update = mockUpdateChain([{ language: 'en_US' }]);
  const updateSpy = spyOn(db, 'update').mockImplementation((() => update.chain) as unknown as typeof db.update);

  try {
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:permanent_reject:${TARGET_ID}`, makeRequestEmbed('2026-12-30T05:00:00.000Z')));

    const setValues = update.getSet();
    expect(setValues?.appealRejectedAt).toBeInstanceOf(Date);
    expect(setValues?.banned).toBeUndefined();
    expect(setValues?.appealedAt).toBeUndefined();
    expect(dmMessages).toEqual([{ recipientId: TARGET_ID, body: { content: createTranslator('en_US')('appeal.resultPermanentlyRejected') } }]);

    const edited = patch.mock.calls[0]?.[1]?.body as { embeds?: APIEmbed[]; components?: unknown[] };
    expect(edited.components).toEqual([]);
    expect(edited.embeds?.[0]?.color).toBe(0x8b0000);
    expect(edited.embeds?.[0]?.fields?.at(-1)).toEqual({
      name: createTranslator('ko')('appeal.result'),
      value: createTranslator('ko')('appeal.resolvedPermanentlyRejected')
    });
  } finally {
    updateSpy.mockRestore();
  }
});

test('resolveAppeal notes DM delivery failure on the owner embed and ignores stale appeals', async () => {
  const app = createAppealApp('ko');
  const { patch, dmMessages } = setupRest(app, TARGET_ID);
  let rows: unknown[] = [{ language: 'ko' }];
  const updateSpy = spyOn(db, 'update').mockImplementation((() => mockUpdateChain(rows).chain) as unknown as typeof db.update);

  try {
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:reject:${TARGET_ID}`, makeRequestEmbed('2026-12-30T05:00:00.000Z')));
    expect(patch).toHaveBeenCalledTimes(1);
    const edited = patch.mock.calls[0]?.[1]?.body as { embeds?: APIEmbed[] };
    expect(edited.embeds?.[0]?.fields?.at(-1)?.value).toBe(
      `${createTranslator('ko')('appeal.resolvedRejected')}\n${createTranslator('ko')('appeal.dmDeliveryFailed')}`
    );

    rows = [];
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:permanent_reject:${TARGET_ID}`, makeRequestEmbed('2026-12-30T05:00:00.000Z')));
    expect(patch).toHaveBeenCalledTimes(1);
    expect(dmMessages).toHaveLength(0);
  } finally {
    updateSpy.mockRestore();
  }
});

test('full lifecycle: soft reject allows re-appeal, permanent reject blocks future appeals, stale buttons are ignored', async () => {
  const app = createAppealApp('ko');
  const { patch, dmMessages } = setupRest(app);
  const ko = createTranslator('ko');

  const userState = {
    banned: true,
    appealedAt: null as Date | null,
    appealRejectedAt: null as Date | null,
    language: 'ko'
  };

  function applyClaim(values: Record<string, unknown>) {
    if (!userState.banned || userState.appealedAt !== null || userState.appealRejectedAt !== null) return [];
    userState.appealedAt = (values.appealedAt as Date) ?? null;
    userState.appealRejectedAt = (values.appealRejectedAt as Date | null) ?? null;
    return [{ id: TARGET_ID }];
  }

  function applyDecision(values: Record<string, unknown>, params: unknown[]) {
    if (!userState.banned || userState.appealedAt === null || userState.appealRejectedAt !== null) return [];
    const maxTs = params.find((p): p is string => typeof p === 'string' && p.includes('T'));
    if (maxTs && userState.appealedAt.getTime() > new Date(maxTs).getTime()) return [];
    Object.assign(userState, values);
    return [{ language: userState.language }];
  }

  function runUpdate(values: Record<string, unknown>, condition: SQL | undefined) {
    const query = condition ? dialect.sqlToQuery(condition) : { sql: '', params: [] };
    return query.sql.includes('"appealed_at" is null') ? applyClaim(values) : applyDecision(values, query.params);
  }

  function makeStatefulUpdate() {
    let setValues: Record<string, unknown> = {};
    let whereCond: SQL | undefined;
    const chain = {
      set(values: Record<string, unknown>) {
        setValues = values;
        return chain;
      },
      where(condition: SQL | undefined) {
        whereCond = condition;
        return chain;
      },
      returning() {
        return Promise.resolve(runUpdate(setValues, whereCond));
      }
    };
    return chain;
  }

  const txSpy = spyOn(db, 'transaction').mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ update: () => makeStatefulUpdate() })) as unknown as typeof db.transaction);
  const updateSpy = spyOn(db, 'update').mockImplementation((() => makeStatefulUpdate()) as unknown as typeof db.update);
  const selectSpy = spyOn(db, 'select').mockImplementation((() =>
    mockSelectChain([{ banned: userState.banned, rejectedAt: userState.appealRejectedAt }])) as unknown as typeof db.select);

  try {
    const latestEmbed = () => {
      const embeds = dmMessages.at(-1)?.body.embeds as APIEmbed[] | undefined;
      if (!embeds?.[0]) throw new Error('Expected owner DM embed');
      return embeds[0];
    };

    // 1. First appeal submitted
    await app.handleInteraction(submitModalRaw(TARGET_ID, '첫 번째 차단 항소 사유입니다. 검토 부탁드립니다.'));
    expect(userState.appealedAt).toBeInstanceOf(Date);
    expect(userState.appealRejectedAt).toBeNull();
    const firstEmbed = latestEmbed();
    expect((appealButtonRow(ko, userState).components[0] as APIButtonComponentWithCustomId).disabled).toBe(true);

    // 2. Owner clicks soft reject -> user can appeal again
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:reject:${TARGET_ID}`, firstEmbed));
    expect(userState.banned).toBe(true);
    expect(userState.appealedAt).toBeNull();
    expect(userState.appealRejectedAt).toBeNull();
    expect((appealButtonRow(ko, userState).components[0] as APIButtonComponentWithCustomId).disabled).toBe(false);

    // 3. Second appeal submitted later
    await Bun.sleep(5);
    await app.handleInteraction(submitModalRaw(TARGET_ID, '두 번째 차단 항소 사유입니다. 자세히 소명드립니다.'));
    expect(userState.appealedAt).toBeInstanceOf(Date);
    const secondEmbed = latestEmbed();
    const dmCountBeforeStale = dmMessages.length;

    // 4. Stale button from first DM cannot decide the second appeal
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:approve:${TARGET_ID}`, firstEmbed));
    expect(userState.banned).toBe(true);
    expect(userState.appealedAt).toBeInstanceOf(Date);
    expect(dmMessages).toHaveLength(dmCountBeforeStale);

    // 5. Owner clicks permanent reject on second DM
    await app.handleInteraction(decisionButtonRaw(OWNER_ID, `appeal:permanent_reject:${TARGET_ID}`, secondEmbed));
    expect(userState.banned).toBe(true);
    expect(userState.appealRejectedAt).toBeInstanceOf(Date);
    const permButton = appealButtonRow(ko, userState).components[0] as APIButtonComponentWithCustomId;
    expect(permButton.disabled).toBe(true);
    expect(permButton.label).toBe(ko('appeal.buttonPermanentlyRejected'));

    // 6. Third appeal attempt is blocked with permanent rejection message
    const dmCountBeforeThird = dmMessages.length;
    await app.handleInteraction(submitModalRaw(TARGET_ID, '세 번째 차단 항소 시도입니다. 다시 검토해 주세요.'));
    expect(dmMessages).toHaveLength(dmCountBeforeThird);
    expect((patch.mock.calls.at(-1)?.[1]?.body as { content?: string })?.content).toBe(ko('appeal.resultPermanentlyRejected'));
  } finally {
    txSpy.mockRestore();
    updateSpy.mockRestore();
    selectSpy.mockRestore();
  }
});
