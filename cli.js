#!/usr/bin/env node

const { spawn, execSync, execFileSync } = require('child_process');
const electron = require('electron');
const path = require('path');
const fs = require('fs');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const readline = require('readline/promises');
const { getAllRunningManagedInstances } = require('./instances');
const { wipeInstances } = require('./wipe');

const appData = process.env.APPDATA;

function getClaudePath() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';

  // 1. Check legacy installer path
  const legacyPath = path.join(localAppData, 'AnthropicClaude', 'claude.exe');
  if (fs.existsSync(legacyPath)) return legacyPath;

  // 2. Check standard Windows AppX / MSIX package installation paths
  const packagesDir = path.join(localAppData, 'Packages');
  if (fs.existsSync(packagesDir)) {
    try {
      const packageFolders = fs.readdirSync(packagesDir);
      const claudePkg = packageFolders.find(f => f.startsWith('Claude_') || f.includes('Anthropic'));
      if (claudePkg) {
        // Search inside the package directory for the executable
        const pkgAppPath = path.join(packagesDir, claudePkg, 'app', 'claude.exe');
        if (fs.existsSync(pkgAppPath)) return pkgAppPath;
      }
    } catch (e) {
      // Ignore directory read errors
    }
  }

  // 3. Fallback: Query Windows Registry / PowerShell for installed AppX package location
  try {
    const psCommand = 'powershell -Command "(Get-AppxPackage *Claude*).InstallLocation"';
    const installLoc = execSync(psCommand, { encoding: 'utf8' }).trim();
    if (installLoc) {
      const exeInPkg = path.join(installLoc, 'Claude.exe');
      if (fs.existsSync(exeInPkg)) return exeInPkg;

      const exeInAppFolder = path.join(installLoc, 'app', 'claude.exe');
      if (fs.existsSync(exeInAppFolder)) return exeInAppFolder;
    }
  } catch (e) {
    // Powershell lookup failed
  }

  // Fallback default
  return legacyPath;
}

// Helper to get stored instance folder paths
function getInstances() {
  if (!fs.existsSync(appData)) return [];
  const files = fs.readdirSync(appData);
  return files
    .filter(file => file.startsWith('Claude-Profile-'))
    .map(file => file.replace('Claude-Profile-', '').replace(/_/g, ' '));
}

yargs(hideBin(process.argv))
  .scriptName('cim')
  .usage('$0 [command] [options]')
  
  // Command: List all accounts
  .command('list', 'List all existing Claude instances', {}, () => {
    const instances = getInstances();
    if (instances.length === 0) {
      console.log('No instances found.');
    } else {
      console.log('\nExisting Claude Instances:');
      instances.forEach(instance => console.log(`  • ${instance}`));
      console.log('');
    }
  })

  // Command: Open an instance directly
  .command('open <name>', 'Launch a specific Claude instance', (yargs) => {
    yargs.positional('name', { describe: 'Instance name to launch', type: 'string' });
  }, (argv) => {
    launchInstance(argv.name);
  })

  // Command: Delete an account's data folder
  .command('delete <name>', 'Delete data folder for an instance', (yargs) => {
    yargs.positional('name', { describe: 'Instance name to delete', type: 'string' });
  }, (argv) => {
    const safeName = argv.name.replace(/\s+/g, '_');
    const instanceDir = path.join(appData, `Claude-Profile-${safeName}`);
    if (fs.existsSync(instanceDir)) {
      fs.rmSync(instanceDir, { recursive: true, force: true });
      console.log(`Instance "${argv.name}" successfully deleted.`);
    } else {
      console.log(`Instance "${argv.name}" not found.`);
    }
  })

  .command('wipe-instances', 'Permanently delete stopped managed instance data', {}, () => {
    return runWipe().catch(error => {
      console.error(`Error: Could not wipe instances: ${error.message}`);
      process.exitCode = 1;
    });
  })

  .command('create-shortcut', 'Create a desktop shortcut for the manager', {}, () => {
    manageShortcut('create');
  })

  .command('remove-shortcut', 'Remove the manager desktop shortcut', {}, () => {
    manageShortcut('remove');
  })

  // Default behavior (No subcommands passed) -> Open GUI
  .command('$0', 'Open Claude Instance Manager', {}, (argv) => {
    // Prevent opening GUI if --help or --version flags were passed
    if (argv.help || argv.version) return;

    const child = spawn(electron, [path.join(__dirname, 'main.js')], {
      detached: true,
      stdio: 'ignore'
    });
    child.on('error', (error) => {
      console.error(`Error: Could not start the manager: ${error.message}`);
      process.exitCode = 1;
    });
    child.on('spawn', () => child.unref());
  })

  .help('h')
  .alias('h', 'help')
  .parse();

async function runWipe() {
  if (process.platform !== 'win32') throw new Error('Wiping instances is only supported on Windows.');
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('An interactive terminal is required to confirm the wipe.');
  }
  if (!process.env.LOCALAPPDATA || !path.isAbsolute(process.env.LOCALAPPDATA)) {
    throw new Error('The Windows local application data directory is unavailable.');
  }
  await wipeInstances(appData, {
    localAppData: process.env.LOCALAPPDATA,
    checkRunning: () => getAllRunningManagedInstances(appData),
    log: message => console.log(message),
    confirm: async instances => {
      console.log(`These instance directories will be permanently deleted: ${instances.join(', ')}`);
      console.log('The Default instance will not be touched. Running instances are skipped.');
      const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        return (await prompt.question('Type DELETE to confirm: ')) === 'DELETE';
      } finally {
        prompt.close();
      }
    }
  });
}

function manageShortcut(action) {
  if (process.platform !== 'win32') {
    console.error('Error: Desktop shortcuts are only supported on Windows.');
    process.exitCode = 1;
    return;
  }
  if (action === 'create' && !fs.existsSync(electron)) {
    console.error(`Error: Electron executable not found at: ${electron}`);
    process.exitCode = 1;
    return;
  }

  const command = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $desktop = [Environment]::GetFolderPath('Desktop')
    if (-not $desktop -or -not (Test-Path -LiteralPath $desktop -PathType Container)) {
      throw 'Could not find the current user''s Desktop folder.'
    }
    $shortcutPath = Join-Path $desktop 'Claude Instance Manager.lnk'
    $legacyPath = Join-Path $desktop 'Claude Desktop Manager.lnk'
    $arguments = '"' + $env:CLAUDE_INSTANCE_MANAGER_MAIN + '"'
    $shell = New-Object -ComObject WScript.Shell
    function Test-ManagerShortcut($file) {
      $existing = $shell.CreateShortcut($file)
      return ($existing.TargetPath -eq $env:CLAUDE_INSTANCE_MANAGER_ELECTRON -and
              $existing.Arguments -eq $arguments -and
              $existing.WorkingDirectory -eq $env:CLAUDE_INSTANCE_MANAGER_DIRECTORY)
    }

    if (Test-Path -LiteralPath $shortcutPath) {
      if (-not (Test-ManagerShortcut $shortcutPath)) {
        throw "A different shortcut exists at $shortcutPath. It was not changed."
      }
    }
    $legacyOwned = (Test-Path -LiteralPath $legacyPath) -and (Test-ManagerShortcut $legacyPath)
    if ($env:CLAUDE_INSTANCE_MANAGER_SHORTCUT_ACTION -eq 'remove') {
      $removed = $false
      foreach ($file in @($shortcutPath, $legacyPath)) {
        if ((Test-Path -LiteralPath $file) -and (Test-ManagerShortcut $file)) {
          Remove-Item -LiteralPath $file
          Write-Output "Removed shortcut: $file"
          $removed = $true
        }
      }
      if (-not $removed) { Write-Output "Shortcut not found: $shortcutPath" }
      if ((Test-Path -LiteralPath $legacyPath) -and -not $legacyOwned) {
        Write-Output 'A different legacy shortcut was not changed.'
      }
      exit 0
    }
    if (Test-Path -LiteralPath $shortcutPath) {
      if ($legacyOwned) {
        Remove-Item -LiteralPath $legacyPath
        Write-Output 'Removed the previous launcher shortcut.'
      }
      Write-Output "Shortcut already exists: $shortcutPath"
      exit 0
    }
    if ($legacyOwned) {
      Move-Item -LiteralPath $legacyPath -Destination $shortcutPath
      $shortcut = $shell.CreateShortcut($shortcutPath)
      $shortcut.Description = 'Open Claude Instance Manager'
      $shortcut.Save()
      Write-Output "Updated shortcut: $shortcutPath"
      exit 0
    }
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $env:CLAUDE_INSTANCE_MANAGER_ELECTRON
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = $env:CLAUDE_INSTANCE_MANAGER_DIRECTORY
    $shortcut.Description = 'Open Claude Instance Manager'
    $shortcut.Save()
    Write-Output "Created shortcut: $shortcutPath"
  `;

  try {
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        CLAUDE_INSTANCE_MANAGER_ELECTRON: electron,
        CLAUDE_INSTANCE_MANAGER_MAIN: path.join(__dirname, 'main.js'),
        CLAUDE_INSTANCE_MANAGER_DIRECTORY: __dirname,
        CLAUDE_INSTANCE_MANAGER_SHORTCUT_ACTION: action
      }
    });
    console.log(output.trim());
  } catch (error) {
    console.error(`Error: Could not ${action} desktop shortcut: ${error.stderr ? error.stderr.trim() : error.message}`);
    process.exitCode = 1;
  }
}

function launchInstance(accountName) {
  const safeName = accountName.replace(/\s+/g, '_');
  const instanceDir = path.join(appData, `Claude-Profile-${safeName}`);
  const claudePath = getClaudePath();

  if (!fs.existsSync(claudePath)) {
    console.error(`Error: Could not locate Claude executable at: ${claudePath}`);
    process.exitCode = 1;
    return;
  }

  if (!fs.existsSync(instanceDir)) {
    fs.mkdirSync(instanceDir, { recursive: true });
  }

  const child = spawn(claudePath, [`--user-data-dir=${instanceDir}`], {
    detached: true,
    stdio: 'ignore'
  });
  child.on('error', (error) => {
    console.error(`Error: Could not launch Claude: ${error.message}`);
    process.exitCode = 1;
  });
  child.on('spawn', () => {
    child.unref();
    console.log(`Launched Claude Desktop instance for "${accountName}".`);
  });
}