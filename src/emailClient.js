const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');

/**
 * Normalizes course codes like "CO527/CO5320" or "CO 527" -> "co527"
 */
function extractCourseCode(text) {
  if (!text) return '';
  const match = String(text).match(/\b(CO\s*\d{3,4}(?:\/CO\s*\d{3,4})?)\b/i);
  return match ? match[1].replace(/\s+/g, '').toUpperCase() : '';
}

/**
 * Checks whether a notice/announcement is relevant to E/22 Computer Engineering.
 * Follows the uni-email-status skill relevance rules.
 */
function isRelevantNotice(subject, body, attachments = []) {
  const combined = `${subject}\n${body}\n${attachments.join(' ')}`;

  // Drop routine file-upload notifications unless they mention a deadline/exam/assignment
  if (/File\s+[\w.-]+\s+is\s+new/i.test(subject) && !/(deadline|due|exam|assignment|submission|viva)/i.test(combined)) {
    return false;
  }

  // Primary signal: CO course code
  if (/\bCO\s*\d{3,4}\b/i.test(combined)) {
    return true;
  }

  // Explicit Computer Engineering mention
  if (/Computer\s+Engineering/i.test(combined)) {
    return true;
  }

  // Drop explicit Civil-only notices
  if (/\bCivil\b/i.test(combined) && !/Computer/i.test(combined)) {
    return false;
  }

  // Drop other-department-only course codes (e.g., MA/ME/EE/CE without CO or E/22)
  const mentionsE22 = /\bE\/?22\b/i.test(combined);
  if (mentionsE22) {
    return true;
  }

  // Batch-wide exam / AR / Dean notices that don't exclude E/22
  if (/^FEeLS\s+(AR's|Exam|Deans'|Students_)\s*Notices?:/i.test(subject)) {
    // If it explicitly lists other batches (E/20, E/21, E/23, E/24, E/25) without E/22, drop it
    if (/\bE\/?(?:19|20|21|23|24|25|26)\b/i.test(combined)) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Parses relative Perusall due phrases ("due in 2 days", "due in 5 hours", "due tomorrow")
 * relative to the email's sent date.
 */
function parsePerusallDueTimestamp(body, sentDate) {
  const baseMs = sentDate ? sentDate.getTime() : Date.now();
  const text = String(body || '');

  const inDays = text.match(/due\s+in\s+(\d+)\s+day/i);
  if (inDays) {
    return {
      dueTimestamp: Math.floor((baseMs + Number(inDays[1]) * 86400 * 1000) / 1000),
      note: `approx, from "due in ${inDays[1]} day(s)"`,
    };
  }

  const inHours = text.match(/due\s+in\s+(\d+)\s+hour/i);
  if (inHours) {
    return {
      dueTimestamp: Math.floor((baseMs + Number(inHours[1]) * 3600 * 1000) / 1000),
      note: `approx, from "due in ${inHours[1]} hour(s)"`,
    };
  }

  if (/due\s+tomorrow/i.test(text)) {
    return {
      dueTimestamp: Math.floor((baseMs + 86400 * 1000) / 1000),
      note: 'approx, from "due tomorrow"',
    };
  }

  if (/due\s+today/i.test(text)) {
    const endOfDay = new Date(baseMs);
    endOfDay.setHours(23, 59, 0, 0);
    return {
      dueTimestamp: Math.floor(endOfDay.getTime() / 1000),
      note: 'approx, from "due today"',
    };
  }

  // Fallback: 2 days from email sent date
  return {
    dueTimestamp: Math.floor((baseMs + 2 * 86400 * 1000) / 1000),
    note: 'check due date on Perusall',
  };
}

/**
 * Attempts to extract an explicit date/time from a notice body so it auto-expires after passing.
 */
function extractExpiryTimestamp(text, sentDate) {
  const baseSec = Math.floor((sentDate ? sentDate.getTime() : Date.now()) / 1000);
  const defaultExpiry = baseSec + 14 * 86400; // 14 days default

  // Look for patterns like "on 29 Dec 2026" or "2026-12-29" or "December 29, 2026"
  const isoMatch = String(text || '').match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    const parsed = Date.parse(`${isoMatch[1]}T23:59:00+05:30`);
    if (!Number.isNaN(parsed)) {
      return Math.floor(parsed / 1000);
    }
  }

  const namedMatch = String(text || '').match(
    /\b(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+20\d{2})\b/i
  );
  if (namedMatch) {
    const parsed = Date.parse(namedMatch[1]);
    if (!Number.isNaN(parsed)) {
      return Math.floor((parsed + 24 * 3600 * 1000) / 1000);
    }
  }

  return defaultExpiry;
}

function cleanSnippet(text) {
  return String(text || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 180);
}

/**
 * Connects to Gmail IMAP strictly read-only and parses:
 * - assignments (Perusall + FEeLS due reminders)
 * - confirmations (FEeLS submission confirmations)
 * - notices (relevant announcements, lecturer messages, AR/Exam notices)
 */
async function syncGmail({ email, appPassword, lookbackDays = 14 }) {
  if (!email || !appPassword) {
    throw new Error('Gmail address and App Password are required.');
  }

  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: {
      user: email.trim(),
      pass: appPassword.replace(/\s+/g, ''),
    },
    logger: false,
  });

  const assignments = [];
  const confirmations = [];
  const notices = [];

  try {
    await client.connect();
    // Strictly READ-ONLY mailbox open (IMAP EXAMINE): never modifies read/unread flags
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });

    try {
      const since = new Date(Date.now() - Math.max(1, lookbackDays) * 86400 * 1000);
      const uidSet = new Set();

      const senders = ['noreply@pdn.ac.lk', 'perusall@mg.perusall.com', 'eng.pdn.ac.lk'];
      for (const sender of senders) {
        try {
          const found = await client.search({ since, from: sender }, { uid: true });
          for (const uid of found) uidSet.add(uid);
        } catch {
          // Continue if one search term returns nothing
        }
      }

      const uids = Array.from(uidSet).sort((a, b) => a - b);
      if (uids.length === 0) {
        return { assignments, confirmations, notices };
      }

      for await (const msg of client.fetch(uids, { uid: true, source: true, internalDate: true }, { uid: true })) {
        try {
          const parsed = await simpleParser(msg.source);
          const subject = (parsed.subject || '').trim();
          const fromText = (parsed.from && parsed.from.text) || '';
          const body = (parsed.text || '').trim();
          const sentDate = parsed.date || msg.internalDate || new Date();
          const sentSec = Math.floor(sentDate.getTime() / 1000);
          const attachmentNames = (parsed.attachments || []).map((a) => a.filename || '');

          // 1. Perusall reminder (ignore comment mentions)
          if (/perusall\.com/i.test(fromText)) {
            const perusallMatch = subject.match(
              /You have not yet completed the (.+?) assignment in (.+)/i
            );
            if (perusallMatch) {
              const title = perusallMatch[1].trim();
              const courseRaw = perusallMatch[2].trim();
              const courseCode = extractCourseCode(courseRaw) || extractCourseCode(body);
              const { dueTimestamp, note } = parsePerusallDueTimestamp(body, sentDate);
              // Skip old Perusall reminders whose deadline passed more than 48 hours ago
              if (dueTimestamp < Math.floor(Date.now() / 1000) - 48 * 3600) {
                continue;
              }
              const linkMatch = body.match(/https?:\/\/app\.perusall\.com[^\s)]+/i);

              assignments.push({
                id: `email-perusall-${msg.uid}`,
                title,
                courseName: courseCode ? `${courseCode} — ${courseRaw}` : courseRaw,
                courseShortName: courseCode,
                dueTimestamp,
                url: linkMatch ? linkMatch[0] : 'https://app.perusall.com',
                moduleType: 'perusall',
                source: 'perusall',
                note,
                submitted: false,
              });
            }
            continue;
          }

          // 2. FEeLS submission confirmation
          const subMatch = subject.match(
            /FEeLS\s+You have submitted your assignment submission for\s+(.+)/i
          );
          if (subMatch) {
            const title = subMatch[1].trim();
            const courseCode = extractCourseCode(body) || extractCourseCode(subject);
            confirmations.push({
              title,
              courseCode,
              submittedAt: sentSec,
            });
            continue;
          }

          // 3. FEeLS due reminder
          const dueMatch = subject.match(/FEeLS\s+Due\s+on\s+([^:]+):\s*(.+)/i);
          if (dueMatch) {
            const dateStr = dueMatch[1].trim();
            const title = dueMatch[2].trim();
            const courseCode = extractCourseCode(body) || extractCourseCode(subject);
            const parsedDue = Date.parse(dateStr);
            const dueTimestamp = Number.isNaN(parsedDue)
              ? sentSec + 2 * 86400
              : Math.floor(parsedDue / 1000);
            // Skip old FEeLS email reminders whose deadline passed more than 48 hours ago
            if (dueTimestamp < Math.floor(Date.now() / 1000) - 48 * 3600) {
              continue;
            }
            const linkMatch = body.match(/https?:\/\/feels\.pdn\.ac\.lk[^\s)]+/i);

            assignments.push({
              id: `email-feels-${msg.uid}`,
              title,
              courseName: courseCode || 'FEeLS Assignment',
              courseShortName: courseCode,
              dueTimestamp,
              url: linkMatch ? linkMatch[0] : 'https://feels.pdn.ac.lk/my/',
              moduleType: 'assign',
              source: 'email',
              submitted: false,
            });
            continue;
          }

          // 4. Relevant Notices (FEeLS announcements, lecturer emails, AR/Exam notices)
          if (isRelevantNotice(subject, body, attachmentNames)) {
            const courseCode = extractCourseCode(subject) || extractCourseCode(body);
            let category = 'Announcement';
            if (/AR's|Exam|Deans'|Students_/i.test(subject)) {
              category = 'Admin / Exam';
            } else if (/eng\.pdn\.ac\.lk/i.test(fromText) && !/noreply@pdn\.ac\.lk/i.test(fromText)) {
              category = 'Lecturer';
            }

            const cleanTitle = subject.replace(/^FEeLS\s+/i, '').trim() || 'University Notice';
            const linkMatch = body.match(/https?:\/\/feels\.pdn\.ac\.lk[^\s)]+/i);
            const hasPdf = attachmentNames.some((n) => /\.pdf$/i.test(n));

            notices.push({
              id: `notice-${msg.uid}`,
              title: cleanTitle,
              courseName: courseCode || category,
              category,
              snippet: hasPdf
                ? `Details in attached PDF. ${cleanSnippet(body)}`
                : cleanSnippet(body),
              sentTimestamp: sentSec,
              expiresAt: extractExpiryTimestamp(`${subject}\n${body}`, sentDate),
              url: linkMatch ? linkMatch[0] : '',
            });
          }
        } catch {
          // Skip malformed individual messages
        }
      }
    } finally {
      lock.release();
    }
  } catch (err) {
    if (/AUTHENTICATIONFAILED|Invalid credentials|Application-specific password/i.test(err.message || '')) {
      throw new Error('Invalid Gmail address or App Password. Make sure 2-Step Verification is enabled and you are using a Google App Password.');
    }
    throw new Error(`Gmail sync failed: ${err.message || 'Connection error'}`);
  } finally {
    try {
      await client.logout();
    } catch {
      // Ignore logout errors
    }
  }

  return { assignments, confirmations, notices };
}

module.exports = { syncGmail };
