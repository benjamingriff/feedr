// No default host, environment file, credentials or redirects.
const [origin, expected] = process.argv.slice(2);
const sha = /^[a-f0-9]{40}$/;
const url = URL.parse(origin);
if (
  !url ||
  !['http:', 'https:'].includes(url.protocol) ||
  url.username ||
  url.password ||
  url.pathname !== '/' ||
  url.search ||
  url.hash ||
  (expected !== undefined && !sha.test(expected)) ||
  process.argv.length > 4
) {
  console.error('Usage: node scripts/check-health.mjs <api-origin> [expected-full-sha]');
  process.exit(2);
}

try {
  const response = await fetch(new URL('/health', url), { signal: AbortSignal.timeout(5000), redirect: 'error' });
  const { ok, revision } = await response.json();
  if (response.status !== 200 || ok !== true) throw new Error();
  const actual = typeof revision === 'string' && sha.test(revision) ? revision : null;
  console.log('API ready, revision', actual ?? 'unknown');
  if (expected && expected !== actual) {
    console.error('Expected revision', expected);
    process.exitCode = 1;
  }
} catch {
  console.error('API unavailable or invalid health response');
  process.exitCode = 1;
}
