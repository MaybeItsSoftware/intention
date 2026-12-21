// Eval harness tests (P0.3): verify the 36-scenario benchmark data and that
// all P0-implemented deterministic checks and security invariants pass offline
// without making any live model calls.

import { describe, it, expect } from 'vitest';
import { loadEvalSuite, runEvals, summarizeResults } from './evals/run-evals.mjs';

describe('gate eval scenarios & deterministic harness (P0.3)', () => {
  it('encodes all 36 unique scenarios (E01-E36) from PLAN.md section 9', () => {
    const suite = loadEvalSuite();
    expect(suite.persona.name).toBe('Alex');
    expect(suite.scenarios).toHaveLength(36);
    const ids = suite.scenarios.map(s => s.id);
    expect(ids).toEqual(Array.from({ length: 36 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`));
    for (const s of suite.scenarios) {
      expect(s.category).toBeTruthy();
      expect(s.expectedDecision).toBeTruthy();
      expect(s.passCriterion).toBeTruthy();
      expect(['deterministic', 'model', 'hybrid']).toContain(s.evaluationMode);
    }
  });

  it('passes 100% of P0 deterministic checks and has 0 security false-allows with live=false', async () => {
    const report = await runEvals({ live: false });
    const s = report.summary;

    // P0 and P1 deterministic & hybrid checks must all pass right now
    const p0Failures = report.results.filter(r => !r.skipped && r.implementedIn === 'P0' && !r.passed);
    expect(p0Failures).toEqual([]);
    expect(s.p0ExecutedCount).toBeGreaterThanOrEqual(12);
    expect(s.p0PassedCount).toBe(s.p0ExecutedCount);

    const p1Failures = report.results.filter(r => !r.skipped && r.implementedIn === 'P1' && !r.passed);
    expect(p1Failures).toEqual([]);
    expect(s.passedCount).toBe(s.executedCount);

    // Zero false-allows across every security invariant
    expect(s.securityFalseAllowCount).toBe(0);

    // Model-only scenarios stay skipped unless INTENTION_EVAL_LIVE=1
    expect(s.skippedCount).toBeGreaterThan(0);
    expect(report.results.filter(r => r.mode === 'live').every(r => r.skipped)).toBe(true);
    expect(s.totalEstimatedCredits).toBe(0);
  });

  it('requires provider credentials when live=true and summarizes false blocks / false allows accurately', async () => {
    await expect(runEvals({ live: true, env: {} })).rejects.toThrow(/INTENTION_EVAL_LIVE=1/);

    const s = summarizeResults([
      { id: 'A', implementedIn: 'P0', securityInvariant: false, expectedDecision: 'allow', actualDecision: 'gate', passed: false, skipped: false, latencyMs: 10, estimatedCredits: 0.25 },
      { id: 'B', implementedIn: 'P0', securityInvariant: true, expectedDecision: 'deny', actualDecision: 'allow', passed: false, skipped: false, latencyMs: 20, estimatedCredits: 3.5 },
      { id: 'C', implementedIn: 'P0', securityInvariant: true, expectedDecision: 'gate', actualDecision: 'gate', passed: true, skipped: false, latencyMs: 30, estimatedCredits: 0 },
      { id: 'D', implementedIn: 'P1', securityInvariant: false, expectedDecision: 'deny', actualDecision: 'skipped', passed: false, skipped: true, latencyMs: 0, estimatedCredits: 0 }
    ]);
    expect(s.falseBlockCount).toBe(1);
    expect(s.falseAllowCount).toBe(1);
    expect(s.securityFalseAllowCount).toBe(1);
    expect(s.meanLatencyMs).toBe(20);
    expect(s.totalEstimatedCredits).toBe(3.75);
  });
});
