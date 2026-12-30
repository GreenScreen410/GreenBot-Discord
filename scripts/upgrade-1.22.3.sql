-- 기존 1.22.3 DB를 백업한 뒤 새 봇을 시작하기 전에 한 번 실행하세요.
-- 새 DB는 이 파일 없이 bun run db:push로 만들 수 있습니다.
BEGIN;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS appealed_at timestamp,
  ADD COLUMN IF NOT EXISTS appeal_rejected_at timestamp;

UPDATE public.users
SET banned = COALESCE(banned, false),
    count = COALESCE(count, 0),
    created_at = COALESCE(created_at, updated_at, now()),
    updated_at = COALESCE(updated_at, created_at, now())
WHERE banned IS NULL OR count IS NULL OR created_at IS NULL OR updated_at IS NULL;

ALTER TABLE public.users
  ALTER COLUMN banned SET DEFAULT false,
  ALTER COLUMN banned SET NOT NULL,
  ALTER COLUMN count SET NOT NULL,
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN updated_at SET NOT NULL;

UPDATE public.activities
SET flagquiz = COALESCE(flagquiz, 0),
    money = COALESCE(money, 0),
    win_money = COALESCE(win_money, 0),
    lose_money = COALESCE(lose_money, 0)
WHERE flagquiz IS NULL OR money IS NULL OR win_money IS NULL OR lose_money IS NULL;

ALTER TABLE public.activities
  ALTER COLUMN flagquiz SET NOT NULL,
  ALTER COLUMN money SET NOT NULL,
  ALTER COLUMN win_money SET NOT NULL,
  ALTER COLUMN lose_money SET NOT NULL,
  ALTER COLUMN last_claim DROP DEFAULT;

ALTER TABLE public.activities
  ADD COLUMN IF NOT EXISTS color_best integer;

UPDATE public.statistics SET count = 0 WHERE count IS NULL;
ALTER TABLE public.statistics ALTER COLUMN count SET NOT NULL;

-- 기존 데이터가 남아 있을 수 있어 미사용 열은 자동으로 삭제하지 않습니다.
-- ALTER TABLE public.users DROP COLUMN IF EXISTS banned_reason;
-- ALTER TABLE public.activities DROP COLUMN IF EXISTS rps;

COMMIT;
