const path = require('path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  Notification,
  ipcMain,
  shell,
} = require('electron');
const { Storage } = require('./storage');
const { syncFeels } = require('./feelsClient');
const { syncGmail } = require('./emailClient');
const { createTrayIcon } = require('./icon');

// Ensure single instance
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let tray = null;
let storage = null;
let isQuitting = false;
let isSyncing = false;
let sessionCredentials = null; // used when user unchecks "Remember my login"
let backgroundTimer = null;

function formatRemainingShort(dueTimestamp) {
  const diffSec = dueTimestamp - Math.floor(Date.now() / 1000);
  if (diffSec <= 0) return 'Overdue';
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remH = hours % 24;
    return `${days}d ${remH}h left`;
  }
  if (hours > 0) return `${hours}h ${mins}m left`;
  return `${mins}m left`;
}

function getActiveCredentials() {
  return sessionCredentials || storage.getCredentials();
}

function getFullState() {
  const settings = storage.getSettings();
  const creds = getActiveCredentials();
  const gmailCreds = storage.getGmailCredentials();
  return {
    assignments: storage.getAssignments(),
    notices: storage.getNotices(),
    settings,
    hasCredentials: Boolean(creds),
    isRemembered: storage.hasCredentials(),
    username: creds ? creds.username : '',
    hasGmailCredentials: Boolean(gmailCreds),
    gmailEmail: gmailCreds ? gmailCreds.email : '',
    isSyncing,
  };
}

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state-updated', getFullState());
  }
  updateTrayAppearance();
}

function updateTrayAppearance() {
  if (!tray) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const urgentThresholdSec = (storage.getSettings().urgentHours || 24) * 3600;
  const assignments = storage.getAssignments();

  const active = assignments.filter((a) => !a.removed && !a.submitted && !a.manuallyDone);
  const urgent = active.filter(
    (a) => a.dueTimestamp && a.dueTimestamp - nowSec > 0 && a.dueTimestamp - nowSec <= urgentThresholdSec
  );

  tray.setImage(createTrayIcon(urgent.length > 0));
  const tooltip =
    urgent.length > 0
      ? `FEeLS Pulse — ${urgent.length} urgent, ${active.length} active`
      : `FEeLS Pulse — ${active.length} active assignment${active.length === 1 ? '' : 's'}`;
  tray.setToolTip(tooltip);
}

function showNotification(title, body) {
  if (!Notification.isSupported()) return;
  const notif = new Notification({
    title,
    body,
    icon: createTrayIcon(false),
  });
  notif.on('click', () => {
    showMainWindow();
  });
  notif.show();
}

function dispatchDeadlineAlerts(alerts, shouldAutoPopup) {
  const stageTitles = [
    { key: '1h', title: 'FINAL CALL (< 1h left!)' },
    { key: '6h', title: 'Deadline in < 6 Hours' },
    { key: 'urgent', title: 'Urgent Deadline Approaching' },
  ];

  for (const { key, title } of stageTitles) {
    const list = alerts && alerts[key];
    if (list && list.length > 0) {
      const preview = list
        .slice(0, 2)
        .map((a) => `• ${a.title} (${formatRemainingShort(a.dueTimestamp)})`)
        .join('\n');
      const extra = list.length > 2 ? `\n+${list.length - 2} more` : '';
      showNotification(title, `${preview}${extra}`);
    }
  }

  if (shouldAutoPopup) {
    showMainWindow();
  }
}

async function performSync({ notify = true } = {}) {
  if (isSyncing) return { ok: false, error: 'Sync already in progress.' };
  const creds = getActiveCredentials();
  const gmailCreds = storage.getGmailCredentials();
  if (!creds && !gmailCreds) {
    return { ok: false, error: 'Please sign in with your FEeLS or Gmail credentials first.' };
  }

  isSyncing = true;
  broadcastState();

  const errors = [];
  let totalCount = 0;
  const allNewAssignments = [];
  const mergedAlerts = { '1h': [], '6h': [], urgent: [] };
  let triggerAutoPopup = false;

  // 1. Sync FEeLS Dashboard
  if (creds) {
    try {
      const result = await syncFeels(creds);
      const { newAssignments, alerts, shouldAutoPopup } = storage.mergeSyncedAssignments(
        result.assignments
      );
      totalCount += result.assignments.length;
      allNewAssignments.push(...newAssignments);
      mergedAlerts['1h'].push(...alerts['1h']);
      mergedAlerts['6h'].push(...alerts['6h']);
      mergedAlerts.urgent.push(...alerts.urgent);
      if (shouldAutoPopup) triggerAutoPopup = true;
    } catch (err) {
      errors.push(err.message);
    }
  }

  // 2. Sync Gmail (Perusall, FEeLS reminders, confirmations, Notices)
  if (gmailCreds) {
    try {
      const emailRes = await syncGmail(gmailCreds);
      const { newAssignments, alerts, shouldAutoPopup } = storage.mergeEmailSync(emailRes);
      totalCount += emailRes.assignments.length;
      allNewAssignments.push(...newAssignments);
      mergedAlerts['1h'].push(...alerts['1h']);
      mergedAlerts['6h'].push(...alerts['6h']);
      mergedAlerts.urgent.push(...alerts.urgent);
      if (shouldAutoPopup) triggerAutoPopup = true;
    } catch (err) {
      errors.push(err.message);
    }
  }

  if (notify) {
    if (allNewAssignments.length > 0) {
      const preview = allNewAssignments
        .slice(0, 2)
        .map((a) => `• ${a.title} (${formatRemainingShort(a.dueTimestamp)})`)
        .join('\n');
      const extra = allNewAssignments.length > 2 ? `\n+${allNewAssignments.length - 2} more` : '';
      showNotification(
        `${allNewAssignments.length} New Assignment${allNewAssignments.length > 1 ? 's' : ''}`,
        `${preview}${extra}`
      );
    }
    dispatchDeadlineAlerts(mergedAlerts, triggerAutoPopup);
  }

  isSyncing = false;
  storage.updateSettings({
    lastSyncError: errors.length > 0 ? errors.join(' | ') : null,
  });
  broadcastState();

  if (errors.length > 0 && totalCount === 0) {
    return { ok: false, error: errors.join(' | ') };
  }
  return { ok: true, count: totalCount, error: errors.length > 0 ? errors.join(' | ') : null };
}

function showMainWindow() {
  if (!mainWindow) {
    createWindow();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function toggleMainWindow() {
  if (!mainWindow) {
    createWindow();
    mainWindow.show();
    return;
  }
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    showMainWindow();
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 440,
    height: 640,
    minWidth: 360,
    minHeight: 460,
    frame: false,
    transparent: false,
    roundedCorners: true,
    backgroundColor: '#0d121e',
    hasShadow: true,
    resizable: true,
    alwaysOnTop: Boolean(storage && storage.getSettings().alwaysOnTop),
    show: false,
    skipTaskbar: false,
    icon: createTrayIcon(false),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Block unexpected navigations or popups inside the Electron window
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  // Closing the window hides it to the tray unless user explicitly chose Exit
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  tray = new Tray(createTrayIcon(false));
  tray.setToolTip('FEeLS Pulse');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open FEeLS Pulse',
      click: () => showMainWindow(),
    },
    {
      label: 'Sync Now',
      click: () => performSync({ notify: true }),
    },
    { type: 'separator' },
    {
      label: 'Exit FEeLS Pulse',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', () => toggleMainWindow());
  updateTrayAppearance();
}

function applyAutoStart(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      args: ['--hidden'],
    });
  } catch (err) {
    console.error('Failed to update login item settings:', err);
  }
}

function registerIpc() {
  ipcMain.handle('get-state', () => getFullState());

  ipcMain.handle('sync-now', async () => performSync({ notify: true }));

  ipcMain.handle('save-credentials', async (_event, creds) => {
    const { baseUrl, username, password, remember } = creds;
    if (remember) {
      sessionCredentials = null;
      storage.saveCredentials({ baseUrl, username, password });
    } else {
      storage.clearCredentials();
      if (baseUrl) storage.updateSettings({ baseUrl: baseUrl.replace(/\/+$/, '') });
      sessionCredentials = {
        baseUrl: (baseUrl || 'https://feels.pdn.ac.lk').replace(/\/+$/, ''),
        username,
        password,
      };
    }
    const res = await performSync({ notify: false });
    return res;
  });

  ipcMain.handle('clear-credentials', () => {
    sessionCredentials = null;
    storage.clearCredentials();
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('save-gmail-credentials', async (_event, { email, appPassword }) => {
    storage.saveGmailCredentials({ email, appPassword });
    const res = await performSync({ notify: false });
    return res;
  });

  ipcMain.handle('clear-gmail-credentials', () => {
    storage.clearGmailCredentials();
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('dismiss-notice', (_event, id) => {
    storage.dismissNotice(id);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('update-settings', (_event, partial) => {
    const allowed = {};
    if (typeof partial.autoStart === 'boolean') allowed.autoStart = partial.autoStart;
    if (typeof partial.alwaysOnTop === 'boolean') allowed.alwaysOnTop = partial.alwaysOnTop;
    if (typeof partial.urgentHours === 'number' && Number.isFinite(partial.urgentHours)) {
      allowed.urgentHours = Math.max(1, Math.min(168, Math.round(partial.urgentHours)));
    }
    if (
      typeof partial.checkIntervalMinutes === 'number' &&
      Number.isFinite(partial.checkIntervalMinutes)
    ) {
      allowed.checkIntervalMinutes = Math.max(
        1,
        Math.min(1440, Math.round(partial.checkIntervalMinutes))
      );
    }
    const updated = storage.updateSettings(allowed);
    if (typeof allowed.autoStart === 'boolean') {
      applyAutoStart(allowed.autoStart);
    }
    if (typeof allowed.checkIntervalMinutes === 'number') {
      startBackgroundTimer();
    }
    broadcastState();
    return updated;
  });

  ipcMain.handle('toggle-done', (_event, id) => {
    storage.toggleManualDone(id);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('set-removed', (_event, { id, removed }) => {
    storage.setRemoved(id, removed);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('add-custom-task', (_event, task) => {
    const created = storage.addCustomTask(task);
    broadcastState();
    return { ok: true, task: created };
  });

  ipcMain.handle('toggle-always-on-top', () => {
    const next = !storage.getSettings().alwaysOnTop;
    storage.updateSettings({ alwaysOnTop: next });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(next);
    }
    broadcastState();
    return { alwaysOnTop: next };
  });

  ipcMain.handle('open-external', (_event, url) => {
    if (url && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
  });

  ipcMain.handle('hide-window', () => {
    if (mainWindow) mainWindow.hide();
  });

  ipcMain.handle('quit-app', () => {
    isQuitting = true;
    app.quit();
  });
}

function startBackgroundTimer() {
  if (backgroundTimer) {
    clearInterval(backgroundTimer);
  }
  const mins = Math.max(1, storage.getSettings().checkIntervalMinutes || 10);
  backgroundTimer = setInterval(() => {
    if (storage.hasCredentials() && !storage.hasSyncedToday()) {
      performSync({ notify: true });
    } else {
      const { alerts, shouldAutoPopup } = storage.checkDeadlineAlerts();
      const hasAlerts =
        alerts['1h'].length > 0 || alerts['6h'].length > 0 || alerts.urgent.length > 0;
      if (hasAlerts || shouldAutoPopup) {
        dispatchDeadlineAlerts(alerts, shouldAutoPopup);
        broadcastState();
      } else {
        updateTrayAppearance();
      }
    }
  }, mins * 60 * 1000);
}

app.on('second-instance', () => {
  showMainWindow();
});

app.whenReady().then(() => {
  app.setAppUserModelId('com.feels.pulse');
  storage = new Storage();

  createWindow();
  createTray();
  registerIpc();

  const settings = storage.getSettings();
  applyAutoStart(settings.autoStart);

  const launchedHidden = process.argv.includes('--hidden');
  if (!launchedHidden) {
    showMainWindow();
  }

  // Once-a-day automatic sync on startup
  if (storage.hasCredentials() && !storage.hasSyncedToday()) {
    performSync({ notify: true });
  }

  startBackgroundTimer();
});

app.on('window-all-closed', (event) => {
  // Keep alive in system tray on Windows
  event.preventDefault();
});
