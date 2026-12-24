const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const updater = require('../lib/updater');

const VERSION = '99.0.0';
const BYTES = crypto.randomBytes(300000);
const SHA = crypto.createHash('sha256').update(BYTES).digest('hex');
const DIR = path.join(os.tmpdir(), 'moonshine-update');

/** A response whose body can stop part way, the way a dropped connection does. */
function reply(status, bytes, dropAfter) {
  let sent = false;
  return {
    ok: status < 300,
    status,
    headers: { get: () => String(bytes.length) },
    body: {
      getReader: () => ({
        read: async () => {
          if (!sent) {
            sent = true;
            return { done: false, value: bytes.subarray(0, dropAfter || bytes.length) };
          }
          if (dropAfter) throw new Error('connection reset');
          return { done: true };
        },
      }),
    },
  };
}

test('a dropped download carries on from where it stopped', async () => {
  const ranges = [];
  // The signature is deliberately not Moonshine's: only the private key can make a real one
  const sig = Buffer.from(JSON.stringify({ version: VERSION, sha256: SHA, signature: 'AAAA' })).toString('base64');
  const release = {
    tag_name: `v${VERSION}`,
    body: `<!-- moonshine-update-sig: ${sig} -->`,
    assets: [{ name: 'Moonshine-Setup.exe', size: BYTES.length, browser_download_url: 'https://example.test/setup' }],
  };
  updater.init({
    version: '1.0.0',
    fetch: async (url, opts) => {
      if (url !== 'https://example.test/setup') return { ok: true, status: 200, json: async () => release };
      const range = opts.headers.Range;
      ranges.push(range || '');
      if (!range) return reply(200, BYTES, 100000);
      return reply(206, BYTES.subarray(Number(range.match(/\d+/)[0])));
    },
  });
  await updater.check();
  // "not Moonshine's" rather than "damaged": the two pieces joined up into the right file
  await assert.rejects(updater.download(), /signature is not Moonshine/);
  assert.deepStrictEqual(ranges, ['', 'bytes=100000-']);
  assert.strictEqual(fs.existsSync(path.join(DIR, `Moonshine-Setup-${VERSION}.exe.part`)), false);
});
