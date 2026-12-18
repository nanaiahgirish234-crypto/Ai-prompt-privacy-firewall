'use strict';

const assert = require('assert');

function createChromeMock() {
  function makeArea() {
    const store = Object.create(null);
    return {
      async get(keys) {
        if (keys === null) return { ...store };
        const arr = Array.isArray(keys) ? keys : [keys];
        const out = {};
        for (const k of arr) if (k in store) out[k] = store[k];
        return out;
      },
      async set(obj) { Object.assign(store, obj); },
      async remove(keys) {
        const arr = Array.isArray(keys) ? keys : [keys];
        for (const k of arr) delete store[k];
      }
    };
  }

  let messageListener = null;
  return {
    chrome: {
      storage: { local: makeArea(), session: makeArea() },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener(fn) { messageListener = fn; } }
      },
      tabs: { onRemoved: { addListener() {} } }
    },
    dispatch(msg, sender) {
      return new Promise((resolve) => {
        messageListener(msg, sender, resolve);
      });
    }
  };
}

module.exports = async function run() {
  const mock = createChromeMock();
  global.chrome = mock.chrome;
  delete require.cache[require.resolve('../background')];
  require('../background');

  const tab1ChatGpt = { tab: { id: 10 }, url: 'https://chatgpt.com/c/123' };
  const tab1OtherOrigin = { tab: { id: 10 }, url: 'https://evil.example.com/' };
  const tab2ChatGpt = { tab: { id: 20 }, url: 'https://chatgpt.com/c/456' };

  // 1. Persist and verify mapping
  const setRes = await mock.dispatch({
    type: 'PPF_MAPPING_SET',
    url: 'https://chatgpt.com/c/123',
    mappings: [{ placeholder: '[PPF_API_1]', original: 'sk-1234' }]
  }, tab1ChatGpt);
  assert.strictEqual(setRes.ok, true);
  assert.strictEqual(setRes.count, 1);

  // 2. Origin & tab isolation checks
  const sameTabOrigin = await mock.dispatch({ type: 'PPF_MAPPING_GET', url: 'https://chatgpt.com/c/123' }, tab1ChatGpt);
  assert.strictEqual(sameTabOrigin.mappings.length, 1);

  const wrongOrigin = await mock.dispatch({ type: 'PPF_MAPPING_GET', url: 'https://evil.example.com/' }, tab1OtherOrigin);
  assert.strictEqual(wrongOrigin.mappings.length, 0, 'Different origin must not read tab mappings');

  const wrongTab = await mock.dispatch({ type: 'PPF_MAPPING_GET', url: 'https://chatgpt.com/c/456' }, tab2ChatGpt);
  assert.strictEqual(wrongTab.mappings.length, 0, 'Different tab must not read tab 10 mappings');

  // 3. Stats & settings
  await mock.dispatch({
    type: 'PPF_RECORD_EVENT',
    scans: 1,
    findings: 2,
    redactions: 2,
    blocked: 1,
    restorations: 1,
    riskLevel: 'critical',
    categories: { 'API Key / Token': 2 }
  }, tab1ChatGpt);

  await mock.dispatch({ type: 'PPF_SET_SETTINGS', settings: { mode: 'strict' } }, tab1ChatGpt);
  const state = await mock.dispatch({ type: 'PPF_GET_STATE' }, tab1ChatGpt);
  assert.strictEqual(state.settings.mode, 'strict');
  assert.strictEqual(state.stats.findings, 2);
  assert.strictEqual(state.stats.riskDistribution.critical, 1);
  assert.strictEqual(state.stats.categories['API Key / Token'], 2);

  // 4. Clear & reset
  await mock.dispatch({ type: 'PPF_MAPPING_CLEAR' }, tab1ChatGpt);
  const cleared = await mock.dispatch({ type: 'PPF_MAPPING_GET', url: 'https://chatgpt.com/c/123' }, tab1ChatGpt);
  assert.strictEqual(cleared.mappings.length, 0);
};