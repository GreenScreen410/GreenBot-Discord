// API specification: https://backstage.solved.ac/developer/docs
export async function fetchSolvedAc<T>(path: string, query?: URLSearchParams): Promise<T | null> {
  const clientId = process.env.SOLVED_AC_CLIENT_ID;
  const clientSecret = process.env.SOLVED_AC_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('SOLVED_AC_CLIENT_ID and SOLVED_AC_CLIENT_SECRET are required for the solved.ac API');
  }

  const url = new URL(`https://solved.ac/api/v4/${path}`);
  url.search = query?.toString() ?? '';
  const response = await fetch(url, {
    headers: { 'x-client-id': clientId, 'x-client-secret': clientSecret },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  });

  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`solved.ac API request failed (${response.status})`);
  return (await response.json()) as T;
}
