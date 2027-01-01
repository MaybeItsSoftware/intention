import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// An upload to Google Play without changes_not_sent_for_review sends every
// saved change on the app for public review, and fastlane retries without it
// unless rescue_changes_not_sent_for_review is off. Every path asks for the
// flag. Only the internal-testing uploads may retry without it, because Play
// rejects the flag when it sends changes for review automatically (Managed
// publishing in the Play console holds them back from going public).
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const files = [
  ...readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(WORKFLOWS, f)),
  join(ROOT, 'Intention Android', 'fastlane', 'Fastfile'),
  join(ROOT, 'Intention Apple', 'fastlane', 'Fastfile')
];

const code = (file) => readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const count = (text, re) => (text.match(re) || []).length;
const uploads = (text) => count(text, /\bupload_to_play_store\b|\bfastlane supply\b/g);

const INTERNAL_ONLY = [
  join(WORKFLOWS, 'publish-android.yml'),
  join(ROOT, 'Intention Android', 'fastlane', 'Fastfile')
];

describe('Google Play uploads hold changes back from review', () => {
  it('finds the upload paths it is meant to guard', () => {
    expect(files.filter((f) => uploads(code(f)) > 0)).toHaveLength(3);
  });

  it.each(files.filter((f) => uploads(code(f)) > 0))('%s asks to hold changes back, retrying without only for internal testing', (file) => {
    const text = code(file);
    const n = uploads(text);
    expect(count(text, /(?<!rescue_)changes_not_sent_for_review[:\s]+true\b/g)).toBe(n);
    const retry = INTERNAL_ONLY.includes(file);
    expect(count(text, new RegExp(`rescue_changes_not_sent_for_review[:\\s]+${retry}\\b`, 'g'))).toBe(n);
    if (retry) {
      expect(count(text, /\btrack:\s*"?internal\b/g)).toBe(n);
    }
  });
});
