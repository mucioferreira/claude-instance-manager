const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const instancePrefix = 'Claude-Profile-';

function listInstances(appData) {
  return fs.readdirSync(appData, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith(instancePrefix))
    .map(entry => {
      const id = entry.name.slice(instancePrefix.length);
      return { id, name: id.replace(/_/g, ' ') };
    });
}

function runningInstances(processes, claudePath, appData) {
  const normalize = value => path.win32.normalize(value).toLowerCase();
  const running = new Set();
  let defaultRunning = false;

  for (const process of processes) {
    if (!process.ExecutablePath || !process.CommandLine) {
      throw new Error('Some Claude process details are unavailable.');
    }
    if (normalize(process.ExecutablePath) !== normalize(claudePath)) continue;
    if (/(?:^|\s)"?--type(?:=|\s)/i.test(process.CommandLine)) continue;

    const match = process.CommandLine.match(/(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir(?:=|\s+)(?:"([^"]+)"|(\S+)))/i);
    if (!match) {
      if (/--user-data-dir/i.test(process.CommandLine)) {
        throw new Error('A Claude instance path could not be determined.');
      }
      defaultRunning = true;
      continue;
    }

    const instancePath = match[1] || match[2] || match[3];
    const directory = path.win32.dirname(instancePath);
    const name = path.win32.basename(instancePath);
    if (normalize(directory) === normalize(appData) && name.toLowerCase().startsWith(instancePrefix.toLowerCase())) {
      running.add(name.slice(instancePrefix.length).toLowerCase());
    }
  }
  return { defaultRunning, instances: [...running] };
}

async function getRunningInstances(claudePath, appData) {
  const command = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $items = @(foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name = 'claude.exe'" -ErrorAction Stop)) {
      if ($process.CommandLine -match '(?:^|\\s)"?--type(?:=|\\s)') { continue }
      $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop
      if ($owner.ReturnValue -ne 0) { throw 'Could not determine Claude process owner.' }
      if ($owner.Sid -eq $sid) { $process | Select-Object ExecutablePath, CommandLine }
    })
    ConvertTo-Json -InputObject $items -Compress
  `;
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true
  });
  return runningInstances(JSON.parse(stdout), claudePath, appData);
}

module.exports = { listInstances, runningInstances, getRunningInstances };
