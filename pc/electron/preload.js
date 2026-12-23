'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('quietime', {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  onState: (callback) => subscribe('app:state', callback),
  onMaximizedChange: (callback) => subscribe('window:maximized', callback),

  createSchedule: (payload) => ipcRenderer.invoke('schedule:create', payload),
  updateSchedule: (id, payload) => ipcRenderer.invoke('schedule:update', id, payload),
  deleteSchedule: (id) => ipcRenderer.invoke('schedule:delete', id),
  toggleSchedule: (id, enabled) => ipcRenderer.invoke('schedule:toggle', id, enabled),
  runScheduleNow: (id) => ipcRenderer.invoke('schedule:run-now', id),
  skipSchedule: (id, mode) => ipcRenderer.invoke('schedule:skip', id, mode),
  pauseSchedule: (id, until) => ipcRenderer.invoke('schedule:pause', id, until),

  setCalendarException: (payload) => ipcRenderer.invoke('calendar:set-exception', payload),

  quickMute: (payload) => ipcRenderer.invoke('quick:mute', payload),
  quickDelay: (payload) => ipcRenderer.invoke('quick:delay', payload),
  cancelTimers: () => ipcRenderer.invoke('quick:cancel-timers'),
  restoreAll: () => ipcRenderer.invoke('quick:restore-all'),
  extendSession: (minutes) => ipcRenderer.invoke('session:extend', minutes),

  startFocus: (payload) => ipcRenderer.invoke('focus:start', payload),
  extendFocus: (minutes) => ipcRenderer.invoke('focus:extend', minutes),
  stopFocus: () => ipcRenderer.invoke('focus:stop'),

  importMeetings: (filePath) => ipcRenderer.invoke('meeting:import', filePath),
  clearMeetings: () => ipcRenderer.invoke('meeting:clear'),

  stopwatch: (action) => ipcRenderer.invoke('timer:stopwatch', { action }),
  countdown: (payload) => ipcRenderer.invoke('timer:countdown', payload),
  setFloatHidden: (hidden) => ipcRenderer.invoke('float:set-hidden', hidden),
  onFloatState: (callback) => subscribe('float:state', callback),
  floatMenu: () => ipcRenderer.invoke('float:menu'),
  floatDrag: (phase) => ipcRenderer.send('float:drag', phase),

  toggleMute: () => ipcRenderer.invoke('audio:toggle-mute'),
  refreshAudio: () => ipcRenderer.invoke('audio:refresh'),

  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setHotkey: (kind, accelerator) => ipcRenderer.invoke('hotkeys:set', { kind, accelerator }),
  testNotification: () => ipcRenderer.invoke('app:test-notification'),
  openDataFolder: () => ipcRenderer.invoke('app:open-data-folder'),

  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  },
});
