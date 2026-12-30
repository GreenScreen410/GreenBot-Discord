import { SeparatorSpacingSize } from 'discord-api-types/v10';
import { ui } from '@/core/index.js';
import { betErrorKey, checkBet, formatChange, MAX_MONEY, settleBetWithFailure } from '@/lib/money.js';
import { defineCommand } from '@/shared/bot.js';
import type { TranslateFn } from '@/shared/i18n.js';

function parseWager(input: string | undefined): bigint | null {
  const value = input?.trim();
  if (!value || !/^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)$/.test(value)) return null;
  const amount = BigInt(value.replaceAll(',', ''));
  return amount > 0n ? amount : null;
}

function parity(draw: number) {
  return draw % 2 === 0 ? 'even' : 'odd';
}

function resultMessage(t: TranslateFn, choice: 'odd' | 'even', draw: number, delta: bigint, balance: bigint) {
  const isWin = delta > 0n;
  const betting = isWin ? delta : -delta;
  return ui.v2([
    ui.container(
      [
        ui.text(`## ${isWin ? '✅' : '❌'} ${t('command.oddeven.title')}`),
        ui.text(t('command.oddeven.description', { betting: betting.toLocaleString(), choice: t(`command.oddeven.${choice}`) })),
        ui.sep(true, SeparatorSpacingSize.Small),
        ui.text(`**${t('command.oddeven.number')}** ${draw} (${t(`command.oddeven.${parity(draw)}`)})`),
        ui.text(`**${t('command.oddeven.result')}** ${t(`command.oddeven.${isWin ? 'win' : 'lose'}`)}`),
        ui.text(`**${t('command.oddeven.balance')}** ${balance.toLocaleString()}₩ (${formatChange(delta)})`)
      ],
      isWin ? 0x57f287 : 0xed4245
    )
  ]);
}

export default defineCommand({
  name: { en: 'oddeven', ko: '홀짝' },
  description: {
    en: 'Open a modal to play odd/even.',
    ko: '모달에서 금액을 입력하고 버튼으로 홀/짝을 선택합니다.'
  },

  async execute(ctx) {
    await ctx.showModal(
      ui.modal('oddeven', '홀짝', [
        ui.label({
          label: '도박할 금액',
          component: ui.textInput({ custom_id: 'money', placeholder: '예: 10000', style: 'short', required: true })
        })
      ])
    );
  },

  async modal(ctx) {
    const betting = parseWager(ctx.fields.get('money'));
    if (betting === null) return ctx.error.invalidArgument();
    if (betting > MAX_MONEY) return ctx.error.moneyLimitExceeded();

    await ctx.deferReply();

    const check = await checkBet(ctx.user.id, betting, betting);
    if (check !== 'ok') return ctx.error[betErrorKey(check)]();

    const message = await ctx.editReply(
      ui.v2([
        ui.container(
          [
            ui.text('## 🎲 홀짝'),
            ui.text(`도박할 금액: **${betting.toLocaleString()}₩**`),
            ui.text('아래 버튼으로 홀 또는 짝을 선택하세요.'),
            ui.sep(true, SeparatorSpacingSize.Small)
          ],
          0x5865f2
        ),
        ui.row(
          ui.button({ custom_id: 'oddeven_odd', label: '홀', style: 'primary' }),
          ui.button({ custom_id: 'oddeven_even', label: '짝', style: 'secondary' })
        )
      ])
    );

    const button = await ctx.awaitComponent(message.id, {
      timeoutMs: 15_000,
      filter: (i) => i.user.id === ctx.user.id
    });

    if (!button) {
      await ctx.editReply(ui.v2([ui.container([ui.text('시간 초과로 게임이 취소되었습니다.')], 0x95a5a6)])).catch(() => null);
      return;
    }

    await button.deferUpdate();

    const choice = button.customId === 'oddeven_odd' ? 'odd' : 'even';
    const draw = Math.floor(Math.random() * 100) + 1;
    const delta = parity(draw) === choice ? betting : -betting;
    const settlement = await settleBetWithFailure(ctx.user.id, { wager: betting, reward: betting, delta });
    if ('error' in settlement) return ctx.error[settlement.error]();
    await ctx.editReply(resultMessage(ctx.t, choice, draw, delta, settlement.balance));
  }
});
