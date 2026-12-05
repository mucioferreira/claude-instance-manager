const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { wipeInstances } = require('../wipe');

function setup() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cim-wipe-test-'));
  const root = path.join(temp, 'appdata');
  fs.mkdirSync(root);
  return { temp, root };
}

function makeDirectory(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'data.txt'), 'keep or delete');
  return dir;
}

test('wipes confirmed stopped instances while protecting default, running and linked directories', async () => {
  const { temp, root } = setup();
  const work = makeDirectory(root, 'Claude-Profile-Work');
  const hidden = makeDirectory(root, 'CLAUDE-PROFILE-Hidden');
  const running = makeDirectory(root, 'Claude-Profile-Running');
  const reserved = makeDirectory(root, 'Claude-Profile-Default');
  const defaultData = makeDirectory(root, 'Claude');
  const outside = makeDirectory(temp, 'outside');
  const link = path.join(root, 'Claude-Profile-Link');
  fs.symlinkSync(outside, link, 'junction');
  const logs = [];
  let confirmed = false;
  try {
    await wipeInstances(root, {
      checkRunning: async () => ({ instances: confirmed ? ['running', 'hidden'] : ['running'] }),
      confirm: async ids => {
        assert.deepEqual(new Set(ids), new Set(['Work', 'Hidden']));
        confirmed = true;
        return true;
      },
      log: message => logs.push(message)
    });
    assert.equal(fs.existsSync(work), false);
    for (const dir of [hidden, running, reserved, defaultData, outside, link]) {
      assert.equal(fs.existsSync(path.join(dir, 'data.txt')), true);
    }
    assert.ok(logs.some(message => /Skipped running instance: Running/.test(message)));
    assert.ok(logs.some(message => /Skipped running instance: Hidden/.test(message)));
    assert.ok(logs.some(message => /Claude-Profile-Default/.test(message)));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('cancellation and unavailable running status never delete data', async () => {
  const { temp, root } = setup();
  const work = makeDirectory(root, 'Claude-Profile-Work');
  try {
    const logs = [];
    await wipeInstances(root, {
      checkRunning: async () => ({ instances: [] }),
      confirm: async () => false,
      log: message => logs.push(message)
    });
    assert.ok(fs.existsSync(work));
    assert.ok(logs.some(message => /cancelled/i.test(message)));
    await assert.rejects(wipeInstances(root, {
      checkRunning: async () => { throw new Error('status unavailable'); },
      confirm: async () => { throw new Error('should not prompt'); },
      log: () => {}
    }), /status unavailable/);
    await assert.rejects(wipeInstances(root, {
      checkRunning: async () => ({ instances: null }),
      confirm: async () => { throw new Error('should not prompt'); },
      log: () => {}
    }), /status is unavailable/);
    assert.ok(fs.existsSync(work));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('protects Default data linked into managed directories, including links added after confirmation', async () => {
  const { temp, root } = setup();
  const local = path.join(temp, 'local');
  const packaged = path.join(local, 'Claude-Data');
  fs.mkdirSync(packaged, { recursive: true });
  const legacyTarget = makeDirectory(root, 'Claude-Profile-LegacyDefault');
  const packagedTarget = makeDirectory(root, 'Claude-Profile-PackagedDefault');
  const lateTarget = makeDirectory(root, 'Claude-Profile-LateDefault');
  fs.symlinkSync(legacyTarget, path.join(root, 'Claude'), 'junction');
  fs.symlinkSync(packagedTarget, path.join(packaged, 'family'), 'junction');
  const logs = [];
  try {
    await wipeInstances(root, {
      localAppData: local,
      checkRunning: async () => ({ instances: [] }),
      confirm: async ids => {
        assert.deepEqual(ids, ['LateDefault']);
        fs.symlinkSync(lateTarget, path.join(packaged, 'new-family'), 'junction');
        return true;
      },
      log: message => logs.push(message)
    });
    for (const dir of [legacyTarget, packagedTarget, lateTarget]) {
      assert.ok(fs.existsSync(path.join(dir, 'data.txt')));
    }
    assert.equal(logs.filter(message => /Skipped instance containing Default data/.test(message)).length, 3);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('stops and reports an error if status becomes unavailable after a partial wipe', async () => {
  const { temp, root } = setup();
  makeDirectory(root, 'Claude-Profile-One');
  makeDirectory(root, 'Claude-Profile-Two');
  let checks = 0;
  const logs = [];
  try {
    await assert.rejects(wipeInstances(root, {
      checkRunning: async () => {
        if (++checks === 3) throw new Error('status unavailable');
        return { instances: [] };
      },
      confirm: async () => true,
      log: message => logs.push(message)
    }), /status unavailable/);
    assert.equal(logs.filter(message => message.startsWith('Deleted instance data:')).length, 1);
    assert.equal(fs.readdirSync(root).length, 1);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('refuses to delete a directory replaced after confirmation', async () => {
  const { temp, root } = setup();
  const work = makeDirectory(root, 'Claude-Profile-Work');
  const original = path.join(root, 'backup');
  try {
    await assert.rejects(wipeInstances(root, {
      checkRunning: async () => ({ instances: [] }),
      confirm: async () => {
        fs.renameSync(work, original);
        makeDirectory(root, 'Claude-Profile-Work');
        return true;
      },
      log: () => {}
    }), /changed after confirmation/);
    assert.ok(fs.existsSync(path.join(work, 'data.txt')));
    assert.ok(fs.existsSync(path.join(original, 'data.txt')));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CLI refuses a wipe without an interactive terminal', { skip: process.platform !== 'win32' }, () => {
  const { temp, root } = setup();
  const work = makeDirectory(root, 'Claude-Profile-Work');
  try {
    const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'cli.js'), 'wipe-instances'], {
      encoding: 'utf8',
      env: { ...process.env, APPDATA: root }
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /interactive terminal/);
    assert.ok(fs.existsSync(work));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
