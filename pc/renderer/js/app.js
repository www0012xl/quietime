'use strict';

(function () {
  const api = window.quietime;
  const icon = window.QIcon;

  /* ------------------------------------------------------------------ */
  /* Constants + tiny utilities                                          */
  /* ------------------------------------------------------------------ */

  const ACTION_META = {
    mute: {
      label: '系统静音',
      tile: 'tile-mute',
      icon: 'volumeX',
      short: '静音',
      restoreDesc: '结束后取消静音并恢复开始前音量；开机时若仍在静音时段，会立即补执行。',
      durationCaption: '静音持续多久后恢复',
    },
    unmute: { label: '取消静音', tile: 'tile-unmute', icon: 'volume2', short: '取消静音' },
    volume: {
      label: '调节音量',
      tile: 'tile-volume',
      icon: 'volume1',
      short: '调节音量',
      restoreDesc: '结束后恢复开始前的音量和静音状态；开机时若仍在生效时段，会立即补执行。',
      durationCaption: '新音量持续多久后恢复',
    },
    lock: { label: '锁定屏幕', tile: 'tile-lock', icon: 'lock', short: '锁定屏幕' },
    displayOff: { label: '关闭显示器', tile: 'tile-displayOff', icon: 'monitorOff', short: '关闭显示器' },
    awake: {
      label: '保持唤醒',
      tile: 'tile-awake',
      icon: 'sun',
      short: '保持唤醒',
      durationCaption: '保持唤醒时长',
    },
    sleep: { label: '进入睡眠', tile: 'tile-sleep', icon: 'moon', short: '进入睡眠' },
  };
  const ACTION_ORDER = ['mute', 'unmute', 'volume', 'lock', 'displayOff', 'awake', 'sleep'];
  const RESTORE_ACTIONS = new Set(['mute', 'volume']);
  const AUDIO_ACTIONS = new Set(['mute', 'unmute', 'volume']);
  const AFTER_ACTION_LABELS = { none: '仅结束', lock: '锁屏', displayOff: '关屏', sleep: '睡眠' };
  const AFTER_ACTION_SHORT = { none: '', lock: ' → 锁屏', displayOff: ' → 关屏', sleep: ' → 睡眠' };

  const REPEAT_OPTIONS = [
    { type: 'once', label: '仅一次' },
    { type: 'daily', label: '每天' },
    { type: 'weekdays', label: '工作日' },
    { type: 'weekends', label: '周末' },
    { type: 'custom', label: '自定义' },
    { type: 'biweekly', label: '隔周' },
    { type: 'bigsmall', label: '大小周' },
    { type: 'cycle', label: '轮班' },
    { type: 'monthlyNth', label: '每月周几' },
    { type: 'monthlyWorkday', label: '每月工作日' },
  ];
  const FOCUS_PRESETS = [
    { focusMin: 25, breakMin: 5, cycles: 3, label: '25+5 分 × 3 轮' },
    { focusMin: 45, breakMin: 10, cycles: 2, label: '45+10 分 × 2 轮' },
  ];
  const WEEKDAYS = [
    { d: 0, label: '日' },
    { d: 1, label: '一' },
    { d: 2, label: '二' },
    { d: 3, label: '三' },
    { d: 4, label: '四' },
    { d: 5, label: '五' },
    { d: 6, label: '六' },
  ];
  const WEEKDAY_FULL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const START_GRACE_MS = 10 * 60 * 1000;
  const DURATION_PRESETS = [15, 30, 45, 60, 90, 120];
  const WHEEL_ITEM_HEIGHT = 44;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const prefersReducedMotion = () =>
    Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const pad2 = (n) => String(n).padStart(2, '0');

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function formatTime(hour, minute) {
    return `${pad2(hour)}:${pad2(minute)}`;
  }

  function formatDuration(minutes) {
    const total = Math.max(0, Math.round(Number(minutes) || 0));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h > 0 && m > 0) return `${h} 小时 ${m} 分`;
    if (h > 0) return `${h} 小时`;
    return `${m} 分钟`;
  }

  function formatClock(ts) {
    const d = new Date(ts);
    return formatTime(d.getHours(), d.getMinutes());
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function dateKeyFromDate(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function parseDateKey(key) {
    const parts = String(key || '').split('-').map(Number);
    return new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
  }

  function shiftDateKey(key, deltaDays) {
    const d = parseDateKey(key);
    return dateKeyFromDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + deltaDays));
  }

  function dayDiffFromToday(key) {
    const today = startOfDay(new Date());
    return Math.round((startOfDay(parseDateKey(key)).getTime() - today.getTime()) / 86400000);
  }

  /** e.g. "12月23日 周三" */
  function formatDateMain(key) {
    const d = parseDateKey(key);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAY_FULL[d.getDay()]}`;
  }

  function formatDateSub(key) {
    const d = parseDateKey(key);
    const diff = dayDiffFromToday(key);
    const today = new Date();
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === 2) return '后天';
    if (d.getFullYear() !== today.getFullYear()) return `${d.getFullYear()} 年`;
    return '仅此一次';
  }

  /** "今天 13:30" / "明天 07:00" / "12月25日 07:00" */
  function formatSessionEnd(ts, nowTs = Date.now()) {
    const d = new Date(ts);
    const now = new Date(nowTs);
    const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86400000);
    const time = formatTime(d.getHours(), d.getMinutes());
    if (diff === 0) return `今天 ${time}`;
    if (diff === 1) return `明天 ${time}`;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
  }

  /** Countdown text: "还有 13 小时 20 分" or "即将开始". */
  function formatCountdown(target, nowTs, withPrefix = true) {
    const diff = target - nowTs;
    if (diff < 60000) return '即将开始';
    const lead = withPrefix ? '还有 ' : '';
    if (diff < 3600000) return `${lead}${Math.floor(diff / 60000)} 分钟`;
    if (diff < 86400000) {
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      return m ? `${lead}${h} 小时 ${m} 分` : `${lead}${h} 小时`;
    }
    const days = Math.floor(diff / 86400000);
    const hours = Math.floor((diff % 86400000) / 3600000);
    return hours ? `${lead}${days} 天 ${hours} 小时` : `${lead}${days} 天`;
  }

  function weekdayLabels(days) {
    const order = [1, 2, 3, 4, 5, 6, 0];
    return order.filter((d) => days.includes(d)).map((d) => WEEKDAYS[d].label).join('、');
  }

  function shortRepeatLabel(schedule) {
    const repeat = schedule.repeat || {};
    switch (repeat.type) {
      case 'once':
        return '仅一次';
      case 'daily':
        return '每天';
      case 'weekdays':
        return '法定工作日';
      case 'weekends':
        return '周末';
      case 'biweekly': {
        const days = Array.from(new Set(repeat.days || []));
        return days.length ? `隔周${weekdayLabels(days)}` : '隔周';
      }
      case 'bigsmall':
        return '大小周';
      case 'cycle':
        return `上${repeat.workDays || 1}休${repeat.restDays || 1}`;
      case 'monthlyNth': {
        const wd = (WEEKDAYS[repeat.weekday] || { label: '一' }).label;
        return repeat.nth === -1 ? `每月末个周${wd}` : `每月第${repeat.nth}个周${wd}`;
      }
      case 'monthlyWorkday':
        return repeat.which === 'last' ? '每月末工作日' : '每月首个工作日';
      default: {
        const days = Array.from(new Set(repeat.days || []));
        if (days.length === 7) return '每天';
        if (days.length === 0) return '自定义';
        return `每周${weekdayLabels(days)}`;
      }
    }
  }

  function actionSummary(schedule) {
    if (schedule.action === 'volume') return `音量 ${schedule.volume}%`;
    if (schedule.action === 'awake') {
      return `保持唤醒 ${formatDuration(schedule.durationMin)}${AFTER_ACTION_SHORT[schedule.afterAction] || ''}`;
    }
    const meta = ACTION_META[schedule.action];
    return meta ? meta.short : '执行操作';
  }

  function formatClockTime(ts) {
    return formatClock(ts);
  }

  function formatShortWhen(ts) {
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts);
    const now = new Date();
    const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86400000);
    const time = formatTime(d.getHours(), d.getMinutes());
    if (diff === 0) return `今天 ${time}`;
    if (diff === -1) return `昨天 ${time}`;
    if (diff === 1) return `明天 ${time}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
  }

  function isPaused(schedule) {
    return Number.isFinite(schedule.pausedUntil) && schedule.pausedUntil > Date.now();
  }

  function pauseDateLabel(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  function upcomingSkipCount(schedule) {
    const today = dateKeyFromDate(new Date());
    return (Array.isArray(schedule.skipDates) ? schedule.skipDates : []).filter((key) => key >= today).length;
  }

  function progressPct(start, end, now) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
    return clamp(((now - start) / (end - start)) * 100, 0, 100);
  }

  function totalToTimeInput(totalMinutes) {
    const total = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
    return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
  }

  function parseTimeInput(value) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(value || '').trim());
    if (!m) return null;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(mi) || mi < 0 || mi > 59) return null;
    return h * 60 + mi;
  }

  function mondayKey(offsetDays = 0) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offsetDays);
    return dateKeyFromDate(d);
  }

  function mondayDayNumber(offsetDays = 0) {
    const key = mondayKey(offsetDays);
    const d = parseDateKey(key);
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  }

  function localDateDayNumber(date) {
    return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
  }

  function repeatWeekIndex(repeat, date) {
    const anchor = parseDateKey(repeat.anchor || '') || new Date(1970, 0, 5);
    const anchorMonday = localDateDayNumber(anchor) - ((anchor.getDay() + 6) % 7);
    const dateMonday = localDateDayNumber(date) - ((date.getDay() + 6) % 7);
    return Math.floor((dateMonday - anchorMonday) / 7);
  }

  function endMinutesFromStart(hour, minute, durationMin) {
    return (hour * 60 + minute + Math.round(durationMin)) % 1440;
  }

  function durationFromEndMinutes(hour, minute, endMinutes) {
    const diff = (((endMinutes - (hour * 60 + minute)) % 1440) + 1440) % 1440;
    return diff === 0 ? 1440 : diff;
  }

  function meetingRange(ev, nowTs = Date.now()) {
    const start = new Date(ev.startAt);
    const end = new Date(ev.endAt);
    const sameDay = startOfDay(start).getTime() === startOfDay(end).getTime();
    return `${formatSessionEnd(ev.startAt, nowTs)} – ${sameDay ? formatTime(end.getHours(), end.getMinutes()) : formatSessionEnd(ev.endAt, nowTs)}`;
  }

  function enabledCount(state) {
    return state.schedules.filter((s) => s.enabled).length;
  }

  function getNextSchedule(state) {
    const now = Date.now();
    return (
      state.schedules
        .filter((s) => s.enabled && typeof s.nextRunAt === 'number' && s.nextRunAt > now - START_GRACE_MS)
        .sort((a, b) => a.nextRunAt - b.nextRunAt)[0] || null
    );
  }

  function getLatestSession(state) {
    if (!state.sessions || state.sessions.length === 0) return null;
    return state.sessions.slice().sort((a, b) => b.startedAt - a.startedAt)[0];
  }

  function sortSchedules(schedules) {
    const enabled = schedules
      .filter((s) => s.enabled)
      .sort((a, b) => (a.nextRunAt || Number.MAX_SAFE_INTEGER) - (b.nextRunAt || Number.MAX_SAFE_INTEGER));
    const disabled = schedules
      .filter((s) => !s.enabled)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return [...enabled, ...disabled];
  }

  /* ------------------------------------------------------------------ */
  /* Templates                                                           */
  /* ------------------------------------------------------------------ */

  const TEMPLATES = [
    {
      key: 'night',
      featured: true,
      name: '夜间安眠',
      action: 'mute',
      volume: 30,
      hour: 22,
      minute: 30,
      restore: true,
      durationMin: 510,
      repeat: { type: 'daily' },
      title: '把夜晚，还给安静。',
      desc:
        '每天 22:30 自动静音，直到第二天 07:00 恢复原状。睡前不必再找静音键，也不会在深夜被一声提示音惊醒。',
      meta: ['每天 22:30', '静音 8 小时 30 分', '次日 07:00 恢复'],
    },
    {
      key: 'lunch',
      name: '午间小憩',
      action: 'mute',
      volume: 30,
      hour: 12,
      minute: 30,
      restore: true,
      durationMin: 45,
      repeat: { type: 'weekdays' },
      artLabel: '法定工作日 · 午间',
      artTime: '12:30',
      glyph: 'coffee',
      g1: '#58c7ff',
      g2: '#2f8bff',
      g3: '#3355d8',
      desc: '法定工作日 12:30 自动静音 45 分钟，13:15 准时恢复；法定节假日跳过，调休补班日照常执行。',
      meta: '法定工作日 · 45 分钟',
    },
    {
      key: 'focus',
      name: '深度工作',
      action: 'mute',
      volume: 30,
      hour: 9,
      minute: 30,
      restore: true,
      durationMin: 90,
      repeat: { type: 'weekdays' },
      artLabel: '法定工作日 · 上午',
      artTime: '09:30',
      glyph: 'zap',
      g1: '#ffc15e',
      g2: '#ff8a3d',
      g3: '#f0522b',
      desc: '法定工作日 09:30 进入 90 分钟的安静时段，集中处理最重要的一件事。',
      meta: '法定工作日 · 90 分钟',
    },
    {
      key: 'meeting',
      name: '会议专注',
      action: 'mute',
      volume: 30,
      hour: 14,
      minute: 0,
      restore: true,
      durationMin: 60,
      repeat: { type: 'weekdays' },
      artLabel: '法定工作日 · 午后',
      artTime: '14:00',
      glyph: 'users',
      g1: '#5fe3b5',
      g2: '#18b88a',
      g3: '#0a8a7a',
      desc: '14:00 起静音 1 小时，会议、通话或专注讨论都不再被提示音打断。',
      meta: '法定工作日 · 60 分钟',
    },
    {
      key: 'cinema',
      name: '周末影院',
      action: 'volume',
      volume: 65,
      hour: 20,
      minute: 0,
      restore: true,
      durationMin: 120,
      repeat: { type: 'weekends' },
      artLabel: '周末 · 夜晚',
      artTime: '20:00',
      glyph: 'film',
      g1: '#ff8fbe',
      g2: '#d65df0',
      g3: '#7b5bff',
      desc: '周末 20:00 把音量调到 65%，两小时后恢复，刚刚好的观影音量。',
      meta: '周末 · 65% · 2 小时',
    },
  ];

  function templatePayload(template) {
    return {
      name: template.name,
      action: template.action,
      volume: template.volume,
      hour: template.hour,
      minute: template.minute,
      restore: Boolean(template.restore),
      durationMin: template.durationMin,
      repeat:
        template.repeat.type === 'custom'
          ? { type: 'custom', days: template.repeat.days.slice() }
          : { ...template.repeat },
      enabled: true,
    };
  }

  /* ------------------------------------------------------------------ */
  /* App state                                                           */
  /* ------------------------------------------------------------------ */

  const app = {
    state: null,
    tab: 'home',
    busyToggle: new Set(),
    cardMotion: null,
    sheet: null,
    interactiveAt: 0,
    audioPollTimer: null,
    heroKey: null,
    renderedTab: null,
    navSig: null,
    navTab: null,
    navReady: false,
    activeBoxKey: null,
    overrideKind: 'off',
    overrideDate: '',
    hotkeyCapture: null,
    cdInput: { hours: 0, minutes: 15, seconds: 0 },
    timerTickTimer: null,
  };

  function applyState(nextState) {
    if (!nextState) return;
    // The main process both broadcasts state and returns it from IPC; skipping
    // an identical snapshot avoids double renders (and preserves transitions).
    if (app.state) {
      try {
        if (JSON.stringify(app.state) === JSON.stringify(nextState)) return;
      } catch (error) {
        /* fall through and render */
      }
    }
    app.state = nextState;
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Rendering: chrome                                                   */
  /* ------------------------------------------------------------------ */

  function positionNavPill(animate) {
    const nav = $('#nav');
    const pill = nav && nav.querySelector('.nav-pill');
    const active = nav && nav.querySelector('.nav-item.active');
    if (!pill || !active) return;
    const place = () => {
      pill.style.height = `${active.offsetHeight}px`;
      pill.style.transform = `translate3d(0, ${active.offsetTop}px, 0)`;
    };
    if (!animate) {
      pill.style.transition = 'none';
      place();
      void pill.offsetWidth;
      pill.style.transition = '';
    } else {
      place();
    }
    pill.classList.add('is-visible');
  }

  const VIEW_ENTER_SELECTORS = {
    home: ['.page-head', '.hero', '.quick-card'],
    schedules: ['.page-head', '.section-head', '.schedule-list > .schedule-card', '.empty'],
    timer: ['.page-head', '.timer-wrap > .timer-card'],
    templates: ['.page-head', '.feature-card', '.template-grid > .template-card'],
    settings: ['.page-head', '.settings-wrap > *'],
  };

  function animateViewEnter(view) {
    if (!view || prefersReducedMotion() || typeof view.animate !== 'function') return;
    const tab = view.dataset.view || app.tab;
    const selectors = VIEW_ENTER_SELECTORS[tab] || ['.page-head'];
    const seen = new Set();
    let index = 0;
    for (const selector of selectors) {
      for (const el of $$(selector, view)) {
        if (seen.has(el)) continue;
        seen.add(el);
        const delay = Math.min(index * 38, 300);
        index += 1;
        const head = el.classList.contains('page-head');
        el.animate(
          [
            { opacity: 0, transform: head ? 'translate3d(0, -8px, 0)' : 'translate3d(0, 14px, 0) scale(0.992)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
          ],
          {
            duration: head ? 320 : 380,
            delay,
            easing: 'cubic-bezier(0.22, 0.86, 0.28, 1)',
            fill: 'backwards',
          }
        );
      }
    }
  }

  function renderChrome() {
    const state = app.state;
    const audio = state.audio || { ok: false, muted: false, volume: 0 };
    const count = enabledCount(state);

    const navItems = [
      { tab: 'home', label: '首页', icon: 'home', badge: '' },
      { tab: 'schedules', label: '日程', icon: 'calendar', badge: count > 0 ? String(count) : '' },
      { tab: 'timer', label: '计时', icon: 'timer', badge: '' },
      { tab: 'templates', label: '模板', icon: 'sparkles', badge: '' },
      { tab: 'settings', label: '设置', icon: 'sliders', badge: '' },
    ];
    const nav = $('#nav');
    const navSig = navItems.map((item) => `${item.tab}:${item.label}:${item.icon}:${item.badge}`).join('|');
    if (nav && app.navSig !== navSig) {
      nav.innerHTML = `<span class="nav-pill" aria-hidden="true"></span>${navItems
        .map(
          (item) => `
        <button class="nav-item" type="button" data-action="nav" data-tab="${item.tab}">
          ${icon(item.icon)}<span>${item.label}</span>${item.badge ? `<span class="nav-badge">${item.badge}</span>` : ''}
        </button>`
        )
        .join('')}`;
      app.navSig = navSig;
    }
    const navChanged = Boolean(app.navReady && app.navTab && app.navTab !== app.tab);
    if (nav) {
      $$('.nav-item', nav).forEach((button) => {
        const active = button.dataset.tab === app.tab;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      });
      positionNavPill(navChanged);
    }
    app.navTab = app.tab;
    app.navReady = true;

    const offline = !audio.ok;
    const muted = audio.ok && audio.muted;
    const dotClass = offline ? 'is-offline' : muted ? 'is-muted' : '';
    const visual =
      offline || muted
        ? `<span class="muted-pill">${offline ? '离线' : '已静音'}</span>`
        : `<span class="mini-eq" aria-hidden="true"><span></span><span></span><span></span><span></span></span>`;

    $('#deviceCard').innerHTML = `
      <button class="device-card" type="button" data-action="hero-mute" ${offline ? 'disabled' : ''} title="${
        offline ? '音频服务不可用' : muted ? '点击取消静音' : '点击立即静音'
      }">
        <span class="device-head"><span class="status-dot ${dotClass}"></span>此电脑 · 系统声音</span>
        <span class="device-row">
          <span class="device-volume">${offline ? '--' : audio.volume}<small>%</small></span>
          <span class="device-visual">${visual}</span>
        </span>
        <span class="device-state">${
          offline ? '未检测到可用的播放设备' : muted ? '已静音 · 点击可取消静音' : '正在播放 · 点击可立即静音'
        }</span>
      </button>`;

    $('#versionFoot').textContent = `v${state.version || '1.2.4'}`;
  }

  /* ------------------------------------------------------------------ */
  /* Rendering: schedules view                                           */
  /* ------------------------------------------------------------------ */

  function renderHero(state) {
    const audio = state.audio || { ok: false, muted: false, volume: 0 };
    const offline = !audio.ok;
    const muted = audio.ok && audio.muted;
    const latest = getLatestSession(state);
    const next = getNextSchedule(state);
    const focus = state.focus;
    const awake = state.awakeSession;
    const now = Date.now();

    let title;
    let desc;
    if (offline) {
      title = '声音服务未连接';
      desc = '没有检测到可用的播放设备。日程仍会保留，设备恢复后即可继续使用。';
    } else if (focus) {
      const inFocus = focus.phase === 'focus';
      title = inFocus ? '此刻，万籁俱寂' : '休息一下';
      desc = `「专注循环」第 ${focus.cycle}/${focus.cycles} 轮${inFocus ? '专注' : '休息'} · ${formatSessionEnd(
        focus.phaseEndAt,
        now
      )}${inFocus ? '进入休息' : '继续专注'}`;
    } else if (latest) {
      title = muted ? '此刻，万籁俱寂' : '声音已开启';
      desc = `「${esc(latest.label)}」进行中 · ${formatSessionEnd(latest.endAt, now)} 自动恢复`;
    } else if (state.pendingRestore) {
      const pending = state.pendingRestore;
      title = '正在恢复声音';
      desc = `「${esc(pending.label)}」结束后的恢复原状未成功，正在自动重试 · 当前音量 ${audio.volume}%`;
    } else if (awake) {
      title = '电脑保持唤醒';
      desc = `「${esc(awake.label)}」保持唤醒至 ${formatSessionEnd(awake.endAt, now)}${
        AFTER_ACTION_SHORT[awake.afterAction] || ''
      } · 系统音量 ${audio.volume}%`;
    } else if (muted) {
      title = '此刻，万籁俱寂';
      desc = `系统已静音，所有播放都不会发出声音 · 音量 ${audio.volume}%`;
    } else {
      title = '声音已开启';
      desc = `系统音量 ${audio.volume}% · 扬声器正在正常播放。`;
    }

    const orbInner =
      muted || offline
        ? `<span class="moon-ic">${icon(offline ? 'volumeX' : 'moon')}</span>`
        : `<span class="eq" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></span>`;

    const heroClass = ['hero', muted ? 'is-muted' : '', offline ? 'is-offline' : ''].filter(Boolean).join(' ');
    const nextHtml = next
      ? `<div class="hero-next-main">
           <span class="hero-next-time">${formatTime(next.hour, next.minute)}</span>
           <span class="hero-next-name">${esc(next.name)} · ${esc(actionSummary(next))}</span>
         </div>
         <span class="hero-next-count" data-countdown="${next.nextRunAt}" data-prefix="">${formatCountdown(
           next.nextRunAt,
           now,
           true
         )}</span>`
      : `<span class="hero-next-empty">还没有启用的日程</span>
         <button class="hero-next-link" type="button" data-action="open-new">新建一条</button>`;

    return `
      <section class="${heroClass}" aria-label="当前声音状态">
        <span class="hero-tone" aria-hidden="true"></span>
        <div class="hero-main">
          <div class="hero-copy">
            <div class="hero-kicker"><span class="pulse-dot"></span>此刻 · 此电脑</div>
            <h2 class="hero-title">${title}</h2>
            <p class="hero-desc">${desc}</p>
            <div class="hero-actions">
              <button class="btn btn-light" type="button" data-action="hero-mute" ${offline ? 'disabled' : ''}>
                ${icon(muted ? 'volume2' : 'volumeX')}<span>${muted ? '取消静音' : '立即静音'}</span>
              </button>
              <button class="btn btn-ghost-light" type="button" data-action="open-templates">浏览模板</button>
            </div>
          </div>
          <div class="hero-art" aria-hidden="true">
            <span class="halo"></span>
            <span class="hero-pulse"></span>
            <span class="hero-pulse d2"></span>
            <span class="ring ring-2"></span>
            <span class="ring ring-1"></span>
            <div class="orb">${orbInner}</div>
          </div>
        </div>
        <div class="hero-next">
          <span class="hero-next-label">下一次</span>
          ${nextHtml}
        </div>
      </section>`;
  }

  function renderQuickPanel(state) {
    const now = Date.now();
    const focus = state.focus;
    const pending = state.pendingRestore;
    const awake = state.awakeSession;
    const sessions = (state.sessions || []).slice();
    const latestSession = sessions.sort((a, b) => b.startedAt - a.startedAt)[0] || null;
    const sessionsEnd = sessions.length ? Math.max(...sessions.map((s) => s.endAt)) : 0;
    const sessionsStart = sessions.length ? Math.min(...sessions.map((s) => s.startedAt)) : 0;

    let activeHtml = '';
    if (focus) {
      const inFocus = focus.phase === 'focus';
      const pct = progressPct(focus.phaseStartedAt, focus.phaseEndAt, now);
      const phaseHint = inFocus
        ? `每轮专注 ${focus.focusMin} 分 · 休息 ${focus.breakMin} 分`
        : `休息 ${focus.breakMin} 分钟，随后继续专注`;
      activeHtml = `
        <div class="active-box ${inFocus ? 'is-focus' : 'is-break'}" id="activeBox" data-kind="focus" data-active-key="focus:${esc(focus.id)}:${focus.phase}:${focus.cycle}">
          <div class="active-top">
            <span class="active-kicker">${icon(inFocus ? 'zap' : 'coffee')}<span>${
              inFocus ? '专注中' : '休息中'
            } · 第 ${focus.cycle}/${focus.cycles} 轮</span></span>
            <span class="active-end">${inFocus ? '至' : '休息至'} ${formatClockTime(focus.phaseEndAt)}</span>
          </div>
          <div class="active-main">
            <span class="active-remaining" data-countdown="${focus.phaseEndAt}" data-prefix="">${formatCountdown(
              focus.phaseEndAt,
              now,
              true
            )}</span>
            <span class="active-hint">${phaseHint}</span>
          </div>
          <div class="active-bar" aria-hidden="true"><span data-progress-start="${focus.phaseStartedAt}" data-progress-end="${
            focus.phaseEndAt
          }" style="width:${pct.toFixed(1)}%"></span></div>
          <div class="active-actions">
            ${
              inFocus
                ? `<button class="quick-btn primary" type="button" data-action="focus-extend" data-minutes="5">${icon(
                    'plus'
                  )}延长 5 分钟</button>`
                : ''
            }
            <button class="quick-btn" type="button" data-action="focus-stop">${icon('x')}结束专注并恢复</button>
          </div>
        </div>`;
    } else if (pending) {
      activeHtml = `
        <div class="active-box is-pending" id="activeBox" data-kind="pending-restore" data-active-key="pending-restore">
          <div class="active-top">
            <span class="active-kicker">${icon('volume2')}<span>恢复声音 · 自动重试中</span></span>
            <span class="active-end">已重试 ${Number(pending.attempts) || 0} 次</span>
          </div>
          <div class="active-main">
            <span class="active-remaining">恢复中</span>
            <span class="active-hint">「${esc(pending.label)}」结束后的恢复原状未成功，静刻会自动重试；也可立即手动恢复</span>
          </div>
          <div class="active-actions">
            <button class="quick-btn primary" type="button" data-action="restore-all">${icon('volume2')}立即恢复声音</button>
          </div>
        </div>`;
    } else if (latestSession) {
      const pct = progressPct(sessionsStart, sessionsEnd, now);
      const extra = sessions.length > 1 ? ` · 另有 ${sessions.length - 1} 个会话` : '';
      activeHtml = `
        <div class="active-box" id="activeBox" data-kind="session" data-active-key="session:${esc(latestSession.id)}">
          <div class="active-top">
            <span class="active-kicker">${icon('moon')}<span>${esc(latestSession.label)}${extra}</span></span>
            <span class="active-end">${formatSessionEnd(sessionsEnd, now)} 自动恢复</span>
          </div>
          <div class="active-main">
            <span class="active-remaining" data-countdown="${sessionsEnd}" data-prefix="">${formatCountdown(
              sessionsEnd,
              now,
              true
            )}</span>
            <span class="active-hint">${latestSession.origin === 'quick' ? '快捷临时静音' : '带恢复的声音会话'} · 期间保持静音</span>
          </div>
          <div class="active-bar" aria-hidden="true"><span data-progress-start="${sessionsStart}" data-progress-end="${sessionsEnd}" style="width:${pct.toFixed(
            1
          )}%"></span></div>
          <div class="active-actions">
            <button class="quick-btn primary" type="button" data-action="session-extend" data-minutes="10">${icon(
              'plus'
            )}延长 10 分钟</button>
            <button class="quick-btn" type="button" data-action="restore-all">${icon('volume2')}立即恢复声音</button>
          </div>
        </div>`;
    } else if (awake) {
      const pct = progressPct(awake.startedAt, awake.endAt, now);
      activeHtml = `
        <div class="active-box is-awake" id="activeBox" data-kind="awake" data-active-key="awake:${esc(awake.id)}">
          <div class="active-top">
            <span class="active-kicker">${icon('sun')}<span>保持唤醒 · ${esc(awake.label)}</span></span>
            <span class="active-end">至 ${formatClockTime(awake.endAt)}${esc(AFTER_ACTION_SHORT[awake.afterAction] || '')}</span>
          </div>
          <div class="active-main">
            <span class="active-remaining" data-countdown="${awake.endAt}" data-prefix="">${formatCountdown(awake.endAt, now, true)}</span>
            <span class="active-hint">期间阻止电脑自动睡眠</span>
          </div>
          <div class="active-bar" aria-hidden="true"><span data-progress-start="${awake.startedAt}" data-progress-end="${
            awake.endAt
          }" style="width:${pct.toFixed(1)}%"></span></div>
        </div>`;
    }

    const pendingParts = [];
    if (awake && (focus || latestSession)) {
      pendingParts.push(`保持唤醒至 ${formatClockTime(awake.endAt)}${esc(AFTER_ACTION_SHORT[awake.afterAction] || '')}`);
    }
    const timers = (state.timers || []).slice().sort((a, b) => a.runAt - b.runAt);
    for (const timer of timers) pendingParts.push(`${formatClockTime(timer.runAt)} ${esc(timer.label)}`);
    const pendingHtml = pendingParts.length
      ? `<div class="quick-pending"><span class="pending-label">${icon('timer')}待执行</span><span class="pending-list">${pendingParts.join(
          ' · '
        )}</span>${
          timers.length ? `<button class="qlink" type="button" data-action="cancel-timers">取消延迟</button>` : ''
        }</div>`
      : '';

    const untilDate = new Date(now + 30 * 60000);
    const untilDefault = totalToTimeInput(untilDate.getHours() * 60 + untilDate.getMinutes());
    const events = ((state.ics && state.ics.events) || []).filter((ev) => ev.endAt > now + 60000).slice(0, 3);
    const meetingsHtml = events.length
      ? `<div class="meeting-list">${events
          .map((ev) => {
            const started = ev.startAt <= now;
            return `<div class="meeting-row">
              <div class="meeting-info">
                <div class="meeting-title">${esc(ev.title)}${started ? '<span class="pill pill-active">进行中</span>' : ''}</div>
                <div class="meeting-time">${esc(meetingRange(ev, now))}${ev.location ? ` · ${esc(ev.location)}` : ''}</div>
              </div>
              <button class="quick-btn primary small" type="button" data-action="meeting-join" data-end="${ev.endAt}" data-title="${esc(
                ev.title
              )}">${started ? '静音至结束' : '静音至会议结束'}</button>
            </div>`;
          })
          .join('')}</div>`
      : '';
    const icsMeta = state.ics && state.ics.fileName
      ? `<span class="meeting-source">${esc(state.ics.fileName)} · 未来 14 天 ${((state.ics.events || []).length)} 场</span>`
      : '';

    return `
      <section class="quick-card" id="quickPanel" aria-label="快捷定时">
        <div class="quick-head">
          <div>
            <div class="quick-title">快捷定时</div>
            <div class="quick-sub">不用建日程，现在就开始；进行中的会话可延长或立即恢复</div>
          </div>
        </div>
        ${activeHtml}
        ${pendingHtml}
        <div class="quick-row">
          <span class="quick-row-label">临时静音</span>
          <div class="quick-chips">
            ${[15, 30, 60]
              .map(
                (m) =>
                  `<button class="qchip" type="button" data-action="quick-mute" data-minutes="${m}">${icon('moon')}${m} 分钟</button>`
              )
              .join('')}
            <span class="quick-until">
              <input class="time-input" type="time" id="quickUntil" step="60" value="${untilDefault}" aria-label="静音到几点" />
              <button class="qchip" type="button" data-action="quick-until">${icon('clock')}静音到</button>
            </span>
          </div>
        </div>
        <div class="quick-row">
          <span class="quick-row-label">专注循环</span>
          <div class="quick-chips">
            ${FOCUS_PRESETS.map(
              (p) =>
                `<button class="qchip${focus ? ' is-dim' : ''}" type="button" data-action="focus-start" data-focus="${
                  p.focusMin
                }" data-break="${p.breakMin}" data-cycles="${p.cycles}" ${focus ? 'disabled' : ''}>${icon('zap')}${p.label}</button>`
            ).join('')}
          </div>
        </div>
        <div class="quick-row">
          <span class="quick-row-label">延迟执行</span>
          <div class="quick-chips">
            <button class="qchip" type="button" data-action="quick-delay" data-delay="lock" data-minutes="30">${icon(
              'lock'
            )}30 分后锁屏</button>
            <button class="qchip" type="button" data-action="quick-delay" data-delay="displayOff" data-minutes="30">${icon(
              'monitorOff'
            )}30 分后关屏</button>
            <button class="qchip" type="button" data-action="quick-delay" data-delay="sleep" data-minutes="30">${icon(
              'moon'
            )}30 分后睡眠</button>
          </div>
        </div>
        <div class="quick-meeting">
          <div class="quick-meeting-head">
            <span class="quick-row-label">${icon('users')}本地会议</span>
            <span class="quick-meeting-actions">
              ${icsMeta}
              <button class="qlink" type="button" data-action="meeting-import">${icon('folder')}导入 .ics</button>
              ${
                state.ics && state.ics.events && state.ics.events.length
                  ? '<button class="qlink" type="button" data-action="meeting-clear">清除</button>'
                  : ''
              }
            </span>
          </div>
          ${
            meetingsHtml ||
            '<div class="meeting-empty">导入本地 .ics 日历文件（Outlook / Apple 日历导出），会议前 5 分钟提醒，并可一键静音至会议结束。只读取本地文件，不联网。</div>'
          }
        </div>
      </section>`;
  }

  function scheduleCardHtml(schedule, ctx) {
    const { isNext, isActive, now } = ctx;
    const meta = ACTION_META[schedule.action] || ACTION_META.mute;
    const restores = RESTORE_ACTIONS.has(schedule.action) && schedule.restore;
    const isOnce = schedule.repeat && schedule.repeat.type === 'once';
    const hasError = schedule.lastStatus === 'error';
    const paused = isPaused(schedule);
    const skipCount = upcomingSkipCount(schedule);

    const badges = [];
    if (isActive) badges.push('<span class="pill pill-active">进行中</span>');
    if (paused) badges.push(`<span class="pill pill-paused">已暂停至 ${pauseDateLabel(schedule.pausedUntil)}</span>`);
    else if (skipCount > 0 && schedule.enabled) badges.push(`<span class="pill pill-skip">已跳过 ${skipCount} 次</span>`);
    if (hasError) badges.push('<span class="pill pill-error">上次失败</span>');
    else if (!schedule.enabled && isOnce && schedule.lastStatus === 'done') {
      badges.push('<span class="pill pill-done">已完成</span>');
    } else if (!schedule.enabled && schedule.lastStatus === 'missed') {
      badges.push('<span class="pill pill-done">已错过</span>');
    } else if (!schedule.enabled && schedule.lastStatus === 'skipped') {
      badges.push('<span class="pill pill-done">已跳过</span>');
    }

    const metaParts = [
      `<span>${esc(shortRepeatLabel(schedule))}</span>`,
      `<b>${formatTime(schedule.hour, schedule.minute)}</b>`,
      `<span>${esc(actionSummary(schedule))}</span>`,
    ];
    if (restores) metaParts.push(`<span>${formatDuration(schedule.durationMin)}后恢复</span>`);

    let extraLine = '';
    if (hasError && schedule.lastError) {
      extraLine = `<span class="s-count is-error" title="${esc(schedule.lastError)}">上次失败：${esc(schedule.lastError)}</span>`;
    } else if (paused) {
      extraLine = `<span class="s-count">暂停中 · ${pauseDateLabel(schedule.pausedUntil)}结束后恢复执行${
        typeof schedule.nextRunAt === 'number' ? ` · 之后还有 <span data-countdown="${schedule.nextRunAt}" data-prefix="">${formatCountdown(
          schedule.nextRunAt,
          now,
          true
        )}</span>` : ''
      }</span>`;
    } else if (schedule.enabled && typeof schedule.nextRunAt === 'number') {
      const prefix = isNext ? '下一次 · ' : '';
      extraLine = `<span class="s-count" data-countdown="${schedule.nextRunAt}" data-prefix="${prefix}">${prefix}${formatCountdown(
        schedule.nextRunAt,
        now,
        true
      )}</span>`;
    }

    let lastLine = '';
    if (!hasError && schedule.lastStatus) {
      const when = schedule.lastRunAt ? formatShortWhen(schedule.lastRunAt) : '';
      let text;
      switch (schedule.lastStatus) {
        case 'done':
          text = `上次执行：${when || '已执行'} · 成功`;
          break;
        case 'skipped':
          text = `上次结果：${when || ''} 已跳过（过期或未执行）`;
          break;
        case 'missed':
          text = `上次结果：${when || ''} 已错过（一次性日程过期）`;
          break;
        default:
          text = '';
      }
      if (text) lastLine = `<span class="s-last">${esc(text)}</span>`;
    }

    return `
      <div class="schedule-card ${schedule.enabled ? '' : 'is-off'}" role="button" tabindex="0" data-action="open-edit" data-id="${esc(
        schedule.id
      )}" aria-label="编辑日程：${esc(schedule.name)}" aria-haspopup="menu" title="点击编辑，右键更多操作">
        <span class="tile ${meta.tile}">${icon(meta.icon)}</span>
        <div class="s-body">
          <div class="s-title-row">
            <span class="s-name">${esc(schedule.name)}</span>
            ${badges.join('')}
          </div>
          <div class="s-meta">${metaParts.join('<span class="sep"></span>')}</div>
          ${extraLine}
          ${lastLine}
        </div>
        <button class="switch ${schedule.enabled ? 'on' : ''}" type="button" role="switch" aria-checked="${
          schedule.enabled
        }" aria-label="${schedule.enabled ? '停用' : '启用'}日程：${esc(schedule.name)}" data-action="toggle-schedule" data-id="${esc(
          schedule.id
        )}"><span class="switch-knob"></span></button>
      </div>`;
  }

  function renderHomeView() {
    const state = app.state;
    const now = new Date();
    const eyebrow = `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAY_FULL[now.getDay()]}`;
    const hour = now.getHours();
    const greeting = hour < 6 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    return `
      <div class="page-head">
        <div>
          <div class="page-eyebrow">${eyebrow}</div>
          <h1 class="page-title">${greeting}</h1>
          <p class="page-sub">此刻的声音状态与快捷定时，都在这里。</p>
        </div>
      </div>
      ${renderHero(state)}
      ${renderQuickPanel(state)}`;
  }

  function renderSchedulesView() {
    const state = app.state;
    const now = Date.now();
    const next = getNextSchedule(state);
    const activeIds = new Set((state.sessions || []).map((session) => session.scheduleId).filter(Boolean));
    const schedules = sortSchedules(state.schedules);
    const count = enabledCount(state);

    const date = new Date();
    const eyebrow = `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_FULL[date.getDay()]}`;

    let listHtml;
    if (schedules.length === 0) {
      listHtml = `
        <div class="empty">
          <div class="empty-art">${icon('moon')}</div>
          <h3 class="empty-title">还没有日程</h3>
          <p class="empty-text">设一个时间，让电脑在该安静的时候安静下来。可以静音、调节音量，也可以锁屏、关屏或进入睡眠。</p>
          <div class="empty-actions">
            <button class="btn btn-primary" type="button" data-action="open-new">${icon('plus')}新建日程</button>
            <button class="btn btn-secondary" type="button" data-action="open-templates">从模板开始</button>
          </div>
          <div class="empty-foot">
            <span>${icon('clock')}到点自动执行</span>
            <span>${icon('rotate')}结束后自动恢复</span>
            <span>${icon('panel')}最小化后仍在后台运行</span>
          </div>
        </div>`;
    } else {
      listHtml = `<div class="schedule-list">${schedules
        .map((s) =>
          scheduleCardHtml(s, {
            isNext: Boolean(next && next.id === s.id),
            isActive: activeIds.has(s.id),
            now,
          })
        )
        .join('')}</div>`;
    }

    return `
      <div class="page-head">
        <div>
          <div class="page-eyebrow">${eyebrow}</div>
          <h1 class="page-title">日程</h1>
          <p class="page-sub">按你的节奏，安排声音与状态。</p>
        </div>
        <button class="add-btn" type="button" data-action="open-new" aria-label="新建日程" title="新建日程">${icon('plus')}</button>
      </div>
      <div class="section-head">
        <h2 class="section-title">我的日程 <span class="count-badge">${count}</span></h2>
        ${
          schedules.length > 0
            ? `<button class="text-btn" type="button" data-action="open-templates">从模板添加${icon('chevronRight')}</button>`
            : ''
        }
      </div>
      ${listHtml}`;
  }

  /* ------------------------------------------------------------------ */
  /* Rendering: timer view (stopwatch / countdown)                       */
  /* ------------------------------------------------------------------ */

  function formatTimerClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }

  function timerSnapshot(state, now = Date.now()) {
    const sw = (state && state.stopwatch) || {};
    const swMs = Math.max(0, Number(sw.elapsedMs) || 0) + (sw.running && sw.startedAt ? Math.max(0, now - sw.startedAt) : 0);
    const cd = (state && state.countdown) || {};
    const cdFinished = Boolean(cd.finishedAt) && !cd.running;
    const cdMs = cd.running && cd.endAt ? Math.max(0, cd.endAt - now) : cdFinished ? 0 : Math.max(0, Number(cd.remainingMs) || 0);
    return {
      swRunning: Boolean(sw.running),
      swMs,
      cdRunning: Boolean(cd.running),
      cdMs,
      cdFinished,
      cdTotalMs: Math.max(0, Number(cd.totalMs) || 0),
    };
  }

  function renderTimerView() {
    const state = app.state;
    const t = timerSnapshot(state);
    const input = app.cdInput || { hours: 0, minutes: 15, seconds: 0 };
    const swStatus = t.swRunning ? '计时中' : t.swMs > 0 ? '已暂停' : '未开始';
    const cdStatus = t.cdFinished ? '时间到' : t.cdRunning ? '倒计时中' : t.cdMs > 0 ? '已暂停' : '未开始';
    const cdActive = t.cdRunning || t.cdMs > 0 || t.cdFinished;
    const anyTimerActive = t.swRunning || t.swMs > 0 || cdActive;
    const floatHidden = Boolean(state.floatHidden);
    const presets = [
      [5, '5 分钟'],
      [15, '15 分钟'],
      [25, '25 分钟'],
      [45, '45 分钟'],
      [60, '1 小时'],
    ];

    const countdownBody = cdActive
      ? `
        <div class="timer-display ${t.cdFinished ? 'is-finished' : ''}" id="countdownDisplay" data-kind="countdown">${formatTimerClock(t.cdMs)}</div>
        <div class="timer-actions">
          ${
            t.cdFinished
              ? `<button class="btn btn-primary" type="button" data-action="countdown-restart" data-total="${t.cdTotalMs}" ${t.cdTotalMs < 1000 ? 'disabled' : ''}>${icon('rotate')}再来一次</button>`
              : t.cdRunning
              ? `<button class="btn btn-secondary" type="button" data-action="countdown-pause">${icon('pause')}暂停</button>`
              : `<button class="btn btn-primary" type="button" data-action="countdown-resume">${icon('play')}继续</button>`
          }
          <button class="btn btn-secondary" type="button" data-action="countdown-reset">${icon('x')}${t.cdFinished ? '知道了' : '重置'}</button>
        </div>`
      : `
        <div class="timer-setup">
          <div class="timer-inputs">
            <label class="timer-input-box">
              <input id="cdHours" type="number" min="0" max="23" value="${clamp(Math.round(Number(input.hours) || 0), 0, 23)}" inputmode="numeric" aria-label="小时" />
              <span>时</span>
            </label>
            <label class="timer-input-box">
              <input id="cdMinutes" type="number" min="0" max="59" value="${clamp(Math.round(Number(input.minutes) || 0), 0, 59)}" inputmode="numeric" aria-label="分钟" />
              <span>分</span>
            </label>
            <label class="timer-input-box">
              <input id="cdSeconds" type="number" min="0" max="59" value="${clamp(Math.round(Number(input.seconds) || 0), 0, 59)}" inputmode="numeric" aria-label="秒" />
              <span>秒</span>
            </label>
          </div>
          <div class="timer-presets">
            ${presets
              .map(
                ([minutes, label]) =>
                  `<button class="qchip" type="button" data-action="countdown-preset" data-minutes="${minutes}">${label}</button>`
              )
              .join('')}
          </div>
          <div class="timer-actions">
            <button class="btn btn-primary" type="button" data-action="countdown-start">${icon('play')}开始倒计时</button>
          </div>
        </div>`;

    return `
      <div class="page-head">
        <div>
          <div class="page-eyebrow">工具</div>
          <h1 class="page-title">计时</h1>
          <p class="page-sub">一个悬浮小球，随时看见计时与倒计时。</p>
        </div>
      </div>
      <div class="timer-wrap">
        <section class="timer-card" id="stopwatchCard" aria-label="计时器">
          <div class="timer-head">
            <span class="timer-icon si-blue">${icon('timer')}</span>
            <div class="timer-copy">
              <h2 class="timer-title">计时器</h2>
              <p class="timer-desc">点击开始计时，桌面上会自动出现悬浮小球，实时显示经过时间。</p>
            </div>
            <span class="timer-pill ${t.swRunning ? 'is-on' : t.swMs > 0 ? 'is-paused' : ''}">${swStatus}</span>
          </div>
          <div class="timer-display" id="stopwatchDisplay" data-kind="stopwatch">${formatTimerClock(t.swMs)}</div>
          <div class="timer-actions">
            ${
              t.swRunning
                ? `<button class="btn btn-secondary" type="button" data-action="stopwatch-pause">${icon('pause')}暂停</button>`
                : `<button class="btn btn-primary" type="button" data-action="stopwatch-start">${icon('play')}${t.swMs > 0 ? '继续计时' : '开始计时'}</button>`
            }
            ${
              t.swRunning || t.swMs > 0
                ? `<button class="btn btn-secondary" type="button" data-action="stopwatch-reset">${icon('rotate')}归零</button>`
                : ''
            }
          </div>
        </section>

        <section class="timer-card" id="countdownCard" aria-label="定时器">
          <div class="timer-head">
            <span class="timer-icon si-orange">${icon('clock')}</span>
            <div class="timer-copy">
              <h2 class="timer-title">定时器</h2>
              <p class="timer-desc">设置倒计时时长，开始后悬浮小球会显示剩余时间，结束时提醒你。</p>
            </div>
            <span class="timer-pill ${t.cdRunning ? 'is-on' : t.cdFinished ? 'is-finished' : t.cdMs > 0 ? 'is-paused' : ''}">${cdStatus}</span>
          </div>
          ${countdownBody}
        </section>

        <div class="timer-foot">
          <p class="timer-hint">悬浮小球仅会在计时或倒计时进行时出现，按住小球即可拖动位置；归零或重置后自动消失。右键小球可暂停、重置或隐藏。</p>
          ${
            anyTimerActive
              ? `<button class="mini-btn" type="button" data-action="${floatHidden ? 'float-show' : 'float-hide'}">${
                  floatHidden ? '显示悬浮球' : '隐藏悬浮球'
                }</button>`
              : ''
          }
        </div>
      </div>`;
  }

  function updateTimerDisplays() {
    if (!app.state || app.tab !== 'timer') return;
    const now = Date.now();
    const t = timerSnapshot(app.state, now);
    const swEl = $('#stopwatchDisplay');
    if (swEl) swEl.textContent = formatTimerClock(t.swMs);
    const cdEl = $('#countdownDisplay');
    if (cdEl) cdEl.textContent = formatTimerClock(t.cdMs);
  }

  function syncTimerTicker() {
    const shouldRun = app.tab === 'timer';
    if (shouldRun && !app.timerTickTimer) {
      app.timerTickTimer = setInterval(updateTimerDisplays, 250);
    } else if (!shouldRun && app.timerTickTimer) {
      clearInterval(app.timerTickTimer);
      app.timerTickTimer = null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Rendering: templates view                                           */
  /* ------------------------------------------------------------------ */

  function featuredArtSvg() {
    return `
      <svg class="feature-art" viewBox="0 0 280 280" aria-hidden="true">
        <defs>
          <linearGradient id="faMoon" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#ffffff"/>
            <stop offset="1" stop-color="#dcd8ff"/>
          </linearGradient>
          <mask id="faCut">
            <rect width="280" height="280" fill="#000000"/>
            <circle cx="132" cy="150" r="64" fill="#ffffff"/>
            <circle cx="158" cy="124" r="54" fill="#000000"/>
          </mask>
        </defs>
        <circle cx="140" cy="140" r="112" fill="rgba(255,255,255,0.07)" stroke="rgba(255,255,255,0.22)" stroke-width="1.5"/>
        <circle cx="140" cy="140" r="124" fill="none" stroke="rgba(255,255,255,0.26)" stroke-width="2.5"
                stroke-linecap="round" stroke-dasharray="470 310" transform="rotate(-70 140 140)"/>
        <circle cx="140" cy="140" r="88" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1.5" stroke-dasharray="3 9"/>
        <g opacity="0.3" transform="translate(5 7)">
          <rect width="280" height="280" fill="#161046" mask="url(#faCut)"/>
        </g>
        <rect width="280" height="280" fill="url(#faMoon)" mask="url(#faCut)"/>
        <path d="M215 70 C217.3 83 223.7 89.4 236.7 91.7 C223.7 94 217.3 100.4 215 113.4 C212.7 100.4 206.3 94 193.3 91.7 C206.3 89.4 212.7 83 215 70 Z" fill="#ffffff"/>
        <circle cx="226" cy="140" r="7" fill="#ffffff" fill-opacity="0.88"/>
        <circle cx="200" cy="176" r="4.5" fill="#ffffff" fill-opacity="0.6"/>
        <circle cx="62" cy="84" r="3.5" fill="#ffffff" fill-opacity="0.55"/>
        <circle cx="78" cy="212" r="2.5" fill="#ffffff" fill-opacity="0.45"/>
      </svg>`;
  }

  function renderTemplatesView() {
    const featured = TEMPLATES.find((t) => t.featured);
    const grid = TEMPLATES.filter((t) => !t.featured);

    return `
      <div class="page-head">
        <div>
          <div class="page-eyebrow">发现</div>
          <h1 class="page-title">模板</h1>
          <p class="page-sub">挑一个现成的节奏，一键加入你的日程。</p>
        </div>
      </div>

      <section class="feature-card" aria-label="编辑精选：夜间安眠">
        <div class="feature-copy">
          <span class="feature-tag">${icon('star')}${esc(featured.tag || '编辑精选')}</span>
          <h2 class="feature-title">${esc(featured.title)}</h2>
          <p class="feature-desc">${esc(featured.desc)}</p>
          <div class="feature-foot">
            <div class="feature-meta">
              ${featured.meta.map((m) => `<span>${icon('clock')}${esc(m)}</span>`).join('')}
            </div>
            <button class="btn btn-light" type="button" data-action="use-template" data-template="${featured.key}">
              ${icon('plus')}添加到日程
            </button>
          </div>
        </div>
        ${featuredArtSvg()}
      </section>

      <div class="template-grid">
        ${grid
          .map(
            (t) => `
          <article class="template-card" aria-label="${esc(t.name)}模板">
            <div class="t-art" style="--g1:${t.g1};--g2:${t.g2};--g3:${t.g3}">
              <div class="t-art-top">
                <span class="t-art-label">${esc(t.artLabel)}</span>
                <span class="t-glyph">${icon(t.glyph)}</span>
              </div>
              <div class="t-art-time">${esc(t.artTime)}</div>
            </div>
            <div class="t-body">
              <h3 class="t-title">${esc(t.name)}</h3>
              <p class="t-desc">${esc(t.desc)}</p>
              <div class="t-foot">
                <span class="t-meta">${icon('clock')}${esc(t.meta)}</span>
                <button class="btn-add" type="button" data-action="use-template" data-template="${t.key}" aria-label="添加模板：${esc(
                  t.name
                )}">${icon('plus')}添加</button>
              </div>
            </div>
          </article>`
          )
          .join('')}
      </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* Rendering: settings view                                            */
  /* ------------------------------------------------------------------ */

  function switchHtml(key, on, label) {
    return `<button class="switch ${on ? 'on' : ''}" type="button" role="switch" aria-checked="${on}" aria-label="${esc(
      label
    )}" data-action="toggle-setting" data-key="${key}"><span class="switch-knob"></span></button>`;
  }

  function renderReportCard(state) {
    const today = new Date();
    const stats = state.stats || {};
    const daysMap = stats.days || {};
    const week = [];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const key = dateKeyFromDate(d);
      const rec = daysMap[key] || { done: 0, catchUps: 0, skipped: 0, missed: 0, mutedMin: 0, focusMin: 0 };
      week.push({
        key,
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        weekday: WEEKDAYS[d.getDay()].label,
        done: rec.done,
        catchUps: rec.catchUps,
        skipped: rec.skipped,
        missed: rec.missed,
        mutedMin: rec.mutedMin,
        focusMin: rec.focusMin,
        quiet: rec.mutedMin + rec.focusMin,
      });
    }
    const sum = (field) => week.reduce((acc, d) => acc + (d[field] || 0), 0);
    const totalQuiet = sum('quiet');
    const totalFocus = sum('focusMin');
    const totalDone = sum('done');
    const totalCatch = sum('catchUps');
    const totalSkipped = sum('skipped') + sum('missed');
    const maxQuiet = Math.max(30, ...week.map((d) => d.quiet));
    const chart = week
      .map((d) => {
        const height = d.quiet > 0 ? Math.max(8, Math.round((d.quiet / maxQuiet) * 100)) : 0;
        const hours = d.quiet > 0 ? `${Math.round((d.quiet / 60) * 10) / 10}h` : '';
        return `<div class="report-col" title="${d.label} 周${d.weekday} · 安静 ${formatDuration(d.quiet)}">
          <div class="report-bar-wrap"><span class="report-bar ${d.quiet > 0 ? 'has' : ''}" style="height:${height}%"></span></div>
          <span class="report-day">${d.weekday}</span>
          <span class="report-mins">${hours || '—'}</span>
        </div>`;
      })
      .join('');
    const top = Object.values(stats.bySchedule || {})
      .filter((item) => item && item.done + item.skipped + item.missed + item.catchUps > 0)
      .sort((a, b) => b.done + b.skipped + b.missed - (a.done + a.skipped + a.missed))
      .slice(0, 3);
    const schedHtml = top.length
      ? top
          .map(
            (item) => `<div class="report-sched-row">
              <span class="report-sched-name">${esc(item.name)}</span>
              <span class="report-sched-meta">执行 ${item.done} · 跳过 ${item.skipped + item.missed} · 补执行 ${item.catchUps}</span>
            </div>`
          )
          .join('')
      : '<div class="report-empty">执行日程或开始专注后，这里会按天汇总安静时长与执行情况。</div>';

    return `
      <div class="group-label">时间报告 · 近 7 天</div>
      <div class="group-card report-card" id="reportCard">
        <div class="report-stats">
          <div class="report-stat"><b>${formatDuration(totalQuiet)}</b><span>安静时长</span></div>
          <div class="report-stat"><b>${formatDuration(totalFocus)}</b><span>专注时长</span></div>
          <div class="report-stat"><b>${totalDone} 次</b><span>按时执行</span></div>
          <div class="report-stat"><b>${totalCatch} / ${totalSkipped}</b><span>补执行 / 跳过</span></div>
        </div>
        <div class="report-chart" aria-label="近 7 天安静时长">${chart}</div>
        <div class="report-sched">
          <div class="report-sub">日程执行排行</div>
          ${schedHtml}
        </div>
      </div>`;
  }

  function renderOverrideCard(state) {
    const ov = state.workdayOverrides || { off: [], work: [] };
    const rows = [
      ...(ov.off || []).map((date) => ({ date, kind: 'off' })),
      ...(ov.work || []).map((date) => ({ date, kind: 'work' })),
    ].sort((a, b) => b.date.localeCompare(a.date));
    const list = rows.length
      ? `<div class="override-list">${rows
          .map((row) => {
            const d = parseDateKey(row.date);
            return `<div class="override-row">
              <span class="override-date">${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAY_FULL[d.getDay()]}</span>
              <span class="pill ${row.kind === 'off' ? 'pill-off' : 'pill-work'}">${row.kind === 'off' ? '放假' : '补班'}</span>
              <button class="override-remove" type="button" data-action="remove-override" data-date="${row.date}" aria-label="移除 ${row.date} 例外">${icon('x')}</button>
            </div>`;
          })
          .join('')}</div>`
      : '<div class="override-empty">还没有自定义例外。公司额外放假或调休补班时，在上面加一天即可。</div>';
    const kind = app.overrideKind === 'work' ? 'work' : 'off';
    return `
      <div class="group-card override-card" id="overrideCard">
        <div class="override-add">
          <input class="date-input" type="date" id="overrideDate" value="${esc(app.overrideDate || '')}" aria-label="例外日期" />
          <div class="segmented mini-seg" id="overrideKind" role="radiogroup" aria-label="例外类型">
            <button class="seg-btn ${kind === 'off' ? 'is-selected' : ''}" type="button" role="radio" aria-checked="${
              kind === 'off'
            }" data-override-kind="off">放假</button>
            <button class="seg-btn ${kind === 'work' ? 'is-selected' : ''}" type="button" role="radio" aria-checked="${
              kind === 'work'
            }" data-override-kind="work">补班</button>
          </div>
          <button class="mini-btn" type="button" data-action="add-override">添加</button>
        </div>
        ${list}
      </div>`;
  }

  function hotkeyKeycaps(accelerator) {
    const parts = String(accelerator || '')
      .split('+')
      .map((part) => part.trim())
      .filter(Boolean);
    return parts.map((part) => `<kbd>${esc(part)}</kbd>`).join('<span class="hotkey-plus">+</span>');
  }

  function renderHotkeyRow(state, kind, title, desc, iconName, iconClass) {
    const settings = state.settings || {};
    const accel = (settings.hotkeys && settings.hotkeys[kind]) || '';
    const status = (state.hotkeyStatus && state.hotkeyStatus[kind]) || {};
    const capturing = Boolean(app.hotkeyCapture && app.hotkeyCapture.kind === kind);
    const failed = !capturing && Boolean(accel) && (status.error || status.registered === false);
    const descText = capturing
      ? app.hotkeyCapture.error || '请按下新的快捷键，按 Esc 取消。'
      : failed
      ? `未生效：${status.error || '快捷键被占用'}`
      : desc;
    let controls;
    if (capturing) {
      controls = `<span class="hotkey-recording">${icon('zap')}按下组合键…</span>
        <button class="mini-btn" type="button" data-action="hotkey-cancel">取消</button>`;
    } else {
      controls = `<button class="hotkey-keys ${accel ? '' : 'is-empty'}" type="button" data-action="hotkey-record" data-kind="${kind}" title="点击修改${esc(
        title
      )}快捷键" aria-label="${esc(title)}快捷键：${esc(accel || '未设置')}，点击修改">${
        accel ? hotkeyKeycaps(accel) : '<span class="hotkey-unset">未设置</span>'
      }</button>${
        accel
          ? `<button class="hotkey-clear" type="button" data-action="hotkey-clear" data-kind="${kind}" aria-label="清除${esc(
              title
            )}快捷键" title="清除快捷键">${icon('x')}</button>`
          : ''
      }`;
    }
    return `
      <div class="setting-row hotkey-row ${failed ? 'has-error' : ''} ${capturing ? 'is-recording' : ''}" data-hotkey-kind="${kind}">
        <span class="setting-icon ${iconClass}">${icon(iconName)}</span>
        <div class="setting-main">
          <div class="setting-title">${esc(title)}快捷键</div>
          <div class="setting-desc">${esc(descText)}</div>
        </div>
        <div class="hotkey-controls">${controls}</div>
      </div>`;
  }

  function renderSettingsView() {
    const state = app.state;
    const settings = state.settings;
    const audio = state.audio || { ok: false, muted: false, volume: 0 };

    let audioChip;
    if (!audio.ok) {
      audioChip = `<span class="status-chip error">${icon('alertCircle')}不可用</span>`;
    } else if (audio.muted) {
      audioChip = `<span class="status-chip"><span class="status-dot is-muted"></span>静音中 · ${audio.volume}%</span>`;
    } else {
      audioChip = `<span class="status-chip on"><span class="status-dot"></span>${audio.volume}% · 正常</span>`;
    }

    return `
      <div class="page-head">
        <div>
          <div class="page-eyebrow">偏好设置</div>
          <h1 class="page-title">设置</h1>
          <p class="page-sub">让静刻更贴合你的使用习惯。</p>
        </div>
      </div>

      <div class="settings-wrap">
        <div class="group-label">通用</div>
        <div class="group-card">
          <div class="setting-row">
            <span class="setting-icon si-blue">${icon('power')}</span>
            <div class="setting-main">
              <div class="setting-title">开机自动启动</div>
              <div class="setting-desc">登录 Windows 后在托盘静默启动，不用手动打开。</div>
            </div>
            ${switchHtml('launchAtLogin', settings.launchAtLogin, '开机自动启动')}
          </div>
          <div class="setting-row">
            <span class="setting-icon si-teal">${icon('panel')}</span>
            <div class="setting-main">
              <div class="setting-title">关闭窗口时驻留托盘</div>
              <div class="setting-desc">关闭主窗口不退出，到点的日程仍在后台执行。</div>
            </div>
            ${switchHtml('closeToTray', settings.closeToTray, '关闭窗口时驻留托盘')}
          </div>
          <div class="setting-row">
            <span class="setting-icon si-orange">${icon('bell')}</span>
            <div class="setting-main">
              <div class="setting-title">到点时发送系统通知</div>
              <div class="setting-desc">执行、恢复原状或失败时，在右下角提醒你。</div>
            </div>
            ${switchHtml('notifications', settings.notifications, '到点时发送系统通知')}
          </div>
          <div class="setting-row">
            <span class="setting-icon si-blue">${icon('timer')}</span>
            <div class="setting-main">
              <div class="setting-title">开始 / 恢复前 5 分钟提醒</div>
              <div class="setting-desc">日程即将开始、会话即将恢复或本地会议开始前提醒一次（需开启上方通知）。</div>
            </div>
            ${switchHtml('reminders', settings.reminders, '开始与恢复前 5 分钟提醒')}
          </div>
        </div>
        <p class="group-caption">开机自启在安装版中生效；关闭驻留托盘后，关闭窗口会直接退出静刻，定时任务也会停止。</p>

        <div class="group-label">全局快捷键</div>
        <div class="group-card" id="hotkeyCard">
          ${renderHotkeyRow(state, 'mute', '静音', '一键把系统静音。', 'volumeX', 'si-blue')}
          ${renderHotkeyRow(state, 'unmute', '取消静音', '一键取消静音，恢复声音。', 'volume2', 'si-green')}
        </div>
        <p class="group-caption">窗口最小化或隐藏到托盘时也生效；至少包含 Ctrl 或 Alt，或单独使用 F1–F24。点击按键即可重新录制，按 Esc 取消。</p>

        ${renderReportCard(state)}

        <div class="group-label">我的工作日例外</div>
        ${renderOverrideCard(state)}
        <p class="group-caption">只作用于「法定工作日」与「大小周」：放假日照常休息，补班日照常执行；每天、周末、自定义星期、隔周与轮班不受影响。</p>

        <div class="group-label">系统与声音</div>
        <div class="group-card">
          <div class="setting-row">
            <span class="setting-icon si-green">${icon('volume2')}</span>
            <div class="setting-main">
              <div class="setting-title">当前声音状态</div>
              <div class="setting-desc">${
                audio.ok ? `默认播放设备 · 系统音量 ${audio.volume}% · ${audio.muted ? '已静音' : '未静音'}` : '未检测到可用的播放设备'
              }</div>
            </div>
            ${audioChip}
          </div>
          <div class="setting-row">
            <span class="setting-icon si-purple">${icon('send')}</span>
            <div class="setting-main">
              <div class="setting-title">测试通知</div>
              <div class="setting-desc">发一条测试通知，确认提醒能正常出现。</div>
            </div>
            <button class="mini-btn" type="button" data-action="test-notification">发送</button>
          </div>
        </div>
        <p class="group-caption">静刻直接控制 Windows 默认播放设备的主音量与静音，无需安装驱动；切换默认播放设备后会自动跟随。带「结束后恢复」的日程，在生效时段内开机、唤醒或重新打开静刻时会立即补执行，并在原定时间恢复；锁屏、关屏、睡眠不会在开机后补执行。</p>

        <div class="group-label">数据</div>
        <div class="group-card">
          <div class="setting-row">
            <span class="setting-icon si-gray">${icon('folder')}</span>
            <div class="setting-main">
              <div class="setting-title">打开数据文件夹</div>
              <div class="setting-desc">日程和设置只保存在这台电脑上，不会上传到任何服务器。</div>
            </div>
            <button class="mini-btn" type="button" data-action="open-data">打开</button>
          </div>
        </div>

        <div class="about-card">
          <img class="about-icon" src="assets/icon.png" alt="" />
          <div class="about-main">
            <div class="about-name">静刻<span>Quietime</span></div>
            <div class="about-desc">按时，把世界调成静音。<br />本地运行 · 无需账户 · 不联网</div>
          </div>
          <div class="about-ver">v${esc(state.version || '1.2.4')}</div>
        </div>
      </div>`;
  }

  const VIEW_RENDERERS = {
    home: renderHomeView,
    schedules: renderSchedulesView,
    timer: renderTimerView,
    templates: renderTemplatesView,
    settings: renderSettingsView,
  };

  function heroVisualKey(state) {
    const audio = state.audio || { ok: false, muted: false, volume: 0 };
    const mode = !audio.ok ? 'offline' : audio.muted ? 'muted' : 'on';
    const latest = getLatestSession(state);
    const focus = state.focus;
    const focusKey = focus ? `${focus.id}:${focus.phase}:${focus.cycle}:${focus.phaseEndAt}` : '';
    return `${mode}|${latest ? latest.id : ''}|${focusKey}`;
  }

  function playHeroTransition(view, prevKey, nextKey) {
    const hero = $('.hero', view);
    if (!hero) return;
    const [prevMode, prevSession] = String(prevKey).split('|');
    const [nextMode, nextSession] = String(nextKey).split('|');
    hero.classList.add('hero-anim');
    if (prevMode !== nextMode) {
      hero.classList.add(`from-${prevMode}`);
    }
    if (nextMode === 'on') hero.classList.add('to-on');
    // Let every entrance / pulse animation finish, then drop the helper
    // classes so hover transforms and idle styling return to normal.
    setTimeout(() => {
      if (!hero.isConnected) return;
      hero.classList.remove('hero-anim', 'from-on', 'from-muted', 'from-offline', 'to-on');
    }, 1160);
  }

  function captureCardVisual(card) {
    const cs = getComputedStyle;
    const body = card.querySelector('.s-body');
    const tile = card.querySelector('.tile');
    const name = card.querySelector('.s-name');
    const sw = card.querySelector('.switch');
    return {
      cardBg: cs(card).backgroundColor,
      cardShadow: cs(card).boxShadow,
      bodyOpacity: cs(body).opacity,
      tileFilter: cs(tile).filter,
      tileOpacity: cs(tile).opacity,
      nameColor: cs(name).color,
      switchBg: cs(sw).backgroundColor,
    };
  }

  function beginCardMotion(id, enabled) {
    const card = document.querySelector(`#view-schedules .schedule-card[data-id="${id}"]`);
    app.cardMotion = { id, dir: enabled ? 'on' : 'off', from: card ? captureCardVisual(card) : null };
  }

  function captureScheduleRects() {
    const rects = new Map();
    const view = $('#view-schedules');
    if (!view) return rects;
    view.querySelectorAll('.schedule-card').forEach((card) => {
      const r = card.getBoundingClientRect();
      rects.set(card.dataset.id, { top: r.top, left: r.left });
    });
    return rects;
  }

  // FLIP reorder + bright↔dim fade when a schedule is switched on/off.
  function animateScheduleList(prevRects) {
    const view = $('#view-schedules');
    if (!view) return;
    const reduced = prefersReducedMotion();
    const cards = Array.from(view.querySelectorAll('.schedule-card'));
    const motion = app.cardMotion;
    app.cardMotion = null;

    // FLIP: cards that changed position glide from their old spot to the new one.
    if (!reduced) {
      let addedIndex = 0;
      for (const card of cards) {
        const prev = prevRects.get(card.dataset.id);
        if (!prev) {
          // A schedule that was just created in this tab pops into the list.
          if (!motion) {
            card.animate(
              [
                { opacity: 0, transform: 'translate3d(0, -10px, 0) scale(0.97)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
              ],
              {
                duration: 360,
                delay: Math.min(addedIndex * 40, 120),
                easing: 'cubic-bezier(0.22, 0.9, 0.28, 1.12)',
              }
            );
            addedIndex += 1;
          }
          continue;
        }
        const next = card.getBoundingClientRect();
        const dy = prev.top - next.top;
        const dx = prev.left - next.left;
        if (Math.abs(dy) < 0.5 && Math.abs(dx) < 0.5) continue;
        const duration = Math.round(Math.min(620, 420 + Math.min(180, Math.abs(dy) * 0.35)));
        const isToggled = Boolean(motion && card.dataset.id === motion.id);
        // The toggled card lifts slightly and stays above its neighbours while
        // it glides across rows, so the list reads like a drag-reorder.
        const frames = isToggled
          ? [
              { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(0.985)`, offset: 0 },
              {
                transform: `translate3d(${(dx * 0.45).toFixed(2)}px, ${(dy * 0.55).toFixed(2)}px, 0) scale(1.014)`,
                offset: 0.55,
              },
              { transform: 'translate3d(0, 0, 0) scale(1)', offset: 1 },
            ]
          : [
              { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
              { transform: 'translate3d(0, 0, 0)' },
            ];
        if (isToggled) {
          card.classList.add('is-reordering');
          setTimeout(() => {
            if (card.isConnected) card.classList.remove('is-reordering');
          }, 720);
        }
        card.animate(frames, { duration, easing: 'cubic-bezier(0.2, 0.86, 0.24, 1)' });
      }
    }

    if (!motion) return;
    const card = view.querySelector(`.schedule-card[data-id="${motion.id}"]`);
    if (!card) return;
    const towardOff = motion.dir === 'off';
    // Skip if this render isn't the expected transition (e.g. rollback).
    if (card.classList.contains('is-off') !== towardOff) return;
    card.dataset.motionDir = motion.dir;
    setTimeout(() => {
      if (card.isConnected) delete card.dataset.motionDir;
    }, 680);
    if (reduced || typeof card.animate !== 'function') return;

    // Fade the whole card between its bright and dim looks (bright→dim when
    // switching off, dim→bright when switching on) from the captured old
    // visual to the freshly computed final style.
    const from = motion.from;
    const to = captureCardVisual(card);
    const opts = { duration: 460, easing: 'cubic-bezier(0.22, 0.68, 0.25, 1)' };
    if (from) {
      card.animate(
        [
          { backgroundColor: from.cardBg, boxShadow: from.cardShadow, offset: 0 },
          {
            boxShadow: '0 20px 44px -18px rgba(16, 24, 40, 0.4), 0 6px 16px -8px rgba(16, 24, 40, 0.16)',
            offset: 0.5,
          },
          { backgroundColor: to.cardBg, boxShadow: to.cardShadow, offset: 1 },
        ],
        opts
      );
      const body = card.querySelector('.s-body');
      const tile = card.querySelector('.tile');
      const name = card.querySelector('.s-name');
      const sw = card.querySelector('.switch');
      body.animate([{ opacity: from.bodyOpacity }, { opacity: to.bodyOpacity }], opts);
      tile.animate([{ filter: from.tileFilter, opacity: from.tileOpacity }, { filter: to.tileFilter, opacity: to.tileOpacity }], opts);
      name.animate([{ color: from.nameColor }, { color: to.nameColor }], opts);
      sw.animate([{ backgroundColor: from.switchBg }, { backgroundColor: to.switchBg }], {
        duration: 320,
        easing: 'cubic-bezier(0.22, 0.68, 0.25, 1)',
      });
    }
    const knob = card.querySelector('.switch-knob');
    if (knob && typeof knob.animate === 'function') {
      knob.animate(
        towardOff
          ? [{ transform: 'translateX(20px)' }, { transform: 'translateX(0px)' }]
          : [{ transform: 'translateX(0px)' }, { transform: 'translateX(20px)' }],
        { duration: 360, easing: 'cubic-bezier(0.34, 1.32, 0.64, 1)' }
      );
    }
  }

  function render() {
    if (!app.state) return;
    const state = app.state;
    if (!['home', 'schedules', 'timer', 'templates', 'settings'].includes(app.tab)) app.tab = 'home';
    closeScheduleMenu();

    const prevHeroKey = app.heroKey;
    renderChrome();
    for (const key of Object.keys(VIEW_RENDERERS)) {
      const el = $(`#view-${key}`);
      el.classList.toggle('active', app.tab === key);
    }
    const active = $(`#view-${app.tab}`);
    const main = $('#main');
    const keepScroll = main.scrollTop;
    const enteringTab = app.renderedTab !== app.tab;
    const prevCardRects = app.tab === 'schedules' && !enteringTab ? captureScheduleRects() : null;
    active.innerHTML = VIEW_RENDERERS[app.tab](state);
    main.scrollTop = keepScroll;
    if (prevCardRects) animateScheduleList(prevCardRects);
    else app.cardMotion = null;
    if (enteringTab) animateViewEnter(active);
    const nextHeroKey = heroVisualKey(state);
    app.heroKey = nextHeroKey;
    if (!enteringTab && app.tab === 'home' && prevHeroKey && prevHeroKey !== nextHeroKey) {
      playHeroTransition(active, prevHeroKey, nextHeroKey);
    }
    const box = $('#activeBox', active);
    const boxKey = box ? box.dataset.activeKey || '' : '';
    if (!enteringTab && box && boxKey && boxKey !== app.activeBoxKey && !prefersReducedMotion()) {
      box.animate(
        [
          { opacity: 0, transform: 'translate3d(0, -7px, 0) scale(0.97)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        { duration: 380, easing: 'cubic-bezier(0.22, 1.12, 0.32, 1)' }
      );
    }
    app.activeBoxKey = boxKey || null;
    app.renderedTab = app.tab;
    syncTimerTicker();
    tickCountdowns();
  }

  function switchTab(tab) {
    if (!VIEW_RENDERERS[tab] || app.tab === tab) return;
    app.tab = tab;
    app.hotkeyCapture = null;
    const main = $('#main');
    render();
    main.scrollTop = 0;
  }

  function tickCountdowns() {
    const now = Date.now();
    $$('[data-countdown]').forEach((el) => {
      const target = Number(el.dataset.countdown);
      if (!Number.isFinite(target)) return;
      el.textContent = `${el.dataset.prefix || ''}${formatCountdown(target, now, true)}`;
    });
    $$('[data-progress-start]').forEach((el) => {
      const start = Number(el.dataset.progressStart);
      const end = Number(el.dataset.progressEnd);
      if (!Number.isFinite(start) || !Number.isFinite(end)) return;
      el.style.width = `${progressPct(start, end, now).toFixed(1)}%`;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Toasts                                                              */
  /* ------------------------------------------------------------------ */

  function showToast(message, tone = 'info', options = {}) {
    const root = $('#toast-root');
    if (!root) return;
    while (root.children.length >= 3) root.firstElementChild.remove();

    const el = document.createElement('div');
    el.className = `toast toast-${tone}`;
    const iconName = tone === 'success' ? 'checkCircle' : tone === 'error' ? 'alertCircle' : 'info';
    el.innerHTML = `<span class="toast-ic">${icon(iconName)}</span><span class="toast-msg"></span>`;
    $('.toast-msg', el).textContent = message;

    let timer = null;
    const dismiss = () => {
      clearTimeout(timer);
      if (!el.isConnected) return;
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 220);
    };

    if (options.actionLabel && typeof options.onAction === 'function') {
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'toast-action';
      actionBtn.textContent = options.actionLabel;
      actionBtn.addEventListener('click', () => {
        dismiss();
        options.onAction();
      });
      el.appendChild(actionBtn);
    el.classList.add('has-action');
    }

    root.appendChild(el);
    timer = setTimeout(dismiss, options.duration || 3400);
  }

  /* ------------------------------------------------------------------ */
  /* Global actions                                                      */
  /* ------------------------------------------------------------------ */

  async function handleToggleMute(button) {
    if (button) button.disabled = true;
    try {
      const res = await api.toggleMute();
      if (res && res.state) applyState(res.state);
      if (!res || !res.ok) showToast((res && res.error) || '切换静音失败，请稍后再试。', 'error');
    } catch (error) {
      showToast('切换静音失败，请稍后再试。', 'error');
    }
  }

  async function handleToggleSchedule(id, button) {
    if (app.busyToggle.has(id)) return;
    const schedule = app.state.schedules.find((s) => s.id === id);
    if (!schedule) return;
    const nextEnabled = !schedule.enabled;
    app.busyToggle.add(id);
    beginCardMotion(id, nextEnabled);
    if (button) button.classList.add('is-busy');
    try {
      const res = await api.toggleSchedule(id, nextEnabled);
      if (res && res.state) applyState(res.state);
      if (!res || !res.ok) {
        app.cardMotion = null;
        showToast((res && res.error) || '更新日程失败。', 'error');
      }
    } catch (error) {
      app.cardMotion = null;
      showToast('更新日程失败。', 'error');
    } finally {
      app.busyToggle.delete(id);
    }
  }

  async function handleUseTemplate(key, button) {
    const template = TEMPLATES.find((t) => t.key === key);
    if (!template) return;
    if (button) {
      button.disabled = true;
      button.style.opacity = '0.6';
    }
    try {
      const res = await api.createSchedule(templatePayload(template));
      if (!res || !res.ok) {
        showToast((res && res.error) || '添加模板失败。', 'error');
        return;
      }
      applyState(res.state);
      showToast(`已添加「${template.name}」到日程`, 'success', {
        actionLabel: '查看日程',
        onAction: () => switchTab('schedules'),
      });
    } catch (error) {
      showToast('添加模板失败。', 'error');
    } finally {
      if (button) {
        button.disabled = false;
        button.style.opacity = '';
      }
    }
  }

  async function handleToggleSetting(key, button) {
    if (!['launchAtLogin', 'closeToTray', 'notifications', 'reminders'].includes(key)) return;
    const nextValue = !app.state.settings[key];
    if (button) button.classList.add('is-busy');
    try {
      const res = await api.updateSettings({ [key]: nextValue });
      if (!res || !res.ok) {
        if (button) button.classList.remove('is-busy');
        showToast((res && res.error) || '保存设置失败。', 'error');
        return;
      }
      applyState(res.state);
      if (key === 'launchAtLogin') {
        showToast(nextValue ? '已开启开机自动启动' : '已关闭开机自动启动', 'success');
      }
    } catch (error) {
      if (button) button.classList.remove('is-busy');
      showToast('保存设置失败。', 'error');
    }
  }

  async function handleTestNotification() {
    try {
      const res = await api.testNotification();
      if (res && res.ok) showToast('测试通知已发送，请留意屏幕右下角。', 'success');
      else showToast((res && res.error) || '当前系统无法发送通知。', 'error');
    } catch (error) {
      showToast('发送测试通知失败。', 'error');
    }
  }

  function hotkeyFromEvent(event) {
    const mods = [];
    if (event.ctrlKey) mods.push('Ctrl');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    const code = event.code || '';
    let key = '';
    let match;
    if ((match = /^Key([A-Z])$/.exec(code))) key = match[1];
    else if ((match = /^Digit([0-9])$/.exec(code))) key = match[1];
    else if ((match = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code))) key = `F${match[1]}`;
    else if (code === 'Space' || event.key === ' ') key = 'Space';
    if (!key) return { ok: false, error: '这个按键暂不支持，请用字母、数字、空格或 F1–F24。' };
    const isFunctionKey = /^F\d+$/.test(key);
    if (!mods.includes('Ctrl') && !mods.includes('Alt') && !isFunctionKey) {
      return { ok: false, error: '请至少加上 Ctrl 或 Alt，或单独使用 F1–F24。' };
    }
    if (!mods.length && isFunctionKey) return { ok: true, accelerator: key };
    return { ok: true, accelerator: [...mods, key].join('+') };
  }

  function hotkeyLabel(kind) {
    return kind === 'mute' ? '静音' : '取消静音';
  }

  async function handleHotkeyRecorded(kind, accelerator) {
    try {
      const res = await api.setHotkey(kind, accelerator);
      if (res && res.state) applyState(res.state);
      if (res && res.ok) {
        showToast(`${hotkeyLabel(kind)}快捷键已设为 ${accelerator.split('+').join(' + ')}`, 'success');
      } else {
        showToast((res && res.error) || '快捷键设置失败，请换一个组合。', 'error');
      }
    } catch (error) {
      showToast('快捷键设置失败，请稍后再试。', 'error');
    }
  }

  async function handleHotkeyClear(kind) {
    app.hotkeyCapture = null;
    try {
      const res = await api.setHotkey(kind, '');
      if (res && res.state) applyState(res.state);
      if (res && res.ok) showToast(`已清除${hotkeyLabel(kind)}快捷键`, 'success');
      else showToast((res && res.error) || '清除快捷键失败，请稍后再试。', 'error');
    } catch (error) {
      showToast('清除快捷键失败，请稍后再试。', 'error');
    }
  }

  async function runTimerAction(call, button) {
    if (button) button.disabled = true;
    try {
      const res = await call();
      if (res && res.state) applyState(res.state);
      if (!res || !res.ok) showToast((res && res.error) || '操作失败，请稍后再试。', 'error');
      return res;
    } catch (error) {
      showToast('操作失败，请稍后再试。', 'error');
      return null;
    } finally {
      if (button && button.isConnected) button.disabled = false;
    }
  }

  function readCountdownInputs() {
    const hours = clamp(Math.floor(Number($('#cdHours') && $('#cdHours').value) || 0), 0, 23);
    const minutes = clamp(Math.floor(Number($('#cdMinutes') && $('#cdMinutes').value) || 0), 0, 59);
    const seconds = clamp(Math.floor(Number($('#cdSeconds') && $('#cdSeconds').value) || 0), 0, 59);
    app.cdInput = { hours, minutes, seconds };
    return (hours * 3600 + minutes * 60 + seconds) * 1000;
  }

  function applyCountdownPreset(minutes) {
    const totalMinutes = Math.max(1, Math.round(Number(minutes) || 0));
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    app.cdInput = { hours, minutes: mins, seconds: 0 };
    for (const [id, value] of [
      ['cdHours', hours],
      ['cdMinutes', mins],
      ['cdSeconds', 0],
    ]) {
      const input = $(`#${id}`);
      if (input) input.value = String(value);
    }
  }

  async function handleOpenDataFolder() {
    try {
      const res = await api.openDataFolder();
      if (!res || !res.ok) showToast((res && res.error) || '无法打开数据文件夹。', 'error');
    } catch (error) {
      showToast('无法打开数据文件夹。', 'error');
    }
  }

  async function performApi(call, button) {
    if (button) button.disabled = true;
    try {
      const res = await call();
      if (res && res.state) applyState(res.state);
      if (!res || !res.ok) {
        if (res && res.cancelled) return res;
        showToast((res && res.error) || '操作失败，请稍后再试。', 'error');
        return res;
      }
      if (res.message) showToast(res.message, 'success');
      return res;
    } catch (error) {
      showToast('操作失败，请稍后再试。', 'error');
      return null;
    } finally {
      if (button && button.isConnected) button.disabled = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Editor sheet                                                        */
  /* ------------------------------------------------------------------ */

  let editor = null;

  function splitDuration(minutes) {
    const total = clamp(Math.round((Number(minutes) || 30) / 5) * 5, 5, 1435);
    return { hours: Math.floor(total / 60), minutes: total % 60, total };
  }

  function openEditor(schedule) {
    if (!app.state) return;
    if (app.sheet) return;

    const now = new Date();
    let draft;
    let maxDateKey;
    let minDateKey = dateKeyFromDate(now);
    maxDateKey = shiftDateKey(minDateKey, 365);
    const todayKey = dateKeyFromDate(now);
    const repeatDefaults = {
      biweeklyOnThisWeek: true,
      bigsmallThisWeekBig: true,
      cycleWork: 4,
      cycleRest: 2,
      cycleAnchor: todayKey,
      monthlyNth: 1,
      monthlyWeekday: 1,
      monthlyWhich: 'first',
      afterAction: 'none',
      durationMode: 'length',
    };

    if (schedule) {
      const repeat = schedule.repeat || { type: 'daily' };
      let onceDate = dateKeyFromDate(now);
      let repeatType = REPEAT_OPTIONS.some((option) => option.type === repeat.type) ? repeat.type : 'daily';
      if (repeatType === 'once' && repeat.date) {
        onceDate = repeat.date;
        // A completed one-time schedule may sit in the past; make it easy to reuse.
        if (onceDate < minDateKey || (onceDate === minDateKey && schedule.hour * 60 + schedule.minute <= now.getHours() * 60 + now.getMinutes())) {
          onceDate = shiftDateKey(minDateKey, 1);
        }
        if (onceDate < minDateKey) onceDate = minDateKey;
        if (onceDate > maxDateKey) onceDate = maxDateKey;
      }
      const duration = Number.isFinite(schedule.durationMin) ? schedule.durationMin : 30;
      const custom = splitDuration(duration);
      const thisWeekOn = ((repeatWeekIndex(repeat, now) % 2) + 2) % 2 === 0;
      draft = {
        ...repeatDefaults,
        id: schedule.id,
        isNew: false,
        name: schedule.name || '',
        action: ACTION_META[schedule.action] ? schedule.action : 'mute',
        volume: Number.isFinite(schedule.volume) ? clamp(Math.round(schedule.volume), 0, 100) : 30,
        hour: clamp(Math.round(schedule.hour), 0, 23),
        minute: clamp(Math.round(schedule.minute), 0, 59),
        repeatType,
        onceDate,
        days: new Set(repeatType === 'custom' || repeatType === 'biweekly' ? repeat.days || [] : [1, 2, 3, 4, 5]),
        biweeklyOnThisWeek: repeatType === 'biweekly' ? thisWeekOn : true,
        bigsmallThisWeekBig: repeatType === 'bigsmall' ? thisWeekOn : true,
        cycleWork: repeatType === 'cycle' ? clamp(Math.round(Number(repeat.workDays) || 4), 1, 14) : 4,
        cycleRest: repeatType === 'cycle' ? clamp(Math.round(Number(repeat.restDays) || 2), 1, 14) : 2,
        cycleAnchor: repeatType === 'cycle' && parseDateKey(repeat.anchor) ? repeat.anchor : todayKey,
        monthlyNth: repeatType === 'monthlyNth' && (repeat.nth === -1 || (Number.isInteger(repeat.nth) && repeat.nth >= 1 && repeat.nth <= 4)) ? repeat.nth : 1,
        monthlyWeekday: repeatType === 'monthlyNth' && Number.isInteger(repeat.weekday) ? repeat.weekday : 1,
        monthlyWhich: repeatType === 'monthlyWorkday' && repeat.which === 'last' ? 'last' : 'first',
        afterAction: schedule.action === 'awake' && AFTER_ACTION_LABELS[schedule.afterAction] ? schedule.afterAction : 'none',
        restore: Boolean(schedule.restore),
        durationMin: duration,
        usingCustom: !DURATION_PRESETS.includes(duration),
        customHours: custom.hours,
        customMinutes: custom.minutes,
        enabled: Boolean(schedule.enabled),
      };
    } else {
      const suggestion = new Date(now.getTime() + 30 * 60000);
      suggestion.setSeconds(0, 0);
      suggestion.setMinutes(Math.floor(suggestion.getMinutes() / 5) * 5);
      draft = {
        ...repeatDefaults,
        id: null,
        isNew: true,
        name: '',
        action: 'mute',
        volume: 30,
        hour: suggestion.getHours(),
        minute: suggestion.getMinutes(),
        repeatType: 'once',
        onceDate: dateKeyFromDate(suggestion),
        days: new Set([1, 2, 3, 4, 5]),
        restore: true,
        durationMin: 30,
        usingCustom: false,
        customHours: 0,
        customMinutes: 30,
        enabled: true,
      };
      if (draft.onceDate < minDateKey) draft.onceDate = minDateKey;
      if (draft.onceDate > maxDateKey) draft.onceDate = maxDateKey;
    }
    draft.endMinutes = endMinutesFromStart(draft.hour, draft.minute, draft.durationMin);

    // Remove any closing sheet left over from a previous open.
    $$('.sheet-layer').forEach((node) => node.remove());

    const holder = document.createElement('div');
    holder.innerHTML = buildSheetHtml(draft);
    const layer = holder.firstElementChild;
    $('#sheet-root').appendChild(layer);

    const els = {
      layer,
      sheet: $('.sheet', layer),
      body: $('#sheetBody', layer),
      done: $('#sheetDone', layer),
      nameInput: $('#nameInput', layer),
      nameCount: $('#nameCount', layer),
      actionGrid: $('#actionGrid', layer),
      volumeCard: $('#volumeCard', layer),
      volumeSlider: $('#volumeSlider', layer),
      volumeVal: $('#volumeVal', layer),
      wheelHour: $('#wheelHour', layer),
      wheelMinute: $('#wheelMinute', layer),
      repeatSeg: $('#repeatSeg', layer),
      repeatNote: $('#repeatNote', layer),
      onceDateRow: $('#onceDateRow', layer),
      weekdayRow: $('#weekdayRow', layer),
      biweeklyRow: $('#biweeklyRow', layer),
      biweeklyMode: $('#biweeklyMode', layer),
      bigsmallRow: $('#bigsmallRow', layer),
      bigsmallMode: $('#bigsmallMode', layer),
      cycleRow: $('#cycleRow', layer),
      cycleWorkVal: $('#cycleWorkVal', layer),
      cycleRestVal: $('#cycleRestVal', layer),
      cycleAnchor: $('#cycleAnchor', layer),
      monthlyNthRow: $('#monthlyNthRow', layer),
      monthlyNthSel: $('#monthlyNthSel', layer),
      monthlyWeekdaySel: $('#monthlyWeekdaySel', layer),
      monthlyWorkdayRow: $('#monthlyWorkdayRow', layer),
      monthlyWhich: $('#monthlyWhich', layer),
      datePrev: $('#datePrev', layer),
      dateNext: $('#dateNext', layer),
      dateMain: $('#dateMain', layer),
      dateSub: $('#dateSub', layer),
      restoreCard: $('#restoreCard', layer),
      restoreTitle: $('#restoreTitle', layer),
      restoreSwitch: $('#restoreSwitch', layer),
      restoreDesc: $('#restoreDesc', layer),
      durationBlock: $('#durationBlock', layer),
      durationCaption: $('#durationCaption', layer),
      durationChips: $('#durationChips', layer),
      durationModeSeg: $('#durationModeSeg', layer),
      endTimeRow: $('#endTimeRow', layer),
      endTimeInput: $('#endTimeInput', layer),
      endTimeHint: $('#endTimeHint', layer),
      afterActionRow: $('#afterActionRow', layer),
      afterActionSeg: $('#afterActionSeg', layer),
      customRow: $('#customRow', layer),
      stepHour: $('#stepHour', layer),
      stepMinute: $('#stepMinute', layer),
      runNowBtn: $('#runNowBtn', layer),
      deleteBtn: $('#deleteBtn', layer),
      deleteLabel: $('#deleteLabel', layer),
    };

    editor = {
      draft,
      els,
      saving: false,
      closing: false,
      deleteArmed: false,
      deleteTimer: null,
      maxDateKey,
      minDateKey,
    };
    app.sheet = editor;

    initWheel(els.wheelHour, 24, draft.hour, (value) => {
      draft.hour = value;
      if (draft.durationMode === 'end') syncDurationFromEnd();
    });
    initWheel(els.wheelMinute, 60, draft.minute, (value) => {
      draft.minute = value;
      if (draft.durationMode === 'end') syncDurationFromEnd();
    });

    bindEditorEvents();
    updateVolumeUi();
    updateActionUi();
    updateRepeatUi();
    updateDateUi();
    updateRestoreUi();
    updateNameUi();

    // Focus the sheet for keyboard users, then highlight the name field when editing.
    requestAnimationFrame(() => {
      if (editor && editor.draft.id) els.nameInput.focus({ preventScroll: true });
    });
  }

  function buildSheetHtml(draft) {
    return `
      <div class="sheet-layer">
        <div class="sheet-backdrop" data-sheet="cancel"></div>
        <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">
          <header class="sheet-head">
            <button class="sheet-cancel" type="button" data-sheet="cancel">取消</button>
            <div class="sheet-head-title" id="sheetTitle">${draft.isNew ? '新建日程' : '编辑日程'}</div>
            <button class="sheet-done" type="button" id="sheetDone" data-sheet="save">完成</button>
          </header>
          <div class="sheet-body" id="sheetBody">
            <div class="field-block">
              <div class="fld-head">
                <label class="field-label" for="nameInput">名称</label>
                <span class="field-hint" id="nameCount">0/24</span>
              </div>
              <div class="field-card name-card">
                <input class="name-input" id="nameInput" type="text" maxlength="24" autocomplete="off" spellcheck="false"
                  placeholder="例如：午间小憩" value="${esc(draft.name)}" />
              </div>
            </div>

            <div class="field-block">
              <div class="field-label">执行操作</div>
              <div class="action-grid" id="actionGrid" role="radiogroup" aria-label="执行操作">
                ${ACTION_ORDER.map((action) => {
                  const meta = ACTION_META[action];
                  return `<button class="action-tile ${action === draft.action ? 'is-selected' : ''}" type="button" role="radio"
                    aria-checked="${action === draft.action}" data-action-key="${action}">
                    <span class="tile ${meta.tile}">${icon(meta.icon)}</span><span>${meta.label}</span></button>`;
                }).join('')}
              </div>
            </div>

            <div class="field-card volume-card ${draft.action === 'volume' ? '' : 'is-hidden'}" id="volumeCard">
              <div class="volume-head">
                <span class="volume-title">${icon('volume1')}系统音量</span>
                <span class="volume-value"><span id="volumeVal">${draft.volume}</span><small>%</small></span>
              </div>
              <input class="slider" id="volumeSlider" type="range" min="0" max="100" step="1" value="${draft.volume}" aria-label="系统音量" />
              <div class="slider-scale"><span>0%</span><span>静音</span><span>50%</span><span>100%</span></div>
            </div>

            <div class="field-block">
              <div class="fld-head">
                <span class="field-label">开始时间</span>
                <span class="field-hint">24 小时制 · 拖动或滚轮</span>
              </div>
              <div class="field-card time-card">
                <div class="wheel-stage">
                  <div class="wheel-col" id="wheelHour" tabindex="0" role="listbox" aria-label="小时"></div>
                  <div class="wheel-colon">:</div>
                  <div class="wheel-col" id="wheelMinute" tabindex="0" role="listbox" aria-label="分钟"></div>
                </div>
                <div class="wheel-units"><span>时</span><span></span><span>分</span></div>
              </div>
            </div>

            <div class="field-block">
              <div class="fld-head">
                <div class="field-label">重复</div>
                <span class="field-hint repeat-hint ${draft.repeatType === 'weekdays' ? '' : 'is-hidden'}" id="repeatNote">${icon(
                  'calendar'
                )}<span>法定节假日跳过 · 调休补班照常</span></span>
              </div>
              <div class="field-card repeat-card">
                <div class="segmented repeat-grid" id="repeatSeg" role="radiogroup" aria-label="重复方式">
                  ${REPEAT_OPTIONS.map(
                    (option) =>
                      `<button class="seg-btn ${option.type === draft.repeatType ? 'is-selected' : ''}" type="button" role="radio"
                        aria-checked="${option.type === draft.repeatType}" data-repeat="${option.type}"${
                          option.type === 'weekdays' ? ' title="法定工作日：法定节假日跳过，调休补班的周末照常执行"' : ''
                        }>${option.label}</button>`
                  ).join('')}
                </div>
                <div class="once-date-row ${draft.repeatType === 'once' ? '' : 'is-hidden'}" id="onceDateRow">
                  <button class="date-step" type="button" id="datePrev" aria-label="前一天">${icon('chevronLeft')}</button>
                  <div class="date-display">
                    <div class="date-main" id="dateMain"></div>
                    <div class="date-sub" id="dateSub"></div>
                  </div>
                  <button class="date-step" type="button" id="dateNext" aria-label="后一天">${icon('chevronRight')}</button>
                </div>
                <div class="weekday-row ${draft.repeatType === 'custom' || draft.repeatType === 'biweekly' ? '' : 'is-hidden'}" id="weekdayRow">
                  ${WEEKDAYS.map(
                    (day) =>
                      `<button class="day-btn ${draft.days.has(day.d) ? 'is-selected' : ''}" type="button" data-day="${day.d}"
                        aria-pressed="${draft.days.has(day.d)}" aria-label="周${day.label}">${day.label}</button>`
                  ).join('')}
                </div>
                <div class="repeat-extra ${draft.repeatType === 'biweekly' ? '' : 'is-hidden'}" id="biweeklyRow">
                  <div class="segmented mini-seg" id="biweeklyMode" role="radiogroup" aria-label="隔周哪一周执行">
                    <button class="seg-btn ${draft.biweeklyOnThisWeek ? 'is-selected' : ''}" type="button" data-biweekly="on" aria-checked="${
                      draft.biweeklyOnThisWeek
                    }" role="radio">本周执行</button>
                    <button class="seg-btn ${!draft.biweeklyOnThisWeek ? 'is-selected' : ''}" type="button" data-biweekly="off" aria-checked="${
                      !draft.biweeklyOnThisWeek
                    }" role="radio">下周执行</button>
                  </div>
                  <div class="repeat-param-hint">之后隔一周执行一次；在上面选择执行的星期几。</div>
                </div>
                <div class="repeat-extra ${draft.repeatType === 'bigsmall' ? '' : 'is-hidden'}" id="bigsmallRow">
                  <div class="segmented mini-seg" id="bigsmallMode" role="radiogroup" aria-label="本周大小周">
                    <button class="seg-btn ${draft.bigsmallThisWeekBig ? 'is-selected' : ''}" type="button" data-bigsmall="big" aria-checked="${
                      draft.bigsmallThisWeekBig
                    }" role="radio">本周是大周</button>
                    <button class="seg-btn ${!draft.bigsmallThisWeekBig ? 'is-selected' : ''}" type="button" data-bigsmall="small" aria-checked="${
                      !draft.bigsmallThisWeekBig
                    }" role="radio">本周是小周</button>
                  </div>
                  <div class="repeat-param-hint">周一至周五执行；大周的周六也执行，小周周六休息。</div>
                </div>
                <div class="repeat-extra ${draft.repeatType === 'cycle' ? '' : 'is-hidden'}" id="cycleRow">
                  <div class="param-line">
                    <span>连续工作</span>
                    <button class="param-step" type="button" data-cycle="work" data-delta="-1" aria-label="减少工作天数">${icon('minus')}</button>
                    <b id="cycleWorkVal">${draft.cycleWork} 天</b>
                    <button class="param-step" type="button" data-cycle="work" data-delta="1" aria-label="增加工作天数">${icon('plus')}</button>
                    <span>后休息</span>
                    <button class="param-step" type="button" data-cycle="rest" data-delta="-1" aria-label="减少休息天数">${icon('minus')}</button>
                    <b id="cycleRestVal">${draft.cycleRest} 天</b>
                    <button class="param-step" type="button" data-cycle="rest" data-delta="1" aria-label="增加休息天数">${icon('plus')}</button>
                  </div>
                  <label class="param-line param-anchor"><span>从这一天开始算第 1 个工作日</span>
                    <input class="date-input" type="date" id="cycleAnchor" value="${esc(draft.cycleAnchor)}" /></label>
                </div>
                <div class="repeat-extra ${draft.repeatType === 'monthlyNth' ? '' : 'is-hidden'}" id="monthlyNthRow">
                  <div class="param-line">
                    <span>每月</span>
                    <select class="mini-select" id="monthlyNthSel" aria-label="每月第几个">
                      <option value="1">第 1 个</option>
                      <option value="2">第 2 个</option>
                      <option value="3">第 3 个</option>
                      <option value="4">第 4 个</option>
                      <option value="-1">最后一个</option>
                    </select>
                    <select class="mini-select" id="monthlyWeekdaySel" aria-label="星期几">
                      ${[0, 1, 2, 3, 4, 5, 6].map((d) => `<option value="${d}">${WEEKDAY_FULL[d]}</option>`).join('')}
                    </select>
                  </div>
                </div>
                <div class="repeat-extra ${draft.repeatType === 'monthlyWorkday' ? '' : 'is-hidden'}" id="monthlyWorkdayRow">
                  <div class="segmented mini-seg" id="monthlyWhich" role="radiogroup" aria-label="每月第几个工作日">
                    <button class="seg-btn ${draft.monthlyWhich === 'first' ? 'is-selected' : ''}" type="button" data-monthly-which="first" role="radio">每月第一个工作日</button>
                    <button class="seg-btn ${draft.monthlyWhich === 'last' ? 'is-selected' : ''}" type="button" data-monthly-which="last" role="radio">每月最后一个工作日</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="field-card restore-card ${RESTORE_ACTIONS.has(draft.action) || draft.action === 'awake' ? '' : 'is-hidden'}" id="restoreCard">
              <div class="restore-head">
                <div class="restore-text">
                  <div class="restore-title" id="restoreTitle">结束后恢复原状</div>
                  <div class="restore-desc" id="restoreDesc"></div>
                </div>
                <button class="switch ${draft.restore ? 'on' : ''} ${draft.action === 'awake' ? 'is-hidden' : ''}" type="button" id="restoreSwitch" role="switch"
                  aria-checked="${draft.restore}" aria-label="结束后恢复原状"><span class="switch-knob"></span></button>
              </div>
              <div class="duration-block" id="durationBlock">
                <div class="duration-top">
                  <div class="duration-caption" id="durationCaption"></div>
                  <div class="segmented mini-seg duration-mode-seg" id="durationModeSeg" role="radiogroup" aria-label="填写方式">
                    <button class="seg-btn ${draft.durationMode === 'length' ? 'is-selected' : ''}" type="button" data-duration-mode="length" role="radio">按时长</button>
                    <button class="seg-btn ${draft.durationMode === 'end' ? 'is-selected' : ''}" type="button" data-duration-mode="end" role="radio">按结束时刻</button>
                  </div>
                </div>
                <div class="chips" id="durationChips">
                  ${DURATION_PRESETS.map(
                    (m) => `<button class="chip" type="button" data-preset="${m}">${formatDuration(m)}</button>`
                  ).join('')}
                  <button class="chip" type="button" data-preset="custom">自定义</button>
                </div>
                <div class="endtime-row is-hidden" id="endTimeRow">
                  <label class="endtime-label" for="endTimeInput">结束时刻</label>
                  <input class="time-input" type="time" id="endTimeInput" step="60" />
                  <span class="endtime-hint" id="endTimeHint"></span>
                </div>
                <div class="stepper-row ${draft.usingCustom ? '' : 'is-hidden'}" id="customRow">
                  <div class="stepper-box">
                    <button class="stepper-btn" type="button" data-step="hour" data-delta="-1" aria-label="减少一小时">${icon('minus')}</button>
                    <span class="stepper-value" id="stepHour"></span>
                    <button class="stepper-btn" type="button" data-step="hour" data-delta="1" aria-label="增加一小时">${icon('plus')}</button>
                  </div>
                  <div class="stepper-box">
                    <button class="stepper-btn" type="button" data-step="minute" data-delta="-5" aria-label="减少五分钟">${icon('minus')}</button>
                    <span class="stepper-value" id="stepMinute"></span>
                    <button class="stepper-btn" type="button" data-step="minute" data-delta="5" aria-label="增加五分钟">${icon('plus')}</button>
                  </div>
                </div>
                <div class="after-row ${draft.action === 'awake' ? '' : 'is-hidden'}" id="afterActionRow">
                  <span class="after-label">结束后</span>
                  <div class="segmented mini-seg after-seg" id="afterActionSeg" role="radiogroup" aria-label="保持唤醒结束后的动作">
                    ${Object.keys(AFTER_ACTION_LABELS)
                      .map(
                        (key) =>
                          `<button class="seg-btn ${draft.afterAction === key ? 'is-selected' : ''}" type="button" role="radio" data-after="${key}">${AFTER_ACTION_LABELS[key]}</button>`
                      )
                      .join('')}
                  </div>
                </div>
              </div>
            </div>

            <div class="sheet-extra">
              ${
                !draft.isNew && AUDIO_ACTIONS.has(draft.action)
                  ? `<button class="sheet-action-row" type="button" id="runNowBtn">${icon('play')}按已保存的设置立即试运行一次</button>`
                  : ''
              }
              ${
                !draft.isNew
                  ? `<button class="sheet-action-row danger" type="button" id="deleteBtn">${icon('trash')}<span id="deleteLabel">删除日程</span></button>`
                  : ''
              }
            </div>
            <p class="sheet-note">${
              draft.isNew ? '保存后立即生效；关闭主窗口后仍会在后台按时执行。' : '修改会在点击“完成”后生效。'
            }</p>
          </div>
        </section>
      </div>`;
  }

  function initWheel(column, count, initial, onChange) {
    for (let i = 0; i < count; i += 1) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'wheel-item';
      item.tabIndex = -1;
      item.dataset.value = String(i);
      item.setAttribute('role', 'option');
      item.textContent = pad2(i);
      column.appendChild(item);
    }
    const items = $$('.wheel-item', column);
    let current = clamp(initial, 0, count - 1);
    let logical = current;
    let lastNotified = current;
    let raf = null;
    let settleTimer = null;
    let settleEndTimer = null;
    let settling = false;
    let drag = null;
    let suppressClick = false;
    let suppressTimer = null;
    const maxTop = () => (count - 1) * WHEEL_ITEM_HEIGHT;
    const indexAt = (top) => clamp(Math.round(top / WHEEL_ITEM_HEIGHT), 0, count - 1);

    const paint = (index) => {
      items.forEach((item, i) => {
        const active = i === index;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    };

    const commitLogical = (index) => {
      const idx = clamp(index, 0, count - 1);
      logical = idx;
      column.dataset.value = String(idx);
      if (idx !== lastNotified) {
        lastNotified = idx;
        onChange(idx);
      }
    };

    const finishSettling = () => {
      clearTimeout(settleEndTimer);
      settleEndTimer = null;
      settling = false;
    };

    const markSettling = () => {
      settling = true;
      clearTimeout(settleEndTimer);
      settleEndTimer = setTimeout(finishSettling, 520);
    };

    const scrollToIndex = (index, smooth) => {
      const idx = clamp(index, 0, count - 1);
      current = idx;
      paint(idx);
      commitLogical(idx);
      const top = idx * WHEEL_ITEM_HEIGHT;
      if (smooth) {
        markSettling();
        column.scrollTo({ top, behavior: 'smooth' });
      } else {
        finishSettling();
        column.scrollTop = top;
      }
    };

    // Position before first paint; `behavior: auto` avoids an opening animation.
    column.scrollTop = current * WHEEL_ITEM_HEIGHT;
    column.dataset.value = String(current);
    paint(current);

    column.addEventListener('scroll', () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = null;
        if (settling) return; // programmatic glide: keep the committed row highlighted
        const top = column.scrollTop;
        if (drag) {
          const idx = indexAt(top);
          if (idx !== current) {
            current = idx;
            paint(idx);
          }
          commitLogical(idx);
          return;
        }
        const idx = indexAt(top);
        if (idx !== current) {
          current = idx;
          paint(idx);
        }
        commitLogical(idx);
      });
      if (drag || settling) return;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (drag || settling) return;
        const idx = indexAt(column.scrollTop);
        const targetTop = idx * WHEEL_ITEM_HEIGHT;
        current = idx;
        paint(idx);
        commitLogical(idx);
        if (Math.abs(column.scrollTop - targetTop) > 0.5) {
          markSettling();
          column.scrollTo({ top: targetTop, behavior: 'smooth' });
        }
      }, 120);
    });

    column.addEventListener('scrollend', finishSettling);

    // Mouse / touch dragging with a little fling inertia.
    column.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (drag) return;
      clearTimeout(settleTimer);
      if (raf) {
        cancelAnimationFrame(raf);
        raf = null;
      }
      const wasSettling = settling;
      finishSettling();
      const startTop = column.scrollTop;
      if (wasSettling) {
        // Interrupted a glide mid-flight: adopt the row under the pointer so
        // the drag continues smoothly from what is actually visible.
        const idx = indexAt(startTop);
        current = idx;
        paint(idx);
        commitLogical(idx);
      }
      drag = {
        id: event.pointerId,
        startY: event.clientY,
        startTop,
        lastY: event.clientY,
        lastT: performance.now(),
        velocity: 0,
        moved: false,
      };
      try {
        column.setPointerCapture(event.pointerId);
      } catch (error) {
        /* synthetic pointers (tests) may not support capture */
      }
    });

    column.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dy = event.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.abs(dy) < 3) return;
        drag.moved = true;
        column.classList.add('is-dragging');
      }
      event.preventDefault();
      const top = clamp(drag.startTop - dy, 0, maxTop());
      column.scrollTop = top;
      const now = performance.now();
      const dt = now - drag.lastT;
      if (dt > 0) {
        const instantVelocity = (event.clientY - drag.lastY) / dt; // px per ms, downward positive
        drag.velocity = drag.velocity * 0.6 + instantVelocity * 0.4;
        drag.lastY = event.clientY;
        drag.lastT = now;
      }
      const idx = indexAt(top);
      if (idx !== current) {
        current = idx;
        paint(idx);
      }
      commitLogical(idx);
    });

    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const finished = drag;
      drag = null;
      try {
        column.releasePointerCapture(event.pointerId);
      } catch (error) {
        /* already released */
      }
      column.classList.remove('is-dragging');
      if (!finished.moved) {
        // A plain click: let the click handler select the clicked row. If a
        // glide was interrupted, fall back to the nearest visible row.
        const idx = indexAt(column.scrollTop);
        if (idx !== logical) scrollToIndex(idx, true);
        return;
      }
      suppressClick = true;
      clearTimeout(suppressTimer);
      suppressTimer = setTimeout(() => {
        suppressClick = false;
      }, 80);
      const fresh = performance.now() - finished.lastT < 90;
      const velocity = fresh ? finished.velocity : 0;
      const projected = column.scrollTop - velocity * 120;
      scrollToIndex(Math.round(projected / WHEEL_ITEM_HEIGHT), true);
    };

    column.addEventListener('pointerup', endDrag);
    column.addEventListener('pointercancel', endDrag);
    column.addEventListener('lostpointercapture', (event) => {
      if (drag && event.pointerId === drag.id) endDrag(event);
    });
    column.addEventListener('dragstart', (event) => event.preventDefault());

    column.addEventListener('wheel', () => {
      clearTimeout(settleTimer);
      if (settling) finishSettling();
    }, { passive: true });

    column.addEventListener('click', (event) => {
      if (suppressClick) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
        return;
      }
      const item = event.target.closest('.wheel-item');
      if (!item) return;
      const index = Number(item.dataset.value);
      if (!Number.isFinite(index)) return;
      scrollToIndex(index, true);
    }, true);

    column.addEventListener('keydown', (event) => {
      if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      let index = logical;
      if (event.key === 'ArrowUp' || event.key === 'PageUp') index -= 1;
      if (event.key === 'ArrowDown' || event.key === 'PageDown') index += 1;
      if (event.key === 'Home') index = 0;
      if (event.key === 'End') index = count - 1;
      scrollToIndex(index, true);
    });
  }

  function bindEditorEvents() {
    if (!editor) return;
    const { els } = editor;

    $$('[data-sheet="cancel"]', els.layer).forEach((node) => node.addEventListener('click', closeEditor));
    els.done.addEventListener('click', saveEditor);

    els.nameInput.addEventListener('input', () => {
      editor.draft.name = els.nameInput.value.slice(0, 24);
      updateNameUi();
    });
    els.nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        saveEditor();
      }
    });

    els.actionGrid.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action-key]');
      if (!button) return;
      const action = button.dataset.actionKey;
      if (!ACTION_META[action]) return;
      editor.draft.action = action;
      updateActionUi();
    });

    els.volumeSlider.addEventListener('input', () => {
      editor.draft.volume = clamp(Math.round(Number(els.volumeSlider.value) || 0), 0, 100);
      updateVolumeUi();
    });

    els.repeatSeg.addEventListener('click', (event) => {
      const button = event.target.closest('[data-repeat]');
      if (!button) return;
      const type = button.dataset.repeat;
      if (!REPEAT_OPTIONS.some((option) => option.type === type)) return;
      editor.draft.repeatType = type;
      updateRepeatUi();
      updateDateUi();
    });

    els.weekdayRow.addEventListener('click', (event) => {
      const button = event.target.closest('[data-day]');
      if (!button) return;
      const day = Number(button.dataset.day);
      if (editor.draft.days.has(day)) editor.draft.days.delete(day);
      else editor.draft.days.add(day);
      updateRepeatUi();
    });

    els.biweeklyMode.addEventListener('click', (event) => {
      const button = event.target.closest('[data-biweekly]');
      if (!button) return;
      editor.draft.biweeklyOnThisWeek = button.dataset.biweekly === 'on';
      updateRepeatUi();
    });

    els.bigsmallMode.addEventListener('click', (event) => {
      const button = event.target.closest('[data-bigsmall]');
      if (!button) return;
      editor.draft.bigsmallThisWeekBig = button.dataset.bigsmall === 'big';
      updateRepeatUi();
    });

    els.cycleRow.addEventListener('click', (event) => {
      const button = event.target.closest('[data-cycle]');
      if (!button) return;
      const delta = Number(button.dataset.delta) || 0;
      if (button.dataset.cycle === 'work') editor.draft.cycleWork = clamp(editor.draft.cycleWork + delta, 1, 14);
      else editor.draft.cycleRest = clamp(editor.draft.cycleRest + delta, 1, 14);
      updateRepeatUi();
    });
    els.cycleAnchor.addEventListener('change', () => {
      const value = els.cycleAnchor.value;
      if (parseDateKey(value)) editor.draft.cycleAnchor = value;
    });
    els.monthlyNthSel.addEventListener('change', () => {
      editor.draft.monthlyNth = Number(els.monthlyNthSel.value) === -1 ? -1 : clamp(Math.round(Number(els.monthlyNthSel.value) || 1), 1, 4);
      updateRepeatUi();
    });
    els.monthlyWeekdaySel.addEventListener('change', () => {
      editor.draft.monthlyWeekday = clamp(Math.round(Number(els.monthlyWeekdaySel.value) || 0), 0, 6);
      updateRepeatUi();
    });
    els.monthlyWhich.addEventListener('click', (event) => {
      const button = event.target.closest('[data-monthly-which]');
      if (!button) return;
      editor.draft.monthlyWhich = button.dataset.monthlyWhich === 'last' ? 'last' : 'first';
      updateRepeatUi();
    });

    els.afterActionSeg.addEventListener('click', (event) => {
      const button = event.target.closest('[data-after]');
      if (!button) return;
      editor.draft.afterAction = AFTER_ACTION_LABELS[button.dataset.after] ? button.dataset.after : 'none';
      updateRestoreUi();
    });

    els.durationModeSeg.addEventListener('click', (event) => {
      const button = event.target.closest('[data-duration-mode]');
      if (!button) return;
      const mode = button.dataset.durationMode === 'end' ? 'end' : 'length';
      if (mode === editor.draft.durationMode) return;
      if (mode === 'end') {
        const length = editor.draft.usingCustom
          ? editor.draft.customHours * 60 + editor.draft.customMinutes
          : editor.draft.durationMin;
        editor.draft.endMinutes = endMinutesFromStart(editor.draft.hour, editor.draft.minute, length);
      } else {
        syncDurationFromEnd();
      }
      editor.draft.durationMode = mode;
      updateRestoreUi();
    });

    const onEndTimeInput = () => {
      const minutes = parseTimeInput(els.endTimeInput.value);
      if (minutes === null) return;
      editor.draft.endMinutes = minutes;
      editor.draft.durationMode = 'end';
      syncDurationFromEnd();
    };
    els.endTimeInput.addEventListener('input', onEndTimeInput);
    els.endTimeInput.addEventListener('change', onEndTimeInput);

    els.datePrev.addEventListener('click', () => {
      editor.draft.onceDate = shiftDateKey(editor.draft.onceDate, -1);
      if (editor.draft.onceDate < editor.minDateKey) editor.draft.onceDate = editor.minDateKey;
      updateDateUi();
    });
    els.dateNext.addEventListener('click', () => {
      editor.draft.onceDate = shiftDateKey(editor.draft.onceDate, 1);
      if (editor.draft.onceDate > editor.maxDateKey) editor.draft.onceDate = editor.maxDateKey;
      updateDateUi();
    });

    els.restoreSwitch.addEventListener('click', () => {
      editor.draft.restore = !editor.draft.restore;
      updateRestoreUi();
    });

    els.durationChips.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-preset]');
      if (!chip) return;
      const value = chip.dataset.preset;
      if (value === 'custom') {
        editor.draft.usingCustom = true;
        editor.draft.durationMin = clamp(editor.draft.customHours * 60 + editor.draft.customMinutes, 5, 1435);
      } else {
        const minutes = Number(value);
        if (!Number.isFinite(minutes)) return;
        editor.draft.usingCustom = false;
        editor.draft.durationMin = minutes;
      }
      updateRestoreUi();
    });

    els.customRow.addEventListener('click', (event) => {
      const button = event.target.closest('[data-step]');
      if (!button) return;
      adjustCustomDuration(button.dataset.step, Number(button.dataset.delta));
    });

    if (els.runNowBtn) els.runNowBtn.addEventListener('click', handleRunNow);
    if (els.deleteBtn) els.deleteBtn.addEventListener('click', handleDelete);
  }

  function updateNameUi() {
    if (!editor) return;
    editor.els.nameCount.textContent = `${editor.draft.name.length}/24`;
  }

  function updateVolumeUi() {
    if (!editor) return;
    const { draft, els } = editor;
    els.volumeVal.textContent = String(draft.volume);
    els.volumeSlider.value = String(draft.volume);
    els.volumeSlider.style.setProperty('--pct', `${draft.volume}%`);
  }

  function updateActionUi() {
    if (!editor) return;
    const { draft, els } = editor;
    $$('.action-tile', els.actionGrid).forEach((button) => {
      const selected = button.dataset.actionKey === draft.action;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    els.volumeCard.classList.toggle('is-hidden', draft.action !== 'volume');
    const restorable = RESTORE_ACTIONS.has(draft.action);
    const isAwake = draft.action === 'awake';
    els.restoreCard.classList.toggle('is-hidden', !(restorable || isAwake));
    els.restoreSwitch.classList.toggle('is-hidden', !restorable);
    els.afterActionRow.classList.toggle('is-hidden', !isAwake);
    if (isAwake) {
      els.restoreTitle.textContent = '保持唤醒时长';
      els.restoreDesc.textContent = '期间阻止电脑自动睡眠（屏幕仍可关闭）；结束后执行下方选择的动作。';
      els.durationCaption.textContent = '保持唤醒多久';
    } else if (restorable) {
      const meta = ACTION_META[draft.action];
      els.restoreTitle.textContent = '结束后恢复原状';
      els.restoreDesc.textContent = meta.restoreDesc;
      els.durationCaption.textContent = meta.durationCaption;
    }
    if (draft.action === 'volume') updateVolumeUi();
    updateRestoreUi();
  }

  function updateRepeatUi() {
    if (!editor) return;
    const { draft, els } = editor;
    $$('.seg-btn', els.repeatSeg).forEach((button) => {
      const selected = button.dataset.repeat === draft.repeatType;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    const showDays = draft.repeatType === 'custom' || draft.repeatType === 'biweekly';
    els.onceDateRow.classList.toggle('is-hidden', draft.repeatType !== 'once');
    els.weekdayRow.classList.toggle('is-hidden', !showDays);
    els.biweeklyRow.classList.toggle('is-hidden', draft.repeatType !== 'biweekly');
    els.bigsmallRow.classList.toggle('is-hidden', draft.repeatType !== 'bigsmall');
    els.cycleRow.classList.toggle('is-hidden', draft.repeatType !== 'cycle');
    els.monthlyNthRow.classList.toggle('is-hidden', draft.repeatType !== 'monthlyNth');
    els.monthlyWorkdayRow.classList.toggle('is-hidden', draft.repeatType !== 'monthlyWorkday');
    els.repeatNote.classList.toggle('is-hidden', draft.repeatType !== 'weekdays');
    $$('.day-btn', els.weekdayRow).forEach((button) => {
      const selected = draft.days.has(Number(button.dataset.day));
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    $$('[data-biweekly]', els.biweeklyMode).forEach((button) => {
      const selected = (button.dataset.biweekly === 'on') === Boolean(draft.biweeklyOnThisWeek);
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    $$('[data-bigsmall]', els.bigsmallMode).forEach((button) => {
      const selected = (button.dataset.bigsmall === 'big') === Boolean(draft.bigsmallThisWeekBig);
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    els.cycleWorkVal.textContent = `${draft.cycleWork} 天`;
    els.cycleRestVal.textContent = `${draft.cycleRest} 天`;
    els.cycleAnchor.value = draft.cycleAnchor;
    els.monthlyNthSel.value = String(draft.monthlyNth);
    els.monthlyWeekdaySel.value = String(draft.monthlyWeekday);
    $$('[data-monthly-which]', els.monthlyWhich).forEach((button) => {
      const selected = button.dataset.monthlyWhich === draft.monthlyWhich;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
  }

  function updateDateUi() {
    if (!editor) return;
    const { draft, els } = editor;
    els.dateMain.textContent = formatDateMain(draft.onceDate);
    els.dateSub.textContent = formatDateSub(draft.onceDate);
    els.datePrev.disabled = draft.onceDate <= editor.minDateKey;
    els.dateNext.disabled = draft.onceDate >= editor.maxDateKey;
  }

  function syncDurationFromEnd() {
    if (!editor) return;
    const { draft } = editor;
    const diff = durationFromEndMinutes(draft.hour, draft.minute, draft.endMinutes);
    const clamped = clamp(diff, 5, 1440);
    draft.durationMin = clamped;
    draft.usingCustom = !DURATION_PRESETS.includes(clamped);
    draft.customHours = Math.floor(clamped / 60);
    draft.customMinutes = clamped % 60;
    updateRestoreUi();
  }

  function updateRestoreUi() {
    if (!editor) return;
    const { draft, els } = editor;
    const restorable = RESTORE_ACTIONS.has(draft.action);
    const isAwake = draft.action === 'awake';
    const showDuration = isAwake || (restorable && Boolean(draft.restore));
    const endMode = draft.durationMode === 'end';

    els.restoreSwitch.classList.toggle('on', Boolean(draft.restore));
    els.restoreSwitch.setAttribute('aria-checked', draft.restore ? 'true' : 'false');
    els.restoreSwitch.classList.toggle('is-hidden', !restorable);
    els.durationBlock.classList.toggle('is-hidden', !showDuration);

    $$('.seg-btn', els.durationModeSeg).forEach((button) => {
      const selected = (button.dataset.durationMode === 'end') === endMode;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    $$('.seg-btn', els.afterActionSeg).forEach((button) => {
      const selected = button.dataset.after === (draft.afterAction || 'none');
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    els.afterActionRow.classList.toggle('is-hidden', !isAwake);

    const lengthMin = draft.usingCustom ? draft.customHours * 60 + draft.customMinutes : draft.durationMin;
    if (!endMode && showDuration) {
      draft.endMinutes = endMinutesFromStart(draft.hour, draft.minute, lengthMin);
    }
    const endTotal = endMode ? draft.endMinutes : endMinutesFromStart(draft.hour, draft.minute, lengthMin);

    $$('.chip', els.durationChips).forEach((chip) => {
      const value = chip.dataset.preset;
      let selected = false;
      if (value === 'custom') selected = draft.usingCustom;
      else selected = !draft.usingCustom && Number(value) === draft.durationMin;
      chip.classList.toggle('is-selected', Boolean(selected));
      chip.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });

    els.durationChips.classList.toggle('is-hidden', endMode || !showDuration);
    els.endTimeRow.classList.toggle('is-hidden', !(endMode && showDuration));
    els.customRow.classList.toggle('is-hidden', !(showDuration && !endMode && draft.usingCustom));

    if (showDuration) {
      const diff = durationFromEndMinutes(draft.hour, draft.minute, endTotal);
      const crosses = (draft.hour * 60 + draft.minute + diff) >= 1440;
      els.endTimeInput.value = totalToTimeInput(endTotal);
      const endClock = `${crosses ? '次日 ' : ''}${formatTime(Math.floor(endTotal / 60), endTotal % 60)}`;
      els.endTimeHint.textContent =
        diff < 5 ? `${endClock} · 至少需要 5 分钟` : `${endClock} · 共 ${formatDuration(diff)}`;
    }

    els.stepHour.textContent = `${draft.customHours} 小时`;
    els.stepMinute.textContent = `${draft.customMinutes} 分钟`;
  }

  function buildRepeatPayload(draft) {
    const days = Array.from(draft.days).sort((a, b) => a - b);
    switch (draft.repeatType) {
      case 'once':
        return { type: 'once', date: draft.onceDate };
      case 'custom':
        return { type: 'custom', days };
      case 'biweekly':
        return { type: 'biweekly', days, anchor: mondayKey(draft.biweeklyOnThisWeek ? 0 : 7) };
      case 'bigsmall':
        return { type: 'bigsmall', anchor: mondayKey(draft.bigsmallThisWeekBig ? 0 : -7) };
      case 'cycle':
        return { type: 'cycle', workDays: draft.cycleWork, restDays: draft.cycleRest, anchor: draft.cycleAnchor };
      case 'monthlyNth':
        return { type: 'monthlyNth', nth: draft.monthlyNth, weekday: draft.monthlyWeekday };
      case 'monthlyWorkday':
        return { type: 'monthlyWorkday', which: draft.monthlyWhich };
      default:
        return { type: draft.repeatType };
    }
  }

  function adjustCustomDuration(part, delta) {
    if (!editor) return;
    const { draft } = editor;
    let hours = draft.customHours;
    let minutes = draft.customMinutes;

    if (part === 'hour') {
      hours = clamp(hours + delta, 0, 23);
      if (hours === 0 && minutes < 5) minutes = 5;
    } else if (part === 'minute') {
      minutes += delta;
      if (minutes >= 60) {
        if (hours < 23) {
          hours += 1;
          minutes = 0;
        } else {
          minutes = 55; // clamp at 23 h 55 min (1435)
        }
      } else if (minutes < 0) {
        if (hours > 0) {
          hours -= 1;
          minutes = 55;
        } else {
          minutes = 5; // clamp at 5 min minimum
        }
      }
      if (hours === 0 && minutes < 5) minutes = 5;
    } else {
      return;
    }

    const total = clamp(hours * 60 + minutes, 5, 1435);
    draft.customHours = Math.floor(total / 60);
    draft.customMinutes = total % 60;
    draft.durationMin = total;
    draft.usingCustom = true;
    updateRestoreUi();
  }

  function closeEditor() {
    if (!editor || editor.closing) return;
    editor.closing = true;
    clearTimeout(editor.deleteTimer);
    const layer = editor.els.layer;
    app.sheet = null;
    editor = null;

    if (layer && layer.isConnected) {
      layer.classList.add('is-closing');
      setTimeout(() => layer.remove(), 210);
    }
  }

  async function saveEditor() {
    if (!editor || editor.saving || editor.closing) return;
    const { draft, els } = editor;

    // The wheel may still be settling after a drag or flick; trust the logical
    // value it committed (falling back to scroll position for safety).
    const wheelValue = (el, max) => {
      const committed = Number(el.dataset.value);
      if (Number.isInteger(committed)) return clamp(committed, 0, max);
      return clamp(Math.round(el.scrollTop / WHEEL_ITEM_HEIGHT), 0, max);
    };
    draft.hour = wheelValue(els.wheelHour, 23);
    draft.minute = wheelValue(els.wheelMinute, 59);

    if (draft.repeatType === 'once') {
      const date = parseDateKey(draft.onceDate);
      const target = new Date(date.getFullYear(), date.getMonth(), date.getDate(), draft.hour, draft.minute, 0, 0);
      if (target.getTime() <= Date.now()) {
        showToast('这个时间已经过去，请调整时间或日期。', 'error');
        return;
      }
    }
    if ((draft.repeatType === 'custom' || draft.repeatType === 'biweekly') && draft.days.size === 0) {
      showToast(draft.repeatType === 'biweekly' ? '隔周重复至少要选择一天。' : '自定义重复至少要选择一天。', 'error');
      return;
    }
    if (draft.repeatType === 'cycle' && !parseDateKey(draft.cycleAnchor)) {
      showToast('请选择轮班周期的起始日期。', 'error');
      return;
    }

    const usesDuration = draft.action === 'awake' || (RESTORE_ACTIONS.has(draft.action) && Boolean(draft.restore));
    let durationMin = draft.usingCustom ? draft.customHours * 60 + draft.customMinutes : draft.durationMin;
    if (usesDuration && draft.durationMode === 'end') {
      const diff = durationFromEndMinutes(draft.hour, draft.minute, draft.endMinutes);
      if (diff < 5) {
        showToast('结束时刻需晚于开始时间至少 5 分钟。', 'error');
        return;
      }
      durationMin = diff;
    }
    durationMin = clamp(Math.round(durationMin), 5, 1440);
    const repeat = buildRepeatPayload(draft);

    const payload = {
      name: draft.name.trim() || '未命名日程',
      action: draft.action,
      volume: draft.volume,
      hour: draft.hour,
      minute: draft.minute,
      restore: RESTORE_ACTIONS.has(draft.action) ? Boolean(draft.restore) : false,
      durationMin: usesDuration ? durationMin : 30,
      afterAction: draft.action === 'awake' ? draft.afterAction || 'none' : 'none',
      repeat,
      enabled: draft.isNew ? true : draft.enabled,
    };

    editor.saving = true;
    els.done.disabled = true;
    els.done.textContent = '保存中';

    try {
      const res = draft.id ? await api.updateSchedule(draft.id, payload) : await api.createSchedule(payload);
      if (!editor) return;
      editor.saving = false;
      els.done.disabled = false;
      els.done.textContent = '完成';
      if (!res || !res.ok) {
        showToast((res && res.error) || '保存失败，请稍后再试。', 'error');
        return;
      }
      const wasNew = draft.isNew;
      closeEditor();
      applyState(res.state);
      showToast(wasNew ? '已创建日程' : '已保存修改', 'success');
    } catch (error) {
      if (editor) {
        editor.saving = false;
        els.done.disabled = false;
        els.done.textContent = '完成';
      }
      showToast('保存失败，请稍后再试。', 'error');
    }
  }

  async function handleRunNow() {
    if (!editor || !editor.els.runNowBtn || editor.els.runNowBtn.disabled) return;
    const id = editor.draft.id;
    if (!id) return;
    const button = editor.els.runNowBtn;
    button.disabled = true;
    button.style.opacity = '0.6';
    try {
      const res = await api.runScheduleNow(id);
      if (!res || !res.ok) {
        showToast((res && res.error) || '试运行失败。', 'error');
        return;
      }
      applyState(res.state);
      showToast(res.message || '已执行一次。', 'success');
    } catch (error) {
      showToast('试运行失败。', 'error');
    } finally {
      if (editor && editor.els.runNowBtn) {
        editor.els.runNowBtn.disabled = false;
        editor.els.runNowBtn.style.opacity = '';
      }
    }
  }

  async function handleDelete() {
    if (!editor || !editor.els.deleteBtn) return;
    const { draft, els } = editor;
    if (!draft.id) return;

    if (!editor.deleteArmed) {
      editor.deleteArmed = true;
      els.deleteBtn.classList.add('is-armed');
      els.deleteLabel.textContent = '再点一次，确认删除';
      clearTimeout(editor.deleteTimer);
      editor.deleteTimer = setTimeout(() => {
        if (!editor) return;
        editor.deleteArmed = false;
        if (editor.els.deleteBtn) {
          editor.els.deleteBtn.classList.remove('is-armed');
          editor.els.deleteLabel.textContent = '删除日程';
        }
      }, 3200);
      return;
    }

    clearTimeout(editor.deleteTimer);
    els.deleteBtn.disabled = true;
    try {
      const res = await api.deleteSchedule(draft.id);
      if (!res || !res.ok) {
        els.deleteBtn.disabled = false;
        showToast((res && res.error) || '删除失败。', 'error');
        return;
      }
      closeEditor();
      applyState(res.state);
      showToast('已删除日程', 'success');
    } catch (error) {
      els.deleteBtn.disabled = false;
      showToast('删除失败。', 'error');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Schedule context menu (right-click)                                 */
  /* ------------------------------------------------------------------ */

  let scheduleMenu = null;
  let suppressOutsideClick = false;

  function closeScheduleMenu(animate = true) {
    if (!scheduleMenu) return;
    const closing = scheduleMenu;
    scheduleMenu = null;
    clearTimeout(closing.disarmTimer);
    const { layer } = closing;
    const focusInside = layer.contains(document.activeElement);
    if (!animate) {
      layer.remove();
    } else {
      layer.classList.add('is-closing');
      setTimeout(() => layer.remove(), 150);
    }
    if (focusInside && closing.opener && closing.opener.isConnected) {
      const opener = closing.opener;
      try {
        opener.focus({ preventScroll: true });
      } catch (error) {
        /* ignore */
      }
    }
  }

  function openScheduleMenu(schedule, x, y, opener) {
    if (!schedule) return;
    closeScheduleMenu(false);
    const isAudio = AUDIO_ACTIONS.has(schedule.action);
    const nowMs = Date.now();
    const nextTs = schedule.enabled && Number.isFinite(schedule.nextRunAt) ? schedule.nextRunAt : null;
    const nextIsToday = Boolean(nextTs && dateKeyFromDate(new Date(nextTs)) === dateKeyFromDate(new Date(nowMs)));
    const paused = isPaused(schedule);
    const skipHint = nextTs
      ? `<small>${new Date(nextTs).getMonth() + 1}/${new Date(nextTs).getDate()} ${formatClock(nextTs)}</small>`
      : '';
    const layer = document.createElement('div');
    layer.className = 'ctx-layer';
    layer.innerHTML = `
      <div class="ctx-menu" role="menu" aria-label="日程操作">
        <div class="ctx-head">
          <span class="ctx-name" title="${esc(schedule.name)}">${esc(schedule.name)}</span>
          <span class="ctx-meta">${schedule.enabled ? '' : '已停用 · '}${esc(shortRepeatLabel(schedule))} · ${formatTime(
            schedule.hour,
            schedule.minute
          )} · ${esc(actionSummary(schedule))}</span>
        </div>
        <div class="ctx-sep"></div>
        <button class="ctx-item" type="button" role="menuitem" data-menu-action="edit">${icon('edit')}<span>编辑日程</span></button>
        ${
          isAudio
            ? `<button class="ctx-item" type="button" role="menuitem" data-menu-action="run">${icon('play')}<span>立即试运行</span></button>`
            : ''
        }
        <button class="ctx-item" type="button" role="menuitem" data-menu-action="skip-next" ${
          nextTs ? '' : 'disabled'
        }>${icon('skipForward')}<span>跳过下一次${skipHint}</span></button>
        ${
          nextIsToday
            ? `<button class="ctx-item" type="button" role="menuitem" data-menu-action="skip-today">${icon('skipForward')}<span>跳过今天这一次</span></button>`
            : ''
        }
        ${
          paused
            ? `<button class="ctx-item" type="button" role="menuitem" data-menu-action="resume">${icon('play')}<span>恢复日程（暂停至 ${pauseDateLabel(
                schedule.pausedUntil
              )}）</span></button>`
            : `<button class="ctx-item" type="button" role="menuitem" data-menu-action="pause">${icon('pause')}<span>暂停到…</span></button>`
        }
        <button class="ctx-item" type="button" role="menuitem" data-menu-action="toggle">${icon('power')}<span>${
          schedule.enabled ? '停用日程' : '启用日程'
        }</span></button>
        <button class="ctx-item" type="button" role="menuitem" data-menu-action="duplicate">${icon('copy')}<span>复制日程</span></button>
        <div class="ctx-sep"></div>
        <button class="ctx-item danger" type="button" role="menuitem" data-menu-action="delete">${icon(
          'trash'
        )}<span class="ctx-delete-label">删除日程</span></button>
      </div>`;
    document.body.appendChild(layer);
    const menu = $('.ctx-menu', layer);

    // offsetWidth/Height ignore the opening scale transform, so clamping is exact.
    const menuW = menu.offsetWidth;
    const menuH = menu.offsetHeight;
    const margin = 8;
    let left = x;
    let top = y;
    if (left + menuW > window.innerWidth - margin) left = Math.max(margin, x - menuW);
    if (left > window.innerWidth - margin - menuW) left = Math.max(margin, window.innerWidth - margin - menuW);
    if (top + menuH > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - margin - menuH);
    if (top < margin) top = margin;
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    const originX = clamp(x - left, 0, menuW);
    const originY = clamp(y - top, 0, menuH);
    menu.style.transformOrigin = `${Math.round(originX)}px ${Math.round(originY)}px`;

    layer.addEventListener('pointerdown', (event) => {
      if (event.target !== layer || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      suppressOutsideClick = true;
      setTimeout(() => {
        suppressOutsideClick = false;
      }, 350);
      closeScheduleMenu();
    });
    layer.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      closeScheduleMenu();
    });
    menu.addEventListener('click', (event) => {
      const item = event.target.closest('[data-menu-action]');
      if (!item) return;
      handleScheduleMenuAction(item.dataset.menuAction, schedule.id, item);
    });
    menu.addEventListener('keydown', (event) => {
      const items = $$('.ctx-item:not(:disabled)', menu);
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(index + 1) % items.length].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(index - 1 + items.length) % items.length].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1].focus();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        closeScheduleMenu();
      }
    });

    scheduleMenu = { layer, menu, scheduleId: schedule.id, opener, armed: false, disarmTimer: null };
    const firstItem = $('.ctx-item', menu);
    if (firstItem) firstItem.focus({ preventScroll: true });
  }

  async function handleScheduleMenuAction(action, id, item) {
    if (!scheduleMenu) return;
    const schedule = app.state && app.state.schedules.find((s) => s.id === id);
    if (!schedule) {
      closeScheduleMenu(false);
      showToast('这条日程已经不存在了。', 'error');
      return;
    }

    if (action === 'delete') {
      if (!scheduleMenu.armed) {
        const menuState = scheduleMenu;
        menuState.armed = true;
        item.classList.add('is-armed');
        const label = $('.ctx-delete-label', item);
        if (label) label.textContent = '再点一次，确认删除';
        clearTimeout(menuState.disarmTimer);
        menuState.disarmTimer = setTimeout(() => {
          if (scheduleMenu !== menuState) return;
          menuState.armed = false;
          item.classList.remove('is-armed');
          if (label) label.textContent = '删除日程';
        }, 3200);
        return;
      }
      closeScheduleMenu(false);
      try {
        const res = await api.deleteSchedule(id);
        if (!res || !res.ok) {
          showToast((res && res.error) || '删除失败。', 'error');
          return;
        }
        applyState(res.state);
        showToast('已删除日程', 'success');
      } catch (error) {
        showToast('删除失败。', 'error');
      }
      return;
    }

    if (action === 'edit') {
      closeScheduleMenu(false);
      openEditor(schedule);
      return;
    }

    if (action === 'run') {
      closeScheduleMenu(false);
      if (!AUDIO_ACTIONS.has(schedule.action)) return;
      try {
        const res = await api.runScheduleNow(id);
        if (!res || !res.ok) {
          showToast((res && res.error) || '试运行失败。', 'error');
          return;
        }
        applyState(res.state);
        showToast(res.message || '已执行一次。', 'success');
      } catch (error) {
        showToast('试运行失败。', 'error');
      }
      return;
    }

    if (action === 'skip-next' || action === 'skip-today') {
      closeScheduleMenu(false);
      try {
        const res = await api.skipSchedule(id, action === 'skip-next' ? 'next' : 'today');
        if (!res || !res.ok) {
          showToast((res && res.error) || '跳过失败。', 'error');
          return;
        }
        applyState(res.state);
        showToast(res.message || '已跳过这一次', 'success');
      } catch (error) {
        showToast('跳过失败。', 'error');
      }
      return;
    }

    if (action === 'pause') {
      closeScheduleMenu(false);
      openPauseDialog(schedule);
      return;
    }

    if (action === 'resume') {
      closeScheduleMenu(false);
      try {
        const res = await api.pauseSchedule(id, null);
        if (!res || !res.ok) {
          showToast((res && res.error) || '恢复日程失败。', 'error');
          return;
        }
        applyState(res.state);
        showToast(res.message || '已恢复日程', 'success');
      } catch (error) {
        showToast('恢复日程失败。', 'error');
      }
      return;
    }

    if (action === 'toggle') {
      closeScheduleMenu(false);
      const nextEnabled = !schedule.enabled;
      if (app.busyToggle.has(id)) return;
      app.busyToggle.add(id);
      beginCardMotion(id, nextEnabled);
      try {
        const res = await api.toggleSchedule(id, nextEnabled);
        if (!res || !res.ok) {
          app.cardMotion = null;
          showToast((res && res.error) || '更新日程失败。', 'error');
          return;
        }
        applyState(res.state);
        showToast(nextEnabled ? `已启用「${schedule.name}」` : `已停用「${schedule.name}」`, 'success');
      } catch (error) {
        app.cardMotion = null;
        showToast('更新日程失败。', 'error');
      } finally {
        app.busyToggle.delete(id);
      }
      return;
    }

    if (action === 'duplicate') {
      closeScheduleMenu(false);
      if (schedule.repeat && schedule.repeat.type === 'once') {
        const day = parseDateKey(schedule.repeat.date);
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), schedule.hour, schedule.minute, 0, 0).getTime();
        if (at <= Date.now()) {
          showToast('这条一次性日程的时间已经过去，请先编辑再复制。', 'error');
          return;
        }
      }
      const suffix = ' 副本';
      const copyName = `${String(schedule.name).slice(0, 24 - suffix.length)}${suffix}`;
      const payload = {
        name: copyName,
        action: schedule.action,
        volume: schedule.volume,
        hour: schedule.hour,
        minute: schedule.minute,
        restore: RESTORE_ACTIONS.has(schedule.action) ? Boolean(schedule.restore) : false,
        durationMin: schedule.durationMin,
        afterAction: schedule.action === 'awake' ? schedule.afterAction || 'none' : 'none',
        repeat: schedule.repeat,
        enabled: schedule.enabled,
      };
      try {
        const res = await api.createSchedule(payload);
        if (!res || !res.ok) {
          showToast((res && res.error) || '复制日程失败。', 'error');
          return;
        }
        applyState(res.state);
        showToast(`已创建「${copyName}」`, 'success');
      } catch (error) {
        showToast('复制日程失败。', 'error');
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Pause-until dialog                                                  */
  /* ------------------------------------------------------------------ */

  let pauseDialog = null;

  function closePauseDialog() {
    if (!pauseDialog) return;
    const closing = pauseDialog;
    pauseDialog = null;
    closing.layer.classList.add('is-closing');
    setTimeout(() => closing.layer.remove(), 190);
    if (closing.opener && closing.opener.isConnected) {
      try {
        closing.opener.focus({ preventScroll: true });
      } catch (_) {
        /* ignore */
      }
    }
  }

  function openPauseDialog(schedule) {
    closePauseDialog();
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const minKey = dateKeyFromDate(today);
    const maxKey = dateKeyFromDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 366));
    const defaultKey = shiftDateKey(minKey, 1);
    const layer = document.createElement('div');
    layer.className = 'mini-layer';
    layer.innerHTML = `
      <section class="mini-dialog" role="dialog" aria-modal="true" aria-labelledby="pauseTitle">
        <div class="mini-head">
          <div>
            <div class="mini-title" id="pauseTitle">暂停「${esc(schedule.name)}」</div>
            <div class="mini-desc">暂停期间到点不执行、也不会在开机后补执行；结束所选日期后，从下一次执行时间自动恢复。</div>
          </div>
          <button class="mini-close" type="button" data-pause="cancel" aria-label="关闭">${icon('x')}</button>
        </div>
        <div class="mini-date-row">
          <label class="mini-label" for="pauseDate">暂停到这一天结束（含当天）</label>
          <input class="date-input" type="date" id="pauseDate" value="${defaultKey}" min="${minKey}" max="${maxKey}" />
        </div>
        <div class="mini-quick">
          <button class="chip" type="button" data-pause-days="1">今天</button>
          <button class="chip" type="button" data-pause-days="3">3 天</button>
          <button class="chip" type="button" data-pause-days="7">7 天</button>
          <button class="chip" type="button" data-pause-days="30">30 天</button>
        </div>
        <div class="mini-actions">
          <button class="btn btn-secondary" type="button" data-pause="cancel">取消</button>
          <button class="btn btn-primary" type="button" id="pauseConfirm">确认暂停</button>
        </div>
      </section>`;
    document.body.appendChild(layer);
    const dateInput = $('#pauseDate', layer);
    pauseDialog = { schedule, layer, dateInput, opener: document.activeElement };
    layer.addEventListener('pointerdown', (event) => {
      if (event.target === layer) {
        event.preventDefault();
        closePauseDialog();
      }
    });
    layer.addEventListener('click', (event) => {
      const cancel = event.target.closest('[data-pause="cancel"]');
      if (cancel) {
        closePauseDialog();
        return;
      }
      const quick = event.target.closest('[data-pause-days]');
      if (quick) {
        const days = clamp(Math.round(Number(quick.dataset.pauseDays) || 1), 1, 365);
        dateInput.value = dateKeyFromDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days - 1));
      }
    });
    $('#pauseConfirm', layer).addEventListener('click', submitPauseDialog);
    dateInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitPauseDialog();
      }
    });
    requestAnimationFrame(() => {
      if (pauseDialog && pauseDialog.layer === layer) dateInput.focus({ preventScroll: true });
    });
  }

  async function submitPauseDialog() {
    if (!pauseDialog) return;
    const dialog = pauseDialog;
    const key = dialog.dateInput.value;
    const d = parseDateKey(key);
    if (!key || !d) {
      showToast('请选择暂停到的日期。', 'error');
      return;
    }
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (d.getTime() < todayStart.getTime()) {
      showToast('不能选择已经过去的日期。', 'error');
      return;
    }
    if (d.getTime() > todayStart.getTime() + 366 * 86400000) {
      showToast('暂停时间不能超过一年。', 'error');
      return;
    }
    const until = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime() - 1;
    const btn = $('#pauseConfirm', dialog.layer);
    if (btn) btn.disabled = true;
    try {
      const res = await api.pauseSchedule(dialog.schedule.id, until);
      if (!res || !res.ok) {
        if (btn) btn.disabled = false;
        showToast((res && res.error) || '暂停失败。', 'error');
        return;
      }
      closePauseDialog();
      applyState(res.state);
      showToast(res.message || '已暂停日程', 'success');
    } catch (error) {
      if (btn) btn.disabled = false;
      showToast('暂停失败。', 'error');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Window controls + global listeners                                  */
  /* ------------------------------------------------------------------ */

  function updateMaximizeIcon(maximized) {
    const btn = $('#winMax');
    const svg = $('#winMaxIcon');
    if (!btn || !svg) return;
    svg.innerHTML = maximized
      ? '<rect x="8" y="8" width="11" height="11" rx="1.5"/><path d="M5 15V7a2 2 0 0 1 2-2h8"/>'
      : '<rect x="6" y="6" width="12" height="12" rx="1.5"/>';
    btn.title = maximized ? '还原' : '最大化';
    btn.setAttribute('aria-label', maximized ? '还原' : '最大化');
  }

  function bootLocked() {
    return performance.now() < app.interactiveAt;
  }

  function startAudioPolling() {
    if (app.audioPollTimer || !app.state) return;
    app.audioPollTimer = setInterval(() => {
      if (document.hidden || !document.hasFocus()) return;
      api.refreshAudio().catch(() => {});
    }, 6000);
  }

  function stopAudioPolling() {
    if (app.audioPollTimer) {
      clearInterval(app.audioPollTimer);
      app.audioPollTimer = null;
    }
  }

  function bindGlobalEvents() {
    document.addEventListener('click', (event) => {
      if (!suppressOutsideClick) return;
      suppressOutsideClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);

    document.addEventListener('contextmenu', (event) => {
      if (editor || bootLocked()) return;
      const card = event.target && event.target.closest ? event.target.closest('#view-schedules .schedule-card') : null;
      if (!card) return;
      const schedule = app.state && app.state.schedules.find((s) => s.id === card.dataset.id);
      if (!schedule) return;
      event.preventDefault();
      openScheduleMenu(schedule, event.clientX, event.clientY, card);
    });

    document.addEventListener('input', (event) => {
      const target = event.target;
      if (!target) return;
      if (target.id === 'overrideDate') app.overrideDate = target.value;
      if (target.id === 'cdHours' || target.id === 'cdMinutes' || target.id === 'cdSeconds') {
        app.cdInput = {
          hours: clamp(Math.floor(Number($('#cdHours') && $('#cdHours').value) || 0), 0, 23),
          minutes: clamp(Math.floor(Number($('#cdMinutes') && $('#cdMinutes').value) || 0), 0, 59),
          seconds: clamp(Math.floor(Number($('#cdSeconds') && $('#cdSeconds').value) || 0), 0, 59),
        };
      }
    });

    document.addEventListener('click', async (event) => {
      const kindBtn = event.target.closest ? event.target.closest('[data-override-kind]') : null;
      if (kindBtn) {
        if (bootLocked()) return;
        app.overrideKind = kindBtn.dataset.overrideKind === 'work' ? 'work' : 'off';
        $$('#overrideKind .seg-btn').forEach((button) => {
          const selected = button.dataset.overrideKind === app.overrideKind;
          button.classList.toggle('is-selected', selected);
          button.setAttribute('aria-checked', selected ? 'true' : 'false');
        });
        return;
      }
      const el = event.target.closest('[data-action]');
      if (!el || el.disabled) return;
      // Swallow click-through from an installer "Finish" click or launcher
      // double-click that lands on the freshly shown window.
      if (bootLocked()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const action = el.dataset.action;

      switch (action) {
        case 'quick-mute':
          await performApi(() => api.quickMute({ minutes: Number(el.dataset.minutes) }), el);
          break;
        case 'quick-until': {
          const minutes = parseTimeInput($('#quickUntil') ? $('#quickUntil').value : '');
          if (minutes === null) {
            showToast('请选择有效的结束时刻。', 'error');
            break;
          }
          const now = new Date();
          const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(minutes / 60), minutes % 60, 0, 0);
          if (end.getTime() <= Date.now() + 5000) end.setDate(end.getDate() + 1);
          await performApi(() => api.quickMute({ endAt: end.getTime(), label: '临时静音' }), el);
          break;
        }
        case 'quick-delay':
          await performApi(() => api.quickDelay({ action: el.dataset.delay, minutes: Number(el.dataset.minutes) || 30 }), el);
          break;
        case 'cancel-timers':
          await performApi(() => api.cancelTimers(), el);
          break;
        case 'focus-start':
          await performApi(
            () =>
              api.startFocus({
                focusMin: Number(el.dataset.focus),
                breakMin: Number(el.dataset.break),
                cycles: Number(el.dataset.cycles),
              }),
            el
          );
          break;
        case 'focus-extend':
          await performApi(() => api.extendFocus(Number(el.dataset.minutes) || 5), el);
          break;
        case 'focus-stop':
          await performApi(() => api.stopFocus(), el);
          break;
        case 'session-extend':
          await performApi(() => api.extendSession(Number(el.dataset.minutes) || 10), el);
          break;
        case 'restore-all':
          await performApi(() => api.restoreAll(), el);
          break;
        case 'meeting-join':
          await performApi(
            () => api.quickMute({ endAt: Number(el.dataset.end), label: '会议静音' }),
            el
          );
          break;
        case 'meeting-import': {
          if (el.disabled) break;
          el.disabled = true;
          try {
            const res = await api.importMeetings();
            if (res && res.state) applyState(res.state);
            if (res && res.ok) showToast(res.message || '已导入会议', 'success');
            else if (!(res && res.cancelled)) showToast((res && res.error) || '导入会议失败。', 'error');
          } catch (error) {
            showToast('导入会议失败。', 'error');
          } finally {
            if (el.isConnected) el.disabled = false;
          }
          break;
        }
        case 'meeting-clear':
          await performApi(() => api.clearMeetings(), el);
          break;
        case 'add-override': {
          const date = $('#overrideDate') ? $('#overrideDate').value : '';
          if (!date) {
            showToast('请先选择例外日期。', 'error');
            break;
          }
          const res = await performApi(() => api.setCalendarException({ date, kind: app.overrideKind }), el);
          if (res && res.ok) app.overrideDate = '';
          break;
        }
        case 'remove-override':
          await performApi(() => api.setCalendarException({ date: el.dataset.date, kind: '' }), el);
          break;
        case 'nav':
          switchTab(el.dataset.tab);
          break;
        case 'open-new':
          openEditor(null);
          break;
        case 'open-templates':
          switchTab('templates');
          break;
        case 'open-edit': {
          const schedule = app.state.schedules.find((s) => s.id === el.dataset.id);
          if (schedule) openEditor(schedule);
          break;
        }
        case 'toggle-schedule':
          event.stopPropagation();
          await handleToggleSchedule(el.dataset.id, el);
          break;
        case 'hero-mute':
          await handleToggleMute(el);
          break;
        case 'use-template':
          await handleUseTemplate(el.dataset.template, el);
          break;
        case 'toggle-setting':
          await handleToggleSetting(el.dataset.key, el);
          break;
        case 'hotkey-record':
          app.hotkeyCapture = { kind: el.dataset.kind, error: '' };
          render();
          break;
        case 'hotkey-cancel':
          app.hotkeyCapture = null;
          render();
          break;
        case 'hotkey-clear':
          await handleHotkeyClear(el.dataset.kind);
          break;
        case 'stopwatch-start':
          await runTimerAction(() => api.stopwatch('start'), el);
          break;
        case 'stopwatch-pause':
          await runTimerAction(() => api.stopwatch('pause'), el);
          break;
        case 'stopwatch-reset':
          await runTimerAction(() => api.stopwatch('reset'), el);
          break;
        case 'countdown-start': {
          const totalMs = readCountdownInputs();
          if (totalMs < 1000) {
            showToast('请先设置大于 0 秒的倒计时时长。', 'error');
            break;
          }
          await runTimerAction(() => api.countdown({ action: 'start', totalMs }), el);
          break;
        }
        case 'countdown-pause':
          await runTimerAction(() => api.countdown({ action: 'pause' }), el);
          break;
        case 'countdown-resume':
          await runTimerAction(() => api.countdown({ action: 'resume' }), el);
          break;
        case 'countdown-reset':
          await runTimerAction(() => api.countdown({ action: 'reset' }), el);
          break;
        case 'countdown-restart': {
          const totalMs = Math.round(Number(el.dataset.total) || 0);
          if (totalMs < 1000) {
            showToast('请重新设置倒计时时长。', 'error');
            break;
          }
          await runTimerAction(() => api.countdown({ action: 'start', totalMs }), el);
          break;
        }
        case 'countdown-preset':
          applyCountdownPreset(el.dataset.minutes);
          break;
        case 'float-hide':
          await runTimerAction(() => api.setFloatHidden(true), el);
          break;
        case 'float-show':
          await runTimerAction(() => api.setFloatHidden(false), el);
          break;
        case 'test-notification':
          await handleTestNotification();
          break;
        case 'open-data':
          await handleOpenDataFolder();
          break;
        default:
          break;
      }
    });

    document.addEventListener('keydown', (event) => {
      if (app.hotkeyCapture) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          app.hotkeyCapture = null;
          render();
          return;
        }
        if (event.repeat) return;
        // Ignore bare modifier presses so the user can roll into a chord.
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const parsed = hotkeyFromEvent(event);
        if (!parsed.ok) {
          app.hotkeyCapture = { ...app.hotkeyCapture, error: parsed.error };
          render();
          return;
        }
        const kind = app.hotkeyCapture.kind;
        app.hotkeyCapture = null;
        handleHotkeyRecorded(kind, parsed.accelerator);
        return;
      }
      if (bootLocked() && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape' && pauseDialog) {
        event.preventDefault();
        closePauseDialog();
        return;
      }
      if (event.key === 'Escape' && scheduleMenu) {
        event.preventDefault();
        closeScheduleMenu();
        return;
      }
      if (event.key === 'Escape' && editor) {
        event.preventDefault();
        closeEditor();
        return;
      }
      if ((event.key === 'Enter' || event.key === ' ') && event.target && event.target.classList) {
        if (event.target.classList.contains('schedule-card')) {
          event.preventDefault();
          event.target.click();
        }
      }
      if (event.target && event.target.classList && event.target.classList.contains('schedule-card')) {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const schedule = app.state && app.state.schedules.find((s) => s.id === event.target.dataset.id);
          if (schedule) {
            const rect = event.target.getBoundingClientRect();
            openScheduleMenu(
              schedule,
              rect.left + Math.min(rect.width - 24, 180),
              rect.top + Math.min(rect.height - 10, 46),
              event.target
            );
          }
        }
      }
    });

    $('#winMin').addEventListener('click', () => {
      if (!bootLocked()) api.window.minimize();
    });
    $('#winMax').addEventListener('click', async () => {
      if (bootLocked()) return;
      const res = await api.window.toggleMaximize();
      if (res && res.ok) updateMaximizeIcon(Boolean(res.maximized));
    });
    $('#winClose').addEventListener('click', () => {
      if (!bootLocked()) api.window.close();
    });

    api.onMaximizedChange((maximized) => updateMaximizeIcon(Boolean(maximized)));
    api.onState((state) => applyState(state));

    // Poll Windows audio only while the window is focused; blurring or hiding
    // to tray stops the timer entirely. Scheduled changes still arrive via IPC.
    window.addEventListener('focus', () => {
      if (!app.state) return;
      api.refreshAudio().catch(() => {});
      startAudioPolling();
    });
    window.addEventListener('blur', () => {
      stopAudioPolling();
      closeScheduleMenu();
    });
    window.addEventListener('resize', () => closeScheduleMenu(false));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopAudioPolling();
        return;
      }
      if (app.state && document.hasFocus()) {
        api.refreshAudio().catch(() => {});
        startAudioPolling();
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  async function init() {
    bindGlobalEvents();
    try {
      const boot = await api.bootstrap();
      if (!boot || !boot.ok || !boot.state) {
        showToast('初始化失败，请重新启动静刻。', 'error', { duration: 6000 });
        return;
      }
      applyState(boot.state);
      // Only accept input after the first frame has settled; the launch gesture
      // can never open the editor or any other screen on its own.
      app.interactiveAt = performance.now() + 650;
      api.window.isMaximized().then((res) => {
        if (res && res.ok) updateMaximizeIcon(Boolean(res.maximized));
      }).catch(() => {});
    } catch (error) {
      showToast('初始化失败，请重新启动静刻。', 'error', { duration: 6000 });
      return;
    }

    // Countdowns only change minute-to-minute; 10 s is plenty and avoids
    // waking the renderer/compositor every second while idle.
    setInterval(() => {
      if (!document.hidden && app.state) tickCountdowns();
    }, 10000);

    if (document.hasFocus()) startAudioPolling();
  }

  init();
})();
