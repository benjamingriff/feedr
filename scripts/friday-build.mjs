import { appendFileSync } from 'node:fs';
import app from '../apps/mobile/app.json' with { type: 'json' };

const day = 86_400_000;

export function needsBuild(builds, now) {
  for (const build of builds) {
    if (['CANCELED', 'ERRORED'].includes(build.status)) continue;
    if (build.status !== 'FINISHED') return false;
    for (const submission of build.submissions) {
      if (['CANCELED', 'ERRORED'].includes(submission.status)) continue;
      if (submission.status !== 'FINISHED') return false;
      const upload = submission.appStoreConnectBuildUpload;
      const apple = upload?.appStoreConnectBuild;
      if (upload?.uploadState === 'FAILED' || ['FAILED', 'INVALID'].includes(apple?.processingState)) continue;
      if (upload && upload.uploadState !== 'COMPLETE') return false;
      if (apple && apple.processingState !== 'VALID') return false;
      // Older submissions may lack Apple metadata. EAS build expiration is for the artifact.
      const expiry = apple?.expirationDate
        ? Date.parse(apple.expirationDate)
        : Date.parse(upload?.uploadedDate ?? submission.completedAt) + 90 * day;
      if (!Number.isFinite(expiry)) throw new Error('Missing TestFlight expiry or submission date');
      if (expiry > now + 14 * day) return false;
    }
  }
  return true;
}

// eas build:list omits submissions. Use the same project and fingerprint filter with submission details.
async function matchingBuilds(hash) {
  const query = `query FridayBuilds($id: String!, $hash: String!, $offset: Int!) {
    app { byId(appId: $id) {
      builds(offset: $offset, limit: 50, filter: {platform: IOS, buildProfile: "production", fingerprintHash: $hash}) {
        id status
        submissions {
          status completedAt
          appStoreConnectBuildUpload { uploadState uploadedDate appStoreConnectBuild { processingState expirationDate } }
        }
      }
    } }
  }`;
  const builds = [];
  for (;;) {
    const variables = { id: app.expo.extra.eas.projectId, hash, offset: builds.length };
    const response = await fetch('https://api.expo.dev/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.EXPO_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) throw new Error(`EAS returned ${response.status}`);
    const { data, errors } = await response.json();
    if (errors?.length) throw new Error('Could not check EAS submissions');
    const page = data.app.byId.builds;
    builds.push(...page);
    if (page.length < 50) return builds;
  }
}

async function github(path) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  return response.json();
}

async function fridayBuild(hash) {
  const { GITHUB_SHA: sha, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = process.env;
  const builds = await matchingBuilds(hash);
  if (!needsBuild(builds, Date.now())) return 'A compatible build or submission is current or in progress.';

  const workflows = 'actions/workflows';
  const ci = await github(`${workflows}/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`);
  const run = ci.workflow_runs[0];
  if (run?.head_sha !== sha || run.status !== 'completed' || run.conclusion !== 'success') {
    return 'CI has not passed on this commit.';
  }

  // Require a single run created this Friday. A failed attempt may already have spent a build.
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const releases = await github(`${workflows}/release.yml/runs?event=schedule&created=${today}`);
  if (
    GITHUB_RUN_ATTEMPT !== '1' ||
    releases.total_count !== 1 ||
    String(releases.workflow_runs[0].id) !== GITHUB_RUN_ID
  ) {
    return 'Stale or duplicate Friday run.';
  }
  if ((await github('git/ref/heads/main')).object.sha !== sha) return 'main has moved.';
  if (now.getDay() !== 5 || now.getHours() < 22) return 'Outside Friday night in London.';

  // The release step uses the pre-build IDs for submission recovery. Empty stdout skips shipping.
  console.log(JSON.stringify(builds));
}

if (import.meta.main) {
  process.env.TZ = 'Europe/London';
  const skip = await fridayBuild(process.argv[2]);
  if (skip) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Skipped TestFlight. ${skip}\n`);
}
