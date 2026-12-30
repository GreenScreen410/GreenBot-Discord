import { defineCommandGroup } from '@/core/index.js';
import user from './quaver/user.js';

export default defineCommandGroup({
  name: { en: 'quaver', ko: '퀘이버' },
  description: { en: 'Quaver game related commands.', ko: '퀘이버 게임 관련 명령어입니다.' },
  subcommands: [user]
});
