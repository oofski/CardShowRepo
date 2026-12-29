import { FILE_POLICY } from '../../src/server/policy.ts';
import { version } from '../../src/server/version.ts';

// It has the settings of this server and not those of the build.
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const { script } = await version(request.headers.get('host') ?? '');
  return new Response(script, {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache',
      'content-security-policy': FILE_POLICY,
    },
  });
}
