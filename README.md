# Claude Instance Manager

A Windows launcher for opening Claude Desktop with separate data directories.
Use the desktop interface or the `cim` command.

## Requirements

- Windows
- [Node.js 22.12 or newer and npm](https://nodejs.org/)
- Claude Desktop installed on the computer

## Installation

Once published to npm, install globally with:

```powershell
npm install -g claude-instance-manager
```

To install from a project checkout instead, open a terminal in the project
directory and run:

```powershell
npm install
npm link
```

`npm link` makes `cim` available globally for the active Node.js
installation. Keep the project directory in place: the command links to it.
If the command is not found, make sure npm's global binary directory is on
your `PATH`, or run the commands below with `node .\cli.js` instead.

## Usage

Open the desktop launcher:

```powershell
cim
```

You can also start it from the project directory with `npm start`.

To create a desktop shortcut to the launcher, run:

```powershell
cim create-shortcut
```

The shortcut points to this project and its installed Electron dependency, so
keep the project directory in place. If a different shortcut with the same
name already exists, rename or remove it before running the command.
An existing shortcut from an earlier version is renamed when it belongs to
this launcher; unrelated shortcuts are left untouched.

To remove the shortcut without deleting the app or instances:

```powershell
cim remove-shortcut
```

Only the shortcut pointing to this project is removed. If you have moved the
project since creating it, remove the old shortcut from the desktop manually.

The **Default** instance opens Claude Desktop normally, using its existing data.
Select **New Instance** (or press **Ctrl+N**), enter an instance name, and confirm. Then select
the instance in the sidebar and choose **Open Claude** to open it.
The launcher also discovers instance directories created by the CLI. Hiding an
instance only removes it from the launcher's list; it does not delete its data.
It does not stop Claude either. Add its name again to show it.
To permanently remove a separate instance and its data, close Claude for that
instance, then select **Delete** and confirm. The default instance cannot be
deleted from the launcher.

The launcher checks local Claude process information to show whether instances
are running. After the initial check, status updates quietly in the background;
the last known status remains visible while checking. Status is unavailable if
Windows or PowerShell prevents access to process details. It does not read or
display account identity.

The detail panel shows progress bars for the most recently recorded usage when Claude
has saved `plan-usage-history.json` locally. This is historical data, not a live
check, and may refer to a previously signed-in account. When available, reset
times come from locally cached Claude usage responses matched to the recorded
account, percentages, and a sample within ten minutes. They may be stale, and
the cache format may change.
Some model-specific limits are not stored in the history file. Claude may not
create the files for every instance; the launcher never reads login credentials
or requests usage from the internet.

Command-line options:

```powershell
cim open Work
cim open "My Account"
cim list
cim delete Work
cim wipe-instances
cim --help
```

`open` creates the instance directory if necessary. `list` shows existing
instance directories. **`delete` permanently removes the named instance
directory and its data.**

**`wipe-instances` permanently deletes all stopped managed instance directories**,
including hidden ones, after you type `DELETE` in an interactive terminal. It
skips running instances and protects the Default instance, including Default
data linked into a managed folder. It stops if running status cannot be checked;
some folders may already have been deleted if an error occurs. Close instances
before wiping to avoid a concurrent launch. Launcher-saved names may remain
visible after their data is deleted.

## Instance storage

Instance data is stored locally under `%APPDATA%\Claude-Profile-<name>`.
The directory prefix remains unchanged to preserve existing data.
Spaces in names are replaced with underscores in directory names.
Each instance uses its own Claude Desktop data directory; sign in separately
for each instance as needed.

The desktop launcher's saved and hidden names are stored in its local storage.
New installations start with `Personal` and `Work` suggestions, which do not
become CLI instances until opened. The launcher also shows existing instance
directories unless they have been hidden.

The launcher looks for Claude Desktop in the legacy installer location and
Windows package locations. If it cannot find the executable, check that
Claude Desktop is installed for the current Windows user.
