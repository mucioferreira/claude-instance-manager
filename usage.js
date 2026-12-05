const fs = require('fs');
const path = require('path');
const { getCachedResets } = require('./usage-cache');

async function readUsageHistory(directory) {
  const file = path.join(directory, 'plan-usage-history.json');
  let contents;
  try {
    contents = await fs.promises.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  const history = JSON.parse(contents);
  if (!history || ![1, 2].includes(history.version) || !Array.isArray(history.samples)) {
    throw new Error('Unsupported local usage history format.');
  }

  let latest = null;
  for (const sample of history.samples) {
    if (!sample || !Number.isFinite(sample.t) || sample.t < 0 || sample.t > 8640000000000000 ||
        (latest && sample.t <= latest.t)) continue;
    const values = history.version === 1 ? sample : sample.u;
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    const metrics = {};
    for (const [field, label] of [['fh', 'Five-hour'], ['sd', 'Weekly all models'], ['sn', 'Weekly Sonnet'], ['so', 'Weekly Opus']]) {
      if (Number.isFinite(values[field]) && values[field] >= 0) metrics[label] = values[field];
    }
    if (Object.keys(metrics).length) latest = { t: sample.t, org: sample.org, metrics };
  }
  if (!latest) return null;
  const result = { recordedAt: latest.t, metrics: latest.metrics };
  if (history.version === 2 && typeof latest.org === 'string' && latest.org) {
    try {
      const resets = await getCachedResets(directory, latest, latest.metrics);
      if (Object.keys(resets).length) result.resets = resets;
    } catch (error) {
      console.error('Could not read cached usage reset times:', error.code || error.name);
      result.resetError = true;
    }
  }
  return result;
}

module.exports = { readUsageHistory };
