import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// App Store Connect warned (ITMS-90725, Dec 2026) that iOS builds were made
// with the iOS 26.2 SDK; from April 2027 uploads need the iOS 27 SDK. GitHub's
// macos-15/macos-26 images stop at Xcode 26.x, and Xcode 27 is only on the
// `xcode-27` runner. Every workflow job that selects Xcode must run there and
// keep the SDK guard step, so a 26.x build can't slip back in.
const WORKFLOWS = new URL('../.github/workflows/', import.meta.url);

function xcodeJobs() {
  const jobs = [];
  for (const name of readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f))) {
    const text = readFileSync(new URL(name, WORKFLOWS), 'utf8');
    // Split into jobs on two-space-indented "  <id>:" lines under "jobs:".
    const body = text.slice(text.indexOf('\njobs:') + 1);
    const parts = body.split(/\n(?=  [A-Za-z0-9_-]+:\s*$)/m).slice(1);
    for (const job of parts) {
      if (!job.includes('setup-xcode')) continue;
      jobs.push({
        id: `${name}:${job.trim().split(':')[0]}`,
        runsOn: (job.match(/^\s{4}runs-on:\s*(\S+)/m) || [])[1],
        guarded: /xcrun --sdk iphoneos --show-sdk-version/.test(job)
          && /-lt 27/.test(job),
      });
    }
  }
  return jobs;
}

describe('Xcode jobs build with the iOS 27 SDK', () => {
  const jobs = xcodeJobs();

  it('finds the Xcode jobs', () => {
    expect(jobs.length).toBeGreaterThan(0);
  });

  it.each(jobs.map((j) => [j.id, j]))('%s runs on xcode-27', (_id, job) => {
    expect(job.runsOn).toBe('xcode-27');
  });

  it.each(jobs.map((j) => [j.id, j]))('%s keeps the iOS SDK >= 27 guard', (_id, job) => {
    expect(job.guarded).toBe(true);
  });
});
