import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// An upload to Google Play without changes_not_sent_for_review sends every
// saved change on the app for public review, and fastlane retries without it
// unless rescue_changes_not_sent_for_review is off. Every path needs both.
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

describe('Google Play uploads never submit for review', () => {
  it('finds the upload paths it is meant to guard', () => {
    expect(files.filter((f) => uploads(code(f)) > 0)).toHaveLength(3);
  });

  it.each(files.filter((f) => uploads(code(f)) > 0))('%s holds changes back and never retries without the flag', (file) => {
    const text = code(file);
    const n = uploads(text);
    expect(count(text, /(?<!rescue_)changes_not_sent_for_review[:\s]+true\b/g)).toBe(n);
    expect(count(text, /rescue_changes_not_sent_for_review[:\s]+false\b/g)).toBe(n);
  });
});
