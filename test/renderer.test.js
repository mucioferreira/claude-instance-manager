const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class Element {
  constructor() {
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.text = '';
    this.listeners = {};
    this.dataset = {};
  }

  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }

  get textContent() {
    return this.text + this.children.map(child => child.textContent).join('');
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.text = '';
    this.children = children;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  addEventListener(type, callback) {
    this.listeners[type] = callback;
  }

  click() {
    if (!this.disabled && this.listeners.click) this.listeners.click();
  }

  showModal() {
    this.open = true;
  }

  close() {
    this.open = false;
    if (this.listeners.close) this.listeners.close();
  }

  focus() {
    this.focused = true;
  }

  querySelectorAll(selector) {
    const matches = [];
    for (const child of this.children) {
      if (child.className.split(' ').includes(selector.slice(1))) matches.push(child);
      matches.push(...child.querySelectorAll(selector));
    }
    return matches;
  }
}

function createRenderer() {
  const ids = ['list', 'instanceDetail', 'accInput', 'newInstanceDialog', 'newInstanceButton', 'cancelInstanceButton', 'formMessage', 'stateMessage', 'instanceCount', 'runningCount', 'installState', 'installDot', 'refreshNote', 'addForm'];
  const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
  const pending = [];
  const deletions = [];
  const launches = [];
  const storage = {};
  const documentListeners = {};
  let interval;
  const document = {
    getElementById: id => elements[id],
    addEventListener: (type, callback) => { documentListeners[type] = callback; },
    createElement: () => new Element(),
    createTextNode: text => {
      const element = new Element();
      element.textContent = text;
      return element;
    }
  };
  const sandbox = {
    document,
    localStorage: { getItem: key => storage[key] || null, setItem: (key, value) => { storage[key] = value; } },
    window: { claudeManager: {
      getInstanceState: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
      deleteInstance: id => new Promise((resolve, reject) => deletions.push({ id, resolve, reject })),
      launch: id => launches.push(id)
    } },
    console: { error: () => {} },
    setInterval: callback => { interval = callback; },
    setTimeout: () => {}
  };
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
  return { elements, pending, deletions, launches, storage, interval, documentListeners };
}

test('shows only the selected instance local usage and explains missing data and errors', async () => {
  const { elements, pending, interval } = createRenderer();
  const state = {
    installed: true,
    instances: [{ id: 'Work', name: 'Work' }],
    running: { defaultRunning: false, instances: [] },
    usage: {
      default: { history: { recordedAt: 1000, metrics: { 'Five-hour': 35, 'Weekly all models': 120 },
        resets: { 'Five-hour': { resetAt: '2026-12-05T20:00:00Z', cachedAt: 2000 } } }, error: false },
      managed: [{ id: 'work', history: null, error: false }]
    }
  };
  pending[0].resolve(state);
  await new Promise(setImmediate);
  assert.match(elements.instanceDetail.textContent, /Five-hour35%/);
  assert.match(elements.instanceDetail.textContent, /Weekly all models120%/);
  assert.match(elements.instanceDetail.textContent, /previously signed-in account/);
  assert.match(elements.instanceDetail.textContent, /Cached reset times may be stale/);
  const resetNotes = elements.instanceDetail.querySelectorAll('.usage-reset');
  assert.match(resetNotes[0].textContent, /Cached reset:.*cached/);
  assert.ok(resetNotes[0].textContent.includes(new Date('2026-12-05T20:00:00Z').toLocaleString()));
  assert.equal(resetNotes[1].textContent, 'Reset time unavailable in local cache.');
  const bars = elements.instanceDetail.querySelectorAll('.usage-bar');
  assert.equal(bars.length, 2);
  assert.equal(bars[0].value, 35);
  assert.equal(bars[0].max, 100);
  assert.equal(bars[0].attributes['aria-label'], 'Five-hour usage');
  assert.equal(bars[1].value, 100);
  assert.equal(bars[1].attributes['aria-valuetext'], '120% used');
  elements.list.querySelectorAll('.instance-row').find(row => row.dataset.instanceKey === 'work').click();
  assert.match(elements.instanceDetail.textContent, /No local usage history/);
  assert.doesNotMatch(elements.instanceDetail.textContent, /35%/);
  interval();
  pending[1].resolve({ ...state, usage: { ...state.usage, managed: [{ id: 'work', history: null, error: true }] } });
  await new Promise(setImmediate);
  assert.match(elements.instanceDetail.textContent, /Could not read local usage history/);
});

test('Ctrl+N opens the instance dialog without resetting it or intercepting other shortcuts', () => {
  const { elements, documentListeners } = createRenderer();
  const press = overrides => {
    let prevented = false;
    documentListeners.keydown({
      key: 'n', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
      isComposing: false, repeat: false,
      ...overrides,
      preventDefault: () => { prevented = true; }
    });
    return prevented;
  };

  assert.equal(press(), true);
  assert.equal(elements.newInstanceDialog.open, true);
  elements.accInput.value = 'Draft';
  assert.equal(press({ key: 'N' }), true);
  assert.equal(elements.accInput.value, 'Draft');
  elements.newInstanceDialog.close();
  assert.equal(press({ shiftKey: true }), false);
  assert.equal(press({ altKey: true }), false);
  assert.equal(press({ isComposing: true }), false);
  assert.equal(press({ key: 'm' }), false);
  assert.equal(press({ repeat: true }), true);
  assert.equal(elements.newInstanceDialog.open, false);
});

test('creates an instance only after confirming a valid name in the dialog', async () => {
  const { elements, pending, storage } = createRenderer();
  pending[0].resolve({ installed: true, instances: [], running: { defaultRunning: false, instances: [] } });
  await new Promise(setImmediate);
  assert.match(elements.instanceDetail.textContent, /Existing Claude Desktop instance/);

  const submit = () => elements.addForm.listeners.submit({ preventDefault() {} });
  elements.newInstanceButton.click();
  assert.equal(elements.newInstanceDialog.open, true);
  elements.accInput.value = 'invalid/name';
  submit();
  assert.equal(elements.newInstanceDialog.open, true);
  assert.match(elements.formMessage.textContent, /instance name.*invalid characters/);
  elements.accInput.value = 'Work';
  submit();
  assert.match(elements.formMessage.textContent, /instance.*already exists/);

  elements.accInput.value = ' Creative ';
  submit();
  assert.equal(elements.newInstanceDialog.open, false);
  assert.deepEqual(JSON.parse(storage.claude_profiles), ['Personal', 'Work', 'Creative']);
  assert.match(elements.instanceDetail.textContent, /Creative/);
  assert.equal(elements.accInput.value, '');

  elements.newInstanceButton.click();
  elements.accInput.value = 'Unconfirmed';
  elements.cancelInstanceButton.click();
  assert.equal(elements.newInstanceDialog.open, false);
  assert.equal(elements.accInput.value, '');
  assert.equal(elements.newInstanceButton.focused, true);
  assert.deepEqual(JSON.parse(storage.claude_profiles), ['Personal', 'Work', 'Creative']);
});

test('shows initial loading but refreshes existing statuses quietly', async () => {
  const { elements, pending, interval } = createRenderer();

  let statuses = elements.list.querySelectorAll('.status');
  assert.equal(statuses[0].textContent, 'Checking status…');
  assert.equal(statuses[0].children[0].className, 'dot loading');
  assert.equal(elements.list.attributes['aria-busy'], 'true');
  assert.equal(elements.instanceDetail.querySelectorAll('.status')[0].textContent, 'Checking status…');
  assert.equal(elements.runningCount.textContent, '—');

  const runningState = { installed: true, instances: [], running: { defaultRunning: true, instances: [] } };
  pending[0].resolve(runningState);
  await new Promise(setImmediate);
  statuses = elements.list.querySelectorAll('.status');
  assert.equal(statuses[0].textContent, 'Running');
  assert.equal(elements.instanceDetail.querySelectorAll('.status')[0].textContent, 'Running');
  assert.equal(elements.runningCount.textContent, '1');
  assert.equal(elements.list.attributes['aria-busy'], 'false');

  const previousStatus = statuses[0];
  const previousDetail = elements.instanceDetail.querySelectorAll('.status')[0];
  interval();
  statuses = elements.list.querySelectorAll('.status');
  assert.equal(statuses[0], previousStatus);
  assert.equal(statuses[0].textContent, 'Running');
  assert.equal(elements.instanceDetail.querySelectorAll('.status')[0].textContent, 'Running');
  assert.equal(elements.runningCount.textContent, '1');
  assert.equal(elements.list.attributes['aria-busy'], 'false');

  pending[1].resolve({ ...runningState });
  await new Promise(setImmediate);
  assert.equal(elements.list.querySelectorAll('.status')[0], previousStatus);
  assert.equal(elements.instanceDetail.querySelectorAll('.status')[0], previousDetail);

  interval();
  assert.equal(elements.list.querySelectorAll('.status')[0].textContent, 'Running');
  pending[2].resolve({ ...runningState, running: { defaultRunning: false, instances: [] } });
  await new Promise(setImmediate);
  assert.equal(elements.list.querySelectorAll('.status')[0].textContent, 'Not running');
  assert.equal(elements.runningCount.textContent, '0');

  interval();
  pending[3].reject(new Error('status check failed'));
  await new Promise(setImmediate);
  statuses = elements.list.querySelectorAll('.status');
  assert.equal(statuses[0].textContent, 'Status unavailable');
  assert.equal(elements.installState.textContent, 'Claude installed');
  assert.equal(elements.list.attributes['aria-busy'], 'false');
  assert.match(elements.stateMessage.textContent, /Could not load local instances/);
});

test('retries quietly after an initial status error', async () => {
  const { elements, pending, interval } = createRenderer();
  pending[0].reject(new Error('status check failed'));
  await new Promise(setImmediate);
  assert.equal(elements.list.querySelectorAll('.status')[0].textContent, 'Status unavailable');
  interval();
  assert.equal(elements.list.querySelectorAll('.status')[0].textContent, 'Status unavailable');
  assert.equal(elements.list.attributes['aria-busy'], 'false');
  pending[1].resolve({ installed: true, instances: [], running: { defaultRunning: true, instances: [] } });
  await new Promise(setImmediate);
  assert.equal(elements.list.querySelectorAll('.status')[0].textContent, 'Running');
});

test('sidebar selects the instance for opening and hiding without deleting its data', async () => {
  const { elements, pending, deletions, launches, storage, interval } = createRenderer();
  pending[0].resolve({ installed: true, instances: [{ id: 'Work', name: 'Work' }], running: { defaultRunning: false, instances: ['work'] } });
  await new Promise(setImmediate);
  const selectWork = () => elements.list.querySelectorAll('.instance-row').find(row => row.dataset.instanceKey === 'work').click();
  selectWork();
  assert.match(elements.instanceDetail.textContent, /Work/);
  assert.equal(elements.instanceDetail.querySelectorAll('.status')[0].textContent, 'Running');
  elements.instanceDetail.querySelectorAll('.open')[0].click();
  assert.deepEqual(launches, ['Work']);

  interval();
  pending[1].reject(new Error('status check failed'));
  await new Promise(setImmediate);
  assert.match(elements.instanceDetail.textContent, /Work/);
  assert.equal(elements.instanceDetail.querySelectorAll('.status')[0].textContent, 'Status unavailable');

  elements.instanceDetail.querySelectorAll('.hide')[0].click();
  assert.equal(deletions.length, 0);
  assert.deepEqual(JSON.parse(storage.claude_hidden_profiles), ['work']);
  assert.match(elements.instanceDetail.textContent, /Default/);

  elements.newInstanceButton.click();
  elements.accInput.value = 'Work';
  elements.addForm.listeners.submit({ preventDefault() {} });
  assert.match(elements.instanceDetail.textContent, /Work/);
  assert.equal(elements.instanceDetail.querySelectorAll('.delete').length, 1);
});

test('deletes only confirmed instances and ignores stale instance refreshes', async () => {
  const { elements, pending, deletions, storage, interval } = createRenderer();
  const existing = { installed: true, instances: [{ id: 'Work', name: 'Work' }], running: { defaultRunning: false, instances: [] } };
  pending[0].resolve(existing);
  await new Promise(setImmediate);

  const rows = elements.list.querySelectorAll('.instance-row');
  assert.equal(rows[0].attributes['aria-pressed'], 'true');
  assert.equal(elements.instanceDetail.querySelectorAll('.delete').length, 0);
  rows.find(row => row.dataset.instanceKey === 'work').click();
  assert.match(elements.instanceDetail.textContent, /Work/);
  assert.equal(elements.list.querySelectorAll('.instance-row').find(row => row.dataset.instanceKey === 'work').attributes['aria-pressed'], 'true');
  let buttons = elements.instanceDetail.querySelectorAll('.delete');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].attributes['aria-label'], 'Delete Work');
  buttons[0].click();
  assert.equal(deletions[0].id, 'Work');
  assert.equal(elements.instanceDetail.querySelectorAll('.delete')[0].disabled, true);
  deletions[0].resolve('cancelled');
  await new Promise(setImmediate);
  assert.equal(elements.instanceDetail.querySelectorAll('.delete').length, 1);
  assert.equal(pending.length, 1);

  elements.instanceDetail.querySelectorAll('.delete')[0].click();
  interval();
  assert.equal(pending.length, 2);
  deletions[1].resolve('deleted');
  await new Promise(setImmediate);
  assert.equal(elements.instanceDetail.querySelectorAll('.delete').length, 0);
  assert.match(elements.instanceDetail.textContent, /Default/);
  assert.deepEqual(JSON.parse(storage.claude_profiles), ['Personal']);

  pending[1].resolve({ ...existing, instances: [{ id: 'Work', name: 'Work' }] });
  await new Promise(setImmediate);
  assert.equal(elements.instanceDetail.querySelectorAll('.delete').length, 0);
  assert.equal(pending.length, 3);
  pending[2].resolve({ ...existing, instances: [] });
  await new Promise(setImmediate);
  assert.equal(elements.instanceDetail.querySelectorAll('.delete').length, 0);
});
