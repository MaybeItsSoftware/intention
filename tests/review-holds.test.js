// Regressions for loosenings found in the PR #19 review (each reproduced first).
import { describe, it, expect } from 'vitest';
import { loadTracking, loadBackground } from './load.js';

describe('tracking: waste pass ending is mis-attributed to a newer study pass', () => {
  it('waste minutes must stay waste when a study pass on same domain is open', async () => {
    const { ctx, chrome } = loadTracking();
    // tab A: ordinary (waste) pass; tab B: study pass, both on youtube.com
    await ctx.recordGrant('youtube.com', 10, 'scroll');
    await ctx.recordGrant('youtube.com', 60, 'lecture', { category: 'worthwhile' });
    // tab A pass ends: background passes session.category which is undefined for waste passes
    await ctx.recordSessionMinutes('youtube.com', 10, 'expired', Date.now() - 600000, undefined);
    const day = chrome.storage._store.dailyStats[ctx.dateKey()]['youtube.com'];
    expect(day.minutes).toBe(10);                
    expect(day.worthwhileMinutes || 0).toBe(0);  
  });
});

const live = (over = {}) => ({ id: 'f1', active: true, label: 'Focus', kind: 'timer', mode: 'allowlist',
  allowedDomains: ['docs.google.com'], startedAt: Date.now() - 60000, phase: 'work',
  phaseStartedAt: Date.now() - 60000, endsAt: Date.now() + 50 * 60000, durationMinutes: 51, completedWorkMinutes: 0, ...over });

describe('saveSettings focusSession guard', () => {
  it('cannot widen allowedDomains / flip allowlist->blocklist mid work phase', async () => {
    const { ctx, chrome } = loadBackground({ seed: { setupComplete: true, focusSession: live() } });
    await ctx.saveSettings({ focusSession: live({ mode: 'blocklist', allowedDomains: ['docs.google.com', 'youtube.com'] }) });
    const s = chrome.storage._store.focusSession;
    expect(s.mode).toBe('allowlist');                 
    expect(s.allowedDomains).not.toContain('youtube.com'); 
  });
  it('cannot skip remaining pomodoro rounds mid work phase', async () => {
    const p = live({ kind: 'pomodoro', mode: 'blocklist', workMinutes: 25, breakMinutes: 5, rounds: 4, currentRound: 1, endsAt: Date.now() + 20 * 60000 });
    const { ctx, chrome } = loadBackground({ seed: { setupComplete: true, focusSession: p } });
    await ctx.saveSettings({ focusSession: { ...p, rounds: 1 } });
    expect(chrome.storage._store.focusSession.rounds).toBe(4); 
  });
  it('break phase: focusSession:null ends the pomodoro with no early-exit history', async () => {
    const p = live({ kind: 'pomodoro', mode: 'blocklist', workMinutes: 25, breakMinutes: 5, rounds: 4, currentRound: 1, phase: 'break', endsAt: Date.now() + 4 * 60000 });
    const { ctx, chrome } = loadBackground({ seed: { setupComplete: true, focusSession: p } });
    await ctx.saveSettings({ focusSession: null });
    expect(chrome.storage._store.focusSession).not.toBeNull(); 
  });
});

describe('holdPlannedEventsDirection per-week cap', () => {
  it('a new event listed first bypasses the 3-per-week cap', async () => {
    const now = Date.now();
    const H = 3600000;
    const mk = (i) => ({ id: 'e' + i, title: 'Film ' + i, startAt: now + (4 + i) * H, endAt: now + (5 + i) * H, targets: ['netflix.com'], declaredAt: now - H, kind: 'leisure' });
    const stored = [mk(1), mk(2), mk(3)];
    const { ctx, chrome } = loadBackground({ seed: { setupComplete: true, plannedEvents: stored } });
    // control: addPlannedEvent refuses a 4th
    const r = await ctx.addPlannedEvent({ title: 'Fourth', startAt: now + 10 * H, endAt: now + 11 * H, targets: ['netflix.com'] });
    expect(r.error).toBeTruthy();
    await ctx.saveSettings({ plannedEvents: [{ title: 'Fourth', startAt: now + 10 * H, endAt: now + 11 * H, targets: ['netflix.com'] }, ...stored] });
    expect(chrome.storage._store.plannedEvents.length).toBe(3); 
  });
});

describe('focus session still starts through saveSettings when none is live', () => {
  it('no live session: a new one is accepted', async () => {
    const { ctx, chrome } = loadBackground({ seed: { setupComplete: true } });
    await ctx.saveSettings({ focusSession: live() });
    expect(chrome.storage._store.focusSession?.id).toBe('f1');
  });
});
