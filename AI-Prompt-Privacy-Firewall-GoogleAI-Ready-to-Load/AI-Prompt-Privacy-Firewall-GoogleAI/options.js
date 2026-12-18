'use strict';

const RULE_LIST = [
  { id: 'private_key', label: 'Private key blocks', desc: 'PEM private key blocks' },
  { id: 'db_url', label: 'Database connection strings', desc: 'Postgres, MySQL, MongoDB, Redis URIs with credentials' },
  { id: 'aws_key', label: 'AWS access keys', desc: 'AKIA / ASIA access key IDs' },
  { id: 'github_token', label: 'GitHub tokens', desc: 'ghp_, gho_, github_pat_ tokens' },
  { id: 'api_token', label: 'API keys & bearer tokens', desc: 'OpenAI, Stripe, Google API, Slack prefixes' },
  { id: 'jwt', label: 'JWT tokens', desc: 'Three-part eyJ... bearer tokens' },
  { id: 'password_assign', label: 'Password & secret assignments', desc: 'password=..., secret: ... key/value pairs' },
  { id: 'card', label: 'Payment card numbers', desc: 'Luhn-validated 13–19 digit card candidates' },
  { id: 'aadhaar', label: 'Aadhaar numbers', desc: '12-digit Aadhaar and 4-4-4 grouped patterns' },
  { id: 'pan', label: 'PAN numbers', desc: 'Indian 10-character Permanent Account Number' },
  { id: 'passport', label: 'Passport numbers', desc: 'Labelled passport identifiers' },
  { id: 'driving_licence', label: 'Driving licence numbers', desc: 'Labelled Indian DL identifiers' },
  { id: 'bank_account', label: 'Bank account numbers', desc: 'Labelled 9–18 digit bank accounts' },
  { id: 'ifsc', label: 'Indian IFSC codes', desc: '11-character bank branch IFSC' },
  { id: 'upi', label: 'UPI IDs', desc: 'Virtual payment addresses (handle@bank)' },
  { id: 'phone', label: 'Phone numbers', desc: 'Indian mobile numbers (+91 / 10-digit)' },
  { id: 'email', label: 'Email addresses', desc: 'Standard email formats' },
  { id: 'voter_id', label: 'Voter ID (EPIC)', desc: '3-letter + 7-digit EPIC format' },
  { id: 'dob', label: 'Dates of birth', desc: 'Labelled DOB values' },
  { id: 'employee_id', label: 'Employee IDs', desc: 'Labelled staff/employee identifiers' },
  { id: 'person_name', label: 'Person names (labelled)', desc: 'Names following explicit Name labels' },
  { id: 'address', label: 'Personal addresses', desc: 'Labelled street/home addresses' },
  { id: 'medical_id', label: 'Medical record IDs', desc: 'Labelled MRN / Patient IDs' },
  { id: 'insurance_id', label: 'Insurance policy IDs', desc: 'Labelled policy identifiers' },
  { id: 'salary', label: 'Salary information', desc: 'Labelled compensation figures' },
  { id: 'ipv4', label: 'IPv4 addresses', desc: 'Dotted-quad IP candidates' },
  { id: 'high_entropy', label: 'High-entropy secrets', desc: 'Calibrated Shannon entropy >= 3.6 tokens' }
];

let currentSettings = { mode: 'balanced', responseMode: 'masked', rules: {}, customRules: [] };

function injectExtraSections() {
  const saveBtn = document.getElementById('save');
  if (!saveBtn || document.getElementById('ppf-response-panel')) return;

  const respPanel = document.createElement('section');
  respPanel.id = 'ppf-response-panel';
  respPanel.className = 'panel';
  respPanel.innerHTML = `
    <h2>AI response recovery</h2>
    <p class="hint">Choose how placeholders in recognised AI assistant replies are displayed locally.</p>
    <label class="mode"><input type="radio" name="responseMode" value="masked"><span><b>Masked with Reveal/Hide (Recommended)</b><small>Show masked values (••••••••34) with per-value Reveal/Hide buttons.</small></span></label>
    <label class="mode"><input type="radio" name="responseMode" value="auto_personal"><span><b>Auto-restore personal details</b><small>Automatically recover personal details (phone, name, email, address) locally while keeping credentials masked.</small></span></label>
  `;

  const customPanel = document.createElement('section');
  customPanel.className = 'panel';
  customPanel.innerHTML = `
    <h2>Custom detection rules</h2>
    <p class="hint">Add local regex patterns (e.g. internal project codes like <code>PROJ-\\d{4}</code>).</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0">
      <input id="crName" placeholder="Rule name" style="flex:1;min-width:130px;padding:8px;border-radius:8px;border:1px solid #283b57;background:#08101d;color:#e6edf7">
      <input id="crPattern" placeholder="Regex pattern" style="flex:2;min-width:180px;padding:8px;border-radius:8px;border:1px solid #283b57;background:#08101d;color:#e6edf7">
      <button type="button" id="crAdd" class="save" style="padding:8px 14px">Add rule</button>
    </div>
    <div id="customRulesList"></div>
  `;

  saveBtn.parentNode.insertBefore(respPanel, saveBtn);
  saveBtn.parentNode.insertBefore(customPanel, saveBtn);

  document.getElementById('crAdd').addEventListener('click', () => {
    const name = document.getElementById('crName').value.trim();
    const pattern = document.getElementById('crPattern').value.trim();
    if (!name || !pattern) return;
    try {
      new RegExp(pattern, 'g');
    } catch (_) {
      document.getElementById('status').textContent = 'Invalid regular expression.';
      return;
    }
    currentSettings.customRules = currentSettings.customRules || [];
    currentSettings.customRules.push({
      id: `custom_${Date.now()}`,
      name,
      category: name,
      pattern,
      severity: 'high',
      enabled: true
    });
    document.getElementById('crName').value = '';
    document.getElementById('crPattern').value = '';
    renderCustomRules();
  });
}

function renderCustomRules() {
  const list = document.getElementById('customRulesList');
  if (!list) return;
  const rules = currentSettings.customRules || [];
  if (!rules.length) {
    list.innerHTML = '<p class="hint">No custom rules added.</p>';
    return;
  }
  list.innerHTML = '';
  rules.forEach((cr, idx) => {
    const row = document.createElement('div');
    row.className = 'rule';
    row.innerHTML = `<div><b>${cr.name}</b><small>/${cr.pattern}/g</small></div>`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = 'Remove';
    rm.style.cssText = 'background:#38161b;color:#fecaca;border:1px solid #7f1d1d;border-radius:7px;padding:5px 10px;cursor:pointer';
    rm.addEventListener('click', () => {
      currentSettings.customRules.splice(idx, 1);
      renderCustomRules();
    });
    row.appendChild(rm);
    list.appendChild(row);
  });
}

function renderRules() {
  const container = document.getElementById('rules');
  if (!container) return;
  container.innerHTML = '';
  for (const r of RULE_LIST) {
    const label = document.createElement('label');
    label.className = 'rule';
    const enabled = currentSettings.rules[r.id] !== false;
    label.innerHTML = `<span><b>${r.label}</b><small>${r.desc}</small></span><input type="checkbox" data-rule="${r.id}" ${enabled ? 'checked' : ''}>`;
    container.appendChild(label);
  }
}

function load() {
  injectExtraSections();
  chrome.runtime.sendMessage({ type: 'PPF_GET_STATE' }, (resp) => {
    if (resp && resp.ok && resp.settings) {
      currentSettings = Object.assign({ mode: 'balanced', responseMode: 'masked', rules: {}, customRules: [] }, resp.settings);
    }
    const modeRadio = document.querySelector(`input[name="mode"][value="${currentSettings.mode}"]`);
    if (modeRadio) modeRadio.checked = true;
    const respRadio = document.querySelector(`input[name="responseMode"][value="${currentSettings.responseMode || 'masked'}"]`);
    if (respRadio) respRadio.checked = true;
    renderRules();
    renderCustomRules();
  });
}

document.getElementById('save')?.addEventListener('click', () => {
  const modeEl = document.querySelector('input[name="mode"]:checked');
  const respEl = document.querySelector('input[name="responseMode"]:checked');
  const rules = {};
  document.querySelectorAll('input[data-rule]').forEach(cb => {
    rules[cb.getAttribute('data-rule')] = cb.checked;
  });

  currentSettings.mode = modeEl ? modeEl.value : 'balanced';
  currentSettings.responseMode = respEl ? respEl.value : 'masked';
  currentSettings.rules = rules;

  chrome.runtime.sendMessage({ type: 'PPF_SET_SETTINGS', settings: currentSettings }, (resp) => {
    const status = document.getElementById('status');
    if (status) {
      status.textContent = resp && resp.ok ? 'Settings saved locally.' : 'Failed to save settings.';
      setTimeout(() => { status.textContent = ''; }, 2500);
    }
  });
});

document.addEventListener('DOMContentLoaded', load);