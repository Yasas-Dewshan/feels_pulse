# FEeLS Pulse

A lightweight Windows desktop & system-tray assignment tracker for **FEeLS** (`feels.pdn.ac.lk`, University of Peradeniya's Moodle LMS). It launches silently on Windows login, checks your dashboard once a day for upcoming assignments, and keeps a clean, draggable dark-mode to-do list with live countdowns and urgent deadline notifications right in your system tray.

---

## Features

- **System Tray Resident**: Stays alive in the Windows notification area when closed. Left-click to toggle the window; right-click -> **Exit FEeLS Pulse** to close permanently.
- **Automatic Daily Sync on Login**: Auto-starts on Windows login, syncs once per day automatically, and checks every 30 minutes for urgent deadlines.
- **Dual-Strategy Moodle Sync**: Uses Moodle's Web Service API (`login/token.php` + REST endpoints) first for fast, structured syncing and automatic submission detection, with an automatic fallback to an authenticated Moodle web session + dashboard timeline AJAX API.
- **Encrypted Credential Storage**: When **Remember my login** is enabled, credentials are encrypted exclusively via Electron's `safeStorage` (**Windows DPAPI**), tied to your Windows user account — never stored in plain text.
- **Modern Draggable Dark-Mode UI**:
  - **Interactive Stat Filters**: Click **Active**, **Urgent (<24h)**, or **New Today** to filter immediately.
  - **Time-Remaining Progress Bars**: Color-coded bars (emerald -> amber -> red) alongside live written countdowns and exact due dates.
  - **Grouping & Search**: Switch between **By Deadline** and **By Course**, search by keyword/course code, or click any course name to filter.
  - **Smart Done & Removed States**:
    - Assignments marked **Done** locally automatically move back to **Active** on resync if FEeLS still reports them as unsubmitted.
    - Deleted assignments move to the **Removed** tab, are permanently ignored on resync, and can be restored anytime.
  - **Custom Personal Tasks**: Add non-FEeLS deadlines (vivas, demos, meetings) with full progress bar and urgent reminder support.
  - **Always on Top Pin**: Pin the window in the corner of your screen while studying.
- **Windows Toast Notifications**: Alerts you when new assignments appear or when an unsubmitted deadline drops below your urgent threshold (default: 24 hours).

---

## Security & Privacy

- **Zero Telemetry / Third-Party Servers**: The app communicates only with your configured FEeLS Moodle URL (`https://feels.pdn.ac.lk`).
- **Windows DPAPI Encryption**: Saved credentials are encrypted with OS-level DPAPI (`safeStorage.encryptString`) and stored locally in `%APPDATA%\feels-pulse\feels-pulse-data.json`. The app refuses to store credentials if OS encryption is unavailable.
- **Hardened Electron Renderer**: Runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a strict Content Security Policy (`connect-src 'none'`), and blocked external navigations/popups.
- **Safe Token & Cookie Handling**: Moodle Web Service tokens are sent via HTTP `POST` bodies (never URL query strings), and session cookies are strictly scoped to the origin hostname.

---

## Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) v18 or later (Windows 10/11)

### Run in Development
```powershell
git clone https://github.com/<your-username>/feels-pulse.git
cd feels-pulse
npm install
npm start
```

### Build Windows Installer (`.exe`)
```powershell
npm run build
```
The NSIS installer (`FEeLS Pulse Setup 1.0.0.exe`) and portable unpacked build (`win-unpacked\FEeLS Pulse.exe`) are generated in the `dist/` folder.

---

## Project Structure

```text
├── package.json              # App metadata, scripts & electron-builder config
├── src/
│   ├── main.js               # Electron main process, tray, IPC, auto-start & scheduler
│   ├── preload.js            # Context-isolated IPC bridge
│   ├── feelsClient.js        # Dual-strategy Moodle API / web-session sync client
│   ├── storage.js            # Local JSON store + Windows DPAPI credential encryption
│   ├── icon.js               # Procedural PNG tray/window icon generator
│   └── renderer/
│       ├── index.html        # App shell, modals & strict CSP
│       ├── styles.css        # Modern dark-mode glass UI styling
│       └── app.js            # UI state, countdowns, progress bars & filters
└── .gitignore
```

---

## License

MIT
