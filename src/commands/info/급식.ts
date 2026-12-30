import dayjs from 'dayjs';
import { SeparatorSpacingSize } from 'discord-api-types/v10';
import { type ContainerChild, opt, ui } from '@/core/index.js';
import { findSchool, isValidYmd, neis } from '@/lib/neis.js';
import { defineCommand } from '@/shared/bot.js';

interface MealRow {
  SCHUL_NM: string;
  MMEAL_SC_NM: string;
  DDISH_NM: string;
  CAL_INFO: string;
}

export default defineCommand({
  name: '급식',
  description: '학교의 급식을 알려줍니다.',
  options: {
    학교: opt.string({
      description: '정식 명칭을 적어주세요. 정식 명칭이 아닐 시 결과가 나오지 않을 수 있습니다.',
      required: true
    }),
    날짜: opt.string({
      description: '조회할 날짜 (YYYYMMDD). 기본값은 오늘입니다.'
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const date = ctx.options.날짜 ?? dayjs().format('YYYYMMDD');
    if (!isValidYmd(date)) return ctx.error.invalidArgument();
    const school = await findSchool(ctx.options.학교);
    if (!school) return ctx.error.invalidArgument();

    const meals = await neis<MealRow>('mealServiceDietInfo', {
      ATPT_OFCDC_SC_CODE: school.ATPT_OFCDC_SC_CODE,
      SD_SCHUL_CODE: school.SD_SCHUL_CODE,
      MLSV_YMD: date
    });
    if (!meals) return ctx.error.invalidArgument();

    const formattedDate = `${date.slice(0, 4)}.${date.slice(4, 6)}.${date.slice(6, 8)}`;
    const children: ContainerChild[] = [ui.text(`## 🍽️ ${meals[0].SCHUL_NM} 급식\n${formattedDate}`)];

    for (const meal of meals) {
      const menu = (meal.DDISH_NM ?? '').replace(/<br\/>/g, '\n');
      children.push(ui.sep(true, SeparatorSpacingSize.Small), ui.text(`### ${meal.MMEAL_SC_NM ?? ''}\n${menu}\n-# ${meal.CAL_INFO ?? ''}`));
    }

    await ctx.editReply(ui.v2([ui.container(children)]));
  }
});
