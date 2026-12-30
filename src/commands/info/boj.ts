import { defineCommandGroup } from '@/core/index.js';
import problem from './boj/problem.js';
import user from './boj/user.js';

export default defineCommandGroup({
  name: { en: 'boj', ko: '백준' },
  description: {
    en: 'Loads information about a Baekjoon Online Judge problem.',
    ko: '백준/solved.ac 정보를 불러옵니다.'
  },
  subcommands: [problem, user]
});
