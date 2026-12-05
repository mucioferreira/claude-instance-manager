const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const instancePrefix = 'Claude-Profile-';

function listInstanceEntries(appData) {
  return fs.readdirSync(appData, { withFileTypes: true })
    .filter(entry => entry.name.toLowerCase().startsWith(instancePrefix.toLowerCase()));
}

function listInstances(appData) {
  return listInstanceEntries(appData)
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const id = entry.name.slice(instancePrefix.length);
      return { id, name: id.replace(/_/g, ' ') };
    });
}

function runningInstances(processes, claudePath, appData, options = {}) {
  const normalize = value => path.win32.normalize(value).toLowerCase();
  const running = new Set();
  let defaultRunning = false;

  for (const process of processes) {
    if (!process.ExecutablePath || !process.CommandLine) {
      throw new Error('Some Claude process details are unavailable.');
    }
    if (!options.allExecutables && normalize(process.ExecutablePath) !== normalize(claudePath)) continue;
    if (/(?:^|\s)"?--type(?:=|\s)/i.test(process.CommandLine)) continue;

    const match = process.CommandLine.match(/(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir(?:=|\s+)(?:"([^"]+)"|(\S+)))/i);
    if (!match) {
      if (/--user-data-dir/i.test(process.CommandLine)) {
        throw new Error('A Claude instance path could not be determined.');
      }
      defaultRunning = true;
      continue;
    }

    let instancePath = match[1] || match[2] || match[3];
    if (options.allExecutables && !path.win32.isAbsolute(instancePath)) {
      throw new Error('A Claude instance uses a relative data directory; its running status cannot be determined safely.');
    }
    const paths = options.resolveInstancePath ? [instancePath, options.resolveInstancePath(instancePath)] : [instancePath];
    const roots = options.originalAppData ? [appData, options.originalAppData] : [appData];
    for (const root of roots) {
      for (const dataPath of paths) {
        const relative = path.win32.relative(normalize(root), normalize(dataPath));
        const [name] = relative.split(path.win32.sep);
        if (name && name !== '..' && !path.win32.isAbsolute(relative) &&
            name.startsWith(instancePrefix.toLowerCase()) &&
            (options.allExecutables || !relative.includes(path.win32.sep))) {
          running.add(name.slice(instancePrefix.length));
        }
      }
    }
  }
  return { defaultRunning, instances: [...running] };
}

async function getClaudeProcesses(allUsers) {
  const ownerFilter = allUsers ? '' : `
      $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop
      if ($owner.ReturnValue -ne 0) { throw 'Could not determine Claude process owner.' }
      if ($owner.Sid -ne $sid) { continue }
  `;
  const command = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $items = @(foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name = 'claude.exe'" -ErrorAction Stop)) {
      if ($process.CommandLine -match '(?:^|\\s)"?--type(?:=|\\s)') { continue }
      ${ownerFilter}
      $process | Select-Object ExecutablePath, CommandLine
    })
    ConvertTo-Json -InputObject $items -Compress
  `;
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true
  });
  return JSON.parse(stdout);
}

async function getRunningInstances(claudePath, appData) {
  return runningInstances(await getClaudeProcesses(false), claudePath, appData);
}

async function getAllRunningManagedInstances(appData) {
  const root = await fs.promises.realpath(appData);
  return runningInstances(await getClaudeProcesses(true), null, root, {
    allExecutables: true,
    originalAppData: appData,
    resolveInstancePath: directory => fs.realpathSync(directory)
  });
}

module.exports = { instancePrefix, listInstanceEntries, listInstances, runningInstances, getRunningInstances, getAllRunningManagedInstances };
