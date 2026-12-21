/**
 * FEeLS Moodle Client (feels.pdn.ac.lk)
 *
 * Strategy A: Moodle Web Service / Mobile API (login/token.php + REST endpoints)
 *   - Fast, structured, supports checking mod_assign_get_submission_status.
 * Strategy B: Authenticated Moodle Web Session + Internal AJAX Timeline API
 *   - Fallback if Web Services are disabled on the Moodle instance.
 */

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  updateFromResponse(response) {
    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
      const pair = raw.split(';')[0];
      const eqIdx = pair.indexOf('=');
      if (eqIdx > 0) {
        const name = pair.slice(0, eqIdx).trim();
        const value = pair.slice(eqIdx + 1).trim();
        this.cookies.set(name, value);
      }
    }
  }

  toHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
}

async function fetchWithCookies(url, jar, options = {}, maxRedirects = 6) {
  let currentUrl = url;
  const originHost = new URL(url).hostname;
  let currentOptions = { ...options, redirect: 'manual' };

  for (let i = 0; i <= maxRedirects; i++) {
    const parsedUrl = new URL(currentUrl);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error('Blocked redirect to unsupported URL protocol.');
    }

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      ...(currentOptions.headers || {}),
    };
    // Only send session cookies to the same host (prevents cross-domain cookie leakage)
    if (parsedUrl.hostname === originHost) {
      const cookieHeader = jar.toHeader();
      if (cookieHeader) {
        headers['Cookie'] = cookieHeader;
      }
    }

    const res = await fetch(currentUrl, { ...currentOptions, headers });
    if (parsedUrl.hostname === originHost) {
      jar.updateFromResponse(res);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      currentUrl = new URL(location, currentUrl).toString();
      // After POST redirect (302/303), switch to GET
      currentOptions = { method: 'GET', redirect: 'manual' };
      continue;
    }
    return res;
  }

  throw new Error('Too many redirects while connecting to FEeLS.');
}

function normalizeEvent(ev, baseUrl, submitted = false) {
  const courseName =
    (ev.course && (ev.course.fullname || ev.course.fullnamedisplay || ev.course.shortname)) ||
    'General';
  const courseShortName = (ev.course && ev.course.shortname) || '';
  const dueTimestamp = ev.timesort || ev.timestart || 0;
  let url = ev.url || (ev.action && ev.action.url) || '';
  if (url && !url.startsWith('http')) {
    url = `${baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
  }

  // Clean up common Moodle suffixes like " is due"
  let title = (ev.name || 'Untitled Assignment').trim();
  title = title.replace(/\s+is due$/i, '');

  return {
    id: String(ev.id || `${ev.modulename || 'event'}-${ev.instance || title}-${dueTimestamp}`),
    instanceId: ev.instance || null,
    title,
    courseName: courseName.trim(),
    courseShortName: courseShortName.trim(),
    dueTimestamp,
    url,
    moduleType: ev.modulename || 'assign',
    submitted,
  };
}

/**
 * Strategy A: Moodle Web Service API
 */
async function syncViaWebService({ baseUrl, username, password }) {
  const tokenUrl = `${baseUrl}/login/token.php`;
  const body = new URLSearchParams({
    username,
    password,
    service: 'moodle_mobile_app',
  });

  const tokenRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!tokenRes.ok) {
    throw new Error(`WS_UNAVAILABLE: HTTP ${tokenRes.status}`);
  }

  const tokenData = await tokenRes.json();
  if (tokenData.errorcode === 'invalidlogin') {
    throw new Error('INVALID_CREDENTIALS');
  }
  if (!tokenData.token) {
    throw new Error(`WS_UNAVAILABLE: ${tokenData.error || 'No token returned'}`);
  }

  const token = tokenData.token;
  const nowSec = Math.floor(Date.now() / 1000);
  const fromSec = nowSec - 7 * 24 * 3600; // include recent overdue (7 days)
  const toSec = nowSec + 90 * 24 * 3600;  // next 90 days

  const params = new URLSearchParams({
    wstoken: token,
    wsfunction: 'core_calendar_get_action_events_by_timesort',
    moodlewsrestformat: 'json',
    timesortfrom: String(fromSec),
    timesortto: String(toSec),
    limitnum: '50',
  });

  const eventsRes = await fetch(`${baseUrl}/webservice/rest/server.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const eventsData = await eventsRes.json();

  if (eventsData.exception) {
    throw new Error(`WS_UNAVAILABLE: ${eventsData.message || eventsData.exception}`);
  }

  const events = Array.isArray(eventsData.events) ? eventsData.events : [];
  const results = [];

  for (const ev of events) {
    let submitted = false;
    if (ev.modulename === 'assign' && ev.instance) {
      try {
        const subParams = new URLSearchParams({
          wstoken: token,
          wsfunction: 'mod_assign_get_submission_status',
          moodlewsrestformat: 'json',
          assignid: String(ev.instance),
        });
        const subRes = await fetch(`${baseUrl}/webservice/rest/server.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: subParams.toString(),
        });
        const subData = await subRes.json();
        const status =
          subData &&
          subData.lastattempt &&
          subData.lastattempt.submission &&
          subData.lastattempt.submission.status;
        if (status === 'submitted') {
          submitted = true;
        }
      } catch {
        // Ignore individual submission status errors
      }
    }
    results.push(normalizeEvent(ev, baseUrl, submitted));
  }

  return { method: 'webservice', assignments: results };
}

/**
 * Strategy B: Authenticated Web Session + Moodle Internal AJAX API
 */
async function syncViaWebSession({ baseUrl, username, password }) {
  const jar = new CookieJar();

  // 1. Fetch login page to get logintoken & initial cookie
  const loginPageRes = await fetchWithCookies(`${baseUrl}/login/index.php`, jar);
  const loginHtml = await loginPageRes.text();

  const tokenMatch = loginHtml.match(/name=["']logintoken["'][^>]*value=["']([^"']+)["']/i);
  const logintoken = tokenMatch ? tokenMatch[1] : '';

  // 2. Submit login form
  const form = new URLSearchParams({
    anchor: '',
    username,
    password,
  });
  if (logintoken) {
    form.set('logintoken', logintoken);
  }

  const postRes = await fetchWithCookies(`${baseUrl}/login/index.php`, jar, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const postHtml = await postRes.text();

  if (
    postRes.url.includes('/login/index.php') &&
    (postHtml.includes('Invalid login') || postHtml.includes('loginerrors'))
  ) {
    throw new Error('INVALID_CREDENTIALS');
  }

  // 3. Load Dashboard (/my/) to extract sesskey
  const dashRes = await fetchWithCookies(`${baseUrl}/my/`, jar);
  const dashHtml = await dashRes.text();

  const sesskeyMatch =
    dashHtml.match(/"sesskey"\s*:\s*"([^"]+)"/) ||
    dashHtml.match(/sesskey=([a-zA-Z0-9]+)/);

  if (!sesskeyMatch) {
    throw new Error('INVALID_CREDENTIALS');
  }
  const sesskey = sesskeyMatch[1];

  // 4. Call Moodle internal AJAX service for Dashboard timeline events
  const nowSec = Math.floor(Date.now() / 1000);
  const fromSec = nowSec - 7 * 24 * 3600;
  const toSec = nowSec + 90 * 24 * 3600;

  const ajaxUrl = `${baseUrl}/lib/ajax/service.php?sesskey=${encodeURIComponent(
    sesskey
  )}&info=core_calendar_get_action_events_by_timesort`;

  const ajaxPayload = [
    {
      index: 0,
      methodname: 'core_calendar_get_action_events_by_timesort',
      args: {
        limitnum: 50,
        timesortfrom: fromSec,
        timesortto: toSec,
      },
    },
  ];

  const ajaxRes = await fetchWithCookies(ajaxUrl, jar, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(ajaxPayload),
  });

  const ajaxJson = await ajaxRes.json();
  if (!Array.isArray(ajaxJson) || !ajaxJson[0] || ajaxJson[0].error) {
    const msg =
      (ajaxJson && ajaxJson[0] && ajaxJson[0].exception && ajaxJson[0].exception.message) ||
      'Failed to read dashboard timeline from FEeLS.';
    throw new Error(msg);
  }

  const events = (ajaxJson[0].data && ajaxJson[0].data.events) || [];
  const results = [];

  for (const ev of events) {
    let submitted = false;
    // Check assignment page lightly if it's an assignment to detect "Submitted for grading"
    if (ev.modulename === 'assign' && ev.url) {
      try {
        const assignRes = await fetchWithCookies(ev.url, jar);
        const assignHtml = await assignRes.text();
        if (
          /Submitted for grading/i.test(assignHtml) ||
          /submissionstatussubmitted/i.test(assignHtml)
        ) {
          submitted = true;
        }
      } catch {
        // Ignore individual page check failures
      }
    }
    results.push(normalizeEvent(ev, baseUrl, submitted));
  }

  return { method: 'websession', assignments: results };
}

/**
 * Main entry point: tries Web Service API first, falls back to Web Session.
 */
async function syncFeels({ baseUrl, username, password }) {
  const cleanUrl = (baseUrl || 'https://feels.pdn.ac.lk').replace(/\/+$/, '');
  const parsed = new URL(cleanUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('FEeLS URL must start with https:// or http://');
  }

  try {
    return await syncViaWebService({ baseUrl: cleanUrl, username, password });
  } catch (err) {
    if (err.message === 'INVALID_CREDENTIALS') {
      throw new Error('Invalid FEeLS username or password. Please check your credentials.');
    }
    // Fall back to authenticated web session
    try {
      return await syncViaWebSession({ baseUrl: cleanUrl, username, password });
    } catch (fallbackErr) {
      if (fallbackErr.message === 'INVALID_CREDENTIALS') {
        throw new Error('Invalid FEeLS username or password. Please check your credentials.');
      }
      throw new Error(
        `Could not connect to FEeLS (${cleanUrl}): ${fallbackErr.message || 'Network error'}`
      );
    }
  }
}

module.exports = { syncFeels };
