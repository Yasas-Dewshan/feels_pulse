let appState = null;
let currentFilter = 'active'; // 'active' | 'completed' | 'removed'
let currentStatFilter = 'active'; // 'active' | 'urgent' | 'new'
let currentGroup = 'deadline'; // 'deadline' | 'course'
let searchQuery = '';

const els = {
  syncStatus: document.getElementById('syncStatus'),
  addTaskBtn: document.getElementById('addTaskBtn'),
  pinBtn: document.getElementById('pinBtn'),
  syncBtn: document.getElementById('syncBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  hideBtn: document.getElementById('hideBtn'),
  errorBanner: document.getElementById('errorBanner'),
  statsBar: document.getElementById('statsBar'),
  statActive: document.getElementById('statActive'),
  statUrgent: document.getElementById('statUrgent'),
  statNew: document.getElementById('statNew'),
  filterTabs: document.getElementById('filterTabs'),
  noticesBadge: document.getElementById('noticesBadge'),
  groupTabs: document.getElementById('groupTabs'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  assignmentList: document.getElementById('assignmentList'),
  addTaskModal: document.getElementById('addTaskModal'),
  closeAddTaskBtn: document.getElementById('closeAddTaskBtn'),
  cancelAddTaskBtn: document.getElementById('cancelAddTaskBtn'),
  addTaskForm: document.getElementById('addTaskForm'),
  taskTitleInput: document.getElementById('taskTitleInput'),
  taskCourseInput: document.getElementById('taskCourseInput'),
  taskDueInput: document.getElementById('taskDueInput'),
  settingsModal: document.getElementById('settingsModal'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  credsForm: document.getElementById('credsForm'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  usernameInput: document.getElementById('usernameInput'),
  passwordInput: document.getElementById('passwordInput'),
  rememberToggle: document.getElementById('rememberToggle'),
  autoStartToggle: document.getElementById('autoStartToggle'),
  urgentHoursInput: document.getElementById('urgentHoursInput'),
  checkIntervalInput: document.getElementById('checkIntervalInput'),
  modalMessage: document.getElementById('modalMessage'),
  saveCredsBtn: document.getElementById('saveCredsBtn'),
  signOutBtn: document.getElementById('signOutBtn'),
  gmailEmailInput: document.getElementById('gmailEmailInput'),
  gmailPassInput: document.getElementById('gmailPassInput'),
  gmailMessage: document.getElementById('gmailMessage'),
  saveGmailBtn: document.getElementById('saveGmailBtn'),
  clearGmailBtn: document.getElementById('clearGmailBtn'),
  quitAppBtn: document.getElementById('quitAppBtn'),
};

function formatCountdown(dueTimestamp, firstSeenAt) {
  if (!dueTimestamp) return { text: 'No due date', urgency: 'green', percent: 100 };
  const nowSec = Math.floor(Date.now() / 1000);
  const diffSec = dueTimestamp - nowSec;
  if (diffSec <= 0) {
    const agoH = Math.floor(Math.abs(diffSec) / 3600);
    if (agoH >= 24) return { text: `Overdue by ${Math.floor(agoH / 24)}d`, urgency: 'red', percent: 100 };
    if (agoH > 0) return { text: `Overdue by ${agoH}h`, urgency: 'red', percent: 100 };
    return { text: 'Overdue', urgency: 'red', percent: 100 };
  }

  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);

  let text;
  if (days > 0) text = `${days}d ${hours}h left`;
  else if (hours > 0) text = `${hours}h ${mins}m left`;
  else text = `${Math.max(1, mins)}m left`;

  const urgentHours = (appState && appState.settings && appState.settings.urgentHours) || 24;
  let urgency = 'green';
  if (diffSec <= urgentHours * 3600) urgency = 'red';
  else if (diffSec <= 72 * 3600) urgency = 'amber';

  // Progress bar: represents remaining time relative to a 7-day window (or total span since first seen)
  const sevenDays = 7 * 86400;
  const totalWindow = Math.max(sevenDays, firstSeenAt ? dueTimestamp - firstSeenAt : sevenDays);
  const percent = Math.max(5, Math.min(100, Math.round((diffSec / totalWindow) * 100)));

  return { text, urgency, percent };
}

function formatDueDate(dueTimestamp) {
  if (!dueTimestamp) return '';
  const d = new Date(dueTimestamp * 1000);
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatLastSync(ts) {
  if (!ts) return 'Not synced yet';
  const d = new Date(ts);
  return `Synced ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderCard(item) {
  const isRemoved = Boolean(item.removed);
  const isDone = Boolean(item.manuallyDone || item.submitted);
  const { text, urgency, percent } = formatCountdown(item.dueTimestamp, item.firstSeenAt);
  const urgencyClass = isDone || isRemoved ? '' : `urgency-${urgency}`;

  const badges = [];
  if (item.source === 'perusall') {
    badges.push('<span class="badge badge-perusall">Perusall</span>');
  } else if (item.source === 'email') {
    badges.push('<span class="badge badge-email">Email</span>');
  }
  if (item.isCustom) {
    badges.push('<span class="badge badge-custom">Custom</span>');
  }
  if (item.isNewToday && !isDone && !isRemoved && !item.isCustom) {
    badges.push('<span class="badge badge-new">New</span>');
  }
  if (item.submitted) {
    badges.push('<span class="badge badge-submitted">Submitted</span>');
  }

  const rightAction = isRemoved
    ? `<button class="restore-btn" data-action="restore" data-id="${escapeHtml(item.id)}" title="Restore to list">Restore</button>`
    : `<button class="card-action-btn delete-btn" data-action="remove" data-id="${escapeHtml(item.id)}" title="Remove assignment">
         <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
           <polyline points="3 6 5 6 21 6"/>
           <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
           <path d="M10 11v6M14 11v6"/>
           <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
         </svg>
       </button>`;

  const progressBar =
    !isDone && !isRemoved
      ? `<div class="progress-track" title="${escapeHtml(text)}">
           <div class="progress-fill ${urgencyClass}" style="width: ${percent}%"></div>
         </div>`
      : '';

  return `
    <div class="card ${urgencyClass} ${isDone || isRemoved ? 'is-done' : ''}" data-id="${escapeHtml(item.id)}">
      ${
        isRemoved
          ? ''
          : `<button class="check-btn ${isDone ? 'checked' : ''}" data-action="toggle" data-id="${escapeHtml(item.id)}" title="${isDone ? 'Mark as active' : 'Mark as done'}">
               ${isDone ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>' : ''}
             </button>`
      }
      <div class="card-body">
        <div class="card-top">
          <div class="card-title-wrap">
            <a class="card-title" data-action="open" data-url="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a>
            ${badges.join('')}
          </div>
          ${rightAction}
        </div>
        <div class="card-course" data-action="filter-course" data-course="${escapeHtml(item.courseName)}" title="Click to filter by this course">${escapeHtml(item.courseName)}</div>
        ${progressBar}
        <div class="card-footer">
          <span class="countdown ${urgencyClass}">${isRemoved ? 'Removed' : isDone ? (item.submitted ? 'Submitted on FEeLS' : 'Marked done') : text}</span>
          <span class="due-date">${formatDueDate(item.dueTimestamp)}</span>
        </div>
      </div>
    </div>
  `;
}

function renderNoticeCard(notice) {
  const sentStr = notice.sentTimestamp ? formatDueDate(notice.sentTimestamp) : '';
  return `
    <div class="card notice-card" data-id="${escapeHtml(notice.id)}">
      <div class="card-body">
        <div class="card-top">
          <div class="card-title-wrap">
            ${
              notice.url
                ? `<a class="card-title" data-action="open" data-url="${escapeHtml(notice.url)}">${escapeHtml(notice.title)}</a>`
                : `<span class="card-title" style="cursor:default;">${escapeHtml(notice.title)}</span>`
            }
            <span class="badge badge-notice">${escapeHtml(notice.category || 'Notice')}</span>
          </div>
          <button class="card-action-btn delete-btn" data-action="dismiss-notice" data-id="${escapeHtml(notice.id)}" title="Dismiss notice">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div class="card-course" data-action="filter-course" data-course="${escapeHtml(notice.courseName)}">${escapeHtml(notice.courseName)}</div>
        ${notice.snippet ? `<div class="notice-snippet">${escapeHtml(notice.snippet)}</div>` : ''}
        <div class="card-footer">
          <span class="due-date">${sentStr}</span>
        </div>
      </div>
    </div>
  `;
}

function render() {
  if (!appState) return;

  // Sync status, spinner & pin state
  els.syncBtn.classList.toggle('spinning', Boolean(appState.isSyncing));
  els.pinBtn.classList.toggle('pinned', Boolean(appState.settings.alwaysOnTop));
  els.pinBtn.title = appState.settings.alwaysOnTop
    ? 'Unpin from top'
    : 'Pin window always on top';
  els.syncStatus.textContent = appState.isSyncing
    ? 'Syncing with FEeLS...'
    : formatLastSync(appState.settings.lastSyncTime);

  // Error banner
  if (appState.settings.lastSyncError) {
    els.errorBanner.textContent = appState.settings.lastSyncError;
    els.errorBanner.classList.remove('hidden');
  } else {
    els.errorBanner.classList.add('hidden');
  }

  // Stats (exclude removed items)
  const all = appState.assignments || [];
  const nowSec = Math.floor(Date.now() / 1000);
  const urgentSec = (appState.settings.urgentHours || 24) * 3600;

  const activeItems = all.filter((a) => !a.removed && !a.manuallyDone && !a.submitted);
  const completedItems = all.filter((a) => !a.removed && (a.manuallyDone || a.submitted));
  const removedItems = all.filter((a) => a.removed);
  const urgentItems = activeItems.filter(
    (a) => a.dueTimestamp && a.dueTimestamp - nowSec <= urgentSec
  );
  const newItems = activeItems.filter((a) => a.isNewToday);

  els.statActive.textContent = activeItems.length;
  els.statUrgent.textContent = urgentItems.length;
  els.statNew.textContent = newItems.length;

  const notices = appState.notices || [];
  if (notices.length > 0) {
    els.noticesBadge.textContent = notices.length;
    els.noticesBadge.classList.remove('hidden');
  } else {
    els.noticesBadge.classList.add('hidden');
  }

  // Highlight active stat pill
  els.statsBar.querySelectorAll('.stat-pill').forEach((btn) => {
    const isMatch = currentFilter === 'active' && btn.dataset.stat === currentStatFilter;
    btn.classList.toggle('active-stat', isMatch);
  });

  // Highlight filter tabs
  els.filterTabs.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === currentFilter);
  });

  // Notices Tab (no progress bar, auto-expires after event time)
  if (currentFilter === 'notices') {
    let noticeList = notices;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      noticeList = noticeList.filter(
        (n) =>
          (n.title && n.title.toLowerCase().includes(q)) ||
          (n.courseName && n.courseName.toLowerCase().includes(q)) ||
          (n.snippet && n.snippet.toLowerCase().includes(q))
      );
    }
    if (noticeList.length === 0) {
      els.assignmentList.innerHTML = `
        <div class="empty-state">
          <h3>${appState.hasGmailCredentials ? 'No active notices' : 'Connect Gmail for Notices'}</h3>
          <p>${
            appState.hasGmailCredentials
              ? 'Relevant course announcements and exam notices will appear here and auto-expire after their date passes.'
              : 'Open Settings to connect your university Gmail (read-only) for Perusall assignments and course notices.'
          }</p>
        </div>
      `;
      return;
    }
    els.assignmentList.innerHTML = noticeList.map(renderNoticeCard).join('');
    return;
  }

  // If no credentials yet, show welcome CTA
  if (!appState.hasCredentials) {
    els.assignmentList.innerHTML = `
      <div class="empty-state">
        <h3>Connect your FEeLS account</h3>
        <p>Sign in with your <strong>feels.pdn.ac.lk</strong> credentials to automatically track upcoming assignments and deadlines.</p>
        <button class="btn-primary" id="welcomeConnectBtn" style="flex:none;margin-top:6px;">Sign in to FEeLS</button>
      </div>
    `;
    const btn = document.getElementById('welcomeConnectBtn');
    if (btn) btn.addEventListener('click', openSettings);
    return;
  }

  let list;
  if (currentFilter === 'completed') {
    list = completedItems;
  } else if (currentFilter === 'removed') {
    list = removedItems;
  } else if (currentStatFilter === 'urgent') {
    list = urgentItems;
  } else if (currentStatFilter === 'new') {
    list = newItems;
  } else {
    list = activeItems;
  }

  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    list = list.filter(
      (a) =>
        (a.title && a.title.toLowerCase().includes(q)) ||
        (a.courseName && a.courseName.toLowerCase().includes(q)) ||
        (a.courseShortName && a.courseShortName.toLowerCase().includes(q))
    );
  }

  if (list.length === 0) {
    let emptyTitle = searchQuery ? 'No matching assignments' : 'All caught up!';
    let emptyDesc = searchQuery
      ? `Nothing matched "${escapeHtml(searchQuery)}". Try a different keyword or clear the search.`
      : 'No pending assignments found on your FEeLS dashboard.';
    if (currentFilter === 'completed') {
      emptyTitle = 'No completed items yet';
      emptyDesc = 'Assignments you check off or submit on FEeLS will appear here.';
    } else if (currentFilter === 'removed') {
      emptyTitle = 'No removed assignments';
      emptyDesc = 'Assignments you delete will stay here and will not be refetched on sync.';
    } else if (currentStatFilter === 'urgent') {
      emptyTitle = 'No urgent deadlines';
      emptyDesc = 'Nothing is due within your urgent reminder window.';
    } else if (currentStatFilter === 'new') {
      emptyTitle = 'Nothing new today';
      emptyDesc = 'No brand-new assignments were discovered today.';
    }
    els.assignmentList.innerHTML = `
      <div class="empty-state">
        <h3>${emptyTitle}</h3>
        <p>${emptyDesc}</p>
      </div>
    `;
    return;
  }

  if (currentGroup === 'course') {
    const groups = new Map();
    for (const item of list) {
      const key = item.courseName || 'General';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    let html = '';
    for (const [course, items] of groups.entries()) {
      html += `<div class="course-group-header">${escapeHtml(course)} (${items.length})</div>`;
      html += items.map(renderCard).join('');
    }
    els.assignmentList.innerHTML = html;
  } else {
    els.assignmentList.innerHTML = list.map(renderCard).join('');
  }
}

function openSettings() {
  if (appState) {
    els.baseUrlInput.value = appState.settings.baseUrl || 'https://feels.pdn.ac.lk';
    els.usernameInput.value = appState.username || '';
    els.passwordInput.value = '';
    els.rememberToggle.checked = appState.hasCredentials ? Boolean(appState.isRemembered) : true;
    els.autoStartToggle.checked = Boolean(appState.settings.autoStart);
    els.urgentHoursInput.value = appState.settings.urgentHours || 24;
    els.checkIntervalInput.value = appState.settings.checkIntervalMinutes || 10;
    els.signOutBtn.classList.toggle('hidden', !appState.hasCredentials);
    els.gmailEmailInput.value = appState.gmailEmail || '';
    els.gmailPassInput.value = '';
    els.clearGmailBtn.classList.toggle('hidden', !appState.hasGmailCredentials);
    els.gmailMessage.classList.add('hidden');
  }
  els.modalMessage.classList.add('hidden');
  els.settingsModal.classList.remove('hidden');
}

function closeSettings() {
  els.settingsModal.classList.add('hidden');
}

function openAddTaskModal() {
  els.taskTitleInput.value = '';
  els.taskCourseInput.value = '';
  // Default due date to tomorrow 11:59 PM
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
  tomorrow.setHours(23, 59, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  els.taskDueInput.value = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(
    tomorrow.getDate()
  )}T${pad(tomorrow.getHours())}:${pad(tomorrow.getMinutes())}`;
  els.addTaskModal.classList.remove('hidden');
  els.taskTitleInput.focus();
}

function closeAddTaskModal() {
  els.addTaskModal.classList.add('hidden');
}

// Event Listeners
els.addTaskBtn.addEventListener('click', openAddTaskModal);
els.closeAddTaskBtn.addEventListener('click', closeAddTaskModal);
els.cancelAddTaskBtn.addEventListener('click', closeAddTaskModal);
els.pinBtn.addEventListener('click', () => window.feelsAPI.toggleAlwaysOnTop());
els.syncBtn.addEventListener('click', () => window.feelsAPI.syncNow());

els.addTaskForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = els.taskTitleInput.value.trim();
  const courseName = els.taskCourseInput.value.trim();
  const dueVal = els.taskDueInput.value;
  if (!title || !dueVal) return;

  const dueTimestamp = Math.floor(new Date(dueVal).getTime() / 1000);
  await window.feelsAPI.addCustomTask({ title, courseName, dueTimestamp });
  closeAddTaskModal();
});

els.searchInput.addEventListener('input', () => {
  searchQuery = els.searchInput.value.trim();
  els.clearSearchBtn.classList.toggle('hidden', !searchQuery);
  render();
});

els.clearSearchBtn.addEventListener('click', () => {
  searchQuery = '';
  els.searchInput.value = '';
  els.clearSearchBtn.classList.add('hidden');
  render();
});
els.settingsBtn.addEventListener('click', openSettings);
els.closeSettingsBtn.addEventListener('click', closeSettings);
els.hideBtn.addEventListener('click', () => window.feelsAPI.hideWindow());
els.quitAppBtn.addEventListener('click', () => window.feelsAPI.quitApp());

els.statsBar.addEventListener('click', (e) => {
  const pill = e.target.closest('[data-stat]');
  if (!pill) return;
  currentFilter = 'active';
  currentStatFilter = pill.dataset.stat;
  render();
});

els.filterTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-filter]');
  if (!btn) return;
  currentFilter = btn.dataset.filter;
  if (currentFilter === 'active') {
    currentStatFilter = 'active';
  }
  render();
});

els.groupTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-group]');
  if (!btn) return;
  currentGroup = btn.dataset.group;
  els.groupTabs.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  render();
});

els.assignmentList.addEventListener('click', (e) => {
  const toggleBtn = e.target.closest('[data-action="toggle"]');
  if (toggleBtn) {
    window.feelsAPI.toggleDone(toggleBtn.dataset.id);
    return;
  }
  const removeBtn = e.target.closest('[data-action="remove"]');
  if (removeBtn) {
    window.feelsAPI.setRemoved(removeBtn.dataset.id, true);
    return;
  }
  const restoreBtn = e.target.closest('[data-action="restore"]');
  if (restoreBtn) {
    window.feelsAPI.setRemoved(restoreBtn.dataset.id, false);
    return;
  }
  const dismissBtn = e.target.closest('[data-action="dismiss-notice"]');
  if (dismissBtn) {
    window.feelsAPI.dismissNotice(dismissBtn.dataset.id);
    return;
  }
  const courseEl = e.target.closest('[data-action="filter-course"]');
  if (courseEl && courseEl.dataset.course) {
    searchQuery = courseEl.dataset.course;
    els.searchInput.value = searchQuery;
    els.clearSearchBtn.classList.remove('hidden');
    render();
    return;
  }
  const openLink = e.target.closest('[data-action="open"]');
  if (openLink && openLink.dataset.url) {
    window.feelsAPI.openExternal(openLink.dataset.url);
  }
});

els.autoStartToggle.addEventListener('change', () => {
  window.feelsAPI.updateSettings({ autoStart: els.autoStartToggle.checked });
});

els.urgentHoursInput.addEventListener('change', () => {
  const val = Math.max(1, Math.min(168, Number(els.urgentHoursInput.value) || 24));
  window.feelsAPI.updateSettings({ urgentHours: val });
});

els.checkIntervalInput.addEventListener('change', () => {
  const val = Math.max(1, Math.min(1440, Number(els.checkIntervalInput.value) || 10));
  window.feelsAPI.updateSettings({ checkIntervalMinutes: val });
});

els.credsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const baseUrl = els.baseUrlInput.value.trim();
  const username = els.usernameInput.value.trim();
  const password = els.passwordInput.value;
  const remember = els.rememberToggle.checked;

  els.saveCredsBtn.disabled = true;
  els.saveCredsBtn.textContent = 'Connecting...';
  els.modalMessage.classList.add('hidden');

  const res = await window.feelsAPI.saveCredentials({ baseUrl, username, password, remember });

  els.saveCredsBtn.disabled = false;
  els.saveCredsBtn.textContent = 'Save & Sync';

  if (res.ok) {
    els.modalMessage.textContent = `Connected! Found ${res.count} assignment(s).`;
    els.modalMessage.className = 'modal-message ok';
    setTimeout(closeSettings, 900);
  } else {
    els.modalMessage.textContent = res.error || 'Failed to connect.';
    els.modalMessage.className = 'modal-message';
  }
});

els.signOutBtn.addEventListener('click', async () => {
  await window.feelsAPI.clearCredentials();
  closeSettings();
});

els.saveGmailBtn.addEventListener('click', async () => {
  const email = els.gmailEmailInput.value.trim();
  const appPassword = els.gmailPassInput.value.trim();
  if (!email || !appPassword) {
    els.gmailMessage.textContent = 'Enter both your Gmail address and 16-character App Password.';
    els.gmailMessage.className = 'modal-message';
    return;
  }

  els.saveGmailBtn.disabled = true;
  els.saveGmailBtn.textContent = 'Connecting...';
  els.gmailMessage.classList.add('hidden');

  const res = await window.feelsAPI.saveGmailCredentials({ email, appPassword });

  els.saveGmailBtn.disabled = false;
  els.saveGmailBtn.textContent = 'Connect Gmail';

  if (res.ok && !res.error) {
    els.gmailMessage.textContent = 'Gmail connected & synced!';
    els.gmailMessage.className = 'modal-message ok';
    els.clearGmailBtn.classList.remove('hidden');
  } else {
    els.gmailMessage.textContent = res.error || 'Failed to connect Gmail.';
    els.gmailMessage.className = 'modal-message';
  }
});

els.clearGmailBtn.addEventListener('click', async () => {
  await window.feelsAPI.clearGmailCredentials();
  els.gmailEmailInput.value = '';
  els.gmailPassInput.value = '';
  els.clearGmailBtn.classList.add('hidden');
  els.gmailMessage.textContent = 'Gmail disconnected.';
  els.gmailMessage.className = 'modal-message ok';
});

// Initialize
window.feelsAPI.onStateUpdated((state) => {
  appState = state;
  render();
});

(async () => {
  appState = await window.feelsAPI.getState();
  render();
  // Automatically pop up login modal on first launch when no credentials exist
  if (!appState.hasCredentials) {
    openSettings();
  }
})();

// Refresh live countdowns every 30 seconds
setInterval(() => {
  if (appState) render();
}, 30000);
