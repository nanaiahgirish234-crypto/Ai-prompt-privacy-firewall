'use strict';

let latestState = null;

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(val ?? 0);
}

function renderCategories(categories) {
  const box = document.getElementById('categories');
  if (!box) return;
  const entries = Object.entries(categories || {}).sort((a, b) => b[1] - a[1]);
  if (!entries.length) {
    box.innerHTML = '<p class="empty">No findings recorded yet.</p>';
    return;
  }
  const max = Math.max(1, entries[0][1]);
  box.innerHTML = '';
  for (const [name, count] of entries) {
    const row = document.createElement('div');
    row.className = 'cat';
    const pct = Math.round((count / max) * 100);
    const label = document.createElement('span');
    label.textContent = name;
    const track = document.createElement('div');
    track.className = 'track';
    const fill = document.createElement('i');
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    const num = document.createElement('b');
    num.textContent = String(count);
    row.append(label, track, num);
    box.appendChild(row);
  }
}

function ensureAuditPanel() {
  if (document.getElementById('ppf-audit-panel')) return;
  const footer = document.querySelector('footer');
  if (!footer || !footer.parentNode) return;
  const sec = document.createElement('section');
  sec.id = 'ppf-audit-panel';
  sec.className = 'panel';
  sec.innerHTML = `
    <div class="panelHead">
      <div>
        <h3>Local Security Audit Report & Privacy Proof</h3>
        <p>Data sent to external servers by extension: <b>0 bytes</b> · Risk distribution & aggregate counts only</p>
      </div>
      <button id="exportAudit" type="button">Export JSON audit report</button>
    </div>
    <div id="riskSummary" style="display:flex;gap:16px;flex-wrap:wrap;margin-top:12px;font-size:12px;color:#c8d6e8"></div>
  `;
  footer.parentNode.insertBefore(sec, footer);

  document.getElementById('exportAudit').addEventListener('click', () => {
    if (!latestState) return;
    const stats = latestState.stats || {};
    const report = {
      generatedAt: new Date().toISOString(),
      product: 'AI Prompt Privacy Firewall 3.6.3',
      externalDataTransmittedByExtensionBytes: 0,
      protectionMode: (latestState.settings && latestState.settings.mode) || 'balanced',
      totals: {
        scans: stats.scans || 0,
        findings: stats.findings || 0,
        redactions: stats.redactions || 0,
        blockedAttempts: stats.blocked || 0,
        localRestorations: stats.restorations || 0
      },
      riskDistribution: stats.riskDistribution || { critical: 0, high: 0, medium: 0, low: 0 },
      findingsByCategory: stats.categories || {}
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ppf-security-audit-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
}

function render(resp) {
  if (!resp || !resp.ok) return;
  latestState = resp;
  const stats = resp.stats || {};
  setText('findings', stats.findings || 0);
  setText('redactions', stats.redactions || 0);
  setText('blocked', stats.blocked || 0);
  setText('scans', stats.scans || 0);
  setText('restorations', stats.restorations || 0);
  renderCategories(stats.categories);
  ensureAuditPanel();
  const rd = stats.riskDistribution || {};
  const summary = document.getElementById('riskSummary');
  if (summary) {
    summary.innerHTML = `
      <span>Critical scans: <b>${rd.critical || 0}</b></span>
      <span>High risk: <b>${rd.high || 0}</b></span>
      <span>Medium risk: <b>${rd.medium || 0}</b></span>
      <span>Low risk: <b>${rd.low || 0}</b></span>
    `;
  }
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'PPF_GET_STATE' }, render);
}

document.getElementById('reset')?.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'PPF_RESET_STATS' }, () => refresh());
});

document.addEventListener('DOMContentLoaded', refresh);