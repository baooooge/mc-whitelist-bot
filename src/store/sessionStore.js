'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT_DIR, atomicWriteFileSync } = require('../config');

const DEFAULT_SESSIONS_PATH = path.join(ROOT_DIR, 'data', 'sessions.json');
const DEFAULT_TTL_MS = 15 * 60 * 1000;

function createSessionStore(options = {}) {
  const filePath = options.filePath || DEFAULT_SESSIONS_PATH;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const sessions = new Map();
  const timers = new Map();
  const locks = new Set();

  function persist() {
    const serializable = {};
    for (const [channelId, session] of sessions.entries()) {
      serializable[channelId] = session;
    }
    atomicWriteFileSync(filePath, JSON.stringify(serializable, null, 2));
  }

  function clearTimer(channelId) {
    const t = timers.get(channelId);
    if (t) {
      clearTimeout(t);
      timers.delete(channelId);
    }
  }

  function scheduleTimeout(channelId, expiresAt, onTimeout) {
    clearTimer(channelId);
    if (typeof onTimeout !== 'function') return;
    const delay = Math.max(0, expiresAt - Date.now());
    const timer = setTimeout(() => {
      timers.delete(channelId);
      Promise.resolve(onTimeout(channelId)).catch(err => {
        console.error('[Session Timeout Error]', err);
      });
    }, delay);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    timers.set(channelId, timer);
  }

  function loadFromDisk() {
    if (!fs.existsSync(filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (raw && typeof raw === 'object') {
        for (const [channelId, data] of Object.entries(raw)) {
          if (data && typeof data === 'object' && data.userId) {
            sessions.set(channelId, data);
          }
        }
      }
    } catch (err) {
      console.error('[Session Load Error]', err);
    }
  }

  loadFromDisk();

  return {
    get(channelId) {
      return sessions.get(channelId);
    },

    has(channelId) {
      return sessions.has(channelId);
    },

    set(channelId, data, onTimeout) {
      const expiresAt = Date.now() + ttlMs;
      const session = {
        ...data,
        channelId,
        expiresAt
      };
      sessions.set(channelId, session);
      persist();
      scheduleTimeout(channelId, expiresAt, onTimeout);
      return session;
    },

    update(channelId, mutator, onTimeout) {
      const existing = sessions.get(channelId);
      if (!existing) return null;
      const next = typeof mutator === 'function' ? mutator(existing) : { ...existing, ...mutator };
      if (!next) return null;
      next.expiresAt = Date.now() + ttlMs;
      sessions.set(channelId, next);
      persist();
      if (onTimeout) {
        scheduleTimeout(channelId, next.expiresAt, onTimeout);
      }
      return next;
    },

    touch(channelId, onTimeout) {
      const existing = sessions.get(channelId);
      if (!existing) return null;
      existing.expiresAt = Date.now() + ttlMs;
      persist();
      scheduleTimeout(channelId, existing.expiresAt, onTimeout);
      return existing;
    },

    delete(channelId) {
      clearTimer(channelId);
      const existed = sessions.delete(channelId);
      if (existed) {
        persist();
      }
      return existed;
    },

    restoreAll(onTimeout) {
      for (const [channelId, session] of sessions.entries()) {
        scheduleTimeout(channelId, session.expiresAt || Date.now() + ttlMs, onTimeout);
      }
    },

    clearAllTimers() {
      for (const channelId of timers.keys()) {
        clearTimer(channelId);
      }
    },

    entries() {
      return Array.from(sessions.entries());
    },

    acquireLock(key) {
      if (locks.has(key)) return false;
      locks.add(key);
      return true;
    },

    releaseLock(key) {
      locks.delete(key);
    }
  };
}

module.exports = {
  DEFAULT_SESSIONS_PATH,
  DEFAULT_TTL_MS,
  createSessionStore
};
