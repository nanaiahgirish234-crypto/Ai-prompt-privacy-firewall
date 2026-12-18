'use strict';

const assert = require('assert');
const D = require('../detector');

module.exports = async function run() {
  // 1. API keys, AWS, GitHub, JWT, DB URL, Private Key
  const secretsText = [
    'AWS: AKIAIOSFODNN7EXAMPLE',
    'GH: ghp_1234567890abcdef1234567890abcdef1234',
    'OpenAI: sk-test1234567890abcdef1234',
    'DB: postgres://admin:s3cr3tPass@db.internal:5432/prod',
    'password=MySuperSecretPassword!',
    'JWT: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890abcdef\n-----END RSA PRIVATE KEY-----'
  ].join('\n');

  const secFindings = D.detect(secretsText);
  const ruleIds = new Set(secFindings.map(f => f.ruleId));
  assert(ruleIds.has('aws_key'), 'Expected AWS key detection');
  assert(ruleIds.has('github_token'), 'Expected GitHub token detection');
  assert(ruleIds.has('api_token'), 'Expected API token detection');
  assert(ruleIds.has('db_url'), 'Expected DB URL detection');
  assert(ruleIds.has('password_assign'), 'Expected password assignment detection');
  assert(ruleIds.has('jwt'), 'Expected JWT detection');
  assert(ruleIds.has('private_key'), 'Expected private key detection');

  // Ensure findings are non-overlapping and sorted
  for (let i = 1; i < secFindings.length; i++) {
    assert(secFindings[i].start >= secFindings[i - 1].end, 'Findings must not overlap');
  }

  // 2. Indian PII: Aadhaar, PAN, IFSC, UPI, Phone
  const indianText = [
    'Aadhaar: 2345 6789 0123',
    'PAN: ABCDE1234F',
    'IFSC: HDFC0001234',
    'UPI: rahul.sharma@okicici',
    'Phone: +91 9876543210',
    'Email: rahul@company.com'
  ].join('\n');

  const inFindings = D.detect(indianText);
  const inRules = new Set(inFindings.map(f => f.ruleId));
  assert(inRules.has('aadhaar'), 'Expected Aadhaar detection');
  assert(inRules.has('pan'), 'Expected PAN detection');
  assert(inRules.has('ifsc'), 'Expected IFSC detection');
  assert(inRules.has('upi'), 'Expected UPI detection');
  assert(inRules.has('phone'), 'Expected phone detection');
  assert(inRules.has('email'), 'Expected email detection');

  // 3. Luhn check for payment card (valid vs invalid)
  const validCard = D.detect('Card: 4111 1111 1111 1111');
  assert(validCard.some(f => f.ruleId === 'card'), 'Valid Luhn card must be detected');
  const invalidCard = D.detect('Order ID: 4111 1111 1111 1112');
  assert(!invalidCard.some(f => f.ruleId === 'card'), 'Invalid Luhn number must not be flagged as card');

  // 4. High-entropy secret vs plain prose
  const entropyFindings = D.detect('token = X9kP2mQ8zL4vR7nW1yC6bT3fH5jD0sA');
  assert(entropyFindings.length >= 1, 'Expected high-entropy or password detection');
  const proseFindings = D.detect('Please summarize how authentication works in modern web apps.');
  assert.strictEqual(proseFindings.length, 0, 'Ordinary prose should have zero findings');

  // 5. Custom rule & rule toggling
  const customFindings = D.detect('Deploy ticket PROJ-4821 today', {
    rules: {},
    customRules: [{ id: 'proj', name: 'Project Code', pattern: 'PROJ-\\d{4}', severity: 'high', enabled: true }]
  });
  assert.strictEqual(customFindings.length, 1);
  assert.strictEqual(customFindings[0].value, 'PROJ-4821');

  const disabledEmail = D.detect('alice@example.com', { rules: { email: false } });
  assert.strictEqual(disabledEmail.length, 0, 'Disabled rule should not trigger');

  // 6. Risk scoring
  assert.strictEqual(D.calculateRiskScore([]).level, 'Safe');
  const critRisk = D.calculateRiskScore(secFindings);
  assert(critRisk.score >= 80 && critRisk.level === 'Critical', 'Multiple secrets should yield Critical risk');
};