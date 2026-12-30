import { opt, ui } from '@/core/index.js';
import { findSchool } from '@/lib/neis.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: '학교정보',
  description: '학교의 기본 정보를 알려줍니다.',
  options: {
    학교명: opt.string({
      description: '정식 명칭을 적어주세요. 정식 명칭이 아닐 시 결과가 나오지 않을 수 있습니다.',
      required: true
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const info = await findSchool(ctx.options.학교명);
    if (!info) return ctx.error.invalidArgument();
    const field = (value: string | undefined) => value?.trim() || '-';
    const homepage = info.HMPG_ADRES?.trim();

    await ctx.editReply({
      embeds: [
        ui.embed({
          color: ui.randomColor(),
          title: `🏫 ${info.SCHUL_NM}`,
          ...(homepage ? { url: homepage } : {}),
          fields: [
            { name: '🎂 개교일', value: field(info.FOND_YMD) },
            { name: '🌐 영문', value: field(info.ENG_SCHUL_NM) },
            { name: '📚 종류', value: field(info.HS_GNRL_BUSNS_SC_NM || info.SCHUL_KND_SC_NM) },
            { name: '🏠 주소', value: field(info.ORG_RDNMA) },
            { name: '📞 전화번호', value: field(info.ORG_TELNO) },
            { name: '🔢 학교코드', value: `${info.ATPT_OFCDC_SC_CODE}${info.SD_SCHUL_CODE}` }
          ],
          footer: { text: `데이터 수정일: ${field(info.LOAD_DTM)}` }
        })
      ]
    });
  }
});
