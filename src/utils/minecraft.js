'use strict';

function sanitizeId(rawId, isBedrock, config = {}) {
  let clean = String(rawId ?? '').trim();
  if (isBedrock) {
    const prefix = typeof config.bedrockPrefix === 'string' ? config.bedrockPrefix : '.';
    if (prefix && clean.startsWith(prefix)) {
      clean = clean.slice(prefix.length);
    }
    clean = clean.replace(/^[.*_]+/, '').trim();
  }
  return clean;
}

function validateMcId(rawId, isBedrock, config = {}) {
  const raw = String(rawId ?? '').trim();
  if (!raw) {
    return { valid: false, error: '遊戲 ID 不可為空，請重新輸入。' };
  }

  if (/[\r\n\t\x00-\x1f"'\\;]/.test(raw)) {
    return { valid: false, error: '遊戲 ID 包含不允許的控制字元或特殊符號（如引號、分號、反斜線），請重新輸入。' };
  }

  const cleanId = sanitizeId(raw, isBedrock, config);
  if (!cleanId) {
    return { valid: false, error: '請輸入有效的遊戲 ID（不能只有前綴符號）。' };
  }

  if (isBedrock) {
    if (!/^[A-Za-z][A-Za-z0-9 _-]{1,23}$/.test(cleanId) || /  /.test(cleanId) || cleanId !== cleanId.trimEnd()) {
      return {
        valid: false,
        error: '基岩版 Xbox 玩家代號（Gamertag）格式不正確：須以英文字母開頭，長度 2～24 字元，僅支援英數字、單一空格、底線或連字號。'
      };
    }
  } else {
    if (!/^[A-Za-z0-9_]{3,16}$/.test(cleanId)) {
      return {
        valid: false,
        error: 'Minecraft Java 版遊戲 ID 格式不正確：長度須為 3～16 字元，且僅支援英文字母、數字與底線 `_`。'
      };
    }
  }

  if (encodeURIComponent(cleanId).length > 50) {
    return { valid: false, error: '遊戲 ID 過長，請輸入有效的遊戲 ID。' };
  }

  return { valid: true, cleanId };
}

function shouldApplyBedrockPrefix(isBedrock, config = {}) {
  if (!isBedrock) return false;
  if (config.serverMode !== 'CROSSPLAY') return false;
  if (config.requireBedrockPrefix === false) return false;
  const prefix = config.bedrockPrefix === undefined || config.bedrockPrefix === null ? '.' : config.bedrockPrefix;
  return typeof prefix === 'string' && prefix.length > 0;
}

function formatFinalCommandId(cleanId, isBedrock, config = {}) {
  const safeId = String(cleanId ?? '').replace(/[\r\n"]/g, '').trim();
  const prefix = config.bedrockPrefix === undefined || config.bedrockPrefix === null ? '.' : config.bedrockPrefix;
  const formatted = shouldApplyBedrockPrefix(isBedrock, config) && !safeId.startsWith(prefix)
    ? `${prefix}${safeId}`
    : safeId;
  return formatted.includes(' ') ? `"${formatted}"` : formatted;
}

function buildCommand(template, targetCommandId) {
  const tpl = template && String(template).trim() ? String(template) : 'whitelist add {name}';
  return tpl.replace(/\{name\}/g, () => targetCommandId);
}

function formatMemberNickname(baseName, cleanMcId, isBedrock, config = {}) {
  const prefix = config.bedrockPrefix === undefined || config.bedrockPrefix === null ? '.' : config.bedrockPrefix;
  const displayNickId = shouldApplyBedrockPrefix(isBedrock, config) && !cleanMcId.startsWith(prefix)
    ? `${prefix}${cleanMcId}`
    : cleanMcId;

  const cleanBaseName = String(baseName || '').replace(/\s*\([^)]*\)$/, '').trim() || 'Player';
  const suffix = ` (${displayNickId})`;

  if (suffix.length >= 32) {
    return displayNickId.slice(0, 32);
  }

  const maxBaseLength = 32 - suffix.length;
  const truncated = cleanBaseName.length > maxBaseLength
    ? cleanBaseName.slice(0, maxBaseLength).trimEnd()
    : cleanBaseName;

  return truncated ? `${truncated}${suffix}` : displayNickId.slice(0, 32);
}

function resolveEmbedColor(colorInput, fallback = 0xF8FAFC) {
  if (typeof colorInput === 'number' && Number.isInteger(colorInput) && colorInput >= 0 && colorInput <= 0xFFFFFF) {
    return colorInput;
  }
  if (typeof colorInput === 'string') {
    const trimmed = colorInput.trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(trimmed)) {
      return parseInt(trimmed.slice(1), 16);
    }
  }
  return fallback;
}

function truncate(str, maxLen) {
  const s = String(str ?? '');
  if (s.length <= maxLen) return s;
  if (maxLen <= 3) return s.slice(0, maxLen);
  return `${s.slice(0, maxLen - 3)}...`;
}

function formatUserTag(user) {
  if (!user) return 'Unknown';
  if (user.discriminator && user.discriminator !== '0') {
    return `${user.username}#${user.discriminator}`;
  }
  return user.username || user.tag || 'Unknown';
}

module.exports = {
  sanitizeId,
  validateMcId,
  shouldApplyBedrockPrefix,
  formatFinalCommandId,
  buildCommand,
  formatMemberNickname,
  resolveEmbedColor,
  truncate,
  formatUserTag
};
