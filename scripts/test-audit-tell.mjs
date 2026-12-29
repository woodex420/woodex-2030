#!/usr/bin/env node
/**
 * Tries scripts/audit-tell.sh, which tells of a failed audit of the packages by an issue (master list T-071,
 * defect D-087): what it writes to GitHub in each case, and that it writes nothing in the others.
 *
 * No network is used. A stand-in for `gh` is put in front on the PATH: it keeps the issues in a file, writes down
 * every call, and can be told to refuse one kind of call. The one question the script asks with a filter
 * ("the open issue of this title") is answered only when the filter is word for word the one this test knows, so
 * a changed filter fails here and is not taken for "no issue is open".
 *
 * The script runs for real only when an audit failed on main, which is rare, and a fault in it would be silent:
 * that is why it is tried on every push.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts/audit-tell.sh');
const REAL = 'The audit of the packages failed';
const PROOF = 'Proof: a failed audit of the packages opens an issue';
const RUN_URL = 'https://github.test/owner/name/actions/runs/42';
const work = mkdtempSync(join(tmpdir(), 'audit-tell-'));
let checks = 0;
const ok = (name) => { checks += 1; console.log(`  ok    ${name}`); };

// --- the stand-in for gh --------------------------------------------------------------------------------------------
const bin = join(work, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const state = process.env.GH_STUB_STATE, calls = process.env.GH_STUB_CALLS;
const args = process.argv.slice(2);
const issues = JSON.parse(fs.readFileSync(state, 'utf8'));
const flag = (name) => { const at = args.indexOf(name); return at === -1 ? undefined : args[at + 1]; };
const kind = args.slice(0, 2).join(' ');
const record = (more) => fs.appendFileSync(calls, JSON.stringify({ kind, ...more }) + '\\n');
const refuse = (process.env.GH_STUB_REFUSE || '').split(',');
if (refuse.includes(kind)) { record({ refused: true }); console.error('HTTP 403: Resource not accessible by integration'); process.exit(1); }
if (args[2] !== undefined && kind !== 'issue list' && kind !== 'issue create' && !/^[0-9]+$/.test(args[2])) { console.error('stand-in: not an issue number: ' + args[2]); process.exit(2); }
if (flag('--repo') !== 'owner/name') { console.error('stand-in: the repository was not named'); process.exit(2); }
if (kind === 'issue list') {
  const filter = flag('--jq') || '';
  const asked = /^map\\(select\\(\\.title == "([^"]*)"\\)\\) \\| \\.\\[0\\]\\.number \\/\\/ empty$/.exec(filter);
  if (!asked || flag('--state') !== 'open' || flag('--json') !== 'number,title') { console.error('stand-in: a question it does not know: ' + args.join(' ')); process.exit(2); }
  record({ title: asked[1] });
  const found = issues.find((issue) => issue.open && issue.title === asked[1]);
  if (found) console.log(found.number);
} else if (kind === 'issue create') {
  const number = Math.max(0, ...issues.map((issue) => issue.number)) + 1;
  const body = fs.readFileSync(flag('--body-file'), 'utf8');
  issues.push({ number, title: flag('--title'), open: true, body, comments: [] });
  record({ number, title: flag('--title'), body });
  console.log('https://github.test/owner/name/issues/' + number);
} else if (kind === 'issue comment') {
  const issue = issues.find((one) => one.number === Number(args[2]));
  const body = fs.readFileSync(flag('--body-file'), 'utf8');
  issue.comments.push(body);
  record({ number: issue.number, body });
  console.log('https://github.test/owner/name/issues/' + issue.number + '#issuecomment-1');
} else if (kind === 'issue close') {
  const issue = issues.find((one) => one.number === Number(args[2]));
  issue.open = false; issue.comments.push(flag('--comment'));
  record({ number: issue.number, comment: flag('--comment') });
  console.log('✓ Closed issue #' + issue.number);
} else { console.error('stand-in: a call it does not know: ' + args.join(' ')); process.exit(2); }
fs.writeFileSync(state, JSON.stringify(issues));
`);
chmodSync(join(bin, 'gh'), 0o755);

let number = 0;
/** Runs the script once: with these issues on GitHub, these results of the two audits, and these settings. */
const tell = ({ issues = [], npm = 'success', composer = 'success', onMain = 'yes', pretended = 'no', refuse = '', env = {} }) => {
  number += 1;
  const state = join(work, `issues-${number}.json`);
  const calls = join(work, `calls-${number}.jsonl`);
  writeFileSync(state, JSON.stringify(issues.map((issue) => ({ open: true, body: '', comments: [], ...issue }))));
  writeFileSync(calls, '');
  const result = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`, HOME: work, TMPDIR: work,
      NPM: npm, COMPOSER: composer, ON_MAIN: onMain, PRETENDED: pretended, RUN_URL, GITHUB_REPOSITORY: 'owner/name',
      GH_TOKEN: 'not-a-token', GH_STUB_STATE: state, GH_STUB_CALLS: calls, GH_STUB_REFUSE: refuse, ...env,
    },
  });
  const made = readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return {
    code: result.status, out: result.stdout, err: result.stderr,
    calls: made, writes: made.filter((call) => call.kind !== 'issue list'),
    issues: JSON.parse(readFileSync(state, 'utf8')),
  };
};
const kinds = (run) => run.writes.map((call) => call.kind);

// --- a failure on main ------------------------------------------------------------------------------------------------
{
  const run = tell({ npm: 'failure' });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(kinds(run), ['issue create']);
  const [made] = run.writes;
  assert.equal(made.title, REAL);
  assert.match(made.body, /^The check of the packages for known security advisories failed on \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/m);
  assert.match(made.body, /^- npm, the shop, its API and the scripts: failure$/m);
  assert.match(made.body, /^- Composer, the Laravel admin: success$/m);
  assert.ok(made.body.includes(`Run: ${RUN_URL}`), 'the issue does not name the run');
  assert.ok(made.body.includes('docs/woodex-os/acceptance/advisories.json') && made.body.includes('composer-update.yml'), 'the issue does not say how it is cured');
  assert.equal(run.issues.find((issue) => issue.number === made.number).open, true, 'a real failure must stay open');
  assert.match(run.out, /::notice title=An issue carries this result::#1 — The audit of the packages failed \(opened\)/);
  ok('npm failed on main, no issue open: one issue is opened, names both results, the run and the cure, and stays open');
}
{
  const run = tell({ composer: 'failure', issues: [{ number: 7, title: REAL }, { number: 8, title: 'The live check failed' }] });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(kinds(run), ['issue comment']);
  assert.equal(run.writes[0].number, 7);
  assert.match(run.writes[0].body, /^- Composer, the Laravel admin: failure$/m);
  assert.equal(run.issues.length, 2, 'a second issue was opened');
  assert.equal(run.issues.find((issue) => issue.number === 7).open, true);
  assert.equal(run.issues.find((issue) => issue.number === 8).comments.length, 0, 'the issue of another check was written to');
  ok('Composer failed on main, the issue is open already: it is added to, no second one is opened, another check\'s issue is left alone');
}
{
  const run = tell({ npm: 'failure', composer: 'failure', issues: [{ number: 3, title: REAL, open: false }] });
  assert.deepEqual(kinds(run), ['issue create']);
  assert.equal(run.writes[0].number, 4);
  assert.match(run.writes[0].body, /npm, the shop, its API and the scripts: failure[\s\S]*Composer, the Laravel admin: failure/);
  ok('both failed, and the issue of an earlier time is closed: a new one is opened, the closed one is not written to');
}
{
  const run = tell({ npm: 'failure', composer: 'cancelled' });
  assert.deepEqual(kinds(run), ['issue create']);
  ok('one failed and the other was cancelled: it is still a failure, and an issue is opened');
}

// --- a pass on main ---------------------------------------------------------------------------------------------------
{
  const run = tell({ issues: [{ number: 7, title: REAL }] });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(kinds(run), ['issue close']);
  assert.equal(run.writes[0].number, 7);
  assert.ok(run.writes[0].comment.includes('Both audits pass again on main') && run.writes[0].comment.includes(RUN_URL));
  assert.equal(run.issues[0].open, false);
  assert.match(run.out, /::notice title=The issue is closed::#7/);
  ok('both pass on main and the issue is open: it is closed, with the run that passed');
}
{
  const run = tell({ issues: [{ number: 8, title: 'The live check failed' }] });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(kinds(run), []);
  assert.equal(run.issues[0].open, true);
  assert.match(run.out, /::notice title=Nothing to tell::both audits pass, and no issue was open/);
  ok('both pass on main and no issue of the audit is open: nothing is written, and another check\'s issue stays open');
}

// --- neither a failure nor a pass -------------------------------------------------------------------------------------
for (const [npm, composer] of [['cancelled', 'success'], ['success', 'skipped'], ['cancelled', 'cancelled']]) {
  const run = tell({ npm, composer, issues: [{ number: 7, title: REAL }] });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(kinds(run), [], `${npm}/${composer} wrote to GitHub`);
  assert.equal(run.issues[0].open, true, `${npm}/${composer} closed the open issue`);
  assert.match(run.out, /::notice title=Nothing to tell::npm: /);
}
ok('an audit that was cancelled or skipped is neither: nothing is written, and an open issue stays open (three cases)');

// --- not on main ------------------------------------------------------------------------------------------------------
{
  const run = tell({ npm: 'failure', composer: 'failure', onMain: 'no' });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(run.calls, [], 'a working branch asked GitHub');
  assert.match(run.out, /::notice title=Not on main::/);
  ok('a failure on a working branch: no issue, and GitHub is not asked at all');
}
{
  const run = tell({ onMain: 'no', issues: [{ number: 7, title: REAL }] });
  assert.deepEqual(run.calls, []);
  assert.equal(run.issues[0].open, true);
  ok('a pass on a working branch does not close the issue that main opened');
}
{
  const run = tell({ npm: 'failure', env: { ON_MAIN: '' } });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(run.calls, []);
  ok('a run that does not say whether it is on main is taken for a working branch');
}

// --- the proof --------------------------------------------------------------------------------------------------------
{
  const run = tell({ onMain: 'no', pretended: 'yes' });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(kinds(run), ['issue create', 'issue close']);
  assert.equal(run.writes[0].title, PROOF);
  assert.match(run.writes[0].body, /^This issue was asked for on purpose on \d{4}-\d\d-\d\d \d\d:\d\d UTC, to prove that a failed audit of the packages opens one\./);
  assert.ok(run.writes[0].body.includes(`Run: ${RUN_URL}`));
  assert.equal(run.writes[1].number, run.writes[0].number);
  assert.ok(run.writes[1].comment.includes('this was a proof'));
  assert.equal(run.issues[0].open, false, 'the proof was left open');
  ok('asked for on purpose, on a working branch: an issue of its own title is opened, says that it was asked for, and is closed by the same run');
}
{
  const run = tell({ onMain: 'no', pretended: 'yes', issues: [{ number: 5, title: PROOF }, { number: 7, title: REAL }] });
  assert.deepEqual(kinds(run), ['issue comment', 'issue close']);
  assert.deepEqual(run.writes.map((call) => call.number), [5, 5]);
  assert.equal(run.issues.find((issue) => issue.number === 7).open, true);
  assert.equal(run.issues.find((issue) => issue.number === 7).comments.length, 0);
  ok('a proof that an earlier run left open is added to and closed; the real issue is not touched by a proof on a branch');
}
{
  const run = tell({ npm: 'failure', pretended: 'yes' });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(run.writes.map((call) => [call.kind, call.title ?? call.number]), [['issue create', REAL], ['issue create', PROOF], ['issue close', 2]]);
  assert.equal(run.issues.find((issue) => issue.title === REAL).open, true);
  assert.equal(run.issues.find((issue) => issue.title === PROOF).open, false);
  ok('a proof on main while an audit really fails: the real issue is opened and stays open, the proof is opened and closed');
}
{
  const run = tell({ pretended: 'yes', issues: [{ number: 7, title: REAL }] });
  assert.deepEqual(run.writes.map((call) => [call.kind, call.number]), [['issue close', 7], ['issue create', 8], ['issue close', 8]]);
  ok('a proof on main while both audits pass: the real issue is closed as on any pass, and the proof is opened and closed');
}

// --- GitHub refuses ---------------------------------------------------------------------------------------------------
for (const [refuse, given, what, notClaimed] of [
  ['issue list', { npm: 'failure' }, 'the question which issue is open', /::notice title=(An issue carries this result|The issue is closed)/],
  ['issue create', { npm: 'failure' }, 'a new issue', /::notice title=An issue carries this result/],
  ['issue comment', { npm: 'failure', issues: [{ number: 7, title: REAL }] }, 'a line added to the open issue', /::notice title=An issue carries this result/],
  ['issue close', { issues: [{ number: 7, title: REAL }] }, 'the closing of the issue', /::notice title=The issue is closed/],
]) {
  const run = tell({ ...given, refuse });
  assert.notEqual(run.code, 0, `GitHub refused ${what} and the script ended well`);
  assert.ok(run.err.includes('HTTP 403'), `GitHub refused ${what} and its answer is not in the output`);
  assert.doesNotMatch(run.out, notClaimed, `GitHub refused ${what} and the script says it was done`);
}
{
  // A proof that could be opened and not closed: the run fails, and the issue that is left says what it is.
  const run = tell({ onMain: 'no', pretended: 'yes', refuse: 'issue close' });
  assert.notEqual(run.code, 0, 'GitHub refused the closing of a proof and the script ended well');
  assert.ok(run.err.includes('HTTP 403'));
  assert.deepEqual(run.issues.map((issue) => [issue.title, issue.open]), [[PROOF, true]]);
  assert.ok(run.issues[0].body.includes('asked for on purpose'));
}
ok('GitHub refuses a call: the script fails, shows the refusal and claims nothing (five cases)');

// --- what it must be given --------------------------------------------------------------------------------------------
for (const missing of ['NPM', 'COMPOSER', 'RUN_URL', 'GITHUB_REPOSITORY']) {
  const run = tell({ npm: 'failure', env: { [missing]: '' } });
  assert.notEqual(run.code, 0, `without ${missing} the script ended well`);
  assert.deepEqual(run.writes, [], `without ${missing} the script wrote to GitHub`);
}
ok('without a result, the run\'s page or the repository\'s name it stops before it writes anything (four cases)');

// --- the workflow hands it what it reads ------------------------------------------------------------------------------
{
  const workflow = readFileSync(join(ROOT, '.github/workflows/audit.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  tell:\n'));
  assert.ok(job.length > 10 && workflow.includes('\n  tell:\n'), 'audit.yml has no job "tell"');
  assert.match(job, /\n    needs: \[npm, composer\]\n/, 'the job does not wait for both audits');
  assert.match(job, /\n    if: \$\{\{ always\(\) && \(github\.ref == 'refs\/heads\/main' \|\| inputs\.pretend_failure == true\) \}\}\n/, 'the job does not run after a failure, or runs for a working branch');
  assert.match(job, /\n      issues: write\n/, 'the job may not write an issue');
  for (const [name, value] of [
    ['GH_TOKEN', '${{ github.token }}'], ['NPM', '${{ needs.npm.result }}'], ['COMPOSER', '${{ needs.composer.result }}'],
    ['ON_MAIN', "${{ github.ref == 'refs/heads/main' && 'yes' || 'no' }}"], ['PRETENDED', "${{ inputs.pretend_failure == true && 'yes' || 'no' }}"],
    ['RUN_URL', '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}'],
  ]) assert.ok(job.includes(`\n          ${name}: ${value}\n`), `the job does not hand ${name} to the script as ${value}`);
  assert.match(job, /\n        run: bash scripts\/audit-tell\.sh\n/, 'the job does not run the script');
  assert.match(job, /sparse-checkout: scripts\/audit-tell\.sh\n/, 'the job does not fetch the script');
  assert.equal((workflow.match(/"scripts\/audit-tell\.sh"/g) ?? []).length, 2, 'a change of the script does not start the audit on a push and on a pull request');
  assert.ok(existsSync(SCRIPT));
  ok('audit.yml runs the script after both audits, on main or for a proof, with what it reads, and may write issues');
}

rmSync(work, { recursive: true, force: true });
console.log(`\n${checks} checks passed`);
