const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const DEFAULT_DATA = {
  settings: {
    baseUrl: 'https://feels.pdn.ac.lk',
    autoStart: true,
    alwaysOnTop: false,
    urgentHours: 24,
    lastSyncDate: null,
    lastSyncTime: null,
    lastSyncError: null,
  },
  credentials: null, // { encrypted: true, data: base64 } or plain fallback if safeStorage unavailable
  assignments: {},   // keyed by assignment id
};

function getDataPath() {
  return path.join(app.getPath('userData'), 'feels-pulse-data.json');
}

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

class Storage {
  constructor() {
    this.data = this._load();
  }

  _load() {
    const filePath = getDataPath();
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        return {
          ...DEFAULT_DATA,
          ...parsed,
          settings: { ...DEFAULT_DATA.settings, ...(parsed.settings || {}) },
          assignments: parsed.assignments || {},
        };
      }
    } catch (err) {
      console.error('Failed to load storage:', err);
    }
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }

  _save() {
    const filePath = getDataPath();
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to save storage:', err);
    }
  }

  getSettings() {
    return { ...this.data.settings };
  }

  updateSettings(partial) {
    this.data.settings = { ...this.data.settings, ...partial };
    this._save();
    return this.getSettings();
  }

  hasCredentials() {
    return Boolean(this.data.credentials);
  }

  saveCredentials({ username, password, baseUrl }) {
    if (baseUrl) {
      this.data.settings.baseUrl = baseUrl.replace(/\/+$/, '');
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS encryption (Windows DPAPI) is unavailable; refusing to store credentials unencrypted.');
    }
    const payload = JSON.stringify({ username, password });
    const encrypted = safeStorage.encryptString(payload);
    this.data.credentials = {
      encrypted: true,
      data: encrypted.toString('base64'),
    };
    this._save();
  }

  getCredentials() {
    if (!this.data.credentials || !this.data.credentials.encrypted) return null;
    try {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const buf = Buffer.from(this.data.credentials.data, 'base64');
      const jsonStr = safeStorage.decryptString(buf);
      const parsed = JSON.parse(jsonStr);
      return {
        username: parsed.username,
        password: parsed.password,
        baseUrl: this.data.settings.baseUrl || 'https://feels.pdn.ac.lk',
      };
    } catch (err) {
      console.error('Failed to decrypt credentials:', err);
      return null;
    }
  }

  clearCredentials() {
    this.data.credentials = null;
    this._save();
  }

  getAssignments() {
    const today = getTodayDateString();
    return Object.values(this.data.assignments)
      .map((item) => ({
        ...item,
        isNewToday: item.firstSeenDate === today,
      }))
      .sort((a, b) => (a.dueTimestamp || Infinity) - (b.dueTimestamp || Infinity));
  }

  /**
   * Merges freshly fetched assignments into local storage.
   * Returns { newAssignments, newlyUrgent, allAssignments }
   */
  mergeSyncedAssignments(fetchedList) {
    const today = getTodayDateString();
    const nowSec = Math.floor(Date.now() / 1000);
    const urgentThresholdSec = (this.data.settings.urgentHours || 24) * 3600;

    const newAssignments = [];
    const newlyUrgent = [];

    for (const item of fetchedList) {
      const id = String(item.id);
      const existing = this.data.assignments[id];

      if (!existing) {
        const record = {
          id,
          title: item.title,
          courseName: item.courseName || 'General',
          courseShortName: item.courseShortName || '',
          dueTimestamp: item.dueTimestamp,
          url: item.url || '',
          moduleType: item.moduleType || 'assign',
          submitted: Boolean(item.submitted),
          manuallyDone: false,
          removed: false,
          firstSeenDate: today,
          firstSeenAt: nowSec,
          notifiedUrgent: false,
          lastUpdated: nowSec,
        };
        this.data.assignments[id] = record;
        newAssignments.push(record);
      } else {
        // If user removed this assignment, do not resurface or overwrite it
        if (existing.removed) {
          continue;
        }
        existing.title = item.title;
        existing.courseName = item.courseName || existing.courseName;
        existing.courseShortName = item.courseShortName || existing.courseShortName;
        existing.dueTimestamp = item.dueTimestamp;
        existing.url = item.url || existing.url;
        existing.moduleType = item.moduleType || existing.moduleType;
        if (typeof item.submitted === 'boolean') {
          existing.submitted = item.submitted;
          // If FEeLS still reports this assignment as unsubmitted, move it back to Active
          if (!item.submitted && existing.manuallyDone) {
            existing.manuallyDone = false;
          }
        }
        if (!existing.firstSeenAt) {
          existing.firstSeenAt = nowSec;
        }
        existing.lastUpdated = nowSec;
      }

      const current = this.data.assignments[id];
      const remaining = (current.dueTimestamp || 0) - nowSec;
      if (
        !current.removed &&
        !current.submitted &&
        !current.manuallyDone &&
        !current.notifiedUrgent &&
        remaining > 0 &&
        remaining <= urgentThresholdSec
      ) {
        current.notifiedUrgent = true;
        newlyUrgent.push(current);
      }
    }

    this.data.settings.lastSyncDate = today;
    this.data.settings.lastSyncTime = Date.now();
    this.data.settings.lastSyncError = null;
    this._save();

    return {
      newAssignments,
      newlyUrgent,
      allAssignments: this.getAssignments(),
    };
  }

  toggleManualDone(id) {
    const record = this.data.assignments[String(id)];
    if (!record) return null;
    record.manuallyDone = !record.manuallyDone;
    this._save();
    return record;
  }

  setRemoved(id, removed) {
    const record = this.data.assignments[String(id)];
    if (!record) return null;
    record.removed = Boolean(removed);
    this._save();
    return record;
  }

  addCustomTask({ title, courseName, dueTimestamp }) {
    const today = getTodayDateString();
    const nowSec = Math.floor(Date.now() / 1000);
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      id,
      title: title.trim(),
      courseName: (courseName || 'Personal').trim() || 'Personal',
      courseShortName: '',
      dueTimestamp: Number(dueTimestamp),
      url: '',
      moduleType: 'custom',
      isCustom: true,
      submitted: false,
      manuallyDone: false,
      removed: false,
      firstSeenDate: today,
      firstSeenAt: nowSec,
      notifiedUrgent: false,
      lastUpdated: nowSec,
    };
    this.data.assignments[id] = record;
    this._save();
    return record;
  }

  checkUrgentPending() {
    const nowSec = Math.floor(Date.now() / 1000);
    const urgentThresholdSec = (this.data.settings.urgentHours || 24) * 3600;
    const newlyUrgent = [];

    for (const record of Object.values(this.data.assignments)) {
      const remaining = (record.dueTimestamp || 0) - nowSec;
      if (
        !record.removed &&
        !record.submitted &&
        !record.manuallyDone &&
        !record.notifiedUrgent &&
        remaining > 0 &&
        remaining <= urgentThresholdSec
      ) {
        record.notifiedUrgent = true;
        newlyUrgent.push(record);
      }
    }

    if (newlyUrgent.length > 0) {
      this._save();
    }
    return newlyUrgent;
  }

  hasSyncedToday() {
    return this.data.settings.lastSyncDate === getTodayDateString();
  }
}

module.exports = { Storage, getTodayDateString };
