'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ROOT_DIR, atomicWriteFileSync } = require('../config');

const DEFAULT_AUTH_PATH = path.join(ROOT_DIR, 'data', 'auth.json');
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const MAX_LOGIN_FAILURES = 10;

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function verifyHash(password, salt, expectedHex) {
  if (!salt || !expectedHex) return false;
  try {
    const computed = Buffer.from(hashPassword(password, salt), 'hex');
    const expected = Buffer.from(String(expectedHex), 'hex');
    if (computed.length !== expected.length) return false;
    return crypto.timingSafeEqual(computed, expected);
  } catch {
    return false;
  }
}

function validateUsername(username) {
  const trimmed = String(username ?? '').trim();
  if (!/^[^\s\x00-\x1f]{2,32}$/.test(trimmed)) {
    return { valid: false, error: '帳號長度須為 2～32 字元，且不可包含空白或控制字元。' };
  }
  return { valid: true, username: trimmed };
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    return { valid: false, error: '密碼長度須為 6～128 字元。' };
  }
  return { valid: true };
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;

  cookieHeader.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) return;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  });
  return result;
}

function createAuthManager(options = {}) {
  const filePath = options.filePath || DEFAULT_AUTH_PATH;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const cookieName = options.cookieName || 'mc_wl_session';

  let account = null;
  const sessions = new Map();
  const loginFailures = new Map();

  function loadFromDisk() {
    if (!fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && parsed.username && parsed.salt && parsed.passwordHash) {
        account = parsed;
      }
    } catch (err) {
      console.error('[Auth Load Error]', err);
    }
  }

  loadFromDisk();

  return {
    cookieName,

    isInitialized() {
      return Boolean(account && account.username && account.salt && account.passwordHash);
    },

    setupAccount(username, password) {
      if (this.isInitialized()) {
        return { ok: false, status: 403, error: '管理員帳號已建立，無法重複初始化。' };
      }

      const uCheck = validateUsername(username);
      if (!uCheck.valid) return { ok: false, status: 400, error: uCheck.error };

      const pCheck = validatePassword(password);
      if (!pCheck.valid) return { ok: false, status: 400, error: pCheck.error };

      const salt = crypto.randomBytes(16).toString('hex');
      const now = new Date().toISOString();
      const record = {
        username: uCheck.username,
        salt,
        passwordHash: hashPassword(password, salt),
        createdAt: now,
        updatedAt: now
      };

      atomicWriteFileSync(filePath, JSON.stringify(record, null, 2) + '\n');
      account = record;
      return { ok: true, username: record.username };
    },

    verifyCredentials(username, password) {
      if (!this.isInitialized()) return false;
      const cleanUser = String(username ?? '').trim();
      if (cleanUser !== account.username) return false;
      return verifyHash(String(password ?? ''), account.salt, account.passwordHash);
    },

    changeAccount(currentPassword, newUsername, newPassword) {
      if (!this.isInitialized()) {
        return { ok: false, status: 400, error: '尚未建立管理員帳號。' };
      }
      if (!verifyHash(String(currentPassword ?? ''), account.salt, account.passwordHash)) {
        return { ok: false, status: 401, error: '目前密碼不正確。' };
      }

      const uCheck = validateUsername(newUsername);
      if (!uCheck.valid) return { ok: false, status: 400, error: uCheck.error };

      const pCheck = validatePassword(newPassword);
      if (!pCheck.valid) return { ok: false, status: 400, error: pCheck.error };

      const salt = crypto.randomBytes(16).toString('hex');
      const record = {
        username: uCheck.username,
        salt,
        passwordHash: hashPassword(newPassword, salt),
        createdAt: account.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      atomicWriteFileSync(filePath, JSON.stringify(record, null, 2) + '\n');
      account = record;
      sessions.clear();
      return { ok: true, username: record.username };
    },

    createSession(username) {
      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = Date.now() + sessionTtlMs;
      sessions.set(token, { username, expiresAt });
      return token;
    },

    getSession(token) {
      if (!token) return null;
      const session = sessions.get(token);
      if (!session) return null;
      if (Date.now() > session.expiresAt) {
        sessions.delete(token);
        return null;
      }
      return session;
    },

    getSessionFromRequest(req) {
      const cookies = parseCookies(req?.headers?.cookie);
      const token = cookies[cookieName];
      if (!token) return null;
      const session = this.getSession(token);
      if (!session) return null;
      return { token, session };
    },

    destroySession(token) {
      if (token) sessions.delete(token);
    },

    clearAllSessions() {
      sessions.clear();
    },

    buildSessionCookie(token) {
      const maxAgeSec = Math.max(1, Math.floor(sessionTtlMs / 1000));
      return `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
    },

    buildClearCookie() {
      return `${cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
    },

    checkRateLimit(ip) {
      const key = String(ip || 'unknown');
      const entry = loginFailures.get(key);
      if (!entry) return { allowed: true };

      const now = Date.now();
      if (now - entry.firstFailedAt > RATE_LIMIT_WINDOW_MS) {
        loginFailures.delete(key);
        return { allowed: true };
      }

      if (entry.count >= MAX_LOGIN_FAILURES) {
        const retryAfterSec = Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - entry.firstFailedAt)) / 1000));
        return { allowed: false, retryAfterSec };
      }
      return { allowed: true };
    },

    recordLoginFailure(ip) {
      const key = String(ip || 'unknown');
      const now = Date.now();
      if (loginFailures.size > 500) {
        for (const [k, v] of loginFailures.entries()) {
          if (now - v.firstFailedAt > RATE_LIMIT_WINDOW_MS) {
            loginFailures.delete(k);
          }
        }
        while (loginFailures.size > 500) {
          const oldestKey = loginFailures.keys().next().value;
          loginFailures.delete(oldestKey);
        }
      }
      const entry = loginFailures.get(key);
      if (!entry || now - entry.firstFailedAt > RATE_LIMIT_WINDOW_MS) {
        loginFailures.set(key, { count: 1, firstFailedAt: now });
      } else {
        entry.count += 1;
      }
    },

    resetLoginFailure(ip) {
      loginFailures.delete(String(ip || 'unknown'));
    }
  };
}

module.exports = {
  DEFAULT_AUTH_PATH,
  hashPassword,
  verifyHash,
  validateUsername,
  validatePassword,
  parseCookies,
  createAuthManager
};
