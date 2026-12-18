(function (root) {
  'use strict';

  const CREDENTIAL_RULES = new Set([
    'private_key',
    'db_url',
    'aws_key',
    'github_token',
    'api_token',
    'jwt',
    'password_assign',
    'card',
    'bank_account',
    'aadhaar',
    'pan',
    'passport',
    'driving_licence',
    'high_entropy'
  ]);

  const SEVERITY_PRIORITY = { critical: 4, high: 3, medium: 2, low: 1 };
  const CATEGORY_WEIGHTS = { critical: 40, high: 28, medium: 15, low: 8 };

  const UPI_HANDLES = new Set([
    'okaxis', 'okhdfcbank', 'okicici', 'oksbi', 'ybl', 'ibl', 'axl',
    'paytm', 'upi', 'apl', 'fbl', 'kotak', 'sbi', 'hdfcbank', 'icici',
    'waicici', 'barodampay', 'indus', 'pnb', 'cnrb', 'federal', 'rbl'
  ]);

  const PAN_ENTITY_TYPES = new Set(['A', 'B', 'C', 'F', 'G', 'H', 'L', 'J', 'P', 'T']);

  function luhnCheck(numStr) {
    const digits = String(numStr || '').replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) return false;
    if (/^(\d)\1+$/.test(digits)) return false;

    let sum = 0;
    let shouldDouble = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let d = digits.charCodeAt(i) - 48;
      if (shouldDouble) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
      shouldDouble = !shouldDouble;
    }
    return sum % 10 === 0;
  }

  function shannonEntropy(str) {
    if (!str || !str.length) return 0;
    const freq = Object.create(null);
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      freq[ch] = (freq[ch] || 0) + 1;
    }
    let entropy = 0;
    const len = str.length;
    for (const k in freq) {
      const p = freq[k] / len;
      entropy -= p * Math.log2(p);
    }
    return entropy;
  }

  function hasContextKeyword(text, start, end, regex) {
    const windowStart = Math.max(0, start - 48);
    const windowEnd = Math.min(text.length, end + 24);
    const slice = text.slice(windowStart, windowEnd);
    return regex.test(slice);
  }

  function addMatch(out, opts) {
    const {
      start, end, value, ruleId, category, severity, confidence, reason
    } = opts;
    if (!value || start < 0 || end <= start) return;
    out.push({
      start,
      end,
      value,
      ruleId,
      category,
      severity,
      confidence,
      reason,
      isCredential: CREDENTIAL_RULES.has(ruleId)
    });
  }

  function runRegexRule(text, out, cfg) {
    const rx = new RegExp(cfg.pattern.source, cfg.pattern.flags.includes('g') ? cfg.pattern.flags : cfg.pattern.flags + 'g');
    let m;
    while ((m = rx.exec(text)) !== null) {
      if (m[0].length === 0) {
        rx.lastIndex++;
        continue;
      }
      const groupIdx = cfg.captureGroup || 0;
      const val = m[groupIdx];
      if (!val) continue;

      let start = m.index;
      if (groupIdx > 0) {
        const innerOffset = m[0].lastIndexOf(val);
        if (innerOffset !== -1) start = m.index + innerOffset;
      }
      const end = start + val.length;

      if (cfg.validate && !cfg.validate(val, text, start, end, m)) continue;

      const conf = typeof cfg.confidence === 'function'
        ? cfg.confidence(val, text, start, end)
        : (cfg.confidence || 0.9);

      addMatch(out, {
        start,
        end,
        value: val,
        ruleId: cfg.ruleId,
        category: cfg.category,
        severity: cfg.severity,
        confidence: conf,
        reason: typeof cfg.reason === 'function' ? cfg.reason(val) : cfg.reason
      });
    }
  }

  const BUILTIN_RULES = [
    {
      ruleId: 'private_key',
      category: 'Private Key',
      severity: 'critical',
      confidence: 0.99,
      pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]{16,}?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
      reason: 'PEM private key header and block detected.'
    },
    {
      ruleId: 'db_url',
      category: 'Database URL',
      severity: 'critical',
      confidence: 0.97,
      pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^\s:@"'`]+:[^\s@"'`]+@[^\s"'`<>]+/gi,
      reason: 'Database connection URI containing embedded credentials.'
    },
    {
      ruleId: 'aws_key',
      category: 'AWS Access Key',
      severity: 'critical',
      confidence: 0.96,
      pattern: /\b(?:AKIA|ASIA|AROA|AIDA)[0-9A-Z]{16}\b/g,
      reason: 'Matches AWS IAM access key ID prefix and 20-character format.'
    },
    {
      ruleId: 'github_token',
      category: 'GitHub Token',
      severity: 'critical',
      confidence: 0.98,
      pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
      reason: 'Matches GitHub personal access or OAuth token prefix.'
    },
    {
      ruleId: 'api_token',
      category: 'API Key / Token',
      severity: 'critical',
      confidence: 0.95,
      pattern: /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{16,}|(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z\-_]{35}|xox[baprs]-[0-9A-Za-z-]{10,})\b|Bearer\s+[A-Za-z0-9\-._~+/]{16,}=*/g,
      reason: 'Matches recognized API key or Bearer authorization token prefix.'
    },
    {
      ruleId: 'jwt',
      category: 'JWT Token',
      severity: 'high',
      confidence: 0.94,
      pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      reason: 'Three-segment base64url JSON Web Token detected.'
    },
    {
      ruleId: 'password_assign',
      category: 'Password / Secret',
      severity: 'critical',
      confidence: 0.92,
      pattern: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[:=]\s*["']?([^\s"';,\n]{4,})["']?/gi,
      captureGroup: 1,
      validate: (val) => !/^\[PPF_/i.test(val) && !/^(?:true|false|null|none|undefined|<.*>)$/i.test(val),
      reason: 'Secret value assigned to a sensitive credential key.'
    },
    {
      ruleId: 'card',
      category: 'Payment Card',
      severity: 'critical',
      confidence: 0.93,
      pattern: /\b\d(?:[ -]?\d){12,18}\b/g,
      validate: (val) => luhnCheck(val),
      reason: '13-19 digit number passing Luhn payment card checksum.'
    },
    {
      ruleId: 'aadhaar',
      category: 'Aadhaar Number',
      severity: 'high',
      pattern: /\b[2-9]\d{3}(?:[\s-]\d{4}){2}\b|\b[2-9]\d{11}\b/g,
      validate: (val, text, start, end) => {
        const digits = val.replace(/\D/g, '');
        if (digits.length !== 12) return false;
        if (/^(\d)\1+$/.test(digits)) return false;
        if (start > 0 && text[start - 1] === '+') return false;
        // Unspaced 12 digits: require context unless clearly formatted 4-4-4
        if (!/[\s-]/.test(val)) {
          return hasContextKeyword(text, start, end, /\b(?:aadhaar|aadhar|uidai|uid)\b/i);
        }
        return true;
      },
      confidence: (val, text, start, end) =>
        hasContextKeyword(text, start, end, /\b(?:aadhaar|aadhar|uidai)\b/i) ? 0.95 : 0.87,
      reason: 'Matches 12-digit Indian Aadhaar identifier pattern.'
    },
    {
      ruleId: 'pan',
      category: 'PAN Number',
      severity: 'high',
      pattern: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g,
      confidence: (val, text, start, end) => {
        const entityOk = PAN_ENTITY_TYPES.has(val[3]);
        const ctx = hasContextKeyword(text, start, end, /\b(?:pan|income\s*tax|tax\s*id)\b/i);
        if (entityOk && ctx) return 0.96;
        return entityOk ? 0.88 : 0.72;
      },
      reason: 'Matches Indian 10-character Permanent Account Number (PAN) format.'
    },
    {
      ruleId: 'ifsc',
      category: 'IFSC Code',
      severity: 'medium',
      confidence: 0.88,
      pattern: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g,
      reason: 'Matches 11-character Indian Financial System Code (IFSC).'
    },
    {
      ruleId: 'upi',
      category: 'UPI ID',
      severity: 'high',
      confidence: 0.9,
      pattern: /\b[A-Za-z0-9._-]{2,64}@([a-z]{2,20})\b/g,
      validate: (val, _text, _s, _e, m) => UPI_HANDLES.has(String(m[1] || '').toLowerCase()),
      reason: 'Matches Indian UPI virtual payment address.'
    },
    {
      ruleId: 'passport',
      category: 'Passport Number',
      severity: 'high',
      confidence: 0.88,
      pattern: /\bpassport(?:\s*(?:no|number|id|#))?\s*[:=-]\s*([A-Z0-9]{6,10})\b/gi,
      captureGroup: 1,
      validate: (val) => /\d/.test(val) && !/^\[PPF_/i.test(val),
      reason: 'Labelled passport identifier detected.'
    },
    {
      ruleId: 'driving_licence',
      category: 'Driving Licence',
      severity: 'high',
      confidence: 0.87,
      pattern: /\b(?:driving\s*licen[cs]e|dl)(?:\s*(?:no|number|id|#))?\s*[:=-]\s*([A-Z]{2}[-\s]?\d{2}[-\s]?\d{4,11})\b/gi,
      captureGroup: 1,
      reason: 'Labelled driving licence identifier detected.'
    },
    {
      ruleId: 'bank_account',
      category: 'Bank Account',
      severity: 'high',
      confidence: 0.89,
      pattern: /\b(?:bank\s*a\/?c|account(?:\s*(?:no|number|#))?)\s*[:=-]\s*(\d{9,18})\b/gi,
      captureGroup: 1,
      reason: 'Labelled 9-18 digit bank account number detected.'
    },
    {
      ruleId: 'voter_id',
      category: 'Voter ID',
      severity: 'medium',
      confidence: 0.82,
      pattern: /\b[A-Z]{3}[0-9]{7}\b/g,
      reason: 'Matches 10-character Voter ID (EPIC) pattern.'
    },
    {
      ruleId: 'phone',
      category: 'Phone Number',
      severity: 'high',
      confidence: 0.88,
      pattern: /(?:\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}|\b[6-9]\d{9}\b|\+\d{1,3}[\s-]?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4})/g,
      validate: (val, text, start, end) => {
        const prev = start > 0 ? text[start - 1] : '';
        const next = end < text.length ? text[end] : '';
        if (/\d/.test(prev) || /\d/.test(next)) return false;
        return true;
      },
      reason: 'Phone number format detected.'
    },
    {
      ruleId: 'email',
      category: 'Email Address',
      severity: 'medium',
      confidence: 0.92,
      pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      reason: 'Standard email address pattern detected.'
    },
    {
      ruleId: 'dob',
      category: 'Date of Birth',
      severity: 'medium',
      confidence: 0.87,
      pattern: /\b(?:dob|date\s*of\s*birth|birth\s*date)\s*[:=-]\s*(\d{1,4}[\/-]\d{1,2}[\/-]\d{1,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})\b/gi,
      captureGroup: 1,
      reason: 'Explicitly labelled date of birth detected.'
    },
    {
      ruleId: 'employee_id',
      category: 'Employee ID',
      severity: 'medium',
      confidence: 0.86,
      pattern: /\b(?:emp(?:loyee)?\s*(?:id|no|code)|staff\s*id)\s*[:=-]\s*([A-Za-z0-9-]{3,20})\b/gi,
      captureGroup: 1,
      validate: (val) => !/^\[PPF_/i.test(val),
      reason: 'Labelled employee identifier detected.'
    },
    {
      ruleId: 'person_name',
      category: 'Person Name',
      severity: 'medium',
      confidence: 0.84,
      pattern: /\b(?:full\s*name|patient\s*name|customer\s*name|name)\s*[:=-]\s*([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24}){0,3})\b/g,
      captureGroup: 1,
      reason: 'Person name following explicit Name label.'
    },
    {
      ruleId: 'address',
      category: 'Personal Address',
      severity: 'medium',
      confidence: 0.85,
      pattern: /\b(?:home\s*address|street\s*address|address|residence)\s*[:=-]\s*([^\n;]{8,120})/gi,
      captureGroup: 1,
      validate: (val) => !/^\[PPF_/i.test(val.trim()),
      reason: 'Labelled street or residential address detected.'
    },
    {
      ruleId: 'medical_id',
      category: 'Medical Record ID',
      severity: 'high',
      confidence: 0.88,
      pattern: /\b(?:mrn|medical\s*(?:record|id)|patient\s*id)\s*[:=-]\s*([A-Za-z0-9-]{4,24})\b/gi,
      captureGroup: 1,
      reason: 'Labelled medical record or patient identifier.'
    },
    {
      ruleId: 'insurance_id',
      category: 'Insurance Policy ID',
      severity: 'medium',
      confidence: 0.86,
      pattern: /\b(?:policy(?:\s*(?:no|number|id))?|insurance\s*id)\s*[:=-]\s*([A-Za-z0-9-]{5,24})\b/gi,
      captureGroup: 1,
      reason: 'Labelled insurance policy identifier.'
    },
    {
      ruleId: 'salary',
      category: 'Salary Information',
      severity: 'medium',
      confidence: 0.86,
      pattern: /\b(?:salary|ctc|compensation|annual\s*pay)\s*[:=-]\s*((?:₹|\$|€|£|INR|USD)?\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:LPA|k|K|M|per\s*year|\/yr))?)/gi,
      captureGroup: 1,
      reason: 'Labelled compensation or salary figure detected.'
    },
    {
      ruleId: 'ipv4',
      category: 'IPv4 Address',
      severity: 'low',
      confidence: 0.78,
      pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
      validate: (val) => val !== '0.0.0.0' && val !== '255.255.255.255' && val !== '127.0.0.1',
      reason: 'Dotted-quad IPv4 network address detected.'
    },
    {
      ruleId: 'high_entropy',
      category: 'High-Entropy Secret',
      severity: 'high',
      pattern: /\b[A-Za-z0-9+/=_-]{16,128}\b/g,
      validate: (val, text, start, end) => {
        if (/^\[?PPF_/i.test(val)) return false;
        if (/^[a-z]+$/i.test(val) || /^\d+$/.test(val)) return false;
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)) return false;
        // Skip URL path segments
        const before = text.slice(Math.max(0, start - 10), start);
        if (/https?:\/\/|\/[A-Za-z0-9_-]*$/.test(before) && !/[=]/.test(before)) return false;

        let classes = 0;
        if (/[a-z]/.test(val)) classes++;
        if (/[A-Z]/.test(val)) classes++;
        if (/[0-9]/.test(val)) classes++;
        if (/[+/=_-]/.test(val)) classes++;
        if (classes < 3) return false;

        const ent = shannonEntropy(val);
        return ent >= 3.6;
      },
      confidence: (val, text, start, end) => {
        const ctx = hasContextKeyword(text, start, end, /\b(?:key|token|secret|auth|bearer|pwd|credential|signature)\b/i);
        return ctx ? 0.89 : 0.76;
      },
      reason: 'High Shannon entropy token (>= 3.6 bits/char) resembling an API secret.'
    }
  ];

  function resolveOverlaps(candidates) {
    // Prefer higher severity, higher confidence, longer span
    const sorted = [...candidates].sort((a, b) => {
      const sevDiff = (SEVERITY_PRIORITY[b.severity] || 0) - (SEVERITY_PRIORITY[a.severity] || 0);
      if (sevDiff !== 0) return sevDiff;
      const confDiff = (b.confidence || 0) - (a.confidence || 0);
      if (Math.abs(confDiff) > 0.02) return confDiff;
      return (b.end - b.start) - (a.end - a.start);
    });

    const accepted = [];
    for (const item of sorted) {
      const overlaps = accepted.some(ex => !(item.end <= ex.start || item.start >= ex.end));
      if (!overlaps) accepted.push(item);
    }

    return accepted.sort((a, b) => a.start - b.start);
  }

  function detect(text, settings = {}) {
    if (!text || typeof text !== 'string') return [];

    // Ignore already-redacted placeholders
    const rulePrefs = (settings && settings.rules) || {};
    const candidates = [];

    for (const cfg of BUILTIN_RULES) {
      if (rulePrefs[cfg.ruleId] === false) continue;
      runRegexRule(text, candidates, cfg);
    }

    const customRules = Array.isArray(settings && settings.customRules) ? settings.customRules : [];
    for (const cr of customRules) {
      if (!cr || cr.enabled === false || !cr.pattern) continue;
      try {
        const compiled = new RegExp(cr.pattern, 'g');
        runRegexRule(text, candidates, {
          ruleId: cr.id || 'custom_rule',
          category: cr.category || cr.name || 'Custom Rule',
          severity: cr.severity || 'high',
          confidence: 0.9,
          pattern: compiled,
          reason: `Matched custom detection rule "${cr.name || cr.category || 'Custom'}".`
        });
      } catch (_) {
        // Skip invalid user regex safely
      }
    }

    return resolveOverlaps(candidates);
  }

  function calculateRiskScore(findings) {
    if (!Array.isArray(findings) || !findings.length) {
      return { score: 0, level: 'Safe', summary: 'No sensitive patterns detected.' };
    }

    // Diminishing returns per ruleId so repeated instances don't distort score linearly
    const seenByRule = Object.create(null);
    let total = 0;

    for (const f of findings) {
      const base = CATEGORY_WEIGHTS[f.severity] || 10;
      const count = seenByRule[f.ruleId] || 0;
      seenByRule[f.ruleId] = count + 1;
      const decay = Math.pow(0.5, count);
      const confFactor = Math.max(0.6, Math.min(1, Number(f.confidence || 0.85)));
      total += base * decay * confFactor;
    }

    const score = Math.min(100, Math.round(total));
    let level = 'Low';
    if (score >= 80) level = 'Critical';
    else if (score >= 55) level = 'High';
    else if (score >= 25) level = 'Medium';

    const cats = Array.from(new Set(findings.map(f => f.category)));
    return {
      score,
      level,
      summary: `${findings.length} finding(s) across ${cats.slice(0, 3).join(', ')}${cats.length > 3 ? '...' : ''}.`
    };
  }

  const api = {
    detect,
    calculateRiskScore,
    luhnCheck,
    shannonEntropy,
    CREDENTIAL_RULES
  };

  root.PPFDetector = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);