import { generateKeyPairSync } from 'node:crypto';

/** Makes a new secret for news on phones: `npm run push:key`. */
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
process.stdout.write(`PUSH_PRIVATE_KEY=${privateKey.export({ format: 'jwk' }).d}\n`);
