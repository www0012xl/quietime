'use strict';

/**
 * Minimal offline iCalendar (.ics) reader for 静刻: extracts VEVENT start/end
 * and title for upcoming one-off meetings. No network, no recurrence expansion
 * (the first instance of a recurring event is kept as-is).
 */

function unfoldLines(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
}

function parseIcsDate(value) {
  const raw = String(value || '').trim();
  let m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(raw);
  if (m) {
    const [, y, mo, d, h, mi, s, z] = m;
    if (z) return { ms: Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)), allDay: false };
    return { ms: new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)).getTime(), allDay: false };
  }
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (m) {
    const [, y, mo, d] = m;
    return { ms: new Date(Number(y), Number(mo) - 1, Number(d), 0, 0, 0).getTime(), allDay: true };
  }
  return null;
}

function parseDuration(value) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value || '').trim());
  if (!m) return null;
  const w = Number(m[1] || 0);
  const d = Number(m[2] || 0);
  const h = Number(m[3] || 0);
  const mi = Number(m[4] || 0);
  const s = Number(m[5] || 0);
  const ms = (((w * 7 + d) * 24 + h) * 60 + mi) * 60000 + s * 1000;
  return ms > 0 ? ms : null;
}

function unescapeText(value) {
  return String(value || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function dedupeKey(ev) {
  return `${ev.uid || ev.title}|${ev.startAt}|${ev.endAt}`;
}

/**
 * Parse raw .ics text into upcoming events.
 * Options: now (epoch ms), horizonDays (default 14), includeRecentMin (30).
 * Returns { events: [{ uid, title, location, startAt, endAt, allDay }], total }.
 */
function parseIcs(text, { now = Date.now(), horizonDays = 14 } = {}) {
  const minEnd = now - 30 * 60000;
  const maxStart = now + horizonDays * 86400000;
  const events = [];
  let current = null;
  let total = 0;

  const finish = () => {
    if (!current) return;
    total += 1;
    const start = parseIcsDate(current.dtstart);
    if (!start) {
      current = null;
      return;
    }
    let endMs = null;
    if (current.dtend) {
      const parsedEnd = parseIcsDate(current.dtend);
      if (parsedEnd) endMs = parsedEnd.ms;
    }
    if (endMs === null && current.duration) {
      const dur = parseDuration(current.duration);
      if (dur) endMs = start.ms + dur;
    }
    if (endMs === null) endMs = start.ms + (start.allDay ? 86400000 : 3600000);
    if (endMs <= start.ms) endMs = start.ms + 3600000;
    if (endMs > minEnd && start.ms < maxStart) {
      const title = unescapeText(current.summary) || '未命名会议';
      events.push({
        uid: String(current.uid || `${title}-${start.ms}`).slice(0, 120),
        title: title.slice(0, 80),
        location: unescapeText(current.location).slice(0, 80),
        startAt: start.ms,
        endAt: endMs,
      });
    }
    current = null;
  };

  for (const rawLine of unfoldLines(text)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.toUpperCase() === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (line.toUpperCase() === 'END:VEVENT') {
      finish();
      continue;
    }
    if (!current) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const keyPart = line.slice(0, colon);
    const baseKey = keyPart.split(';')[0].toUpperCase();
    const value = line.slice(colon + 1);
    if (baseKey === 'DTSTART') current.dtstart = value;
    else if (baseKey === 'DTEND') current.dtend = value;
    else if (baseKey === 'DURATION') current.duration = value;
    else if (baseKey === 'SUMMARY') current.summary = value;
    else if (baseKey === 'LOCATION') current.location = value;
    else if (baseKey === 'UID') current.uid = value;
  }

  const seen = new Set();
  const unique = events.filter((ev) => {
    const key = dedupeKey(ev);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  unique.sort((a, b) => a.startAt - b.startAt);
  return { events: unique.slice(0, 40), total };
}

module.exports = { parseIcs, parseIcsDate, parseDuration };
