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
    sleep: { label: '进入睡眠', tile: 'tile-sleep', icon: 'moon', short: '进入睡眠' },
  };
  const ACTION_ORDER = ['mute', 'unmute', 'volume', 'lock', 'displayOff', 'sleep'];
  const RESTORE_ACTIONS = new Set(['mute', 'volume']);
  const AUDIO_ACTIONS = new Set(['mute', 'unmute', 'volume']);

  const REPEAT_OPTIONS = [
    { type: 'once', label: '仅一次' },
    { type: 'daily', label: '每天' },
    { type: 'weekdays', label: '工作日' },
    { type: 'weekends', label: '周末' },
    { type: 'custom', label: '自定义' },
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

  function shortRepeatLabel(schedule) {
    const repeat = schedule.repeat || {};
    if (repeat.type === 'once') return '仅一次';
    if (repeat.type === 'daily') return '每天';
    if (repeat.type === 'weekdays') return '法定工作日';
    if (repeat.type === 'weekends') return '周末';
    const days = Array.from(new Set(repeat.days || []));
    if (days.length === 7) return '每天';
    if (days.length === 0) return '自定义';
    const order = [1, 2, 3, 4, 5, 6, 0];
    return `每周${order
      .filter((d) => days.includes(d))
      .map((d) => WEEKDAYS[d].label)
      .join('、')}`;
  }

  function actionSummary(schedule) {
    if (schedule.action === 'volume') return `音量 ${schedule.volume}%`;
    const meta = ACTION_META[schedule.action];
    return meta ? meta.short : '执行操作';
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
    tab: 'schedules',
    busyToggle: new Set(),
    sheet: null,
    interactiveAt: 0,
    audioPollTimer: null,
    heroKey: null,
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

  function renderChrome() {
    const state = app.state;
    const audio = state.audio || { ok: false, muted: false, volume: 0 };
    const count = enabledCount(state);

    const navItems = [
      { tab: 'schedules', label: '日程', icon: 'calendar', badge: count > 0 ? String(count) : '' },
      { tab: 'templates', label: '模板', icon: 'sparkles', badge: '' },
      { tab: 'settings', label: '设置', icon: 'sliders', badge: '' },
    ];
    $('#nav').innerHTML = navItems
      .map(
        (item) => `
        <button class="nav-item ${app.tab === item.tab ? 'active' : ''}" type="button" data-action="nav" data-tab="${item.tab}" ${
          app.tab === item.tab ? 'aria-current="page"' : ''
        }>
          ${icon(item.icon)}<span>${item.label}</span>${item.badge ? `<span class="nav-badge">${item.badge}</span>` : ''}
        </button>`
      )
      .join('');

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

    $('#versionFoot').textContent = `v${state.version || '1.0.3'}`;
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
    const now = Date.now();

    let title;
    let desc;
    if (offline) {
      title = '声音服务未连接';
      desc = '没有检测到可用的播放设备。日程仍会保留，设备恢复后即可继续使用。';
    } else if (latest) {
      title = muted ? '此刻，万籁俱寂' : '声音已开启';
      desc = `「${esc(latest.label)}」进行中 · ${formatSessionEnd(latest.endAt, now)} 自动恢复`;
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

  function scheduleCardHtml(schedule, ctx) {
    const { isNext, isActive, now } = ctx;
    const meta = ACTION_META[schedule.action] || ACTION_META.mute;
    const restores = RESTORE_ACTIONS.has(schedule.action) && schedule.restore;
    const isOnce = schedule.repeat && schedule.repeat.type === 'once';
    const hasError = schedule.lastStatus === 'error';

    const badges = [];
    if (isActive) badges.push('<span class="pill pill-active">进行中</span>');
    if (hasError) badges.push('<span class="pill pill-error">上次失败</span>');
    else if (!schedule.enabled && isOnce && schedule.lastStatus === 'done') {
      badges.push('<span class="pill pill-done">已完成</span>');
    } else if (!schedule.enabled && schedule.lastStatus === 'missed') {
      badges.push('<span class="pill pill-done">已错过</span>');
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
    } else if (schedule.enabled && typeof schedule.nextRunAt === 'number') {
      const prefix = isNext ? '下一次 · ' : '';
      extraLine = `<span class="s-count" data-countdown="${schedule.nextRunAt}" data-prefix="${prefix}">${prefix}${formatCountdown(
        schedule.nextRunAt,
        now,
        true
      )}</span>`;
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
        </div>
        <button class="switch ${schedule.enabled ? 'on' : ''}" type="button" role="switch" aria-checked="${
          schedule.enabled
        }" aria-label="${schedule.enabled ? '停用' : '启用'}日程：${esc(schedule.name)}" data-action="toggle-schedule" data-id="${esc(
          schedule.id
        )}"><span class="switch-knob"></span></button>
      </div>`;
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
      ${renderHero(state)}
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
        </div>
        <p class="group-caption">开机自启在安装版中生效；关闭驻留托盘后，关闭窗口会直接退出静刻，定时任务也会停止。</p>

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
          <div class="about-ver">v${esc(state.version || '1.0.3')}</div>
        </div>
      </div>`;
  }

  const VIEW_RENDERERS = {
    schedules: renderSchedulesView,
    templates: renderTemplatesView,
    settings: renderSettingsView,
  };

  function heroVisualKey(state) {
    const audio = state.audio || { ok: false, muted: false, volume: 0 };
    const mode = !audio.ok ? 'offline' : audio.muted ? 'muted' : 'on';
    const latest = getLatestSession(state);
    return `${mode}|${latest ? latest.id : ''}`;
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

  function render() {
    if (!app.state) return;
    const state = app.state;
    if (!['schedules', 'templates', 'settings'].includes(app.tab)) app.tab = 'schedules';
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
    active.innerHTML = VIEW_RENDERERS[app.tab](state);
    main.scrollTop = keepScroll;
    const nextHeroKey = heroVisualKey(state);
    app.heroKey = nextHeroKey;
    if (app.tab === 'schedules' && prevHeroKey && prevHeroKey !== nextHeroKey) {
      playHeroTransition(active, prevHeroKey, nextHeroKey);
    }
    tickCountdowns();
  }

  function switchTab(tab) {
    if (!VIEW_RENDERERS[tab] || app.tab === tab) return;
    app.tab = tab;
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
    app.busyToggle.add(id);
    if (button) button.classList.add('is-busy');
    try {
      const res = await api.toggleSchedule(id, !schedule.enabled);
      if (res && res.state) applyState(res.state);
      if (!res || !res.ok) showToast((res && res.error) || '更新日程失败。', 'error');
    } catch (error) {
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
    if (!['launchAtLogin', 'closeToTray', 'notifications'].includes(key)) return;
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

  async function handleOpenDataFolder() {
    try {
      const res = await api.openDataFolder();
      if (!res || !res.ok) showToast((res && res.error) || '无法打开数据文件夹。', 'error');
    } catch (error) {
      showToast('无法打开数据文件夹。', 'error');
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

    if (schedule) {
      const repeat = schedule.repeat || { type: 'daily' };
      let onceDate = dateKeyFromDate(now);
      let repeatType = ['once', 'daily', 'weekdays', 'weekends', 'custom'].includes(repeat.type) ? repeat.type : 'daily';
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
      draft = {
        id: schedule.id,
        isNew: false,
        name: schedule.name || '',
        action: ACTION_META[schedule.action] ? schedule.action : 'mute',
        volume: Number.isFinite(schedule.volume) ? clamp(Math.round(schedule.volume), 0, 100) : 30,
        hour: clamp(Math.round(schedule.hour), 0, 23),
        minute: clamp(Math.round(schedule.minute), 0, 59),
        repeatType,
        onceDate,
        days: new Set(repeatType === 'custom' ? repeat.days || [] : [1, 2, 3, 4, 5]),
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
      datePrev: $('#datePrev', layer),
      dateNext: $('#dateNext', layer),
      dateMain: $('#dateMain', layer),
      dateSub: $('#dateSub', layer),
      restoreCard: $('#restoreCard', layer),
      restoreSwitch: $('#restoreSwitch', layer),
      restoreDesc: $('#restoreDesc', layer),
      durationBlock: $('#durationBlock', layer),
      durationCaption: $('#durationCaption', layer),
      durationChips: $('#durationChips', layer),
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
    });
    initWheel(els.wheelMinute, 60, draft.minute, (value) => {
      draft.minute = value;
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
                <div class="segmented" id="repeatSeg" role="radiogroup" aria-label="重复方式">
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
                <div class="weekday-row ${draft.repeatType === 'custom' ? '' : 'is-hidden'}" id="weekdayRow">
                  ${WEEKDAYS.map(
                    (day) =>
                      `<button class="day-btn ${draft.days.has(day.d) ? 'is-selected' : ''}" type="button" data-day="${day.d}"
                        aria-pressed="${draft.days.has(day.d)}" aria-label="周${day.label}">${day.label}</button>`
                  ).join('')}
                </div>
              </div>
            </div>

            <div class="field-card restore-card ${RESTORE_ACTIONS.has(draft.action) ? '' : 'is-hidden'}" id="restoreCard">
              <div class="restore-head">
                <div class="restore-text">
                  <div class="restore-title">结束后恢复原状</div>
                  <div class="restore-desc" id="restoreDesc"></div>
                </div>
                <button class="switch ${draft.restore ? 'on' : ''}" type="button" id="restoreSwitch" role="switch"
                  aria-checked="${draft.restore}" aria-label="结束后恢复原状"><span class="switch-knob"></span></button>
              </div>
              <div class="duration-block ${draft.restore ? '' : 'is-hidden'}" id="durationBlock">
                <div class="duration-caption" id="durationCaption"></div>
                <div class="chips" id="durationChips">
                  ${DURATION_PRESETS.map(
                    (m) => `<button class="chip" type="button" data-preset="${m}">${formatDuration(m)}</button>`
                  ).join('')}
                  <button class="chip" type="button" data-preset="custom">自定义</button>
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
    els.restoreCard.classList.toggle('is-hidden', !restorable);
    if (restorable) {
      const meta = ACTION_META[draft.action];
      els.restoreDesc.textContent = meta.restoreDesc;
      els.durationCaption.textContent = meta.durationCaption;
    }
    if (draft.action === 'volume') updateVolumeUi();
  }

  function updateRepeatUi() {
    if (!editor) return;
    const { draft, els } = editor;
    $$('.seg-btn', els.repeatSeg).forEach((button) => {
      const selected = button.dataset.repeat === draft.repeatType;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    els.onceDateRow.classList.toggle('is-hidden', draft.repeatType !== 'once');
    els.weekdayRow.classList.toggle('is-hidden', draft.repeatType !== 'custom');
    els.repeatNote.classList.toggle('is-hidden', draft.repeatType !== 'weekdays');
    $$('.day-btn', els.weekdayRow).forEach((button) => {
      const selected = draft.days.has(Number(button.dataset.day));
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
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

  function updateRestoreUi() {
    if (!editor) return;
    const { draft, els } = editor;
    els.restoreSwitch.classList.toggle('on', draft.restore);
    els.restoreSwitch.setAttribute('aria-checked', draft.restore ? 'true' : 'false');
    els.durationBlock.classList.toggle('is-hidden', !draft.restore);

    $$('.chip', els.durationChips).forEach((chip) => {
      const value = chip.dataset.preset;
      let selected = false;
      if (value === 'custom') selected = draft.usingCustom;
      else selected = !draft.usingCustom && Number(value) === draft.durationMin;
      chip.classList.toggle('is-selected', selected);
      chip.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });

    els.customRow.classList.toggle('is-hidden', !draft.usingCustom);
    els.stepHour.textContent = `${draft.customHours} 小时`;
    els.stepMinute.textContent = `${draft.customMinutes} 分钟`;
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
    if (draft.repeatType === 'custom' && draft.days.size === 0) {
      showToast('自定义重复至少要选择一天。', 'error');
      return;
    }

    const durationMin = draft.usingCustom ? draft.customHours * 60 + draft.customMinutes : draft.durationMin;
    const repeat =
      draft.repeatType === 'once'
        ? { type: 'once', date: draft.onceDate }
        : draft.repeatType === 'custom'
        ? { type: 'custom', days: Array.from(draft.days).sort((a, b) => a - b) }
        : { type: draft.repeatType };

    const payload = {
      name: draft.name.trim() || '未命名日程',
      action: draft.action,
      volume: draft.volume,
      hour: draft.hour,
      minute: draft.minute,
      restore: RESTORE_ACTIONS.has(draft.action) ? Boolean(draft.restore) : false,
      durationMin: clamp(durationMin, 5, 1435),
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

    if (action === 'toggle') {
      closeScheduleMenu(false);
      const nextEnabled = !schedule.enabled;
      if (app.busyToggle.has(id)) return;
      app.busyToggle.add(id);
      try {
        const res = await api.toggleSchedule(id, nextEnabled);
        if (!res || !res.ok) {
          showToast((res && res.error) || '更新日程失败。', 'error');
          return;
        }
        applyState(res.state);
        showToast(nextEnabled ? `已启用「${schedule.name}」` : `已停用「${schedule.name}」`, 'success');
      } catch (error) {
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

    document.addEventListener('click', async (event) => {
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
      if (bootLocked() && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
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
