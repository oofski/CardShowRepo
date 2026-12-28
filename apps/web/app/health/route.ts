/** Says that this server runs, and nothing about the API: the app opens without it. */
export const GET = () =>
  Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
