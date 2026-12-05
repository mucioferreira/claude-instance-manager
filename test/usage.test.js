const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { readUsageHistory } = require('../usage');

test('reads the newest supported local sample without exposing account identifiers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-usage-test-'));
  const file = path.join(dir, 'plan-usage-history.json');
  try {
    assert.equal(await readUsageHistory(dir), null);
    fs.writeFileSync(file, JSON.stringify({
      version: 2,
      samples: [
        { t: 2000, org: 'private-id', u: { fh: 35.5, sd: 62, sn: 5, unknown: 9 } },
        { t: 1000, org: 'other-id', u: { fh: 1 } },
        { t: 3000, org: 'private-id', u: { fh: 'invalid' } }
      ]
    }));
    assert.deepEqual(await readUsageHistory(dir), {
      recordedAt: 2000,
      metrics: { 'Five-hour': 35.5, 'Weekly all models': 62, 'Weekly Sonnet': 5 }
    });

    fs.writeFileSync(file, JSON.stringify({ version: 1, samples: [{ t: 4000, fh: 7, sd: null }] }));
    assert.deepEqual(await readUsageHistory(dir), { recordedAt: 4000, metrics: { 'Five-hour': 7 } });

    fs.writeFileSync(file, JSON.stringify({ version: 3, samples: [] }));
    await assert.rejects(readUsageHistory(dir), /Unsupported local usage history/);
    fs.writeFileSync(file, '{');
    await assert.rejects(readUsageHistory(dir), SyntaxError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads reset times only from matching recent cached usage responses', {
  skip: typeof zlib.zstdCompressSync !== 'function' || typeof zlib.zstdDecompressSync !== 'function'
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-usage-cache-test-'));
  const cache = path.join(dir, 'Cache', 'Cache_Data');
  const sampleTime = Date.now();
  const reset = '2026-12-10T12:00:00Z';
  fs.mkdirSync(cache, { recursive: true });

  function writeEntry(name, organization, values, time) {
    const key = Buffer.from(`1/0/https://claude.ai/api/organizations/${organization}/usage`);
    const header = Buffer.alloc(24);
    Buffer.from('305c72a71b6dfbfc', 'hex').copy(header);
    header.writeUInt32LE(5, 8);
    header.writeUInt32LE(key.length, 12);
    const file = path.join(cache, name);
    fs.writeFileSync(file, Buffer.concat([header, key, zlib.zstdCompressSync(Buffer.from(JSON.stringify(values)))]));
    fs.utimesSync(file, new Date(time), new Date(time));
  }

  try {
    fs.writeFileSync(path.join(dir, 'plan-usage-history.json'), JSON.stringify({
      version: 2, samples: [{ t: sampleTime, org: 'account-a', u: { fh: 35, sd: 70 } }]
    }));
    writeEntry('aaaaaaaaaaaaaaaa_0', 'account-a', {
      five_hour: { utilization: 35, resets_at: reset },
      seven_day: { utilization: 99, resets_at: reset }
    }, sampleTime);
    writeEntry('bbbbbbbbbbbbbbbb_0', 'account-b', {
      seven_day: { utilization: 70, resets_at: reset }
    }, sampleTime + 1000);
    writeEntry('cccccccccccccccc_0', 'account-a', {
      seven_day: { utilization: 70, resets_at: reset }
    }, sampleTime - 11 * 60 * 1000);
    const history = await readUsageHistory(dir);
    assert.equal(history.resets['Five-hour'].resetAt, reset);
    assert.ok(Math.abs(history.resets['Five-hour'].cachedAt - sampleTime) < 1000);
    assert.equal(history.resets['Weekly all models'], undefined);
    assert.equal(history.org, undefined);

    const badFile = path.join(cache, 'dddddddddddddddd_0');
    writeEntry('dddddddddddddddd_0', 'account-a', {}, sampleTime);
    const data = fs.readFileSync(badFile);
    const frame = data.indexOf(Buffer.from('28b52ffd', 'hex'));
    fs.writeFileSync(badFile, Buffer.concat([
      data.subarray(0, frame),
      zlib.zstdCompressSync(Buffer.from('sensitive-cache-marker'))
    ]));
    fs.utimesSync(badFile, new Date(sampleTime), new Date(sampleTime));
    fs.writeFileSync(path.join(dir, 'plan-usage-history.json'), JSON.stringify({
      version: 2, samples: [{ t: sampleTime + 1, org: 'account-a', u: { fh: 35, sd: 70 } }]
    }));
    const errors = [];
    const originalError = console.error;
    try {
      console.error = (...args) => errors.push(args.join(' '));
      const failed = await readUsageHistory(dir);
      assert.equal(failed.resetError, true);
      assert.equal(failed.metrics['Five-hour'], 35);
      assert.equal(errors.length, 1);
      assert.doesNotMatch(errors[0], /sensitive-cache-marker/);
    } finally {
      console.error = originalError;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
