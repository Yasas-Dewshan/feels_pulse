const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const DEFAULT_DATA = {
  settings: {
    baseUrl: 'https://feels.pdn.ac.lk',
    autoStart: true,
    alwaysOnTop: false,
    urgentHours: 24,
    checkIntervalMinutes: 10,
    emailLookbackDays: 14,
    lastSyncDate: null,
    lastSyncTime: null,
    lastSyncError: null,
  },
  credentials: null,      // { encrypted: true, data: base64 }
  gmailCredentials: null, // { encrypted: true, data: base64 }
  assignments: {},        // keyed by assignment id
  notices: {},            // keyed by notice id
};

function normalizeForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\[deadline:[^\]]*\]/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractPrimaryCourseCode(str) {
  const m = String(str || '').match(/\b(CO\s*\d{3,4})\b/i);
  return m ? m[1].replace(/\s+/g, '').toUpperCase() : '';
}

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
          notices: parsed.notices || {},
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

  hasGmailCredentials() {
    return Boolean(this.data.gmailCredentials && this.data.gmailCredentials.encrypted);
  }

  saveGmailCredentials({ email, appPassword }) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS encryption (Windows DPAPI) is unavailable; refusing to store Gmail credentials unencrypted.');
    }
    const payload = JSON.stringify({ email: email.trim(), appPassword: appPassword.replace(/\s+/g, '') });
    const encrypted = safeStorage.encryptString(payload);
    this.data.gmailCredentials = {
      encrypted: true,
      data: encrypted.toString('base64'),
    };
    this._save();
  }

  getGmailCredentials() {
    if (!this.data.gmailCredentials || !this.data.gmailCredentials.encrypted) return null;
    try {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const buf = Buffer.from(this.data.gmailCredentials.data, 'base64');
      const jsonStr = safeStorage.decryptString(buf);
      const parsed = JSON.parse(jsonStr);
      return {
        email: parsed.email,
        appPassword: parsed.appPassword,
        lookbackDays: this.data.settings.emailLookbackDays || 14,
      };
    } catch (err) {
      console.error('Failed to decrypt Gmail credentials:', err);
      return null;
    }
  }

  clearGmailCredentials() {
    this.data.gmailCredentials = null;
    this._save();
  }

  getNotices() {
    const nowSec = Math.floor(Date.now() / 1000);
    return Object.values(this.data.notices || {})
      .filter((n) => !n.dismissed && (!n.expiresAt || n.expiresAt > nowSec))
      .sort((a, b) => (b.sentTimestamp || 0) - (a.sentTimestamp || 0));
  }

  dismissNotice(id) {
    const notice = this.data.notices && this.data.notices[String(id)];
    if (!notice) return null;
    notice.dismissed = true;
    this._save();
    return notice;
  }

  _findDuplicateAssignment(item) {
    const targetTitle = normalizeForMatch(item.title);
    const targetCode =
      extractPrimaryCourseCode(item.courseShortName) || extractPrimaryCourseCode(item.courseName);

    for (const existing of Object.values(this.data.assignments)) {
      if (existing.id === String(item.id)) return existing;
      const existingTitle = normalizeForMatch(existing.title);
      if (!targetTitle || !existingTitle) continue;

      const titleMatch =
        existingTitle === targetTitle ||
        (existingTitle.length >= 8 && targetTitle.includes(existingTitle)) ||
        (targetTitle.length >= 8 && existingTitle.includes(targetTitle));

      if (!titleMatch) continue;

      const existingCode =
        extractPrimaryCourseCode(existing.courseShortName) ||
        extractPrimaryCourseCode(existing.courseName);

      // Same course code OR due dates within 48h -> definitely the same assignment
      if (targetCode && existingCode && targetCode === existingCode) {
        return existing;
      }
      if (
        item.dueTimestamp &&
        existing.dueTimestamp &&
        Math.abs(item.dueTimestamp - existing.dueTimestamp) <= 48 * 3600
      ) {
        return existing;
      }
      // Exact same title even without course code
      if (existingTitle === targetTitle) {
        return existing;
      }
    }
    return null;
  }

  /**
   * Merges email-sourced assignments (deduplicated against FEeLS & existing items),
   * applies FEeLS submission confirmations, and stores/prunes Notices.
   */
  mergeEmailSync({ assignments = [], confirmations = [], notices = [] }) {
    const today = getTodayDateString();
    const nowSec = Math.floor(Date.now() / 1000);
    const newAssignments = [];

    // 1. Merge email assignments with strict deduplication
    for (const item of assignments) {
      const dup = this._findDuplicateAssignment(item);
      if (dup) {
        // Already exists (from FEeLS dashboard or earlier email) — never duplicate!
        if (!dup.removed && dup.source === 'perusall' && item.dueTimestamp) {
          dup.dueTimestamp = item.dueTimestamp;
          if (item.note) dup.note = item.note;
          dup.lastUpdated = nowSec;
        }
        continue;
      }

      const id = String(item.id);
      const record = {
        id,
        title: item.title,
        courseName: item.courseName || 'University Email',
        courseShortName: item.courseShortName || '',
        dueTimestamp: item.dueTimestamp,
        url: item.url || '',
        moduleType: item.moduleType || 'email',
        source: item.source || 'email',
        note: item.note || '',
        submitted: Boolean(item.submitted),
        manuallyDone: false,
        removed: false,
        firstSeenDate: today,
        firstSeenAt: nowSec,
        notifiedUrgent: false,
        notifiedStages: [],
        autoPopped: false,
        lastUpdated: nowSec,
      };
      this.data.assignments[id] = record;
      newAssignments.push(record);
    }

    // 2. Apply FEeLS submission confirmations from email
    for (const conf of confirmations) {
      const match = this._findDuplicateAssignment({
        id: '__conf__',
        title: conf.title,
        courseName: conf.courseCode,
        courseShortName: conf.courseCode,
      });
      if (match && !match.removed) {
        match.submitted = true;
      }
    }

    // 2b. Auto-prune long-overdue email-sourced assignments (> 48h past deadline)
    const overdueCutoff = nowSec - 48 * 3600;
    for (const [id, record] of Object.entries(this.data.assignments)) {
      if (
        (record.source === 'perusall' || record.source === 'email') &&
        !record.removed &&
        !record.submitted &&
        record.dueTimestamp &&
        record.dueTimestamp < overdueCutoff
      ) {
        delete this.data.assignments[id];
      }
    }

    // 3. Merge Notices and auto-prune expired ones
    if (!this.data.notices) this.data.notices = {};
    for (const n of notices) {
      const id = String(n.id);
      if (n.expiresAt && n.expiresAt <= nowSec) continue; // already expired
      if (this.data.notices[id]) {
        // Preserve dismissed state
        continue;
      }
      this.data.notices[id] = {
        ...n,
        id,
        dismissed: false,
      };
    }

    // Auto-remove expired notices
    for (const [id, n] of Object.entries(this.data.notices)) {
      if (n.expiresAt && n.expiresAt <= nowSec) {
        delete this.data.notices[id];
      }
    }

    const { alerts, shouldAutoPopup } = this.checkDeadlineAlerts({ save: false });
    this._save();

    return { newAssignments, alerts, shouldAutoPopup };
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
          notifiedStages: [],
          autoPopped: false,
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
    }

    this.data.settings.lastSyncDate = today;
    this.data.settings.lastSyncTime = Date.now();
    this.data.settings.lastSyncError = null;
    const { alerts, shouldAutoPopup } = this.checkDeadlineAlerts({ save: false });
    this._save();

    return {
      newAssignments,
      alerts,
      shouldAutoPopup,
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

  /**
   * Multi-stage deadline escalation:
   * - Stage '1h' (<= 1h remaining): Final call alert
   * - Stage '6h' (<= 6h remaining): 6-hour warning
   * - Stage 'urgent' (<= urgentHours, default 24h): Urgent reminder
   * - Auto-popup: triggers once per assignment when <= 2h remaining
   */
  checkDeadlineAlerts({ save = true } = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    const urgentHours = this.data.settings.urgentHours || 24;
    const stages = [
      { key: '1h', maxSec: 1 * 3600 },
      { key: '6h', maxSec: 6 * 3600 },
      { key: 'urgent', maxSec: urgentHours * 3600 },
    ];

    const alerts = { '1h': [], '6h': [], urgent: [] };
    let shouldAutoPopup = false;
    let changed = false;

    for (const record of Object.values(this.data.assignments)) {
      if (record.removed || record.submitted || record.manuallyDone || !record.dueTimestamp) {
        continue;
      }

      const remaining = record.dueTimestamp - nowSec;
      if (remaining <= 0) continue;

      if (!Array.isArray(record.notifiedStages)) {
        record.notifiedStages = record.notifiedUrgent ? ['urgent'] : [];
      }

      // Find the most urgent stage that applies right now
      for (const stage of stages) {
        if (remaining <= stage.maxSec) {
          if (!record.notifiedStages.includes(stage.key)) {
            // Mark this stage and any less-urgent stages as notified so we don't fire 3 toasts at once
            for (const s of stages) {
              if (s.maxSec >= stage.maxSec && !record.notifiedStages.includes(s.key)) {
                record.notifiedStages.push(s.key);
              }
            }
            record.notifiedUrgent = true;
            alerts[stage.key].push(record);
            changed = true;
          }
          break;
        }
      }

      // Auto-popup window once when <= 2 hours remain
      if (remaining <= 2 * 3600 && !record.autoPopped) {
        record.autoPopped = true;
        shouldAutoPopup = true;
        changed = true;
      }
    }

    if (changed && save) {
      this._save();
    }

    return { alerts, shouldAutoPopup };
  }

  hasSyncedToday() {
    return this.data.settings.lastSyncDate === getTodayDateString();
  }
}

module.exports = { Storage, getTodayDateString };
