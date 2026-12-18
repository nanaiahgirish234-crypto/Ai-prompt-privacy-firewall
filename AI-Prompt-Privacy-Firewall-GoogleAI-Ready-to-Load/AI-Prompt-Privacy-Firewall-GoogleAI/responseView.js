(function (root) {
  'use strict';

  const ASSISTANT_OUTPUT = [
    '[data-message-author-role="assistant"]',
    '[data-testid="assistant-message"]',
    '[data-testid^="conversation-turn-"] .markdown',
    'model-response',
    'message-content',
    '.font-claude-message',
    '.markdown',
    '.prose',
    'pre',
    'code',
    'article'
  ].join(', ');

  function maskValue(original) {
    const str = String(original || '');
    if (str.length <= 4) return '••••';
    const tail = str.slice(-2);
    const dots = '•'.repeat(Math.min(8, Math.max(4, str.length - 2)));
    return `${dots}${tail}`;
  }

  function closestSafe(node, selector) {
    let cur = node && node.nodeType === 1 ? node : node && node.parentElement;
    while (cur && cur.nodeType === 1) {
      if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function isAssistantTextNode(node) {
    if (!node || node.nodeType !== 3) return false;
    if (!node.nodeValue || !node.nodeValue.includes('[PPF_')) return false;

    const parent = node.parentElement;
    if (!parent) return false;

    if (closestSafe(parent, '#ppf-universal-host, .ppf-sensitive-value, textarea, input, [contenteditable="true"], [role="textbox"], script, style, noscript')) {
      return false;
    }

    return Boolean(closestSafe(parent, ASSISTANT_OUTPUT));
  }

  function createSensitiveChip(doc, entry, autoRestorePersonal) {
    const shouldRevealInitially = Boolean(autoRestorePersonal && !entry.isCredential);

    const wrap = doc.createElement('span');
    wrap.className = 'ppf-sensitive-value';
    wrap.setAttribute('data-ppf-placeholder', entry.placeholder);
    wrap.setAttribute('data-ppf-credential', entry.isCredential ? 'true' : 'false');
    wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.35);border-radius:6px;padding:1px 6px;margin:0 2px;font-family:inherit;font-size:0.95em;vertical-align:baseline;';

    const valSpan = doc.createElement('span');
    valSpan.className = 'ppf-value-text';
    valSpan.textContent = shouldRevealInitially ? entry.original : maskValue(entry.original);
    valSpan.title = `${entry.category || 'Protected value'} (${entry.isCredential ? 'Credential' : 'Personal detail'})`;

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ppf-reveal-control';
    btn.textContent = shouldRevealInitially ? 'Hide' : 'Reveal';
    btn.style.cssText = 'background:#0f1b2e;color:#7dd3fc;border:1px solid #2b4568;border-radius:4px;padding:0 5px;font-size:11px;font-weight:600;cursor:pointer;line-height:1.5;';

    let revealed = shouldRevealInitially;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      revealed = !revealed;
      valSpan.textContent = revealed ? entry.original : maskValue(entry.original);
      btn.textContent = revealed ? 'Hide' : 'Reveal';
    });

    wrap.appendChild(valSpan);
    wrap.appendChild(btn);
    return wrap;
  }

  function renderMaskedResponseNode(textNode, mappings, options = {}) {
    if (!textNode || !textNode.parentNode || !Array.isArray(mappings) || !mappings.length) return 0;
    const text = textNode.nodeValue || '';
    if (!text.includes('[PPF_')) return 0;

    const mapByPh = new Map();
    for (const m of mappings) {
      if (m && m.placeholder) mapByPh.set(m.placeholder, m);
    }

    const tokenRx = /\[PPF_[A-Z0-9_]+\]/g;
    let lastIdx = 0;
    let match;
    let count = 0;
    const doc = textNode.ownerDocument || document;
    const frag = doc.createDocumentFragment();

    while ((match = tokenRx.exec(text)) !== null) {
      const ph = match[0];
      const entry = mapByPh.get(ph);
      if (!entry) continue;

      if (match.index > lastIdx) {
        frag.appendChild(doc.createTextNode(text.slice(lastIdx, match.index)));
      }
      frag.appendChild(createSensitiveChip(doc, entry, Boolean(options.autoRestorePersonal)));
      lastIdx = match.index + ph.length;
      count++;
    }

    if (count === 0) return 0;

    if (lastIdx < text.length) {
      frag.appendChild(doc.createTextNode(text.slice(lastIdx)));
    }

    textNode.parentNode.replaceChild(frag, textNode);
    return count;
  }

  // Fallback for syntax-highlighted code/Writing blocks that split [PPF_...] across inline <span>s
  function renderSplitPlaceholdersInContainer(container, mappings, options = {}) {
    if (!container || !Array.isArray(mappings) || !mappings.length) return 0;
    if (!container.querySelectorAll) return 0;

    const mapByPh = new Map();
    for (const m of mappings) {
      if (m && m.placeholder) mapByPh.set(m.placeholder, m);
    }

    let restored = 0;
    const leafBlocks = container.querySelectorAll('code, p, li, td, th');
    for (const block of leafBlocks) {
      if (closestSafe(block, '#ppf-universal-host, .ppf-sensitive-value, textarea, input, [contenteditable="true"], [role="textbox"]')) {
        continue;
      }
      if (block.querySelector('button, a, input, textarea, .ppf-sensitive-value')) continue;
      const fullText = block.textContent || '';
      if (!fullText.includes('[PPF_')) continue;

      // Replace plain text inside leaf block when placeholders are split across highlight spans
      const doc = block.ownerDocument || document;
      const textNode = doc.createTextNode(fullText);
      block.textContent = '';
      block.appendChild(textNode);
      restored += renderMaskedResponseNode(textNode, mappings, options);
    }
    return restored;
  }

  const api = {
    ASSISTANT_OUTPUT,
    isAssistantTextNode,
    renderMaskedResponseNode,
    renderSplitPlaceholdersInContainer,
    maskValue
  };

  root.PPFResponseView = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);