// 0.80: a short list from Playwright's JSON report — each test, its result and the first lines of its error — so
// a long run (every end-to-end test on GitHub's Mac, .github/workflows/apple.yml) reads at a glance:
//   node scripts/summarize-e2e.mjs <report.json> [summary.json]
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input) throw new Error('Usage: summarize-e2e.mjs <report.json> [summary.json]');
const report = JSON.parse(readFileSync(input, 'utf8'));
const rows = [];
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'); // the terminal colours in messages
const walk = (suite) => {
  for (const inner of suite.suites ?? []) walk(inner);
  for (const spec of suite.specs ?? [])
    for (const run of spec.tests) {
      const last = run.results.at(-1) ?? {};
      rows.push({
        file: spec.file,
        title: spec.title,
        status: run.status === 'skipped' ? 'skipped' : (last.status ?? 'not run'),
        seconds: Math.round((last.duration ?? 0) / 1000),
        error: (last.error?.message ?? '')
          .replace(COLOURS, '')
          .split('\n')
          .slice(0, 4)
          .join(' ')
          .slice(0, 500),
      });
    }
};
for (const suite of report.suites ?? []) walk(suite);
if (output) writeFileSync(output, JSON.stringify(rows, null, 1));
const counts = {};
for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
console.log(JSON.stringify(counts));
for (const row of rows.filter((item) => !['passed', 'skipped'].includes(item.status)))
  console.log(`${row.status}  ${row.file} › ${row.title}\n    ${row.error}`);
