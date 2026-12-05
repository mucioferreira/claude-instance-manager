const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

function runShortcut({ platform = 'win32', electronExists = true, failure, action = 'create-shortcut', execute, electron = 'C:\\Program Files\\Manager\\electron.exe' } = {}) {
  const calls = [];
  const logs = [];
  const errors = [];
  const process = { platform, env: { ...globalThis.process.env, APPDATA: 'C:\\Instances' }, argv: ['node', 'cli.js', action], exitCode: 0 };
  const childProcess = {
    execFileSync: (...args) => {
      calls.push(args);
      if (failure) throw failure;
      if (execute) return execute(...args);
      return 'Created shortcut: Desktop\\Claude Instance Manager.lnk\n';
    }
  };
  const sandbox = {
    require: id => id === 'electron' ? electron : id === 'fs' ? { existsSync: () => electronExists } :
      id === 'child_process' ? childProcess : id === './instances' || id === './wipe' ? {} : require(id),
    process,
    console: { log: message => logs.push(message), error: message => errors.push(message) },
    __dirname: path.resolve(__dirname, '..')
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'cli.js'), 'utf8'), sandbox);
  return { calls, logs, errors, process, electron, directory: sandbox.__dirname };
}

test('creates a shortcut pointing to Electron and the launcher', () => {
  const result = runShortcut();
  assert.equal(result.calls.length, 1);
  const [command, args, options] = result.calls[0];
  assert.equal(command, 'powershell.exe');
  assert.deepEqual(Array.from(args.slice(0, 3)), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(options.env.CLAUDE_INSTANCE_MANAGER_ELECTRON, result.electron);
  assert.equal(options.env.CLAUDE_INSTANCE_MANAGER_MAIN, path.join(result.directory, 'main.js'));
  assert.equal(options.env.CLAUDE_INSTANCE_MANAGER_DIRECTORY, result.directory);
  assert.match(result.logs[0], /Created shortcut/);
});

test('reports unsupported platforms and missing Electron', () => {
  for (const options of [{ platform: 'linux' }, { electronExists: false }]) {
    const result = runShortcut(options);
    assert.equal(result.calls.length, 0);
    assert.equal(result.process.exitCode, 1);
    assert.ok(result.errors.length);
  }
});

test('reports shortcut creation failures', () => {
  const result = runShortcut({ failure: Object.assign(new Error('failed'), { stderr: 'Access denied' }) });
  assert.equal(result.process.exitCode, 1);
  assert.match(result.errors[0], /Access denied/);
});

test('removal does not require the Electron executable to exist', () => {
  const result = runShortcut({ action: 'remove-shortcut', electronExists: false });
  assert.equal(result.process.exitCode, 0);
  assert.equal(result.calls[0][2].env.CLAUDE_INSTANCE_MANAGER_SHORTCUT_ACTION, 'remove');
});

test('creates and removes only its own shortcut', { skip: process.platform !== 'win32' }, () => {
  const desktop = fs.mkdtempSync(path.join(os.tmpdir(), 'claude shortcut test-'));
  const shortcut = path.join(desktop, 'Claude Instance Manager.lnk');
  const legacy = path.join(desktop, 'Claude Desktop Manager.lnk');
  const execute = (command, args, options) => {
    const script = args[3].replace("[Environment]::GetFolderPath('Desktop')", '$env:TEST_DESKTOP');
    assert.notEqual(script, args[3]);
    return execFileSync(command, [...args.slice(0, 3), script], {
      ...options,
      env: { ...options.env, TEST_DESKTOP: desktop },
      stdio: ['ignore', 'pipe', 'pipe']
    });
  };

  try {
    let result = runShortcut({ execute });
    assert.equal(result.process.exitCode, 0);
    assert.ok(fs.existsSync(shortcut));
    result = runShortcut({ execute });
    assert.match(result.logs[0], /already exists/);

    fs.renameSync(shortcut, legacy);
    result = runShortcut({ execute });
    assert.match(result.logs[0], /Updated shortcut/);
    assert.ok(fs.existsSync(shortcut));
    assert.equal(fs.existsSync(legacy), false);

    result = runShortcut({ execute, action: 'remove-shortcut' });
    assert.equal(result.process.exitCode, 0);
    assert.match(result.logs[0], /Removed shortcut/);
    assert.equal(fs.existsSync(shortcut), false);
    result = runShortcut({ execute, action: 'remove-shortcut' });
    assert.match(result.logs[0], /not found/);

    result = runShortcut({ execute });
    assert.equal(result.process.exitCode, 0);
    fs.renameSync(shortcut, legacy);
    result = runShortcut({ execute, action: 'remove-shortcut' });
    assert.equal(result.process.exitCode, 0);
    assert.equal(fs.existsSync(legacy), false);

    result = runShortcut({ execute, electron: 'C:\\Other\\electron.exe' });
    assert.equal(result.process.exitCode, 0);
    const original = fs.readFileSync(shortcut);
    result = runShortcut({ execute, action: 'remove-shortcut' });
    assert.equal(result.process.exitCode, 1);
    assert.match(result.errors[0], /different shortcut/);
    assert.deepEqual(fs.readFileSync(shortcut), original);

    fs.renameSync(shortcut, legacy);
    result = runShortcut({ execute });
    assert.equal(result.process.exitCode, 0);
    assert.ok(fs.existsSync(shortcut));
    assert.deepEqual(fs.readFileSync(legacy), original);
    result = runShortcut({ execute, action: 'remove-shortcut' });
    assert.equal(result.process.exitCode, 0);
    assert.equal(fs.existsSync(shortcut), false);
    assert.deepEqual(fs.readFileSync(legacy), original);
  } finally {
    fs.rmSync(desktop, { recursive: true, force: true });
  }
});
