(function (root) {
  'use strict';

  function makeCategoryTag(category, ruleId) {
    const raw = (ruleId || category || 'SECRET').toUpperCase();
    return raw.replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'SECRET';
  }

  function extractExistingPlaceholders(text) {
    const used = new Set();
    const rx = /\[PPF_[A-Z0-9_]+\]/g;
    let m;
    while ((m = rx.exec(text)) !== null) {
      used.add(m[0]);
    }
    return used;
  }

  function redact(text, findings, sessionId) {
    if (!text || !Array.isArray(findings) || !findings.length) {
      return { text: String(text || ''), mapping: [] };
    }

    const sid = String(sessionId || 'LOCAL')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6) || 'LOCAL';

    const usedPlaceholders = extractExistingPlaceholders(text);
    const valueToPlaceholder = new Map();
    const counters = Object.create(null);
    const mapping = [];

    const sorted = [...findings].sort((a, b) => a.start - b.start);

    let result = '';
    let cursor = 0;

    for (const f of sorted) {
      if (f.start < cursor || f.end > text.length) continue;

      const original = text.slice(f.start, f.end);
      if (!original) continue;

      let placeholder = valueToPlaceholder.get(original);
      if (!placeholder) {
        const tag = makeCategoryTag(f.category, f.ruleId);
        let idx = (counters[tag] || 0) + 1;
        do {
          placeholder = `[PPF_${tag}_${idx}_${sid}]`;
          idx++;
        } while (usedPlaceholders.has(placeholder));

        counters[tag] = idx - 1;
        usedPlaceholders.add(placeholder);
        valueToPlaceholder.set(original, placeholder);

        mapping.push({
          placeholder,
          original,
          category: f.category || 'Sensitive',
          ruleId: f.ruleId || 'unknown',
          severity: f.severity || 'high',
          isCredential: Boolean(f.isCredential)
        });
      }

      result += text.slice(cursor, f.start) + placeholder;
      cursor = f.end;
    }

    result += text.slice(cursor);
    return { text: result, mapping };
  }

  function restore(text, mappings, options = {}) {
    if (!text || !Array.isArray(mappings) || !mappings.length) {
      return String(text || '');
    }

    const revealCredentials = options.revealCredentials !== false;
    let out = String(text);

    // Replace longer placeholders first to avoid any prefix overlap
    const ordered = [...mappings].sort((a, b) => (b.placeholder || '').length - (a.placeholder || '').length);

    for (const item of ordered) {
      if (!item || !item.placeholder || typeof item.original !== 'string') continue;
      if (!revealCredentials && item.isCredential) continue;
      if (out.includes(item.placeholder)) {
        out = out.split(item.placeholder).join(item.original);
      }
    }

    return out;
  }

  const api = { redact, restore };
  root.PPFRedactor = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);