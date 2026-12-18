(function () {
  'use strict';

  if (window.__PPF_UNIVERSAL_LOADED__) return;
  window.__PPF_UNIVERSAL_LOADED__ = true;

  const D = window.PPFDetector;
  const R = window.PPFRedactor;
  const V = window.PPFResponseView;
  if (!D || !R || !V) return;

  const SESSION_ID = Math.random().toString(16).slice(2, 10).toUpperCase();
  const state = {
    settings: { mode: 'balanced', responseMode: 'masked', rules: {}, customRules: [] },
    mappings: [],
    backend: 'memory',
    activeComposer: null,
    lastFindings: [],
    lastRisk: { score: 0, level: 'Safe', summary: 'No sensitive patterns detected.' },
    lastScannedText: '',
    learningBypassText: null,
    isPersisting: false,
    panelOpen: false
  };

  function detectSiteAdapter() {
    const host = location.hostname.toLowerCase();
    if (host.includes('chatgpt.com') || host.includes('openai.com')) {
      return {
        name: 'ChatGPT',
        composerSelector: '#prompt-textarea, div[contenteditable="true"][id="prompt-textarea"], div.ProseMirror[contenteditable="true"], textarea[data-id], textarea',
        sendButtonSelector: 'button[data-testid="send-button"], button[aria-label*="Send prompt"], button[aria-label*="Send"]'
      };
    }
    if (host.includes('gemini.google.com')) {
      return {
        name: 'Google Gemini',
        composerSelector: '.ql-editor[contenteditable="true"], rich-textarea div[contenteditable="true"]',
        sendButtonSelector: 'button.send-button, button[aria-label*="Send message"], button[aria-label*="Send"]'
      };
    }
    if (host.includes('claude.ai')) {
      return {
        name: 'Claude',
        composerSelector: 'div.ProseMirror[contenteditable="true"], div[contenteditable="true"][aria-label*="Claude"]',
        sendButtonSelector: 'button[aria-label*="Send message"], button[data-testid="send-button"]'
      };
    }
    return {
      name: 'Universal Web',
      composerSelector: 'textarea, input[type="text"], input[type="search"], [contenteditable="true"], [role="textbox"]',
      sendButtonSelector: 'button[type="submit"], input[type="submit"], button[aria-label*="Send"], button[aria-label*="Submit"]'
    };
  }

  const ADAPTER = detectSiteAdapter();

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(resp || { ok: false });
          }
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function resolveComposerRoot(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.closest && el.closest('#ppf-universal-host')) return null;

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      return el;
    }

    // Walk up to the outermost contenteditable/textbox host so inner <p>/<span> elements don't become stale
    let cur = el;
    let host = null;
    while (cur && cur.nodeType === 1) {
      if (cur.id === 'ppf-universal-host') return null;
      if (cur.isContentEditable || cur.getAttribute('role') === 'textbox') {
        host = cur;
      } else if (host) {
        break;
      }
      cur = cur.parentElement;
    }
    return host;
  }

  function isComposerElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest && el.closest('#ppf-universal-host')) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return !el.readOnly && !el.disabled;
    if (tag === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      return ['text', 'search', 'email', 'url', 'tel'].includes(t) && !el.readOnly && !el.disabled;
    }
    if (el.isContentEditable || el.getAttribute('role') === 'textbox') return true;
    return false;
  }

  function isVisibleElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    }
    if (typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }
    return true;
  }

  function findActiveComposer() {
    if (state.activeComposer && document.contains(state.activeComposer) && isComposerElement(state.activeComposer) && isVisibleElement(state.activeComposer)) {
      return state.activeComposer;
    }
    const ae = resolveComposerRoot(document.activeElement);
    if (ae && isComposerElement(ae) && isVisibleElement(ae)) {
      state.activeComposer = ae;
      return ae;
    }
    const all = Array.from(document.querySelectorAll(`${ADAPTER.composerSelector}, textarea, [contenteditable="true"], [role="textbox"]`))
      .map(resolveComposerRoot)
      .filter((el, idx, arr) => el && arr.indexOf(el) === idx && isComposerElement(el) && isVisibleElement(el));

    // Prefer an editor that currently has text
    const withText = all.find(el => readComposerText(el).trim().length > 0);
    if (withText) {
      state.activeComposer = withText;
      return withText;
    }
    if (all.length) {
      state.activeComposer = all[0];
      return all[0];
    }
    return null;
  }

  function readComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value || '';
    const raw = typeof el.innerText === 'string' && el.innerText.length ? el.innerText : (el.textContent || '');
    return raw.replace(/\u200B/g, '');
  }

  function normalizeTextForCompare(str) {
    return String(str || '').replace(/\u200B/g, '').replace(/\r\n/g, '\n').trim();
  }

  function writeComposerText(el, newText) {
    if (!el) return false;
    const targetText = String(newText ?? '');

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, targetText);
      else el.value = targetText;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return normalizeTextForCompare(readComposerText(el)) === normalizeTextForCompare(targetText);
    }

    el.focus();

    // Strategy 1: execCommand selectAll + insertText (preserves React/ProseMirror state best)
    try {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, targetText);
    } catch (_) {}

    if (normalizeTextForCompare(readComposerText(el)) === normalizeTextForCompare(targetText)) {
      return true;
    }

    // Strategy 2: Range selection + insertText
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand('insertText', false, targetText);
      }
    } catch (_) {}

    if (normalizeTextForCompare(readComposerText(el)) === normalizeTextForCompare(targetText)) {
      return true;
    }

    // Strategy 3: Direct DOM replacement (<p> lines for ProseMirror, or textContent) + InputEvent
    try {
      if (el.classList && el.classList.contains('ProseMirror')) {
        el.innerHTML = '';
        const lines = targetText.split('\n');
        for (const line of lines) {
          const p = document.createElement('p');
          if (line.length) p.textContent = line;
          else p.appendChild(document.createElement('br'));
          el.appendChild(p);
        }
      } else {
        el.textContent = targetText;
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: targetText }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (_) {
      el.textContent = targetText;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    return normalizeTextForCompare(readComposerText(el)) === normalizeTextForCompare(targetText);
  }

  // Non-destructive inline highlighting via CSS Custom Highlight API
  function ensureHighlightStyles() {
    if (document.getElementById('ppf-highlight-css')) return;
    const s = document.createElement('style');
    s.id = 'ppf-highlight-css';
    s.textContent = `
      ::highlight(ppf-critical){background-color:rgba(239,68,68,.35);text-decoration:underline wavy #ef4444}
      ::highlight(ppf-high){background-color:rgba(249,115,22,.32);text-decoration:underline wavy #f97316}
      ::highlight(ppf-medium){background-color:rgba(234,179,8,.28);text-decoration:underline wavy #eab308}
    `;
    (document.head || document.documentElement).appendChild(s);
  }

  function applyComposerHighlights(el, findings) {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    ensureHighlightStyles();
    CSS.highlights.delete('ppf-critical');
    CSS.highlights.delete('ppf-high');
    CSS.highlights.delete('ppf-medium');
    if (!el || !findings.length || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return;

    const critRanges = [];
    const highRanges = [];
    const medRanges = [];

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);

    for (const f of findings) {
      const needle = f.value;
      if (!needle) continue;
      for (const tn of nodes) {
        const idx = tn.nodeValue.indexOf(needle);
        if (idx !== -1) {
          try {
            const r = new Range();
            r.setStart(tn, idx);
            r.setEnd(tn, idx + needle.length);
            if (f.severity === 'critical') critRanges.push(r);
            else if (f.severity === 'high') highRanges.push(r);
            else medRanges.push(r);
            break;
          } catch (_) {}
        }
      }
    }
    if (critRanges.length) CSS.highlights.set('ppf-critical', new Highlight(...critRanges));
    if (highRanges.length) CSS.highlights.set('ppf-high', new Highlight(...highRanges));
    if (medRanges.length) CSS.highlights.set('ppf-medium', new Highlight(...medRanges));
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderHighlightedTextHtml(text, findings) {
    if (!text) return '<span class="muted">Type or paste in the site composer or Secure Compose below.</span>';
    if (!findings.length) return escapeHtml(text);
    let html = '';
    let cursor = 0;
    for (const f of findings) {
      if (f.start > cursor) html += escapeHtml(text.slice(cursor, f.start));
      const cls = f.severity === 'critical' ? 'hl-crit' : f.severity === 'high' ? 'hl-high' : 'hl-med';
      html += `<mark class="${cls}" title="${escapeHtml(f.category)}: ${escapeHtml(f.reason)}">${escapeHtml(text.slice(f.start, f.end))}</mark>`;
      cursor = f.end;
    }
    if (cursor < text.length) html += escapeHtml(text.slice(cursor));
    return html;
  }

  async function saveMappingsVerified(newEntries) {
    if (!newEntries.length) return { ok: true, backend: state.backend };
    state.isPersisting = true;
    const prev = [...state.mappings];
    const byPh = new Map(state.mappings.map(m => [m.placeholder, m]));
    for (const e of newEntries) byPh.set(e.placeholder, e);
    state.mappings = Array.from(byPh.values());

    const resp = await sendMsg({
      type: 'PPF_MAPPING_SET',
      url: location.href,
      mappings: newEntries
    });
    state.isPersisting = false;

    if (!resp || !resp.ok) {
      state.mappings = prev;
      return { ok: false, error: (resp && resp.error) || 'Failed to persist mapping' };
    }
    state.backend = resp.backend || 'local-tab-session';
    return { ok: true, backend: state.backend };
  }

  async function loadMappingsFromWorker() {
    const resp = await sendMsg({ type: 'PPF_MAPPING_GET', url: location.href });
    if (resp && resp.ok && Array.isArray(resp.mappings)) {
      const byPh = new Map(state.mappings.map(m => [m.placeholder, m]));
      for (const m of resp.mappings) byPh.set(m.placeholder, m);
      state.mappings = Array.from(byPh.values());
      if (resp.backend && resp.backend !== 'none') state.backend = resp.backend;
    }
  }

  function buildCategoryCounts(findings) {
    const counts = {};
    for (const f of findings) {
      counts[f.category] = (counts[f.category] || 0) + 1;
    }
    return counts;
  }

  async function redactComposer(el, findingsToRedact) {
    const originalText = readComposerText(el);
    if (!findingsToRedact.length) return { ok: false, reason: 'No findings to redact.' };

    const result = R.redact(originalText, findingsToRedact, SESSION_ID);
    if (!result.mapping.length) return { ok: false, reason: 'Could not generate redaction mapping.' };

    const saved = await saveMappingsVerified(result.mapping);
    if (!saved.ok) {
      return { ok: false, reason: 'Recovery mapping could not be saved. Text was left unchanged.' };
    }

    writeComposerText(el, result.text);
    const verifyText = readComposerText(el);
    const hasPlaceholders = result.mapping.every(m => verifyText.includes(m.placeholder));
    const stillHasSecrets = result.mapping.some(m => m.original.length >= 4 && verifyText.includes(m.original));

    if (!hasPlaceholders || stillHasSecrets) {
      writeComposerText(el, originalText);
      return { ok: false, reason: 'Editor rejected sanitized update; rolled back. Use Secure Compose below instead.' };
    }

    await sendMsg({
      type: 'PPF_RECORD_EVENT',
      redactions: result.mapping.length,
      categories: buildCategoryCounts(findingsToRedact)
    });

    refreshScan(el, false);
    scanAllAssistantResponses();
    return { ok: true, count: result.mapping.length, backend: saved.backend };
  }

  // Assistant response scanner (supports both plain text nodes and split <span> code blocks)
  function scanAssistantContainer(container) {
    if (!container || !state.mappings.length) return 0;
    try {
      container.normalize();
    } catch (_) {}

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && node.nodeValue.includes('[PPF_') && V.isAssistantTextNode(node)) {
        textNodes.push(node);
      }
    }

    let restoredHere = 0;
    const autoRestorePersonal = state.settings.responseMode === 'auto_personal';
    for (const tn of textNodes) {
      restoredHere += V.renderMaskedResponseNode(tn, state.mappings, { autoRestorePersonal });
    }

    if (restoredHere === 0 && typeof V.renderSplitPlaceholdersInContainer === 'function') {
      restoredHere += V.renderSplitPlaceholdersInContainer(container, state.mappings, { autoRestorePersonal });
    }

    if (restoredHere > 0) {
      sendMsg({ type: 'PPF_RECORD_EVENT', restorations: restoredHere });
    }
    return restoredHere;
  }

  function scanAllAssistantResponses() {
    if (!state.mappings.length) return;
    const containers = document.querySelectorAll(V.ASSISTANT_OUTPUT);
    containers.forEach(c => scanAssistantContainer(c));
  }

  // Floating UI in Shadow DOM
  const host = document.createElement('div');
  host.id = 'ppf-universal-host';
  host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647;font-family:system-ui,sans-serif;';
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      :host{all:initial;font-family:system-ui,-apple-system,sans-serif;color:#e6edf7}
      *{box-sizing:border-box}
      .fab{display:flex;align-items:center;gap:8px;background:#0b1322;border:1px solid #263b57;color:#e6edf7;border-radius:999px;padding:9px 14px;cursor:pointer;box-shadow:0 10px 30px rgba(0,0,0,.45);font-size:12px;font-weight:700}
      .dot{width:9px;height:9px;border-radius:50%;background:#22c55e}
      .dot.med{background:#eab308}.dot.high{background:#f97316}.dot.crit{background:#ef4444}
      .panel{display:none;width:390px;max-height:82vh;overflow:auto;background:#08101d;border:1px solid #233754;border-radius:16px;padding:14px;box-shadow:0 18px 48px rgba(0,0,0,.6);margin-bottom:10px}
      .panel.open{display:block}
      .hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #1c2c44;padding-bottom:10px}
      .hdr h3{margin:0;font-size:14px}
      .sub{font-size:10px;color:#8aa0bc}
      .close{background:#132136;border:1px solid #283c59;color:#cbd8ea;border-radius:8px;padding:4px 9px;cursor:pointer}
      .scoreRow{display:flex;align-items:center;justify-content:space-between;margin:10px 0;padding:10px 12px;border-radius:12px;background:#0f1b2e;border:1px solid #21344f}
      .scoreVal{font-size:24px;font-weight:800}
      .badge{font-size:10px;font-weight:800;padding:3px 8px;border-radius:99px;border:1px solid #2d4464}
      .badge.Safe{color:#86efac;border-color:#1e5944;background:#0f2a1f}
      .badge.Low{color:#fde047;border-color:#713f12;background:#2d220a}
      .badge.Medium{color:#fdba74;border-color:#7c2d12;background:#2f170b}
      .badge.High,.badge.Critical{color:#fca5a5;border-color:#7f1d1d;background:#331116}
      .preview{max-height:95px;overflow:auto;background:#0c1626;border:1px solid #1e304a;border-radius:10px;padding:8px;font-size:11px;line-height:1.45;white-space:pre-wrap;margin-bottom:8px}
      .muted{color:#6f85a3}
      mark.hl-crit{background:rgba(239,68,68,.35);color:#fecaca;border-radius:3px;padding:0 2px}
      mark.hl-high{background:rgba(249,115,22,.32);color:#fed7aa;border-radius:3px;padding:0 2px}
      mark.hl-med{background:rgba(234,179,8,.28);color:#fef08a;border-radius:3px;padding:0 2px}
      .alerts{display:flex;flex-direction:column;gap:6px;max-height:130px;overflow:auto;margin-bottom:9px}
      .alert{background:#101c30;border:1px solid #223450;border-left:3px solid #f97316;border-radius:8px;padding:7px 9px;font-size:11px}
      .alert.critical{border-left-color:#ef4444}.alert.medium{border-left-color:#eab308}
      .alert b{display:block;font-size:11px}.alert small{color:#92a6c1;display:block;margin-top:2px}
      .row{display:flex;gap:6px;flex-wrap:wrap;margin:7px 0}
      button.btn{flex:1;min-width:110px;border:1px solid #293e5c;background:#142338;color:#dce8f8;border-radius:9px;padding:8px 10px;font-size:11px;font-weight:700;cursor:pointer}
      button.btn.primary{background:#38bdf8;color:#06121f;border-color:#38bdf8}
      button.btn.danger{background:#38161b;border-color:#7f1d1d;color:#fecaca}
      .secBox{margin-top:8px;padding-top:8px;border-top:1px solid #1c2c44}
      textarea{width:100%;height:78px;background:#0c1626;color:#e6edf7;border:1px solid #253957;border-radius:9px;padding:8px;font:11px/1.4 monospace;resize:vertical}
      .status{display:none;font-size:11px;color:#86efac;background:#0d221b;border:1px solid #1e5944;border-radius:8px;padding:7px 9px;margin:6px 0;line-height:1.35}
      .status.show{display:block}
      .status.warn{color:#fca5a5;background:#2b1116;border-color:#7f1d1d}
      .toggleLine{display:flex;align-items:center;justify-content:space-between;font-size:11px;color:#b7c7dc;margin:6px 0}
    </style>
    <div class="panel" id="panel">
      <div class="hdr">
        <div>
          <h3>Prompt Privacy Firewall</h3>
          <div class="sub" id="adapterMeta">Adapter: Universal · Mode: Balanced</div>
        </div>
        <button class="close" id="closeBtn">✕</button>
      </div>

      <div class="scoreRow">
        <div>
          <div class="sub">LIVE COMPOSER RISK SCORE</div>
          <div class="scoreVal" id="scoreVal">0 / 100</div>
        </div>
        <span class="badge Safe" id="riskBadge">Safe</span>
      </div>

      <div class="preview" id="preview"></div>
      <div class="alerts" id="alerts"></div>

      <div class="row">
        <button class="btn primary" id="redactBtn">Redact & Replace in Composer</button>
        <button class="btn" id="scanBtn">Re-scan</button>
      </div>

      <div class="status" id="statusMsg"></div>

      <div class="secBox">
        <div class="sub" style="margin-bottom:4px;font-weight:700">SECURE COMPOSE (ISOLATED SANDBOX)</div>
        <textarea id="secInput" placeholder="Paste sensitive prompt here, scan, then Redact & Insert safely..."></textarea>
        <div class="row">
          <button class="btn" id="secScanBtn">Scan prompt</button>
          <button class="btn primary" id="secInsertBtn">Redact & insert</button>
        </div>
      </div>

      <div class="secBox">
        <div class="toggleLine">
          <span>Auto-restore personal details in AI replies</span>
          <input type="checkbox" id="autoRestoreToggle">
        </div>
        <div class="row">
          <button class="btn" id="revealAllBtn">Reveal personal</button>
          <button class="btn" id="hideAllBtn">Hide all</button>
          <button class="btn" id="restoreDocBtn">Restore in document</button>
          <button class="btn danger" id="clearMapBtn">Clear mappings</button>
        </div>
        <div class="sub" id="mapInfo">Mappings in tab: 0</div>
      </div>
    </div>
    <button class="fab" id="fab">
      <span class="dot" id="fabDot"></span>
      <span id="fabText">Privacy Shield · 0</span>
    </button>
  `;

  (document.body || document.documentElement).appendChild(host);

  const ui = {
    panel: shadow.getElementById('panel'),
    fab: shadow.getElementById('fab'),
    fabDot: shadow.getElementById('fabDot'),
    fabText: shadow.getElementById('fabText'),
    closeBtn: shadow.getElementById('closeBtn'),
    adapterMeta: shadow.getElementById('adapterMeta'),
    scoreVal: shadow.getElementById('scoreVal'),
    riskBadge: shadow.getElementById('riskBadge'),
    preview: shadow.getElementById('preview'),
    alerts: shadow.getElementById('alerts'),
    redactBtn: shadow.getElementById('redactBtn'),
    scanBtn: shadow.getElementById('scanBtn'),
    secInput: shadow.getElementById('secInput'),
    secScanBtn: shadow.getElementById('secScanBtn'),
    secInsertBtn: shadow.getElementById('secInsertBtn'),
    autoRestoreToggle: shadow.getElementById('autoRestoreToggle'),
    revealAllBtn: shadow.getElementById('revealAllBtn'),
    hideAllBtn: shadow.getElementById('hideAllBtn'),
    restoreDocBtn: shadow.getElementById('restoreDocBtn'),
    clearMapBtn: shadow.getElementById('clearMapBtn'),
    mapInfo: shadow.getElementById('mapInfo'),
    statusMsg: shadow.getElementById('statusMsg')
  };

  function setStatus(text, isWarn) {
    if (!text) {
      ui.statusMsg.textContent = '';
      ui.statusMsg.className = 'status';
      return;
    }
    ui.statusMsg.textContent = text;
    ui.statusMsg.className = isWarn ? 'status show warn' : 'status show';
  }

  function updateUI(text, findings, risk) {
    ui.adapterMeta.textContent = `Adapter: ${ADAPTER.name} · Mode: ${state.settings.mode}`;
    ui.scoreVal.textContent = `${risk.score} / 100`;
    ui.riskBadge.textContent = risk.level;
    ui.riskBadge.className = `badge ${risk.level}`;
    ui.fabDot.className = `dot ${risk.level === 'Critical' ? 'crit' : risk.level === 'High' ? 'high' : risk.level === 'Medium' ? 'med' : ''}`;
    ui.fabText.textContent = findings.length ? `Shield · ${findings.length} (${risk.score}/100)` : 'Privacy Shield · Safe';

    ui.preview.innerHTML = renderHighlightedTextHtml(text, findings);
    ui.alerts.innerHTML = '';
    for (const f of findings) {
      const div = document.createElement('div');
      div.className = `alert ${f.severity}`;
      div.innerHTML = `<b>${escapeHtml(f.category)} (${Math.round((f.confidence || 0.8) * 100)}%)</b>
        <small>${escapeHtml(f.reason)} Recommended: redact before sending.</small>`;
      ui.alerts.appendChild(div);
    }

    ui.mapInfo.textContent = `Mappings in tab: ${state.mappings.length} · Backend: ${state.backend}`;
    ui.autoRestoreToggle.checked = state.settings.responseMode === 'auto_personal';
  }

  function refreshScan(targetEl, recordScan) {
    const el = resolveComposerRoot(targetEl) || findActiveComposer();
    const text = el ? readComposerText(el) : '';
    const findings = D.detect(text, state.settings);
    const risk = D.calculateRiskScore(findings);

    state.lastFindings = findings;
    state.lastRisk = risk;
    state.lastScannedText = text;
    if (text !== state.learningBypassText) state.learningBypassText = null;

    if (el) applyComposerHighlights(el, findings);
    updateUI(text, findings, risk);

    if (recordScan && text.trim()) {
      const lvl = risk.level.toLowerCase();
      sendMsg({
        type: 'PPF_RECORD_EVENT',
        scans: 1,
        findings: findings.length,
        riskLevel: ['critical', 'high', 'medium', 'low'].includes(lvl) ? lvl : undefined
      });
    }
    return { el, text, findings, risk };
  }

  // UI interactions
  ui.fab.addEventListener('click', () => {
    state.panelOpen = !state.panelOpen;
    ui.panel.classList.toggle('open', state.panelOpen);
    refreshScan(null, false);
    scanAllAssistantResponses();
  });

  ui.closeBtn.addEventListener('click', () => {
    state.panelOpen = false;
    ui.panel.classList.remove('open');
  });

  ui.scanBtn.addEventListener('click', () => {
    const res = refreshScan(null, true);
    scanAllAssistantResponses();
    setStatus(res.findings.length ? `Detected ${res.findings.length} item(s).` : 'No sensitive items found.', res.findings.length > 0);
  });

  ui.redactBtn.addEventListener('click', async () => {
    const resScan = refreshScan(null, false);
    if (!resScan.el) return setStatus('Click inside the website message box first.', true);
    if (!resScan.findings.length) return setStatus('Nothing to redact in composer.', false);

    const res = await redactComposer(resScan.el, resScan.findings);
    if (!res.ok) return setStatus(res.reason, true);
    setStatus(`Redacted ${res.count} item(s). Mapping saved (${res.backend}).`, false);
  });

  ui.secScanBtn.addEventListener('click', () => {
    const txt = ui.secInput.value || '';
    const findings = D.detect(txt, state.settings);
    const risk = D.calculateRiskScore(findings);
    updateUI(txt, findings, risk);
    setStatus(findings.length ? `Secure Compose found ${findings.length} item(s) (${risk.score}/100).` : 'Secure Compose text looks clean.', findings.length > 0);
  });

  ui.secInsertBtn.addEventListener('click', async () => {
    const el = findActiveComposer();
    if (!el) return setStatus('Click the target website message box once so the extension knows where to insert.', true);
    const raw = ui.secInput.value || '';
    if (!raw.trim()) return setStatus('Enter or paste text in Secure Compose first.', true);

    const findings = D.detect(raw, state.settings);
    const red = R.redact(raw, findings, SESSION_ID);
    const saved = await saveMappingsVerified(red.mapping);
    if (!saved.ok) return setStatus('Could not save recovery mapping; prompt NOT inserted.', true);

    writeComposerText(el, red.text);
    const readback = readComposerText(el);
    const leaked = red.mapping.some(m => m.original.length >= 4 && readback.includes(m.original));
    const insertedAll = red.mapping.every(m => readback.includes(m.placeholder));
    if (!insertedAll || leaked) {
      writeComposerText(el, '');
      return setStatus('Website editor rejected safe text — DO NOT SUBMIT.', true);
    }

    if (red.mapping.length) {
      await sendMsg({
        type: 'PPF_RECORD_EVENT',
        scans: 1,
        findings: findings.length,
        redactions: red.mapping.length,
        categories: buildCategoryCounts(findings)
      });
    }
    refreshScan(el, false);
    setStatus(`Inserted sanitized prompt (${red.mapping.length} redacted, saved via ${saved.backend}). Safe to submit.`, false);
  });

  ui.autoRestoreToggle.addEventListener('change', async () => {
    const nextMode = ui.autoRestoreToggle.checked ? 'auto_personal' : 'masked';
    state.settings.responseMode = nextMode;
    await sendMsg({ type: 'PPF_SET_SETTINGS', settings: { responseMode: nextMode } });
    scanAllAssistantResponses();
    if (nextMode === 'auto_personal') {
      document.querySelectorAll('.ppf-sensitive-value[data-ppf-credential="false"] button.ppf-reveal-control').forEach(btn => {
        if (btn.textContent === 'Reveal') btn.click();
      });
      setStatus('Personal details will auto-restore locally in AI responses (credentials stay masked).', false);
    } else {
      document.querySelectorAll('.ppf-sensitive-value button.ppf-reveal-control').forEach(btn => {
        if (btn.textContent === 'Hide') btn.click();
      });
      setStatus('Response values set to masked-by-default.', false);
    }
  });

  ui.revealAllBtn.addEventListener('click', () => {
    scanAllAssistantResponses();
    let count = 0;
    document.querySelectorAll('.ppf-sensitive-value[data-ppf-credential="false"] button.ppf-reveal-control').forEach(btn => {
      if (btn.textContent === 'Reveal') { btn.click(); count++; }
    });
    setStatus(count ? `Revealed ${count} personal value(s) locally.` : 'No hidden personal placeholders found on page.', false);
  });

  ui.hideAllBtn.addEventListener('click', () => {
    let count = 0;
    document.querySelectorAll('.ppf-sensitive-value button.ppf-reveal-control').forEach(btn => {
      if (btn.textContent === 'Hide') { btn.click(); count++; }
    });
    setStatus(`Masked ${count} value(s).`, false);
  });

  ui.restoreDocBtn.addEventListener('click', async () => {
    await loadMappingsFromWorker();
    if (!state.mappings.length) return setStatus('No recovery mappings found for this tab/origin.', true);

    const candidates = Array.from(document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"], [role="textbox"]'))
      .map(resolveComposerRoot)
      .filter((el, idx, arr) => el && arr.indexOf(el) === idx && isComposerElement(el) && isVisibleElement(el) && state.mappings.some(m => readComposerText(el).includes(m.placeholder)));

    if (!candidates.length) return setStatus('No visible editable field contains placeholders from this tab mapping.', true);

    let target = candidates[0];
    if (candidates.length > 1) {
      if (state.activeComposer && candidates.includes(state.activeComposer)) {
        target = state.activeComposer;
      } else {
        return setStatus('Multiple visible editors contain placeholders. Click inside the intended editor, then click Restore in document.', true);
      }
    }

    const before = readComposerText(target);
    const restored = R.restore(before, state.mappings, { revealCredentials: true });
    if (restored === before) return setStatus('Nothing changed during restore.', true);

    writeComposerText(target, restored);
    const after = readComposerText(target);
    if (normalizeTextForCompare(after) !== normalizeTextForCompare(restored)) {
      writeComposerText(target, before);
      return setStatus('Document editor rejected restored text.', true);
    }
    refreshScan(target, false);
    setStatus('Restored original values in document locally. Do not submit if you want them kept private.', false);
  });

  let clearConfirmTimer = null;
  let clearPending = false;
  ui.clearMapBtn.addEventListener('click', async () => {
    if (state.mappings.length && !clearPending) {
      clearPending = true;
      ui.clearMapBtn.textContent = 'Click again to confirm clear';
      setStatus('Click "Clear mappings" again within 4s to confirm. Old placeholders will no longer restore.', true);
      clearConfirmTimer = setTimeout(() => {
        clearPending = false;
        ui.clearMapBtn.textContent = 'Clear mappings';
      }, 4000);
      return;
    }

    clearTimeout(clearConfirmTimer);
    clearPending = false;
    ui.clearMapBtn.textContent = 'Clear mappings';
    state.mappings = [];
    await sendMsg({ type: 'PPF_MAPPING_CLEAR', url: location.href });
    updateUI(state.lastScannedText, state.lastFindings, state.lastRisk);
    setStatus('Cleared tab recovery mappings. Old placeholders can no longer be restored.', false);
  });

  // Smart Send Protection
  async function guardSendAttempt(ev) {
    if (state.isPersisting) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      setStatus('Saving recovery mapping... please wait a moment before sending.', true);
      return;
    }
    const el = findActiveComposer();
    if (!el) return;
    const text = readComposerText(el);
    if (!text.trim()) return;

    const findings = D.detect(text, state.settings);
    if (!findings.length) return;

    const mode = state.settings.mode || 'balanced';
    if (mode === 'learning' && state.learningBypassText === text) {
      return;
    }

    ev.preventDefault();
    ev.stopImmediatePropagation();

    state.panelOpen = true;
    ui.panel.classList.add('open');

    await sendMsg({
      type: 'PPF_RECORD_EVENT',
      scans: 1,
      blocked: 1,
      findings: findings.length
    });

    if (mode === 'strict') {
      const res = await redactComposer(el, findings);
      setStatus(res.ok
        ? `Strict mode blocked send and redacted ${res.count} item(s). Review placeholders and press Send again.`
        : res.reason, true);
      return;
    }

    if (mode === 'balanced') {
      const highConf = findings.filter(f => (f.confidence || 0) >= 0.85);
      if (highConf.length) {
        const res = await redactComposer(el, highConf);
        const remaining = D.detect(readComposerText(el), state.settings);
        setStatus(res.ok
          ? `Balanced mode blocked send and auto-redacted ${res.count} high-confidence item(s). ${remaining.length ? remaining.length + ' uncertain item(s) remain for review.' : 'Press Send again to submit.'}`
          : res.reason, true);
      } else {
        refreshScan(el, false);
        setStatus(`Balanced mode paused send: ${findings.length} uncertain finding(s) need manual redaction.`, true);
      }
      return;
    }

    // Learning mode
    state.learningBypassText = text;
    refreshScan(el, false);
    setStatus(`Learning mode paused first send (${findings.length} finding(s)). Click "Redact & Replace" or send again to proceed as-is.`, true);
  }

  let scanTimer = null;
  function handleEditorActivity(target, debounceMs) {
    const rootEl = resolveComposerRoot(target);
    if (!rootEl || !isComposerElement(rootEl) || !isVisibleElement(rootEl)) return;
    state.activeComposer = rootEl;
    if (debounceMs > 0) {
      clearTimeout(scanTimer);
      scanTimer = setTimeout(() => refreshScan(rootEl, false), debounceMs);
    } else {
      refreshScan(rootEl, false);
    }
  }

  document.addEventListener('focusin', (e) => handleEditorActivity(e.target, 0), true);
  document.addEventListener('pointerdown', (e) => handleEditorActivity(e.target, 0), true);
  document.addEventListener('input', (e) => handleEditorActivity(e.target, 160), true);

  document.addEventListener('keydown', (e) => {
    const rootEl = resolveComposerRoot(e.target);
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && rootEl && isComposerElement(rootEl)) {
      state.activeComposer = rootEl;
      if (rootEl.tagName === 'TEXTAREA' && ADAPTER.name === 'Universal Web' && !e.ctrlKey && !e.metaKey) return;
      guardSendAttempt(e);
    }
  }, true);

  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest(ADAPTER.sendButtonSelector) : null;
    if (btn && !btn.closest('#ppf-universal-host')) {
      guardSendAttempt(e);
    }
  }, true);

  document.addEventListener('submit', (e) => {
    if (e.target && !e.target.closest('#ppf-universal-host')) {
      guardSendAttempt(e);
    }
  }, true);

  // Observe assistant responses & SPA changes (handles both addedNodes and streamed characterData)
  let responseScanTimer = null;
  const observer = new MutationObserver((mutations) => {
    let shouldScan = false;
    for (const m of mutations) {
      const targetEl = m.target && m.target.nodeType === 1 ? m.target : m.target && m.target.parentElement;
      if (targetEl && targetEl.closest && targetEl.closest('#ppf-universal-host, .ppf-sensitive-value')) {
        continue;
      }
      if (m.type === 'characterData' || (m.addedNodes && m.addedNodes.length)) {
        shouldScan = true;
        break;
      }
    }
    if (shouldScan) {
      clearTimeout(responseScanTimer);
      responseScanTimer = setTimeout(() => scanAllAssistantResponses(), 80);
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'PPF_OPEN_PANEL') {
      state.panelOpen = true;
      ui.panel.classList.add('open');
      refreshScan(null, false);
      scanAllAssistantResponses();
    }
  });

  window.addEventListener('popstate', () => {
    loadMappingsFromWorker().then(scanAllAssistantResponses);
  });

  (async function init() {
    const resp = await sendMsg({ type: 'PPF_GET_STATE' });
    if (resp && resp.ok && resp.settings) {
      state.settings = Object.assign({}, state.settings, resp.settings);
    }
    await loadMappingsFromWorker();
    refreshScan(null, false);
    scanAllAssistantResponses();
  })();
})();