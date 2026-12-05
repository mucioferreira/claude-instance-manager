const fs = require('fs');
const path = require('path');
const { instancePrefix, listInstanceEntries } = require('./instances');

async function directoryIdentity(directory, root) {
  const stat = await fs.promises.lstat(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n || stat.dev === 0n) {
    throw new Error('An instance directory cannot be verified safely.');
  }
  const resolved = await fs.promises.realpath(directory);
  if (path.normalize(path.dirname(resolved)).toLowerCase() !== path.normalize(root).toLowerCase()) {
    throw new Error('An instance directory is outside the managed data directory.');
  }
  return { dev: stat.dev, ino: stat.ino };
}

async function defaultDataPaths(appData, localAppData) {
  const paths = [path.join(appData, 'Claude')];
  if (localAppData) {
    const packaged = path.join(localAppData, 'Claude-Data');
    let stat;
    try {
      stat = await fs.promises.lstat(packaged);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (stat) {
      paths.push(packaged);
      for (const name of await fs.promises.readdir(packaged)) paths.push(path.join(packaged, name));
    }
  }
  const resolved = [];
  for (const directory of paths) {
    try {
      await fs.promises.lstat(directory);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    resolved.push(await fs.promises.realpath(directory));
  }
  return resolved;
}

function containsPath(directory, target) {
  const relative = path.relative(directory.toLowerCase(), target.toLowerCase());
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function wipeInstances(appData, { checkRunning, confirm, log, localAppData }) {
  if (typeof appData !== 'string' || !path.isAbsolute(appData)) {
    throw new Error('The Windows application data directory is unavailable.');
  }
  if (localAppData && !path.isAbsolute(localAppData)) {
    throw new Error('The Windows local application data directory is unavailable.');
  }
  const root = await fs.promises.realpath(appData);
  const defaultPaths = await defaultDataPaths(appData, localAppData);
  const entries = listInstanceEntries(appData);
  const candidates = [];
  for (const entry of entries) {
    const id = entry.name.slice(instancePrefix.length);
    if (!entry.isDirectory() || !id || id.toLowerCase() === 'default') {
      log(`Skipped protected or non-directory entry: ${entry.name}`);
      continue;
    }
    const directory = path.join(appData, entry.name);
    const identity = await directoryIdentity(directory, root);
    if (defaultPaths.some(target => containsPath(path.join(root, entry.name), target))) {
      log(`Skipped instance containing Default data: ${id}`);
      continue;
    }
    candidates.push({ id, directory, identity });
  }

  if (!candidates.length) {
    log('No managed instance directories to wipe. Default was not touched.');
    return;
  }

  async function runningIds() {
    const state = await checkRunning();
    if (!state || !Array.isArray(state.instances) || !state.instances.every(id => typeof id === 'string')) {
      throw new Error('Running instance status is unavailable.');
    }
    return new Set(state.instances.map(id => id.toLowerCase()));
  }

  const running = await runningIds();
  const stopped = candidates.filter(candidate => {
    if (!running.has(candidate.id.toLowerCase())) return true;
    log(`Skipped running instance: ${candidate.id}`);
    return false;
  });
  if (!stopped.length) {
    log('No stopped managed instances to wipe. Default was not touched.');
    return;
  }

  if (await confirm(stopped.map(candidate => candidate.id)) !== true) {
    log('Wipe cancelled. No instance data was deleted.');
    return;
  }

  let deleted = 0;
  for (const candidate of stopped) {
    const currentRunning = await runningIds();
    if (currentRunning.has(candidate.id.toLowerCase())) {
      log(`Skipped running instance: ${candidate.id}`);
      continue;
    }
    const identity = await directoryIdentity(candidate.directory, root);
    if (identity.dev !== candidate.identity.dev || identity.ino !== candidate.identity.ino) {
      throw new Error(`Instance "${candidate.id}" changed after confirmation; stopped without deleting it.`);
    }
    const currentDefaultPaths = await defaultDataPaths(appData, localAppData);
    if (currentDefaultPaths.some(target => containsPath(path.join(root, path.basename(candidate.directory)), target))) {
      log(`Skipped instance containing Default data: ${candidate.id}`);
      continue;
    }
    await fs.promises.rm(candidate.directory, { recursive: true });
    deleted++;
    log(`Deleted instance data: ${candidate.id}`);
  }
  log(`Wiped ${deleted} managed instance(s). Default was not touched.`);
}

module.exports = { wipeInstances };
