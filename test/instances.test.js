const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { listInstances, runningInstances } = require('../instances');

test('discovers instance folders without changing their directory identities', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-instance-manager-test-'));
  try {
    fs.mkdirSync(path.join(dir, 'Claude-Profile-Work__Team'));
    fs.writeFileSync(path.join(dir, 'Claude-Profile-NotADirectory'), '');
    fs.mkdirSync(path.join(dir, 'Unrelated'));
    assert.deepEqual(listInstances(dir), [{ id: 'Work__Team', name: 'Work  Team' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('identifies default and managed main processes, including quoted paths', () => {
  const exe = 'C:\\Program Files\\Claude\\claude.exe';
  const appData = 'C:\\Users\\Test User\\AppData\\Roaming';
  const processes = [
    { ExecutablePath: exe, CommandLine: `"${exe}"` },
    { ExecutablePath: exe, CommandLine: `"${exe}" "--user-data-dir=${appData}\\Claude-Profile-Work__Team"` },
    { ExecutablePath: exe, CommandLine: `"${exe}" --user-data-dir="${appData}\\Claude-Profile-Personal"` },
    { ExecutablePath: exe, CommandLine: `"${exe}" --type=renderer` },
    { ExecutablePath: 'C:\\Other\\claude.exe', CommandLine: 'other' }
  ];
  assert.deepEqual(runningInstances(processes, exe, appData), {
    defaultRunning: true,
    instances: ['work__team', 'personal']
  });
  assert.deepEqual(runningInstances([processes[3]], exe, appData), {
    defaultRunning: false,
    instances: []
  });
});

test('reports unavailable process details rather than claiming instances are stopped', () => {
  assert.throws(() => runningInstances([{ ExecutablePath: null, CommandLine: null }], 'C:\\claude.exe', 'C:\\data'), /unavailable/);
  assert.throws(() => runningInstances([{ ExecutablePath: 'C:\\claude.exe', CommandLine: 'claude.exe --user-data-dir' }], 'C:\\claude.exe', 'C:\\data'), /could not be determined/);
});

test('wipe status checks all Claude executable paths and rejects relative data directories', () => {
  const root = 'C:\\Users\\Test\\AppData\\Roaming';
  const processes = [{
    ExecutablePath: 'C:\\Other\\Claude.exe',
    CommandLine: `Claude.exe --user-data-dir="${root}\\Claude-Profile-Work"`
  }];
  assert.deepEqual(runningInstances(processes, null, root, { allExecutables: true }).instances, ['work']);
  processes[0].CommandLine = `Claude.exe --user-data-dir="${root}\\Claude-Profile-Work\\nested"`;
  assert.deepEqual(runningInstances(processes, null, root, { allExecutables: true }).instances, ['work']);
  assert.deepEqual(runningInstances(processes, null, root, {
    allExecutables: true,
    resolveInstancePath: () => 'C:\\outside'
  }).instances, ['work']);
  assert.throws(() => runningInstances([{
    ExecutablePath: 'C:\\Other\\Claude.exe',
    CommandLine: 'Claude.exe --user-data-dir=relative'
  }], null, root, { allExecutables: true }), /relative data directory/);
});

test('launches the existing default without a custom data directory', () => {
  const handlers = {};
  const launches = [];
  const errors = [];
  const appNames = [];
  const appPaths = { userData: 'legacy-user-data', sessionData: 'legacy-session-data' };
  const electron = {
    app: {
      setName: name => appNames.push(name),
      getPath: name => appPaths[name],
      setPath: (name, value) => { appPaths[name] = value; },
      whenReady: () => ({ then: () => {} }), on: () => {}
    },
    BrowserWindow: function () {},
    dialog: { showErrorBox: (_title, message) => errors.push(message) },
    ipcMain: { on: (name, handler) => { handlers[name] = handler; }, handle: () => {} }
  };
  const filesystem = { existsSync: () => true, mkdirSync: () => {} };
  const childProcess = {
    execSync: () => '',
    spawn: (exe, args) => {
      launches.push({ exe, args });
      const child = new EventEmitter();
      child.unref = () => {};
      return child;
    }
  };
  const sandbox = {
    require: id => id === 'electron' ? electron : id === 'fs' ? filesystem :
      id === 'child_process' ? childProcess : id === './instances' || id === './usage' ? {} : require(id),
    process: { env: { APPDATA: 'C:\\Users\\Test\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local' }, platform: 'win32' },
    __dirname: path.resolve(__dirname, '..'),
    console
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), sandbox);
  assert.deepEqual(appNames, ['claude-desktop-manager', 'Claude Instance Manager']);
  assert.deepEqual(appPaths, { userData: 'legacy-user-data', sessionData: 'legacy-session-data' });
  handlers['launch-claude']({}, null);
  handlers['launch-claude']({}, 'Work__Team');
  handlers['launch-claude']({}, '..\\outside');
  assert.equal(launches.length, 2);
  assert.equal(launches[0].args.length, 0);
  assert.equal(launches[1].args[0], `--user-data-dir=${path.join(sandbox.process.env.APPDATA, 'Claude-Profile-Work__Team')}`);
  assert.match(errors[0], /valid Windows instance name/);
});

test('confirms before deleting a managed instance and rejects invalid targets', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-delete-test-'));
  const instanceDir = path.join(dir, 'Claude-Profile-Work__Team');
  fs.mkdirSync(instanceDir);
  fs.writeFileSync(path.join(instanceDir, 'data.txt'), 'instance data');
  const handlers = {};
  const errors = [];
  let response = 0;
  let confirmation;
  let removeError = null;
  const filesystem = {
    ...fs,
    promises: {
      ...fs.promises,
      rm: async (...args) => {
        if (removeError) throw removeError;
        return fs.promises.rm(...args);
      }
    }
  };
  const electron = {
    app: { setName: () => {}, getPath: name => name, setPath: () => {}, whenReady: () => ({ then: () => {} }), on: () => {} },
    BrowserWindow: { fromWebContents: () => null },
    dialog: {
      showErrorBox: (_title, message) => errors.push(message),
      showMessageBox: async (_window, options) => { confirmation = options; return { response }; }
    },
    ipcMain: { on: () => {}, handle: (name, handler) => { handlers[name] = handler; } }
  };
  const sandbox = {
    require: id => id === 'electron' ? electron : id === 'fs' ? filesystem : id === './instances' || id === './usage' ? {} : require(id),
    process: { env: { APPDATA: dir }, platform: 'win32' },
    __dirname: path.resolve(__dirname, '..'),
    console
  };

  try {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), sandbox);
    const remove = handlers['delete-instance'];
    assert.equal(await remove({}, 'Work__Team'), 'cancelled');
    assert.ok(fs.existsSync(path.join(instanceDir, 'data.txt')));
    assert.equal(confirmation.defaultId, 0);
    assert.match(confirmation.detail, /permanently deleted/);

    assert.equal(await remove({}, '..\\outside'), 'failed');
    assert.equal(await remove({}, null), 'failed');
    assert.equal(errors.length, 2);
    assert.ok(fs.existsSync(instanceDir));

    response = 1;
    removeError = new Error('Access denied');
    assert.equal(await remove({}, 'Work__Team'), 'failed');
    assert.match(errors[2], /Access denied/);
    assert.ok(fs.existsSync(path.join(instanceDir, 'data.txt')));
    removeError = null;
    assert.equal(await remove({}, 'Work__Team'), 'deleted');
    assert.equal(fs.existsSync(instanceDir), false);
    assert.equal(await remove({}, 'Work__Team'), 'failed');
    assert.equal(errors.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('maps packaged default and managed usage to their own local data directories', async () => {
  const handlers = {};
  const directories = [];
  let packageQueries = 0;
  const appData = 'C:\\Users\\Test\\AppData\\Roaming';
  const localAppData = 'C:\\Users\\Test\\AppData\\Local';
  const packageDir = path.join(localAppData, 'Packages');
  const executable = path.join(packageDir, 'Claude_mock', 'app', 'claude.exe');
  const electron = {
    app: { setName: () => {}, getPath: name => name, setPath: () => {}, whenReady: () => ({ then: () => {} }), on: () => {} },
    BrowserWindow: function () {},
    dialog: {},
    ipcMain: { on: () => {}, handle: (name, handler) => { handlers[name] = handler; } }
  };
  const sandbox = {
    require: id => {
      if (id === 'electron') return electron;
      if (id === 'fs') return {
        existsSync: file => file === packageDir || file === executable,
        readdirSync: () => ['Claude_mock']
      };
      if (id === 'child_process') return {
        execFile: (_exe, _args, _options, callback) => {
          packageQueries++;
          callback(null, 'AnthropicPBC.Claude_family\n');
        }
      };
      if (id === './instances') return {
        listInstances: () => [{ id: 'Work', name: 'Work' }],
        getRunningInstances: async () => ({ defaultRunning: false, instances: [] })
      };
      if (id === './usage') return {
        readUsageHistory: async dir => {
          directories.push(dir);
          return { recordedAt: 1, metrics: { 'Five-hour': 20 } };
        }
      };
      return require(id);
    },
    process: { env: { APPDATA: appData, LOCALAPPDATA: localAppData }, platform: 'win32' },
    __dirname: path.resolve(__dirname, '..'),
    console
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), sandbox);
  const first = await handlers['get-instance-state']();
  await handlers['get-instance-state']();
  assert.equal(first.usage.default.history.metrics['Five-hour'], 20);
  assert.equal(first.usage.managed[0].id, 'work');
  assert.equal(first.usage.managed[0].history.metrics['Five-hour'], 20);
  assert.equal(directories[0], path.join(localAppData, 'Claude-Data', 'AnthropicPBC.Claude_family'));
  assert.equal(directories[1], path.join(appData, 'Claude-Profile-Work'));
  assert.equal(packageQueries, 1);
});
