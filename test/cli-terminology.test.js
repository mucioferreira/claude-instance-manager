const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('CLI describes existing and missing instances without changing their data paths', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cli-test-'));
  const instanceDir = path.join(appData, 'Claude-Profile-Work');
  fs.mkdirSync(instanceDir);
  const cli = path.join(__dirname, '..', 'cli.js');
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, APPDATA: appData }
  });

  try {
    assert.match(run('list'), /Existing Claude Instances:/);
    assert.match(run('list'), /Work/);
    assert.match(run('delete', 'Missing'), /Instance "Missing" not found/);
    assert.match(run('--help'), /Claude instances/);
    assert.match(run('--help'), /cim \[command\] \[options\]/);
    assert.ok(fs.existsSync(instanceDir));
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});
