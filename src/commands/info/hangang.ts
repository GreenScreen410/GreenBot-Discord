import dayjs from 'dayjs';
import { SeparatorSpacingSize } from 'discord-api-types/v10';
import { time, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

interface StationData {
  TEMP: number;
  PH: number;
  LAST_UPDATE: string;
}

interface HangangResponse {
  STATUS: string;
  DATAs: {
    CACHE_META: {
      UPDATED_AT: number;
    };
    DATA: {
      HANGANG: Record<string, StationData>;
    };
  };
}

export default defineCommand({
  name: { en: 'hangang', ko: '한강' },
  description: { en: 'Check the temperature of the Han River.', ko: '한강의 수온을 확인합니다.' },

  async execute(ctx) {
    await ctx.deferReply();
    const response = await fetch('https://api.hangang.life/', { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return ctx.error.unknownError();

    let data: HangangResponse;
    try {
      data = (await response.json()) as HangangResponse;
    } catch {
      return ctx.error.unknownError();
    }
    if (data.STATUS !== 'OK') return ctx.error.unknownError();

    const stations = Object.entries(data.DATAs.DATA.HANGANG).map(([location, station]) => ({ location, ...station }));
    if (stations.length === 0) return ctx.error.unknownError();

    const validStations = stations.filter((station) => station.TEMP != null && station.PH != null);
    const t = ctx.t;
    const na = t('command.hangang.notMeasurable');

    const children = [
      ui.text(`## ${t('command.hangang.title')}`),
      ui.text(`${t('command.hangang.lastUpdate')}: ${time(data.DATAs.CACHE_META.UPDATED_AT, 'f')}`),
      ui.sep(true, SeparatorSpacingSize.Small)
    ];

    if (validStations.length > 0) {
      const averageTemperature = validStations.reduce((sum, s) => sum + s.TEMP, 0) / validStations.length;
      const hottest = validStations.reduce((prev, curr) => (curr.TEMP > prev.TEMP ? curr : prev));
      const coldest = validStations.reduce((prev, curr) => (curr.TEMP < prev.TEMP ? curr : prev));
      children.push(
        ui.text(`### ${t('command.hangang.overview')}`),
        ui.text(
          `- **${t('command.hangang.avgTemp')}:** ${averageTemperature.toFixed(1)}°C\n` +
            `- **${t('command.hangang.hottest')}:** ${hottest.location} (${hottest.TEMP.toFixed(1)}°C)\n` +
            `- **${t('command.hangang.coldest')}:** ${coldest.location} (${coldest.TEMP.toFixed(1)}°C)\n` +
            `- **${t('command.hangang.stations')}:** ${t('command.hangang.stationsCount', { count: stations.length })}`
        )
      );
    }

    children.push(ui.sep(true, SeparatorSpacingSize.Small));
    stations.forEach((station, index) => {
      children.push(
        ui.text(
          `### ${station.location}\n` +
            `🌡️ **${t('command.hangang.temperature')}:** ${station.TEMP != null ? `${station.TEMP.toFixed(1)}°C` : na}\n` +
            `🧪 **${t('command.hangang.ph')}:** ${station.PH != null ? station.PH.toFixed(1) : na}\n` +
            `🕒 **${t('command.hangang.timestamp')}:** ${time(dayjs(station.LAST_UPDATE).unix(), 'f')}`
        )
      );
      if (index < stations.length - 1) children.push(ui.sep(true, SeparatorSpacingSize.Small));
    });

    await ctx.editReply(ui.v2([ui.container(children)]));
  }
});
