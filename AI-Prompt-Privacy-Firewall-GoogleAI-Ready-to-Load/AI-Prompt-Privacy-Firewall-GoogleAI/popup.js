'use strict';

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(val ?? 0);
}

function capitalize(str) {
  const s = String(str || 'balanced');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

async function init() {
  chrome.runtime.sendMessage({ type: 'PPF_GET_STATE' }, (resp) => {
    if (!resp || !resp.ok) return;
    const stats = resp.stats || {};
    const settings = resp.settings || {};
    setText('findings', stats.findings || 0);
    setText('redactions', stats.redactions || 0);
    setText('blocked', stats.blocked || 0);
    setText('restorations', stats.restorations || 0);
    setText('modeLabel', capitalize(settings.mode || 'balanced'));
  });

  document.getElementById('settingsBtn')?.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  document.getElementById('dashboardBtn')?.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
  });

  document.getElementById('showBtn')?.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) return;
      chrome.tabs.sendMessage(tab.id, { type: 'PPF_OPEN_PANEL' }, () => {
        if (chrome.runtime.lastError) {
          // Ignore protected browser pages (chrome://, edge://, etc.)
        }
        window.close();
      });
    });
  });
}

document.addEventListener('DOMContentLoaded', init);