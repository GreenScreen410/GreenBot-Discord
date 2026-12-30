import dayjs from 'dayjs';
import { SeparatorSpacingSize } from 'discord-api-types/v10';
import { opt, ui } from '@/core/index.js';
import { findSchool, isValidYmd, neis } from '@/lib/neis.js';
import { defineCommand } from '@/shared/bot.js';

interface TimetableRow {
  SCHUL_NM: string;
  PERIO: string;
  ITRT_CNTNT: string;
}

export default defineCommand({
  name: '시간표',
  description: '학교의 시간표를 알려줍니다. 현재는 고등학교만 지원합니다.',
  options: {
    학교: opt.string({
      description: '정식 명칭을 적어주세요. 정식 명칭이 아닐 시 결과가 나오지 않을 수 있습니다.',
      required: true
    }),
    학년: opt.integer({ description: '학년을 적어주세요.', minValue: 1, required: true }),
    반: opt.integer({ description: '반을 적어주세요.', minValue: 1, required: true }),
    날짜: opt.string({ description: '조회할 날짜 (YYYYMMDD). 기본값은 오늘입니다.' })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const grade = ctx.options.학년;
    const classNumber = ctx.options.반;
    const date = ctx.options.날짜 ?? dayjs().format('YYYYMMDD');
    if (!isValidYmd(date)) return ctx.error.invalidArgument();

    const school = await findSchool(ctx.options.학교);
    if (!school) return ctx.error.invalidArgument();

    const rows = await neis<TimetableRow>('hisTimetable', {
      ATPT_OFCDC_SC_CODE: school.ATPT_OFCDC_SC_CODE,
      SD_SCHUL_CODE: school.SD_SCHUL_CODE,
      GRADE: String(grade),
      CLASS_NM: String(classNumber),
      ALL_TI_YMD: date
    });
    if (!rows) return ctx.error.invalidArgument();

    const formattedDate = `${date.slice(0, 4)}.${date.slice(4, 6)}.${date.slice(6, 8)}`;
    const schedule = rows.map((row) => `**${row.PERIO}교시** ${row.ITRT_CNTNT ?? ''}`).join('\n');

    await ctx.editReply(
      ui.v2([
        ui.container([
          ui.text(`## 📚 ${rows[0].SCHUL_NM} ${grade}학년 ${classNumber}반\n${formattedDate}`),
          ui.sep(true, SeparatorSpacingSize.Small),
          ui.text(schedule),
          ui.sep(true, SeparatorSpacingSize.Small),
          ui.text('-# 과목명은 NCS 기준으로 실제 학교 내 과목명과 다를 수 있습니다.')
        ])
      ])
    );
  }
});
