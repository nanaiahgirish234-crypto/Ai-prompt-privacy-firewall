'use strict';

const SETTINGS_KEY = 'ppf_settings_v1';
const STATS_KEY = 'ppf_stats_v1';
const TAB_MAP_PREFIX = 'ppf_tab_map_';

const DEFAULT_SETTINGS = {
  mode: 'balanced',
  responseMode: 'masked', // 'masked' | 'auto_personal'
  rules: {},
  customRules: []
};

const DEFAULT_STATS = {
  scans: 0,
  findings: 0,
  redactions: 0,
  blocked: 0,
  restorations: 0,
  categories: {},
  riskDistribution: { critical: 0, high: 0, medium: 0, low: 0 }
};

function getOriginFromSender(sender, msg) {
  const rawUrl = (msg && msg.url) || (sender && (sender.url || (sender.tab && sender.tab.url))) || '';
  try {
    return new URL(rawUrl).origin;
  } catch (_) {
    return 'unknown';
  }
}

function getTabKey(sender) {
  const tabId = sender && sender.tab && typeof sender.tab.id !== 'undefined' ? sender.tab.id : 'default';
  return `${TAB_MAP_PREFIX}${tabId}`;
}

function mappingsMatch(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].placeholder !== b[i].placeholder || a[i].original !== b[i].original) return false;
  }
  return true;
}

async function readMappingFromArea(area, key, origin) {
  if (!area || typeof area.get !== 'function') return null;
  try {
    const res = await area.get(key);
    const rec = res && res[key];
    if (!rec || rec.origin !== origin || !Array.isArray(rec.mappings)) return null;
    return rec.mappings;
  } catch (_) {
    return null;
  }
}

async function writeAndVerifyArea(area, key, origin, mappings) {
  if (!area || typeof area.set !== 'function' || typeof area.get !== 'function') return false;
  try {
    await area.set({
      [key]: {
        origin,
        updatedAt: Date.now(),
        mappings
      }
    });
    const readback = await readMappingFromArea(area, key, origin);
    return !!(readback && mappingsMatch(readback, mappings));
  } catch (_) {
    return false;
  }
}

async function handleMappingSet(sender, msg) {
  const key = getTabKey(sender);
  const origin = getOriginFromSender(sender, msg);
  const incoming = Array.isArray(msg.mappings) ? msg.mappings : [];

  // Merge with existing mapping for the same tab+origin so earlier placeholders remain recoverable
  const existingLocal = await readMappingFromArea(chrome.storage && chrome.storage.local, key, origin);
  const existingSession = existingLocal || await readMappingFromArea(chrome.storage && chrome.storage.session, key, origin);
  const byPlaceholder = new Map();
  for (const item of (existingSession || [])) {
    if (item && item.placeholder) byPlaceholder.set(item.placeholder, item);
  }
  for (const item of incoming) {
    if (item && item.placeholder) byPlaceholder.set(item.placeholder, item);
  }
  const merged = Array.from(byPlaceholder.values());

  if (await writeAndVerifyArea(chrome.storage && chrome.storage.local, key, origin, merged)) {
    return { ok: true, backend: 'local-tab-session', count: merged.length };
  }
  if (await writeAndVerifyArea(chrome.storage && chrome.storage.session, key, origin, merged)) {
    return { ok: true, backend: 'session-tab-fallback', count: merged.length };
  }
  return { ok: false, error: 'Failed to persist and verify mapping storage.' };
}

async function handleMappingGet(sender, msg) {
  const key = getTabKey(sender);
  const origin = getOriginFromSender(sender, msg);
  const fromLocal = await readMappingFromArea(chrome.storage && chrome.storage.local, key, origin);
  if (fromLocal) return { ok: true, mappings: fromLocal, backend: 'local-tab-session' };
  const fromSession = await readMappingFromArea(chrome.storage && chrome.storage.session, key, origin);
  if (fromSession) return { ok: true, mappings: fromSession, backend: 'session-tab-fallback' };
  return { ok: true, mappings: [], backend: 'none' };
}

async function handleMappingClear(sender) {
  const key = getTabKey(sender);
  try {
    if (chrome.storage && chrome.storage.local && chrome.storage.local.remove) {
      await chrome.storage.local.remove(key);
    }
  } catch (_) {}
  try {
    if (chrome.storage && chrome.storage.session && chrome.storage.session.remove) {
      await chrome.storage.session.remove(key);
    }
  } catch (_) {}
  return { ok: true };
}

async function clearAllTabMappings() {
  try {
    if (chrome.storage && chrome.storage.local && chrome.storage.local.get && chrome.storage.local.remove) {
      const all = await chrome.storage.local.get(null);
      const keys = Object.keys(all || {}).filter(k => k.startsWith(TAB_MAP_PREFIX));
      if (keys.length) await chrome.storage.local.remove(keys);
    }
  } catch (_) {}
  try {
    if (chrome.storage && chrome.storage.session && chrome.storage.session.get && chrome.storage.session.remove) {
      const all = await chrome.storage.session.get(null);
      const keys = Object.keys(all || {}).filter(k => k.startsWith(TAB_MAP_PREFIX));
      if (keys.length) await chrome.storage.session.remove(keys);
    }
  } catch (_) {}
}

async function getState() {
  const data = await chrome.storage.local.get([SETTINGS_KEY, STATS_KEY]);
  return {
    settings: Object.assign({}, DEFAULT_SETTINGS, data[SETTINGS_KEY] || {}),
    stats: Object.assign({}, DEFAULT_STATS, data[STATS_KEY] || {}, {
      categories: Object.assign({}, (data[STATS_KEY] && data[STATS_KEY].categories) || {}),
      riskDistribution: Object.assign({}, DEFAULT_STATS.riskDistribution, (data[STATS_KEY] && data[STATS_KEY].riskDistribution) || {})
    })
  };
}

async function recordEvent(payload) {
  const state = await getState();
  const stats = state.stats;
  stats.scans += Number(payload.scans || 0);
  stats.findings += Number(payload.findings || 0);
  stats.redactions += Number(payload.redactions || 0);
  stats.blocked += Number(payload.blocked || 0);
  stats.restorations += Number(payload.restorations || 0);

  if (payload.categories && typeof payload.categories === 'object') {
    for (const [cat, count] of Object.entries(payload.categories)) {
      stats.categories[cat] = (stats.categories[cat] || 0) + Number(count || 0);
    }
  }
  if (payload.riskLevel && stats.riskDistribution[payload.riskLevel] !== undefined) {
    stats.riskDistribution[payload.riskLevel] += 1;
  }

  await chrome.storage.local.set({ [STATS_KEY]: stats });
  return { ok: true, stats };
}

if (chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(async () => {
    const cur = await chrome.storage.local.get([SETTINGS_KEY, STATS_KEY]);
    const patch = {};
    if (!cur[SETTINGS_KEY]) patch[SETTINGS_KEY] = DEFAULT_SETTINGS;
    if (!cur[STATS_KEY]) patch[STATS_KEY] = DEFAULT_STATS;
    if (Object.keys(patch).length) await chrome.storage.local.set(patch);
  });
}

if (chrome.runtime && chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    clearAllTabMappings();
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    const key = `${TAB_MAP_PREFIX}${tabId}`;
    try { if (chrome.storage.local && chrome.storage.local.remove) await chrome.storage.local.remove(key); } catch (_) {}
    try { if (chrome.storage.session && chrome.storage.session.remove) await chrome.storage.session.remove(key); } catch (_) {}
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  (async () => {
    switch (msg.type) {
      case 'PPF_MAPPING_SET':
        return sendResponse(await handleMappingSet(sender, msg));
      case 'PPF_MAPPING_GET':
        return sendResponse(await handleMappingGet(sender, msg));
      case 'PPF_MAPPING_CLEAR':
        return sendResponse(await handleMappingClear(sender));
      case 'PPF_GET_STATE':
        return sendResponse({ ok: true, ...(await getState()) });
      case 'PPF_SET_SETTINGS': {
        const state = await getState();
        const next = Object.assign({}, state.settings, msg.settings || {});
        await chrome.storage.local.set({ [SETTINGS_KEY]: next });
        return sendResponse({ ok: true, settings: next });
      }
      case 'PPF_RECORD_EVENT':
        return sendResponse(await recordEvent(msg));
      case 'PPF_RESET_STATS':
        await chrome.storage.local.set({ [STATS_KEY]: DEFAULT_STATS });
        return sendResponse({ ok: true, stats: DEFAULT_STATS });
      default:
        return sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  });

  return true;
});