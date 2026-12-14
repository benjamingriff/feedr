// Run from the repo root with two commits, e.g. node scripts/release-impact.mjs HEAD^1 HEAD.
// Show evidence for the reviewer. The separate Native fingerprint job checks the iOS runtime.
import { execFileSync } from 'node:child_process';

const [base, head] = process.argv.slice(2);
if (!base || !head) throw new Error('Expected base and head revisions');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const files = git('diff', '--no-renames', '--name-only', '-z', '--end-of-options', base, head, '--').split('\0');
const touches = (pattern) => files.some((file) => pattern.test(file));
const notes = [];

if (touches(/^apps\/api\/migrations\//)) notes.push('Database migrations changed. Check existing data and recovery.');

if (touches(/^apps\/api\/src\/app\.ts$/)) {
  // Compare literal Hono declarations, so editing a handler alone doesn't look like a removal.
  function routes(ref) {
    const path = 'apps/api/src/app.ts';
    if (!git('ls-tree', '--name-only', '--end-of-options', ref, '--', path)) return new Set();
    const source = git('show', '--end-of-options', `${ref}:${path}`);
    const calls = source.matchAll(/^app\.(get|post|put|patch|delete|all)\(\s*['"]([/:.\w-]+)['"]/gm);
    return new Set(Array.from(calls, ([, method, path]) => `${method.toUpperCase()} ${path}`));
  }
  const current = routes(head);
  for (const route of routes(base)) {
    if (!current.has(route)) notes.push(`Removed the \`${route}\` declaration. Check installed clients.`);
  }
}
if (touches(/^apps\/api\/src\/(app|service|mcp)\.ts$|^packages\/core\/src\/(types|schemas)\.ts$/))
  notes.push('API or shared definitions changed. Check the released app and MCP callers.');
if (touches(/^apps\/api\/src\/(auth|account)\.ts$|^apps\/mobile\/src\/(store|connect|app\/account\/.*)\.tsx$/))
  notes.push('Account or sign-in files changed. Check access and account transitions.');
if (touches(/^packages\/core\/src\/(dishup|portions|nutrition|shopping|units)\.ts$/))
  notes.push('Calculation files changed. Check totals, rounding and units.');
if (touches(/^\.github\/workflows\/|^Dockerfile$|^scripts\/deploy-|^apps\/mobile\/eas\.json$/))
  notes.push('CI or deployment configuration changed. Check permissions and release behaviour.');

console.log('## Release impact\n');
console.log('Advisory only. Check the diff and Native fingerprint result before merging.\n');
console.log(notes.length ? notes.map((note) => `- ${note}`).join('\n') : 'No matching review hints.');
