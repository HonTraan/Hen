import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

it('requires a non-default media signing secret in production', () => {
  const production = { NODE_ENV: 'production', DEV_AUTH_BYPASS: 'false' };
  expect(() => loadConfig({ ...production, MEDIA_SIGNING_SECRET: undefined }))
    .toThrow('MEDIA_SIGNING_SECRET');
  expect(() => loadConfig({ ...production, MEDIA_SIGNING_SECRET: 'too_short_for_prod' }))
    .toThrow('MEDIA_SIGNING_SECRET');

  const secret = randomBytes(32).toString('hex');
  expect(loadConfig({ ...production, MEDIA_SIGNING_SECRET: secret }).mediaSigningSecret).toBe(secret);
});
