import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.AUTOMATION_RSA_PRIVATE_KEY_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
delete process.env.AUTOMATION_RSA_PRIVATE_KEY_B64;
const automationCrypto = require('../../../../backend_service/automationCrypto.js');
const { partOf } = require('../../../../backend_service/videoRelay.js');

describe('second video server', () => {
  it('sends only the asked part, a few megabytes at a time', () => {
    const MB = 1024 * 1024;
    assert.deepEqual(partOf('bytes=0-', 100 * MB), { start: 0, end: 4 * MB - 1 });
    assert.deepEqual(partOf('bytes=10-19', 100), { start: 10, end: 19 });
    assert.deepEqual(partOf('bytes=90-', 100), { start: 90, end: 99 });
    assert.deepEqual(partOf(undefined, 100), { start: 0, end: 99 });
    assert.equal(partOf('bytes=100-', 100), null);
    assert.equal(partOf('bytes=20-10', 100), null);
  });

  it('is off until the server has its key', () => {
    assert.equal(automationCrypto.isEnabled(), false);
    automationCrypto.initFromEnv();
    assert.equal(automationCrypto.isEnabled(), true);
    assert.equal(publicKey.export({ type: 'spki', format: 'pem' }), automationCrypto.getPublicSpkiPem());
  });
});
