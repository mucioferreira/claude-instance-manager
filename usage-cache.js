const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const cacheEntries = new Map();
const headerMagic = Buffer.from('305c72a71b6dfbfc', 'hex');
const zstdMagic = Buffer.from('28b52ffd', 'hex');
const cacheLifetime = 60 * 1000;
const sampleTolerance = 10 * 60 * 1000;
const fields = [
  ['Five-hour', 'five_hour'],
  ['Weekly all models', 'seven_day'],
  ['Weekly Sonnet', 'seven_day_sonnet'],
  ['Weekly Opus', 'seven_day_opus']
];

function cacheKey(buffer) {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(headerMagic) || buffer.readUInt32LE(8) !== 5) return null;
  const length = buffer.readUInt32LE(12);
  if (length > 2048 || buffer.length < 24 + length) return null;
  const key = buffer.subarray(24, 24 + length).toString('utf8');
  const match = key.match(/(?:^|[\s]|_dk_|1\/0\/)https:\/\/claude\.ai\/api\/organizations\/([a-zA-Z0-9_-]+)\/usage(?:\?[^\s]*)?$/);
  return match ? { organization: match[1], bodyOffset: 24 + length } : null;
}

async function findCachedResets(directory, sample, metrics) {
  const cacheDirectory = path.join(directory, 'Cache', 'Cache_Data');
  let entries;
  try {
    entries = await fs.promises.readdir(cacheDirectory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }

  const files = entries.filter(entry => entry.isFile() && /^[a-f0-9]{16}_0$/.test(entry.name));
  const matches = [];
  let index = 0;
  async function worker() {
    while (index < files.length) {
      const file = path.join(cacheDirectory, files[index++].name);
      let handle;
      try {
        handle = await fs.promises.open(file, 'r');
        const stat = await handle.stat();
        if (stat.size > 1024 * 1024 || Math.abs(stat.mtimeMs - sample.t) > sampleTolerance) continue;
        const prefix = Buffer.alloc(24);
        const prefixRead = await handle.read(prefix, 0, prefix.length, 0);
        if (prefixRead.bytesRead !== prefix.length || !prefix.subarray(0, 8).equals(headerMagic) ||
            prefix.readUInt32LE(8) !== 5) continue;
        const length = prefix.readUInt32LE(12);
        if (length > 2048 || stat.size < 24 + length) continue;
        const header = Buffer.alloc(24 + length);
        prefix.copy(header);
        const keyRead = await handle.read(header, 24, length, 24);
        if (keyRead.bytesRead !== length) continue;
        const key = cacheKey(header);
        if (!key || key.organization !== sample.org) continue;

        const data = await handle.readFile();
        const afterRead = await handle.stat();
        if (afterRead.mtimeMs !== stat.mtimeMs || afterRead.size !== stat.size) continue;
        const currentKey = cacheKey(data);
        if (!currentKey || currentKey.organization !== sample.org ||
            !data.subarray(currentKey.bodyOffset, currentKey.bodyOffset + 4).equals(zstdMagic)) continue;
        const body = zlib.zstdDecompressSync(data.subarray(currentKey.bodyOffset), { maxOutputLength: 1024 * 1024 });
        const response = JSON.parse(body.toString('utf8'));
        if (!response || typeof response !== 'object') continue;
        for (const [label, field] of fields) {
          const value = response[field];
          if (metrics[label] === undefined || !value || value.utilization !== metrics[label] ||
              typeof value.resets_at !== 'string' || !Number.isFinite(Date.parse(value.resets_at))) continue;
          matches.push({ label, resetAt: value.resets_at, cachedAt: stat.mtimeMs });
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      } finally {
        if (handle) await handle.close();
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(32, files.length) }, () => worker()));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  const resets = {};
  for (const match of matches) {
    if (!resets[match.label] || match.cachedAt > resets[match.label].cachedAt) {
      resets[match.label] = { resetAt: match.resetAt, cachedAt: match.cachedAt };
    }
  }
  return resets;
}

function getCachedResets(directory, sample, metrics) {
  const identity = JSON.stringify([sample.t, sample.org, metrics]);
  const current = cacheEntries.get(directory);
  if (current && current.identity === identity && Date.now() - current.checkedAt < cacheLifetime) {
    return current.result;
  }
  const entry = { identity, checkedAt: Date.now() };
  entry.result = findCachedResets(directory, sample, metrics).catch(error => {
    if (cacheEntries.get(directory) === entry) cacheEntries.delete(directory);
    throw error;
  });
  cacheEntries.set(directory, entry);
  return entry.result;
}

module.exports = { getCachedResets };
