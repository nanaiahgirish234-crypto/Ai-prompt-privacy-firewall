'use strict';

const tests = [
  { name: 'detector.test.js', fn: require('./detector.test') },
  { name: 'redactor.test.js', fn: require('./redactor.test') },
  { name: 'responseView.test.js', fn: require('./responseView.test') },
  { name: 'background.test.js', fn: require('./background.test') }
];

(async function main() {
  let failed = 0;
  for (const t of tests) {
    try {
      console.log(`\n=== Running ${t.name} ===`);
      await t.fn();
      console.log(`PASS: ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL: ${t.name}`);
      console.error(err && err.stack ? err.stack : err);
    }
  }
  console.log(`\nSummary: ${tests.length - failed}/${tests.length} suites passed.`);
  process.exit(failed ? 1 : 0);
})();