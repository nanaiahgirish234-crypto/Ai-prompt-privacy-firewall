'use strict';

const assert = require('assert');
const D = require('../detector');
const R = require('../redactor');

module.exports = async function run() {
  // 1. Reversible redaction with duplicate reuse
  const prompt = 'Use key sk-test1234567890abcdef and email alice@example.com. Confirm sk-test1234567890abcdef works.';
  const findings = D.detect(prompt);
  const { text: sanitized, mapping } = R.redact(prompt, findings, 'S1');

  assert(!sanitized.includes('sk-test1234567890abcdef'), 'API key must be removed');
  assert(!sanitized.includes('alice@example.com'), 'Email must be removed');
  assert(sanitized.includes('[PPF_'), 'Sanitized text must use [PPF_ placeholders');
  assert.strictEqual(mapping.length, 2, 'Duplicate secret should reuse same placeholder');

  // 2. Full restoration round-trip
  const restored = R.restore(sanitized, mapping, { revealCredentials: true });
  assert.strictEqual(restored, prompt, 'Full restore should exactly match original prompt');

  // 3. Partial restoration (credentials remain masked)
  const personalOnly = R.restore(sanitized, mapping, { revealCredentials: false });
  assert(personalOnly.includes('alice@example.com'), 'Email should restore when revealCredentials=false');
  assert(!personalOnly.includes('sk-test1234567890abcdef'), 'API key must remain masked when revealCredentials=false');

  // 4. Collision avoidance across sequential redactions
  const secondPrompt = `${sanitized}\nBackup email: bob@example.com`;
  const secondFindings = D.detect(secondPrompt);
  const secondRes = R.redact(secondPrompt, secondFindings, 'S1');
  const allPlaceholders = [...mapping, ...secondRes.mapping].map(m => m.placeholder);
  assert.strictEqual(new Set(allPlaceholders).size, allPlaceholders.length, 'Placeholders must never collide');

  // 5. Special '$' characters in secrets must not corrupt String replacement
  const dollarPrompt = 'password=pa$$1$2$word';
  const dollarFindings = D.detect(dollarPrompt);
  const dollarRed = R.redact(dollarPrompt, dollarFindings, 'D1');
  assert.strictEqual(R.restore(dollarRed.text, dollarRed.mapping), dollarPrompt);
};