/** Says that this server runs, and nothing about the API: the app opens without it. */
export const dynamic = 'force-static';
export const GET = () => Response.json({ status: 'ok' });
