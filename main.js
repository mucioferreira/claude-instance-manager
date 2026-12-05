const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const { spawn, execSync, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { listInstances, getRunningInstances } = require('./instances');
const { readUsageHistory } = require('./usage');

// Keep existing launcher data and sessions when changing the displayed name.
app.setName('claude-desktop-manager');
const userData = app.getPath('userData');
const sessionData = app.getPath('sessionData');
app.setName('Claude Instance Manager');
app.setPath('userData', userData);
app.setPath('sessionData', sessionData);


function getClaudePath() {
  const localAppData = process.env.LOCALAPPDATA || '';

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

let cachedClaudePath;
function findClaudePath() {
  if (!cachedClaudePath || !fs.existsSync(cachedClaudePath)) cachedClaudePath = getClaudePath();
  return cachedClaudePath;
}

let defaultUsageDirectory;
async function getDefaultUsageDirectory(claudePath) {
  const legacyPath = path.join(process.env.LOCALAPPDATA || '', 'AnthropicClaude', 'claude.exe');
  if (path.normalize(claudePath).toLowerCase() === path.normalize(legacyPath).toLowerCase()) {
    return path.join(process.env.APPDATA, 'Claude');
  }
  if (!defaultUsageDirectory) {
    defaultUsageDirectory = new Promise((resolve, reject) => {
      execFile('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "(Get-AppxPackage -Name 'AnthropicPBC.Claude').PackageFamilyName"
      ], { encoding: 'utf8', timeout: 10000, windowsHide: true }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    }).then(stdout => {
      const families = stdout.trim().split(/\r?\n/).filter(Boolean);
      if (families.length !== 1 || !/^[a-z0-9._-]+$/i.test(families[0])) {
        throw new Error('Could not identify the Claude package data directory.');
      }
      return path.join(process.env.LOCALAPPDATA, 'Claude-Data', families[0]);
    }).catch(error => {
      defaultUsageDirectory = undefined;
      throw error;
    });
  }
  return defaultUsageDirectory;
}

async function getUsageState(instances, claudePath, installed) {
  async function read(directory) {
    try {
      return { history: await readUsageHistory(directory), error: false };
    } catch (error) {
      console.error('Could not read local usage history:', error);
      return { history: null, error: true };
    }
  }

  let defaultUsage = { history: null, error: false };
  if (installed) {
    try {
      defaultUsage = await read(await getDefaultUsageDirectory(claudePath));
    } catch (error) {
      console.error('Could not locate default usage history:', error);
      defaultUsage = { history: null, error: true };
    }
  }
  const managed = await Promise.all(instances.map(async instance => ({
    id: instance.id.toLowerCase(),
    ...await read(path.join(process.env.APPDATA, `Claude-Profile-${instance.id}`))
  })));
  return { default: defaultUsage, managed };
}

function getInstanceDirectory(instanceId) {
  if (typeof instanceId !== 'string' || !instanceId.trim() || /[<>:"/\\|?*\x00-\x1f]/.test(instanceId) || /[. ]$/.test(instanceId)) {
    throw new Error('Enter a valid Windows instance name.');
  }
  return path.join(process.env.APPDATA, `Claude-Profile-${instanceId}`);
}

function launchClaudeInstance(instanceId) {
  const claudePath = findClaudePath();

  if (!fs.existsSync(claudePath)) {
    dialog.showErrorBox('Unable to launch Claude', `Could not locate Claude executable at: ${claudePath}`);
    return;
  }

  try {
    const args = [];
    if (instanceId !== null) {
      const instanceDir = getInstanceDirectory(instanceId);
      fs.mkdirSync(instanceDir, { recursive: true });
      args.push(`--user-data-dir=${instanceDir}`);
    }

    const child = spawn(claudePath, args, {
      detached: true,
      stdio: 'ignore'
    });
    child.on('error', (error) => {
      dialog.showErrorBox('Unable to launch Claude', error.message);
    });
    child.unref();
  } catch (error) {
    dialog.showErrorBox('Unable to launch Claude', error.message);
  }
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1000,
    height: 760,
    minWidth: 620,
    minHeight: 550,
    backgroundColor: '#f7f5f0',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js')
    }
  });
  window.loadFile(path.join(__dirname, 'index.html')).catch((error) => {
    dialog.showErrorBox('Unable to load launcher', error.message);
  });
}

ipcMain.on('launch-claude', (_event, instanceId) => {
  launchClaudeInstance(instanceId);
});

ipcMain.handle('delete-instance', async (event, instanceId) => {
  try {
    const instanceDir = getInstanceDirectory(instanceId);
    if (!fs.lstatSync(instanceDir).isDirectory()) {
      throw new Error('The instance data directory does not exist or is not a directory.');
    }

    const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
      type: 'warning',
      title: 'Delete instance',
      message: `Permanently delete "${instanceId.replace(/_/g, ' ')}"?`,
      detail: `Close Claude for this instance first. Its data in ${instanceDir} will be permanently deleted and cannot be recovered.`,
      buttons: ['Cancel', 'Delete instance'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    if (result.response !== 1) return 'cancelled';

    if (!fs.lstatSync(instanceDir).isDirectory()) {
      throw new Error('The instance data directory no longer exists or is not a directory.');
    }
    await fs.promises.rm(instanceDir, { recursive: true });
    return 'deleted';
  } catch (error) {
    dialog.showErrorBox('Unable to delete instance', error.message);
    return 'failed';
  }
});

ipcMain.handle('get-instance-state', async () => {
  const appData = process.env.APPDATA;
  const instances = listInstances(appData);
  const claudePath = findClaudePath();
  const installed = fs.existsSync(claudePath);
  const usage = await getUsageState(instances, claudePath, installed);
  if (!installed) return { instances, installed, running: null, usage };
  try {
    const running = await getRunningInstances(claudePath, appData);
    return { instances, installed, running, usage };
  } catch (error) {
    console.error('Could not check Claude running status:', error);
    return { instances, installed, running: null, usage };
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});