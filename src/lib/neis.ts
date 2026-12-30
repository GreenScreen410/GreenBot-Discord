const NEIS_API_URL = 'https://open.neis.go.kr/hub';
const REQUEST_TIMEOUT_MS = 10_000;

interface School {
  ATPT_OFCDC_SC_CODE: string;
  SD_SCHUL_CODE: string;
  SCHUL_NM: string;
  /** /학교정보 reads the rest of the row verbatim. */
  [field: string]: string;
}

/**
 * Every NEIS endpoint answers with `{ <endpoint>: [{ head }, { row }] }`, and swaps that for a
 * `RESULT` object when nothing matched - so an empty result is `null` rather than an exception.
 * A transport failure does throw, which the interaction router turns into unknownError.
 */
export async function neis<T>(endpoint: string, params: Record<string, string>): Promise<T[] | null> {
  const query = new URLSearchParams({ Type: 'json', key: process.env.NEIS_OPENINFO_KEY, ...params });
  const response = await fetch(`${NEIS_API_URL}/${endpoint}?${query}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`NEIS ${endpoint} returned ${response.status}`);

  const data = (await response.json()) as Record<string, [unknown, { row: T[] }] | undefined>;
  const row = data[endpoint]?.[1]?.row;
  return Array.isArray(row) && row.length > 0 ? row : null;
}

/** NEIS date parameters are YYYYMMDD; reject values the calendar does not contain. */
export function isValidYmd(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** The education office and school codes every other endpoint is keyed by. */
export async function findSchool(name: string): Promise<School | null> {
  const schools = await neis<School>('schoolInfo', { SCHUL_NM: name });
  return schools?.[0] ?? null;
}
