(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let latest = null;
  let interval = null;

  const pad2 = (n) => String(n).padStart(2, '0');

  function formatMs(ms, forceHours) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0 || forceHours) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
    return `${pad2(minutes)}:${pad2(seconds)}`;
  }

  function compute() {
    const state = latest || {};
    const now = Date.now();
    const sw = state.stopwatch || {};
    const stopwatchMs = Math.max(0, Number(sw.elapsedMs) || 0) + (sw.running && sw.startedAt ? Math.max(0, now - sw.startedAt) : 0);
    const stopwatchActive = Boolean(sw.running || stopwatchMs > 0);

    const cd = state.countdown || {};
    const cdFinished = Boolean(cd.finishedAt) && !cd.running;
    const remainingMs = cd.running && cd.endAt ? Math.max(0, cd.endAt - now) : cdFinished ? 0 : Math.max(0, Number(cd.remainingMs) || 0);
    const countdownActive = Boolean(cd.running || remainingMs > 0 || cdFinished);

    return { sw, swRunning: Boolean(sw.running), stopwatchMs, stopwatchActive, cd, cdRunning: Boolean(cd.running), remainingMs, cdFinished, countdownActive };
  }

  function render() {
    if (!latest) return;
    const info = compute();
    const ball = $('ball');
    if (!ball) return;

    if (!info.stopwatchActive && !info.countdownActive) {
      ball.dataset.mode = 'hidden';
      ball.dataset.finished = 'false';
      return;
    }
    ball.dataset.finished = info.cdFinished ? 'true' : 'false';

    if (info.stopwatchActive && info.countdownActive) {
      ball.dataset.mode = 'dual';
      $('single').hidden = true;
      $('dual').hidden = false;
      $('dualSwLabel').textContent = info.swRunning ? '计时' : '计时·停';
      $('dualSw').textContent = formatMs(info.stopwatchMs, info.stopwatchMs >= 3600000);
      $('dualCdLabel').textContent = info.cdFinished ? '时间到' : info.cdRunning ? '倒计时' : '倒计时·停';
      $('dualCd').textContent = info.cdFinished ? '00:00' : formatMs(info.remainingMs);
      return;
    }

    $('single').hidden = false;
    $('dual').hidden = true;
    if (info.stopwatchActive) {
      ball.dataset.mode = info.swRunning ? 'stopwatch' : 'stopwatch-paused';
      $('singleLabel').textContent = info.swRunning ? '计时' : '已暂停 · 计时';
      $('singleTime').textContent = formatMs(info.stopwatchMs, info.stopwatchMs >= 3600000);
    } else {
      ball.dataset.mode = info.cdFinished ? 'finished' : info.cdRunning ? 'countdown' : 'countdown-paused';
      $('singleLabel').textContent = info.cdFinished ? '时间到' : info.cdRunning ? '倒计时' : '已暂停 · 倒计时';
      $('singleTime').textContent = info.cdFinished ? '00:00' : formatMs(info.remainingMs);
    }
  }

  function start() {
    if (interval || document.hidden) return;
    render();
    interval = setInterval(render, 250);
  }

  function stop() {
    if (!interval) return;
    clearInterval(interval);
    interval = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  if (window.quietime && typeof window.quietime.onFloatState === 'function') {
    window.quietime.onFloatState((state) => {
      latest = state;
      render();
    });
  }

  const ball = $('ball');
  if (ball) {
    let dragging = false;
    const startDrag = (event) => {
      if (event.button !== 0) return;
      dragging = true;
      try {
        ball.setPointerCapture(event.pointerId);
      } catch (_) {
        /* ignore */
      }
      event.preventDefault();
      if (window.quietime && typeof window.quietime.floatDrag === 'function') window.quietime.floatDrag('start');
    };
    const endDrag = (event) => {
      if (!dragging) return;
      dragging = false;
      if (event && event.pointerId !== undefined) {
        try {
          ball.releasePointerCapture(event.pointerId);
        } catch (_) {
          /* ignore */
        }
      }
      if (window.quietime && typeof window.quietime.floatDrag === 'function') window.quietime.floatDrag('end');
    };
    ball.addEventListener('pointerdown', startDrag);
    ball.addEventListener('pointerup', endDrag);
    ball.addEventListener('pointercancel', endDrag);
    ball.addEventListener('lostpointercapture', () => {
      if (!dragging) return;
      dragging = false;
      if (window.quietime && typeof window.quietime.floatDrag === 'function') window.quietime.floatDrag('end');
    });
    ball.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (window.quietime && typeof window.quietime.floatMenu === 'function') window.quietime.floatMenu();
    });
  }
  start();
})();
