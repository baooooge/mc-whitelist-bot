'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const DEFAULT_ENV_PATH = path.join(ROOT_DIR, '.env');

const VALID_SERVER_MODES = ['CROSSPLAY', 'BEDROCK_ONLY', 'JAVA_ONLY'];
const VALID_INSTANCE_TARGETS = ['ALL', 'JAVA_ONLY', 'BEDROCK_ONLY'];
const MAX_FOLLOWUP_QUESTIONS = 20;

const DEFAULT_CONFIG = {
  serverName: 'Minecraft Server',
  serverMode: 'CROSSPLAY',
  enableBedrockSupport: true,
  bedrockPrefix: '.',
  requireBedrockPrefix: true,
  bedrockCommandTemplate: 'whitelist add {name}',
  javaCommandTemplate: 'whitelist add {name}',
  embedColor: '#f8fafc',
  instances: [],
  questions: [
    { id: 'mcId', text: 'Minecraft 遊戲 ID' }
  ]
};

let cachedConfig = null;

function atomicWriteFileSync(filePath, content) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const serverMode = VALID_SERVER_MODES.includes(src.serverMode) ? src.serverMode : DEFAULT_CONFIG.serverMode;
  const bedrockPrefix = src.bedrockPrefix === undefined || src.bedrockPrefix === null
    ? DEFAULT_CONFIG.bedrockPrefix
    : String(src.bedrockPrefix).trim();

  const embedColor = typeof src.embedColor === 'string' && /^#[0-9A-Fa-f]{6}$/.test(src.embedColor.trim())
    ? src.embedColor.trim().toLowerCase()
    : DEFAULT_CONFIG.embedColor;

  const instances = Array.isArray(src.instances)
    ? src.instances
      .filter(inst => inst && typeof inst === 'object')
      .map(inst => ({
        name: String(inst.name || '').trim(),
        instanceUuid: String(inst.instanceUuid || '').trim(),
        daemonId: String(inst.daemonId || '').trim(),
        target: VALID_INSTANCE_TARGETS.includes(inst.target) ? inst.target : 'ALL'
      }))
    : [];

  const rawQuestions = Array.isArray(src.questions) ? src.questions : [];
  const seenIds = new Set(['mcId']);
  const followups = [];

  for (let i = 0; i < rawQuestions.length; i++) {
    const q = rawQuestions[i];
    if (!q || typeof q !== 'object') continue;
    const id = String(q.id || '').trim();
    const text = String(q.text || '').trim();
    if (id === 'mcId') continue;
    if (!text) continue;

    let finalId = id || `q_${i + 1}`;
    while (seenIds.has(finalId)) {
      finalId = `${finalId}_dup`;
    }
    seenIds.add(finalId);
    followups.push({ id: finalId, text });
    if (followups.length >= MAX_FOLLOWUP_QUESTIONS) break;
  }

  return {
    serverName: String(src.serverName || DEFAULT_CONFIG.serverName).trim() || DEFAULT_CONFIG.serverName,
    serverMode,
    enableBedrockSupport: serverMode !== 'JAVA_ONLY',
    bedrockPrefix,
    requireBedrockPrefix: serverMode === 'CROSSPLAY',
    bedrockCommandTemplate: String(src.bedrockCommandTemplate || DEFAULT_CONFIG.bedrockCommandTemplate).trim() || DEFAULT_CONFIG.bedrockCommandTemplate,
    javaCommandTemplate: String(src.javaCommandTemplate || DEFAULT_CONFIG.javaCommandTemplate).trim() || DEFAULT_CONFIG.javaCommandTemplate,
    embedColor,
    instances,
    questions: [{ id: 'mcId', text: 'Minecraft 遊戲 ID' }, ...followups]
  };
}

function validateConfigInput(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['設定格式必須為 JSON 物件。'], normalized: null };
  }

  const serverName = String(raw.serverName ?? '').trim();
  if (!serverName) {
    errors.push('伺服器名稱不可為空。');
  }

  if (raw.serverMode !== undefined && !VALID_SERVER_MODES.includes(raw.serverMode)) {
    errors.push(`無效的伺服器架構模式：${raw.serverMode}`);
  }

  if (raw.embedColor !== undefined && !/^#[0-9A-Fa-f]{6}$/.test(String(raw.embedColor).trim())) {
    errors.push('卡片主題色格式須為 #RRGGBB（例如 #f8fafc）。');
  }

  if (raw.instances !== undefined && !Array.isArray(raw.instances)) {
    errors.push('instances 必須為陣列。');
  } else if (Array.isArray(raw.instances)) {
    raw.instances.forEach((inst, idx) => {
      if (!inst || typeof inst !== 'object') {
        errors.push(`第 ${idx + 1} 個伺服器節點格式無效。`);
        return;
      }
      if (inst.target !== undefined && !VALID_INSTANCE_TARGETS.includes(inst.target)) {
        errors.push(`第 ${idx + 1} 個伺服器節點的分流目標無效：${inst.target}`);
      }
    });
  }

  if (raw.questions !== undefined && !Array.isArray(raw.questions)) {
    errors.push('questions 必須為陣列。');
  } else if (Array.isArray(raw.questions)) {
    const followups = raw.questions.filter(q => q && q.id !== 'mcId');
    if (followups.length > MAX_FOLLOWUP_QUESTIONS) {
      errors.push(`自訂問卷題目不可超過 ${MAX_FOLLOWUP_QUESTIONS} 題（受 Discord Embed 欄位上限限制）。`);
    }
    const seen = new Set(['mcId']);
    followups.forEach((q, idx) => {
      const id = String(q.id || '').trim();
      const text = String(q.text || '').trim();
      if (!id) errors.push(`第 ${idx + 2} 題的題目識別碼不可為空。`);
      if (!text) errors.push(`第 ${idx + 2} 題的題目內容不可為空。`);
      if (id && seen.has(id)) errors.push(`題目識別碼重複：${id}`);
      if (id) seen.add(id);
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized: errors.length === 0 ? normalizeConfig(raw) : null
  };
}

function parseEnvContent(content) {
  const envObj = {};
  String(content || '').split(/\r?\n/).forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) return;
    const key = trimmed.slice(0, eqIdx).trim();
    if (!key) return;
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    envObj[key] = val;
  });
  return envObj;
}

function parseEnvFile(filePath = DEFAULT_ENV_PATH) {
  if (!fs.existsSync(filePath)) return {};
  return parseEnvContent(fs.readFileSync(filePath, 'utf-8'));
}

function serializeEnv(envObj) {
  const lines = [];
  for (const [k, rawVal] of Object.entries(envObj || {})) {
    const cleanKey = String(k).replace(/[\r\n=]/g, '').trim();
    if (!cleanKey) continue;
    const cleanVal = String(rawVal ?? '').replace(/[\r\n]/g, '').trim();
    lines.push(`${cleanKey}=${cleanVal}`);
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}

function writeEnvFile(envObj, filePath = DEFAULT_ENV_PATH) {
  const sanitized = {};
  for (const [k, rawVal] of Object.entries(envObj || {})) {
    const cleanKey = String(k).replace(/[\r\n=]/g, '').trim();
    if (!cleanKey) continue;
    const cleanVal = String(rawVal ?? '').replace(/[\r\n]/g, '').trim();
    sanitized[cleanKey] = cleanVal;
    process.env[cleanKey] = cleanVal;
  }
  atomicWriteFileSync(filePath, serializeEnv(sanitized));
  return sanitized;
}

function loadConfig(filePath = DEFAULT_CONFIG_PATH) {
  if (!fs.existsSync(filePath)) {
    const examplePath = path.join(path.dirname(filePath), 'config.example.json');
    let seed = DEFAULT_CONFIG;
    if (fs.existsSync(examplePath)) {
      try {
        seed = JSON.parse(fs.readFileSync(examplePath, 'utf-8'));
      } catch {
        seed = DEFAULT_CONFIG;
      }
    }
    const initial = normalizeConfig(seed);
    atomicWriteFileSync(filePath, JSON.stringify(initial, null, 2) + '\n');
    cachedConfig = initial;
    return cachedConfig;
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  cachedConfig = normalizeConfig(raw);
  return cachedConfig;
}

function getConfig(filePath = DEFAULT_CONFIG_PATH) {
  if (!cachedConfig) {
    return loadConfig(filePath);
  }
  return cachedConfig;
}

function saveConfig(newConfig, filePath = DEFAULT_CONFIG_PATH) {
  const normalized = normalizeConfig(newConfig);
  atomicWriteFileSync(filePath, JSON.stringify(normalized, null, 2) + '\n');
  cachedConfig = normalized;
  return cachedConfig;
}

function getFollowupQuestions(cfg = getConfig()) {
  return (cfg.questions || []).filter(q => q.id !== 'mcId');
}

module.exports = {
  ROOT_DIR,
  DEFAULT_CONFIG_PATH,
  DEFAULT_ENV_PATH,
  DEFAULT_CONFIG,
  VALID_SERVER_MODES,
  VALID_INSTANCE_TARGETS,
  MAX_FOLLOWUP_QUESTIONS,
  atomicWriteFileSync,
  normalizeConfig,
  validateConfigInput,
  parseEnvContent,
  parseEnvFile,
  serializeEnv,
  writeEnvFile,
  loadConfig,
  getConfig,
  saveConfig,
  getFollowupQuestions
};
