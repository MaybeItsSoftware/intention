const INT_LOG = "[Intention]";
console.log(
  INT_LOG,
  "content.js loaded (build: gate-fallback v2)",
  window.location.href,
);

const OVERLAY_CSS = `/* The gate and status badge's own tokens, declared on their roots rather than :root.
   Two reasons, both load-bearing:
     - This stylesheet is injected into arbitrary third-party pages. Tokens on
       :root would restyle the host site.
     - "all: initial" below does NOT reset custom properties: the "all"
       shorthand excludes them by spec, so a page that happens to define its
       own --border would inherit straight into the gate. Declaring them here
       shadows anything the host page set.
   (No backticks in this file, ever — it is pasted verbatim into a JS template
   literal in content.js, and one would end the string.)
   These are the same roles as shared/tokens.css. Keep the two in step. */
#intention-root,
#intention-badge {
  --paper: #faf8f4;
  --raised: #ffffff;
  --hover: #f1eff1;
  --well: #edebef;
  --ink: #444054;
  --text-muted: #6e6b7c;
  --text-dim: #b6b3bf;
  --border: #e6e4ea;
  --border-input: #d8d5dd;
  --primary: #007fff;
  --primary-text: #0063c6;
  --success-text: #1f7a54;
  --success-fill: rgba(76, 195, 142, 0.12);
  --success-line: rgba(76, 195, 142, 0.45);
  --danger-text: #d62246;
  --warning-text: #8a6200;
  --warning-fill: rgba(255, 191, 0, 0.14);
  --warning-line: rgba(255, 191, 0, 0.45);
  --scrim: rgba(20, 18, 26, 0.45);
  --radius-card: 8px;
  --radius-control: 6px;
  --radius-pill: 9999px;
}

@media (prefers-color-scheme: dark) {
  #intention-root,
  #intention-badge {
    --paper: #1c1a23;
    --raised: #25232f;
    --hover: #2d2b38;
    --well: #2d2b38;
    --ink: #f5f4f7;
    --text-muted: #b6b3bf;
    --text-dim: #6e6b7c;
    --border: #34313f;
    --border-input: #43404f;
    --primary-text: #66b2ff;
    --success-text: #4cc38e;
    --danger-text: #ff6b85;
    --warning-text: #ffbf00;
    --scrim: rgba(0, 0, 0, 0.6);
  }
}

#intention-root {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--paper);
  color: var(--ink);
  font-family: 'Arvo', Georgia, 'Times New Roman', serif;
}

#intention-root * { box-sizing: border-box; }

#intention-root .int-column {
  max-width: 620px;
  margin: 0 auto;
  min-height: 100%;
  padding: 14vh 24px 40px;
  display: flex;
  flex-direction: column;
}

/* The gate's eyebrow. Muted, not dim: --text-dim is decorative weight and sits
   under 2:1 on chalk, which was survivable on the old near-black surface and
   is not on this one. */
#intention-root h1 {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  color: var(--text-muted);
}

#intention-root .int-subtitle {
  margin: 0 0 30px;
  font-size: 15px;
  color: var(--text-muted);
}

#intention-root .int-messages {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 22px;
  margin-bottom: 26px;
  overflow-y: auto;
}

#intention-root .int-messages::-webkit-scrollbar { width: 6px; }
#intention-root .int-messages::-webkit-scrollbar-track { background: transparent; }
#intention-root .int-messages::-webkit-scrollbar-thumb { background: var(--border); border-radius: 3px; }
#intention-root .int-messages::-webkit-scrollbar-thumb:hover { background: var(--border-input); }

#intention-root .int-msg {
  font-size: 19px;
  line-height: 1.62;
  white-space: pre-wrap;
  animation: int-fade-in 0.45s ease-out;
}

#intention-root .int-msg-assistant {
  color: var(--ink);
}

#intention-root .int-msg-user {
  color: var(--text-muted);
}

#intention-root .int-msg-user::before {
  content: "You: ";
  color: var(--text-muted);
}

#intention-root .int-thinking {
  opacity: 0.5;
}

#intention-root .int-composer {
  display: flex;
  align-items: center;
  gap: 12px;
  border-bottom: 1px solid var(--border-input);
  padding-bottom: 8px;
}

#intention-root .int-composer input {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--ink);
  font-size: 18px;
  outline: none;
  font-family: inherit;
  padding: 4px 0;
}

#intention-root .int-composer input::placeholder { color: var(--text-dim); }

#intention-root .int-composer button {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-weight: 600;
  font-size: 15px;
  cursor: pointer;
  font-family: inherit;
  padding: 4px 0;
}

#intention-root .int-composer button:hover { color: var(--ink); }

#intention-root .int-close-row {
  margin-top: 22px;
}

/* The setup-needed "Open settings" button reuses plain button styling. */
#intention-root #int-open-options {
  align-self: flex-start;
  margin-top: 4px;
  border: 1px solid var(--border-input);
  background: transparent;
  color: var(--ink);
  font-size: 15px;
  padding: 9px 16px;
  border-radius: var(--radius-card);
  cursor: pointer;
  font-family: inherit;
}

#intention-root #int-open-options:hover { background: var(--hover); }

#intention-root .int-primary-btn {
  align-self: flex-start;
  margin-top: 4px;
  border: 1px solid var(--border-input);
  background: transparent;
  color: var(--ink);
  font-size: 15px;
  padding: 9px 16px;
  border-radius: var(--radius-card);
  cursor: pointer;
  font-family: inherit;
}

#intention-root .int-primary-btn:hover { background: var(--hover); }
#intention-root .int-primary-btn:disabled { opacity: 0.6; cursor: default; }

/* The intention gate. A hairline, the target in large slab, the day's count
   as a micro-label with one dot per intended open, then the actions. */
#intention-root [hidden] { display: none !important; }

#intention-root .int-intention {
  border-top: 1px solid var(--border);
  padding-top: 24px;
  margin-bottom: 8px;
}

#intention-root .int-target {
  margin: 0 0 12px;
  font-size: 30px;
  line-height: 1.2;
  font-weight: 700;
  color: var(--ink);
  overflow-wrap: anywhere;
}

#intention-root .int-count {
  margin: 0 0 12px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  color: var(--text-muted);
  font-family: 'Geist Mono', ui-monospace, 'SFMono-Regular', Menlo, monospace;
}

#intention-root .int-dots {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0 0 22px;
}

#intention-root .int-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border-input);
}

#intention-root .int-dot-used {
  background: var(--ink);
  border-color: var(--ink);
}

#intention-root .int-lede {
  margin: 0;
  font-size: 19px;
  line-height: 1.62;
  color: var(--ink);
}

#intention-root .int-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 20px;
}

#intention-root .int-visit-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  width: 100%;
  margin-bottom: 4px;
}

#intention-root .int-visit-label {
  display: flex;
  flex: 1 1 220px;
  flex-direction: column;
  gap: 7px;
  font-size: 13px;
  color: var(--text-muted);
}

#intention-root .int-visit-input {
  width: 100%;
  min-height: 44px;
  padding: 9px 12px;
  border: 1px solid var(--border-input);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: inherit;
  font-size: 16px;
}

#intention-root .int-visit-stepper {
  display: flex;
  align-items: stretch;
  width: 100%;
  border: 1px solid var(--border-input);
  border-radius: var(--radius-control);
  background: var(--paper);
  overflow: hidden;
}

#intention-root .int-step-btn {
  flex: 0 0 56px;
  min-height: 48px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font: inherit;
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
}

#intention-root .int-step-btn:first-child { border-right: 1px solid var(--border-input); }

#intention-root .int-step-btn:last-child { border-left: 1px solid var(--border-input); }

#intention-root .int-step-btn:hover:not(:disabled) { background: var(--hover); }

#intention-root .int-step-btn:disabled { color: var(--text-dim); cursor: default; }

#intention-root .int-step-value {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink);
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}

#intention-root .int-step-value { gap: 6px; cursor: text; }
#intention-root .int-step-input {
  width: 5ch;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--border-input);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--well);
  color: inherit;
  font: inherit;
  font-size: 18px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
#intention-root .int-step-input:focus { border-color: var(--primary); background: var(--paper); }
#intention-root .int-step-unit { color: var(--text-muted); }

#intention-root .int-visit-note, #intention-root .int-visit-hint {
  width: 100%;
  margin: -6px 0 0;
  font-size: 13px;
  color: var(--text-muted);
}

#intention-root .int-visit-hint { color: var(--danger-text); }

@media (max-width: 520px) {
  #intention-root .int-actions > button { flex: 1 1 100%; }
}

#intention-root .int-solid-btn {
  border: 1px solid var(--ink);
  background: var(--ink);
  color: var(--paper);
  font-size: 16px;
  min-height: 44px;
  padding: 10px 20px;
  border-radius: var(--radius-control);
  cursor: pointer;
  font-family: inherit;
}

#intention-root .int-solid-btn:disabled { opacity: 0.6; cursor: default; }

#intention-root .int-outline-btn {
  border: 1px solid var(--border-input);
  background: transparent;
  color: var(--ink);
  font-size: 16px;
  min-height: 44px;
  padding: 10px 20px;
  border-radius: var(--radius-control);
  cursor: pointer;
  font-family: inherit;
}

#intention-root .int-outline-btn:hover { background: var(--hover); }
#intention-root .int-outline-btn:disabled { opacity: 0.6; cursor: default; }

/* Leave and take, side by side, leave first. */
#intention-root .int-choice-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  width: 100%;
}
#intention-root .int-choice-row > button { flex: 1 1 200px; }

/* "Same as last time": their own words, one tap. A bordered row, not a chip. */
#intention-root .int-same-again {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--border-input);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink);
  font: inherit;
  font-size: 15px;
  text-align: left;
  cursor: pointer;
}
#intention-root .int-same-again:hover { background: var(--hover); }
#intention-root .int-same-again-label,
#intention-root .int-checkin-label {
  font-family: 'Geist Mono', ui-monospace, 'SFMono-Regular', Menlo, monospace;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  color: var(--text-muted);
}
#intention-root .int-same-again-reason { overflow-wrap: anywhere; }

#intention-root .int-visit-cost { color: var(--ink); }

#intention-root .int-checkin { display: flex; flex-direction: column; gap: 14px; width: 100%; }
#intention-root .int-checkin-reason {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 2px 0 2px 14px;
  border-left: 2px solid var(--border-input);
  font-size: 17px;
  overflow-wrap: anywhere;
}
#intention-root .int-checkin-question { margin: 6px 0 0; font-size: 20px; }

/* The gate arrives rather than appears: a short rise, collapsed to nothing
   under reduced motion by the rule further down. */
@keyframes int-rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}
#intention-root .int-column { animation: int-rise 240ms ease-out both; }

#intention-root .int-note {
  margin: 26px 0 0;
  font-size: 14px;
  color: var(--text-muted);
}

#intention-root .int-retry-row { margin-top: 4px; }

#intention-root .int-retry-btn {
  border: 1px solid var(--border-input);
  background: transparent;
  color: var(--ink);
  font-size: 14px;
  padding: 7px 14px;
  border-radius: var(--radius-card);
  cursor: pointer;
  font-family: inherit;
}

#intention-root .int-retry-btn:hover { background: var(--hover); }

#intention-root button.int-secondary {
  border: none;
  background: transparent;
  color: var(--text-dim);
  font-size: 14px;
  cursor: pointer;
  font-family: inherit;
  padding: 0;
}

#intention-root button.int-secondary:hover { color: var(--text-muted); text-decoration: underline; }

/* Usage history under the gate's actions: a micro-label, one line of fact,
   and a flat seven-day strip standing on a hairline. Today is the one bar in
   the accent; every other day is dim ink. No radius, no fill behind the
   bars -- it should read like a printed timetable, not a chart widget. */
#intention-root .int-usage {
  margin-top: 28px;
  padding-top: 18px;
  border-top: 1px solid var(--border);
}

#intention-root .int-usage-label {
  margin: 0 0 6px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  color: var(--text-muted);
  font-family: 'Geist Mono', ui-monospace, 'SFMono-Regular', Menlo, monospace;
}

#intention-root .int-usage-summary {
  margin: 0 0 12px;
  font-size: 15px;
  line-height: 1.4;
  color: var(--ink);
}

#intention-root .int-usage-bars {
  display: flex;
  gap: 6px;
  max-width: 360px;
}

#intention-root .int-usage-day {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

#intention-root .int-usage-track {
  height: 40px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  border-bottom: 1px solid var(--border-input);
}

#intention-root .int-usage-bar {
  width: 100%;
  max-width: 24px;
  background: var(--text-dim);
}

#intention-root .int-usage-today .int-usage-bar { background: var(--primary); }

#intention-root .int-usage-dow {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  text-align: center;
  white-space: nowrap;
  color: var(--text-muted);
  font-family: 'Geist Mono', ui-monospace, 'SFMono-Regular', Menlo, monospace;
}

#intention-root .int-usage-today .int-usage-dow { color: var(--ink); }

#intention-root .int-usage-grant {
  margin-top: 6px;
  min-height: 44px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  color: var(--text-muted);
  text-decoration: underline;
  cursor: pointer;
  font-family: inherit;
}

#intention-root .int-usage-grant:hover { color: var(--ink); }

#intention-root .int-stats-row {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  margin-bottom: 30px;
  font-size: 13px;
}

#intention-root .int-stat { display: flex; gap: 5px; }
#intention-root .int-stat-value { color: var(--text-muted); font-weight: 600; }
#intention-root .int-stat-label { color: var(--text-dim); }

/* Coaching credit, above the conversation. Muted prose in the ordinary case
   because a healthy balance is a fact and not an announcement; a bordered
   amber chip once it is running low, which is the same tinted fill + border +
   text of one hue that every other status in the app uses.

   Amber and not raspberry, deliberately: nothing has failed. Zero credit is a
   different state entirely and never reaches this element — it is locked, and
   the paywall replaces the conversation instead. */
#intention-root .int-credit-note {
  margin: 0 0 22px;
  font-size: 13px;
  color: var(--text-muted);
}

#intention-root .int-credit-note.int-credit-note-low {
  align-self: flex-start;
  padding: 6px 12px;
  border: 1px solid var(--warning-line);
  border-radius: var(--radius-control);
  background: var(--warning-fill);
  color: var(--warning-text);
}

/* System note: machinery speaking (a clamped grant, a cap hit), not the coach. */
#intention-root .int-msg.int-system {
  align-self: center;
  text-align: center;
  background: var(--success-fill);
  border: 1px solid var(--success-line);
  border-radius: var(--radius-card);
  color: var(--success-text);
  font-size: 13px;
  padding: 6px 12px;
}

/* The drift screen: they are still inside a page-scoped pass, but this is not
   the page it was for. Deliberately styled as a continuation of the pass and
   not as an error - no danger hue anywhere - because nothing has gone wrong:
   the block came back exactly when they were told it would. */
#intention-root .int-drift-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 18px;
  margin-top: 6px;
}

/* Coarse pointers get the 44px target without the painted control growing:
   the button keeps its size, the box around it does not. */
@media (pointer: coarse) {
  #intention-root .int-drift-actions button {
    min-height: 44px;
  }
}

#intention-root .int-drift-note {
  margin: 26px 0 0;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  color: var(--text-muted);
}

/* Walk-away moment: one full-screen line before the page goes. */
#intention-root .int-walkaway {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
  font-size: 20px;
  color: var(--ink);
  background: var(--paper);
  font-family: inherit;
}

@keyframes int-fade-in {
  from { opacity: 0; transform: translateY(5px); }
  to { opacity: 1; transform: translateY(0); }
}

#intention-badge {
  all: initial;
  position: fixed;
  top: 14px;
  right: 14px;
  box-sizing: border-box;
  max-width: calc(100vw - 28px);
  overflow-wrap: anywhere;
  z-index: 2147483647;
  background: var(--raised);
  color: var(--ink);
  padding: 7px 13px;
  border-radius: var(--radius-card);
  font-family: 'Arvo', Georgia, 'Times New Roman', serif;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.35;
  box-shadow: 0 2px 14px var(--scrim);
  border: 1px solid var(--border);
  pointer-events: auto;
}

/* What a page-scoped pass is FOR, above the clock. The micro-label: 10px,
   bold, uppercase, 0.15em tracking, muted - the same device the gate's own
   eyebrow uses, because it is doing the same job. Absent entirely on a
   site-wide pass, which is the state every pass was in before scoping
   existed. */
#intention-badge-scope {
  display: block;
  margin-bottom: 2px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  color: var(--text-muted);
}

#intention-badge-today { margin-bottom: 5px; }
#intention-badge-today[hidden] { display: none; }
#intention-badge-today,
#intention-badge-reason {
  display: block;
  max-width: 280px;
  margin-top: 3px;
  overflow-wrap: anywhere;
  font-size: 12px;
  color: var(--text-muted);
}

#intention-badge-finish {
  all: unset;
  display: inline-block;
  white-space: nowrap;
  overflow-wrap: normal;
  margin-left: 10px;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--paper);
  background: var(--ink);
  border-radius: 6px;
  cursor: pointer;
}

#intention-badge-finish:hover { background: var(--ink); }

/* The last minute of a pass: amber, the house "pending / caution" hue, as
   tinted fill + border + text rather than a solid block. */
#intention-badge.is-ending {
  border-color: var(--warning-line);
  /* A flat tint laid over the raised surface (one colour stop, so no actual
     gradient): the badge floats over arbitrary pages and a bare translucent
     fill would let the page show through. */
  background: linear-gradient(var(--warning-fill), var(--warning-fill)), var(--raised);
}
#intention-badge.is-ending #intention-badge-time { color: var(--warning-text); }

#intention-badge-warn {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--warning-text);
}

#intention-badge-warn[hidden] { display: none; }

#intention-badge-more {
  all: unset;
  display: inline-block;
  white-space: nowrap;
  margin-left: 6px;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--ink);
  border: 1px solid var(--border-input);
  border-radius: 6px;
  cursor: pointer;
}
#intention-badge-more:hover { background: var(--hover); }

#intention-badge-extend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
#intention-badge-extend[hidden] { display: none; }
.intention-badge-chip {
  all: unset;
  padding: 3px 9px;
  font-size: 12px;
  color: var(--ink);
  border: 1px solid var(--border-input);
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.intention-badge-chip:hover { background: var(--hover); }
.intention-badge-chip:disabled { opacity: 0.5; cursor: default; }
#intention-badge-extend-note {
  flex-basis: 100%;
  font-size: 11px;
  color: var(--text-muted);
}

@media (prefers-reduced-motion: reduce) {
  #intention-badge, #intention-badge * { transition-duration: 0.01ms !important; }
  #intention-root *, #intention-root *::before, #intention-root *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
}

#intention-root .int-target-icon {
  display: inline-block;
  width: 28px;
  height: 28px;
  margin-right: 10px;
  vertical-align: -3px;
}
#intention-root .int-target-icon svg, #intention-root .int-target-icon img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

#intention-root .int-judge {
  margin-bottom: 18px;
}

#intention-root .int-judge[hidden] {
  display: none;
}

#intention-root .int-judge-card {
  padding: 14px 16px;
  border: 1px solid var(--border-input);
  border-radius: var(--radius-card);
  background: var(--raised);
}

#intention-root .int-judge-study_pass {
  border-color: var(--primary);
}

#intention-root .int-judge-eyebrow {
  margin: 0 0 6px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
}

#intention-root .int-judge-title {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 700;
  color: var(--ink);
  line-height: 1.35;
}

#intention-root .int-judge-meta,
#intention-root .int-judge-status {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--text-muted);
}

#intention-root .int-judge-status {
  margin-bottom: 0;
}

#intention-root .int-judge-rationale,
#intention-root .int-judge-question {
  margin: 0 0 12px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--ink);
}

#intention-root .int-judge-footnote {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

#intention-root .int-focus-card {
  padding: 18px 20px;
  border: 1px solid var(--border-input);
  border-radius: var(--radius-card);
  background: var(--raised);
  margin-bottom: 18px;
}

#intention-root .int-focus-eyebrow {
  margin: 0 0 6px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
}

#intention-root .int-focus-timer {
  margin: 0 0 8px;
  font-size: 36px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
  color: var(--ink);
}

#intention-root .int-focus-meta {
  margin: 0 0 14px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-muted);
}

#intention-root .int-focus-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

#intention-root .int-focus-exit {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

#intention-root .int-focus-exit[hidden] {
  display: none;
}

#intention-root .int-focus-exit-input {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--border-input);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: inherit;
  font-size: 14px;
}

#intention-root .int-focus-exit-note,
#intention-root .int-focus-exit-error {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}

#intention-root .int-focus-exit-error {
  color: var(--danger-text);
}
`;

function injectOverlayStyle() {
  const styleId = "intention-style";
  if (!document.getElementById(styleId)) {
    const styleEl = document.createElement("style");
    styleEl.id = styleId;
    styleEl.textContent = OVERLAY_CSS;
    (document.body || document.head || document.documentElement).appendChild(
      styleEl,
    );
  }

  // Arvo is embedded as base64 data URIs (not chrome.runtime.getURL) because
  // Safari enforces the host page's CSP against extension-origin font
  // requests, silently failing the @font-face load there even though
  // Chrome/Firefox exempt extension resources from page CSP.
  if (!document.getElementById("intention-font")) {
    const fontStyle = document.createElement("style");
    fontStyle.id = "intention-font";
    fontStyle.textContent = `
      @font-face { font-family:'Arvo'; font-style:normal; font-weight:400; font-display:swap; src:url("data:font/woff2;base64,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") format("woff2"); }
      @font-face { font-family:'Arvo'; font-style:normal; font-weight:700; font-display:swap; src:url("data:font/woff2;base64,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") format("woff2"); }
      @font-face { font-family:'Arvo'; font-style:italic; font-weight:400; font-display:swap; src:url("data:font/woff2;base64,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") format("woff2"); }
      @font-face { font-family:'Arvo'; font-style:italic; font-weight:700; font-display:swap; src:url("data:font/woff2;base64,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") format("woff2"); }
    `;
    (document.head || document.documentElement).appendChild(fontStyle);
  }
}

let currentSession = null;
let matchedDomain = null;
let matchedIntention = null;
// The AI route the last check reported: 'hosted', 'byok' or 'locked'. Cached
// because the URL watcher reaches the drift screen without a fresh check in
// hand, and the drift screen offers a button that only makes sense when there
// is a coach behind it. Null means "not asked yet", which is treated as "there
// may well be one" — the offer is withdrawn only on a route we know is locked.
let matchedAccessRoute = null;
let matchedAutoJudgeYouTube = true;
let plannedEventEndTimer = null;
let scheduleStartTimer = null;
// Which part of the site this address turned out to be, when the user has told
// Intention to block only some of it ('instagram:reels', 'reddit:sub:rust').
// Null on every target with no part rule, which is most of them. The gate's
// subtitle is the only thing that reads it: naming the part is the difference
// between "instagram.com — let's check in" and "Reels on instagram.com".
let matchedPartId = null;
// The target's part rule itself ({ scope, parts }), sanitized, when it has
// one. Held module-side because the badge is rendered from both paths — the
// worker's verdict and the storage fail-safe — and both have to hand it to the
// URL watcher: a page-scoped pass on a site that is only PARTLY blocked has
// two questions to answer on every in-page move, not one, and the watcher
// cannot ask the part half without the rule.
let matchedPartRule = null;
let matchedTrustedAllowed = false;
// Nothing is over this page because it is outside the site's blocking hours.
let openBySchedule = false;
let focusTeardown = null;
let handled = false;
// The best look at this page we have managed to get. It has to be captured
// while the document still exists: the gate calls ensureBodyAndHush(), which
// empties the body, so anything extracted afterwards has lost every
// body-derived field (video title, tweet text, issue title, channel name).
// Re-extracting at send time — which is what the chat used to do — therefore
// asked a blank page what was on it.
let capturedPageCtx = null;
// Guards against a second check running while the first is still working
// through its retries (visibilitychange and pageshow can both fire mid-flight).
let checking = false;
// ...and remembers that one arrived, instead of dropping it. A trigger that
// fires mid-flight is usually the more informative one — the page just became
// visible, or came back from the page cache — so throwing it away lost exactly
// the second chance it existed to provide.
let recheckQueued = false;

// Extracts what the page says about itself and folds it into whatever we
// already had. A field only ever gets overwritten by a NEW non-empty value —
// extractPageContextFromDOM drops empty fields entirely — so a later, poorer
// look at a stopped or emptied page can add detail but never erase it.
// A move to a different page is the one case where old detail is worse than
// none: it would describe the wrong video, so the cache is dropped instead.
function capturePageContext() {
  if (typeof extractPageContextFromDOM !== "function") return capturedPageCtx;
  let fresh = null;
  try {
    fresh = extractPageContextFromDOM(document, window);
  } catch (e) {
    return capturedPageCtx;
  }
  if (!fresh) return capturedPageCtx;
  if (capturedPageCtx && !samePage(capturedPageCtx.url, fresh.url)) capturedPageCtx = null;
  capturedPageCtx = { ...(capturedPageCtx || {}), ...fresh };
  return capturedPageCtx;
}

function samePage(a, b) {
  if (!a || !b) return true; // nothing to contradict
  try {
    const urlA = new URL(a);
    const urlB = new URL(b);
    return urlA.host === urlB.host && urlA.pathname === urlB.pathname && urlA.search === urlB.search;
  } catch (e) {
    return a === b;
  }
}

// Everything that puts Intention's own UI on the page goes through here, so
// the background can tell the difference between "the content script has this
// page handled" and "nothing happened at all". Only the second needs the
// backstop in background.js.
function markHandled() {
  handled = true;
  // Whatever is about to be rendered owns this page now. A watcher armed by
  // the state it replaces can only fire against a page that no longer exists.
  stopUrlWatch();
  try {
    chrome.runtime.sendMessage({ action: "gateShown" }, () => {
      // A suspended background page is the very condition the backstop exists
      // for, so a dropped message here is not an error — it just means the
      // backstop keeps watching, and stands down when it re-checks storage.
      void chrome.runtime.lastError;
    });
  } catch (e) {
    /* background unreachable — the backstop takes it from here */
  }
}

function showGate(why) {
  if (handled) return;
  markHandled();
  console.log(INT_LOG, "showGate ->", why);
  try {
    // Last chance: after this the body is gone.
    capturePageContext();
    ensureBodyAndHush();
    injectOverlayStyle();
    renderIntentionGateUI({
      mode: "gate",
      domain: matchedDomain || window.location.hostname,
    });
  } catch (e) {
    console.error(INT_LOG, "failed to render gate:", e);
  }
}

// Safari runs the background as a non-persistent page rather than a service
// worker, and a suspended one doesn't always answer the first message: the
// callback comes back with "Could not establish connection", or never fires at
// all, while the page carries on loading. One dropped check used to mean the
// gate simply never appeared and the site stayed open for the whole visit —
// the exact "sometimes it blocks, sometimes nothing happens" failure. So keep
// asking, and if the background stays unreachable, decide from storage, which
// a content script can read without any background page at all.
//
// The budget below gives it several chances inside a couple of seconds: long
// enough for a background page that only needs waking, short enough that a
// blocked site isn't left readable while we wait.
const CHECK_ATTEMPT_TIMEOUT_MS = 1200;
const CHECK_RETRY_DELAYS_MS = [100, 250, 500, 1000];
const CHECK_TOTAL_BUDGET_MS = 2500;

// How long the drift screen waits for its endSession to land before it opens
// the gate anyway. Long enough for a background page that only needs waking,
// short enough that a user who pressed a button is never left watching a
// disabled one. Going ahead without the reply risks two writes racing for one
// session key; refusing to go ahead at all would be a screen with no way off
// it, which is worse.
const END_SESSION_HANDOVER_MS = 1500;

function askBackground(message, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error("no answer")),
      timeoutMs,
    );
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          finish(reject, new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response) {
          finish(reject, new Error("empty response"));
          return;
        }
        finish(resolve, response);
      });
    } catch (e) {
      finish(reject, e);
    }
  });
}

async function runCheck() {
  if (handled) return;
  openBySchedule = false;
  if (checking) {
    recheckQueued = true;
    return;
  }
  checking = true;
  try {
    const host = window.location.hostname;
    // Sent along so the background can hold on to it: on the redirect path the
    // page is never loaded again, and this is the only DOM anyone will see.
    const pageContext = capturePageContext();

    const deadline = Date.now() + CHECK_TOTAL_BUDGET_MS;
    for (let attempt = 0; ; attempt++) {
      if (handled) return;
      try {
        const response = await askBackground(
          // The address, not just the host: which PART of a site this is, and
          // whether a page-scoped pass still covers it, are both questions
          // about the path. sender.url wins over this on the other end — it is
          // the browser's own account of where the tab is — but a Safari
          // content script can be answered by a background page that never saw
          // a sender, so it is sent as well as inferred.
          { action: "checkPageMatch", host, pageContext, url: window.location.href },
          CHECK_ATTEMPT_TIMEOUT_MS,
        );
        console.log(INT_LOG, "checkPageMatch response", response);
        // An answer that carries an error — or that never got as far as
        // saying whether this page is blocked — is a failed attempt, not a
        // verdict. background.js answers a thrown error with `{ error }`,
        // which is a perfectly truthy response object, so this used to reach
        // applyCheckResult and trip its `!response.isBlocked` early return:
        // no gate, no retry, no storage fallback, for the whole visit. Throw
        // instead and let the retry budget below do its job.
        if (response.error || typeof response.isBlocked !== "boolean") {
          throw new Error(response.error || "no verdict in checkPageMatch reply");
        }
        applyCheckResult(response);
        return;
      } catch (e) {
        console.warn(
          INT_LOG,
          `checkPageMatch attempt ${attempt + 1} failed:`,
          e && e.message,
        );
        const delay = CHECK_RETRY_DELAYS_MS[attempt];
        if (delay == null || Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    await checkFromStorage(host);
  } finally {
    checking = false;
    if (recheckQueued && !handled) {
      recheckQueued = false;
      runCheck();
    }
  }
}

// Does the pass we were handed still apply to the address this page is at?
//
// The question is asked here, in the page, rather than taken from the
// background's answer — not out of distrust but because the fail-safe path
// below has no background to ask, and both paths have to reach the same
// verdict. parts.js owns the answer itself (sessionCoversUrl), so there is
// exactly one implementation of it in the codebase.
function coversThisPage(session) {
  return sessionCoversUrl(session, window.location.href);
}

// Is this pass still running at all?
//
// ONE implementation, because two paths ask it and they must not disagree:
// the storage fail-safe below, deciding whether a stored session still counts,
// and the URL watcher, deciding whether the screen it is about to put up is
// about a pass that still exists. It is the same expression background.js's
// activeSession() uses, deliberately — a pass the worker considers over must
// not read as live in the page.
//
// Fails to "over" for anything it cannot compute: a session with no start time
// or no length has no expiry to be inside, and treating it as live would leave
// a page open on a pass nothing can ever end. NaN comparisons make that the
// default answer, so the expression is left as it is rather than "hardened"
// into one that returns true.
function passIsLive(session) {
  if (!session || session.endedAt) return false;
  // A clock put back since the grant would otherwise stretch the pass by
  // however far it went back. Same answer as activeSession's — parts.js.
  if (typeof passStartedInFuture === "function" && passStartedInFuture(session)) return false;
  return Date.now() < session.startTime + session.intervalMinutes * 60000;
}

function applyPartHiding(rule, host, hideUi) {
  try {
    const css = typeof combinedHideCss === "function"
      ? combinedHideCss({ rule, hideUi, host })
      : (typeof hideCssForRule === "function" ? hideCssForRule(rule, host) : "");
    const existing = document.getElementById("intention-part-hide");
    if (!css) {
      if (existing && existing.remove) existing.remove();
      return;
    }
    const target = document.head || document.documentElement;
    if (!target || typeof target.appendChild !== "function") return;
    const style = existing || document.createElement("style");
    style.id = "intention-part-hide";
    style.textContent = css;
    if (!existing) target.appendChild(style);
  } catch {
    // Non-fatal: element hiding is a layer on top of route gating.
  }
}

// ---------------------------------------------------------------------------
// YouTube autoplay killer & end-of-video stop, plus X "For You" tab hider (P2.1)
// ---------------------------------------------------------------------------
let autoplayActive = false;
let autoplayObserver = null;
let autoplayDebounceTimer = null;
const autoplayLastClicked = typeof WeakMap === "function" ? new WeakMap() : null;
const autoplayWatchedVideos = typeof WeakSet === "function" ? new WeakSet() : null;

const AUTOPLAY_TOGGLE_SELECTORS = [
  '.ytp-autonav-toggle-button[aria-checked="true"]',
  'button[data-tooltip-target-id="ytp-autonav-toggle-button"][aria-checked="true"]',
  'button.ytp-button[aria-label*="Autoplay" i][aria-checked="true"]'
].join(", ");

const AUTOPLAY_CANCEL_SELECTORS = [
  ".ytp-autonav-endscreen-upnext-cancel-button",
  ".ytp-upnext-cancel-button"
].join(", ");

function clickWithCooldown(el, cooldownMs = 1500) {
  if (!el || typeof el.click !== "function") return false;
  const now = Date.now();
  if (autoplayLastClicked) {
    const prev = autoplayLastClicked.get(el) || 0;
    if (now - prev < cooldownMs) return false;
    autoplayLastClicked.set(el, now);
  }
  try {
    el.click();
    return true;
  } catch {
    return false;
  }
}

function sweepAutoplay() {
  if (!autoplayActive) return;
  try {
    const toggles = document.querySelectorAll(AUTOPLAY_TOGGLE_SELECTORS);
    for (const btn of toggles) {
      clickWithCooldown(btn, 1500);
    }
    const cancels = document.querySelectorAll(AUTOPLAY_CANCEL_SELECTORS);
    for (const cancelBtn of cancels) {
      clickWithCooldown(cancelBtn, 1000);
    }
    const videos = document.querySelectorAll("video");
    for (const video of videos) {
      if (autoplayWatchedVideos && autoplayWatchedVideos.has(video)) continue;
      if (autoplayWatchedVideos) autoplayWatchedVideos.add(video);
      video.addEventListener("ended", () => {
        if (!autoplayActive) return;
        try {
          video.autoplay = false;
          if (typeof video.pause === "function") video.pause();
        } catch {}
        sweepAutoplay();
        setTimeout(() => { if (autoplayActive) sweepAutoplay(); }, 250);
        setTimeout(() => { if (autoplayActive) sweepAutoplay(); }, 900);
      });
    }
  } catch {
    // Non-fatal: DOM may not be ready yet at document_start.
  }
}

function startAutoplayKiller() {
  if (autoplayActive) {
    sweepAutoplay();
    return;
  }
  autoplayActive = true;
  sweepAutoplay();
  if (typeof MutationObserver === "function" && !autoplayObserver) {
    try {
      const root = document.documentElement || document.body;
      if (root) {
        autoplayObserver = new MutationObserver(() => {
          if (!autoplayActive || autoplayDebounceTimer) return;
          autoplayDebounceTimer = setTimeout(() => {
            autoplayDebounceTimer = null;
            sweepAutoplay();
          }, 150);
        });
        autoplayObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-checked", "style", "class"] });
      }
    } catch {}
  }
}

function stopAutoplayKiller() {
  autoplayActive = false;
  if (autoplayDebounceTimer) {
    clearTimeout(autoplayDebounceTimer);
    autoplayDebounceTimer = null;
  }
  if (autoplayObserver) {
    try { autoplayObserver.disconnect(); } catch {}
    autoplayObserver = null;
  }
}

let xForYouActive = false;
let xForYouObserver = null;
let xForYouDebounceTimer = null;

function sweepXForYou() {
  if (!xForYouActive) return;
  try {
    const path = String((window.location && window.location.pathname) || "").toLowerCase();
    if (path !== "/" && path !== "/home" && !path.startsWith("/home/")) return;
    const tabs = document.querySelectorAll('[role="tablist"] [role="tab"]');
    let forYouTab = null;
    let followingTab = null;
    for (const tab of tabs) {
      const label = String(tab.textContent || "").trim().toLowerCase();
      if (label === "for you") forYouTab = tab;
      else if (label === "following") followingTab = tab;
    }
    if (!forYouTab) return;
    const wrapper = (typeof forYouTab.closest === "function" && forYouTab.closest('[role="presentation"]')) || forYouTab;
    wrapper.setAttribute("data-intention-hide", "x:for_you");
    if (forYouTab.getAttribute("aria-selected") === "true" && followingTab && typeof followingTab.click === "function") {
      followingTab.click();
    }
  } catch {}
}

function startXForYouHiding() {
  if (xForYouActive) {
    sweepXForYou();
    return;
  }
  xForYouActive = true;
  sweepXForYou();
  if (typeof MutationObserver === "function" && !xForYouObserver) {
    try {
      const root = document.documentElement || document.body;
      if (root) {
        xForYouObserver = new MutationObserver(() => {
          if (!xForYouActive || xForYouDebounceTimer) return;
          xForYouDebounceTimer = setTimeout(() => {
            xForYouDebounceTimer = null;
            sweepXForYou();
          }, 150);
        });
        xForYouObserver.observe(root, { childList: true, subtree: true });
      }
    } catch {}
  }
}

function stopXForYouHiding() {
  xForYouActive = false;
  if (xForYouDebounceTimer) {
    clearTimeout(xForYouDebounceTimer);
    xForYouDebounceTimer = null;
  }
  if (xForYouObserver) {
    try { xForYouObserver.disconnect(); } catch {}
    xForYouObserver = null;
  }
}

// Black and white. On the root element, because a filter anywhere below it
// would become the containing block for the page's fixed headers and players
// and move them; the root is the one place the CSS spec exempts. A video sent
// full screen leaves the root's box, so it is named separately.
let grayscaleStyle = null;

function applyGrayscale(on) {
  try {
    if (!on) {
      if (grayscaleStyle) grayscaleStyle.remove();
      grayscaleStyle = null;
      return;
    }
    if (grayscaleStyle) return;
    const style = document.createElement("style");
    style.id = "intention-grayscale";
    style.textContent = "html, :fullscreen { filter: grayscale(1) !important; }";
    document.documentElement.appendChild(style);
    grayscaleStyle = style;
  } catch {
    // Non-fatal: the page is simply in colour.
  }
}

function applyPageEnvironment({ rule = null, hideUi = null, host = "", session = null, trustedAllowed = false } = {}) {
  const effective = Array.isArray(hideUi)
    ? (typeof sanitizeHideUi === "function" ? sanitizeHideUi(hideUi, host) : hideUi)
    : (typeof effectiveHideUiFor === "function"
      ? effectiveHideUiFor(rule, host, { session, trustedAllowed })
      : []);
  applyPartHiding(rule, host, effective);
  if (effective.includes("youtube:autoplay")) startAutoplayKiller();
  else stopAutoplayKiller();
  if (effective.includes("x:for_you")) startXForYouHiding();
  else stopXForYouHiding();
}

function applyCheckResult(response) {
  // "Not blocked" has to win over "setup unfinished", or an unfinished wizard
  // would blank every page on the web: this runs at document_start on
  // <all_urls>, and before setup there is no blocklist for anything to match.
  // The storage fallback below has always had it this way round.
  if (!response.isBlocked) {
    if (response.scheduleInactive && Number(response.scheduleNextActiveAt) > Date.now()) {
      if (scheduleStartTimer) clearTimeout(scheduleStartTimer);
      const waitMs = Math.min(24 * 60 * 60 * 1000, Math.max(1000, Number(response.scheduleNextActiveAt) - Date.now() + 500));
      scheduleStartTimer = setTimeout(() => {
        scheduleStartTimer = null;
        handled = false;
        runCheck();
      }, waitMs);
    }
    if (response.plannedEvent && Number(response.plannedEvent.endAt) > Date.now()) {
      if (plannedEventEndTimer) clearTimeout(plannedEventEndTimer);
      const waitMs = Math.min(24 * 60 * 60 * 1000, Math.max(1000, Number(response.plannedEvent.endAt) - Date.now() + 500));
      plannedEventEndTimer = setTimeout(() => {
        plannedEventEndTimer = null;
        handled = false;
        runCheck();
      }, waitMs);
    }
    if (response.setupComplete && response.matchedDomain) {
      applyGrayscale(response.grayscale);
      if (response.scheduleInactive) {
        // Open for now. Remembered so a change to this site's rules in another
        // tab reaches this one (see subscribePartRuleChanges).
        openBySchedule = true;
        matchedDomain = response.matchedDomain;
        subscribePartRuleChanges();
      }
    }
    // ...but the host may still be ON the blocklist, with a part rule, trusted
    // channel/playlist, or UI-hiding rule that leaves this particular address
    // open. Keep distractions hidden and watch pushState navigations.
    if (response.setupComplete && response.matchedDomain && !response.scheduleInactive) {
      const hasUi = Array.isArray(response.hideUi) && response.hideUi.length > 0;
      if (response.partRule || hasUi) {
        matchedDomain = response.matchedDomain;
        matchedPartId = null;
        matchedPartRule = response.partRule || null;
        matchedTrustedAllowed = !!response.trustedAllowed;
        applyPageEnvironment({
          rule: response.partRule,
          hideUi: response.hideUi,
          host: response.matchedDomain,
          trustedAllowed: matchedTrustedAllowed
        });
        if (response.partRule) armUrlWatch("parts", response.partRule);
        subscribePartRuleChanges();
        setupInterruptionListener();
      }
    }
    return;
  }

  if (response.focusBlocked && response.focusSession) {
    matchedDomain = response.matchedDomain || window.location.hostname;
    showFocusBlocked(response.focusSession);
    setupInterruptionListener();
    return;
  }

  if (!response.setupComplete) {
    if (handled) return;
    markHandled();
    try {
      ensureBodyAndHush();
      injectOverlayStyle();
      renderSetupNeededUI();
    } catch (e) {
      console.error(INT_LOG, "failed to render setup needed UI:", e);
    }
    return;
  }

  matchedDomain = response.matchedDomain;
  matchedIntention = response.intention || null;
  matchedAccessRoute = response.accessRoute || null;
  matchedAutoJudgeYouTube = response.autoJudgeYouTube === true;
  matchedTrustedAllowed = false;
  // Set before any of the branches below render: the gate's subtitle reads it.
  matchedPartId = response.partId || null;
  // ...and the rule that decided it, which the badge below arms the watcher
  // with. `isBlocked` being true says this address is gated; it does not say
  // the whole host is, and the difference is the entire point of keeping the
  // rule here.
  matchedPartRule = response.partRule || null;

  // A live pass, and it covers the page actually being loaded. sessionCoversUrl
  // answers true for any session with no scope at all, so every pass granted
  // before scoping existed — and every whole-site pass granted since — takes
  // this branch on every URL of its domain, exactly as it always did.
  if (response.session && coversThisPage(response.session)) {
    if (handled) return;
    markHandled();
    currentSession = response.session;
    applyGrayscale(response.grayscale);
    // Distraction hiding + autoplay killer stay active DURING passes too (P2.1).
    applyPageEnvironment({
      rule: matchedPartRule,
      hideUi: Array.isArray(response.hideUi) ? response.hideUi : null,
      host: matchedDomain,
      session: response.session
    });
    subscribePartRuleChanges();
    runWhenBodyExists(() => {
      try {
        injectOverlayStyle();
        renderStatusBadge(response.session);
      } catch (e) {
        console.error(INT_LOG, "failed to render status badge:", e);
      } finally {
        setupInterruptionListener();
      }
    });
  } else if (response.session) {
    // Scoped, and this is not it. Not the full coach gate: they already had
    // that conversation and the pass they won from it is still running.
    if (handled) return;
    currentSession = response.session;
    setupInterruptionListener();
    showScopeDrift(response.session);
  } else {
    // No credit is no longer a reason to skip the gate: the day's intended
    // opens are free, so a locked account still gets them. The gate itself
    // offers a top-up only once they are spent.
    showGate("no active session (fail-safe)");
  }
}

const STORAGE_RETRY_DELAYS_MS = [100, 300];

function readGateStorage() {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(
      [
        "blockedDomains",
        "setupComplete",
        "activeSessions",
        // Every per-site limit field the fail-safe reads rides in here: the
        // intention and the part rule. Anything new the gate reads has to be
        // named in THIS list, or resolveIntention sees `undefined` and the
        // fail-safe decides on nothing.
        "domainLimits",
        "plannedEvents",
        "focusSession",
        "gatePauseSeconds",
        "gateLine",
      ],
      (items) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(items || {});
      },
    );
  });
}

// Last resort, when the background never answered: everything the gate needs
// to decide is already in extension storage, which a content script may read
// on its own. An unreachable background then degrades to "gate shown, coach
// retries" instead of "blocked site wide open".
async function checkFromStorage(host) {
  let stored;
  for (let attempt = 0; ; attempt++) {
    try {
      stored = await readGateStorage();
      break;
    } catch (e) {
      const delay = STORAGE_RETRY_DELAYS_MS[attempt];
      if (delay == null) {
        // Both the background and storage are unreachable, so there is nothing
        // left to decide from and the page stays open. This is the one path
        // that fails open with no gate at all — say so at error level, because
        // a warning here is the only trace a silently unblocked site leaves.
        console.error(INT_LOG, "storage fallback failed:", e && e.message);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  if (handled) return;

  const blockedDomains = stored.blockedDomains || [];
  // Layer 0 Focus Mode on the storage fail-safe path (covers Safari suspended
  // background page and allowlist-only focus on arbitrary websites).
  if (stored.setupComplete && typeof focusBlocksHost === "function" &&
      focusBlocksHost(stored.focusSession, host, blockedDomains, Date.now())) {
    matchedDomain = matchBlockedDomain(host, blockedDomains) || host;
    const focusLive = typeof getFocusState === "function" ? getFocusState(stored.focusSession, Date.now()) : stored.focusSession;
    showFocusBlocked(focusLive);
    setupInterruptionListener();
    return;
  }
  // parts.js's matcher, the worker's too: normalised (a trailing-dot
  // `www.youtube.com.` is youtube.com) and most-specific-first, so the page
  // and the worker cannot pick different entries for one host.
  const matched = matchBlockedDomain(host, blockedDomains);
  console.log(INT_LOG, "storage fallback ->", matched || "not blocked");
  if (!matched) return;

  // Deliberately AFTER the part verdict below rather than before it, which is
  // where it used to sit. checkPageMatch computes `isBlocked` as
  // `!!matchedDomain && verdict.gated` and applyCheckResult returns on
  // `!isBlocked` before it ever looks at setupComplete — so with the worker
  // awake an unfinished install whose part rule leaves this address open
  // renders nothing, and with the worker dead the same page was blanked by the
  // "setup was never finished" interstitial. It fails towards blocking, so it
  // was never a hole, but the whole contract of this path is that it reaches
  // the SAME verdict the worker would, and a cell that disagrees is one nobody
  // can reason about the next time either side grows a branch.
  const setupIncomplete = !stored.setupComplete;
  const renderSetupNeeded = () => {
    markHandled();
    try {
      ensureBodyAndHush();
      injectOverlayStyle();
      renderSetupNeededUI();
    } catch (e) {
      console.error(INT_LOG, "failed to render setup needed UI:", e);
    }
  };

  matchedDomain = matched;
  // Same resolution the background worker would have run, from rules.js — the
  // point of this whole path is reaching that verdict with the worker dead.
  const partEntry = limitEntryFor(matched, stored);
  // Taken off again by ensureBodyAndHush if this page turns out to be gated.
  if (!setupIncomplete) applyGrayscale(isGrayscaleOn(partEntry));
  if (!isScheduleActive(partEntry, Date.now())) {
    const nextAt = typeof nextScheduleActivationAt === "function" ? nextScheduleActivationAt(partEntry, Date.now()) : null;
    if (nextAt && nextAt > Date.now()) {
      if (scheduleStartTimer) clearTimeout(scheduleStartTimer);
      const waitMs = Math.min(24 * 60 * 60 * 1000, Math.max(1000, nextAt - Date.now() + 500));
      scheduleStartTimer = setTimeout(() => {
        scheduleStartTimer = null;
        handled = false;
        runCheck();
      }, waitMs);
    }
    return;
  }
  if (!neverOpens(partEntry) && activePlannedEventFor(matched, stored.plannedEvents, Date.now(), { focusSession: stored.focusSession })) {
    if (!setupIncomplete) {
      applyPageEnvironment({ rule: partEntry, host: matched });
      subscribePartRuleChanges();
    }
    return;
  }
  // Opens used today live in dailyStats, which this path deliberately does
  // not read (it is a year of history). The gate asks the background for the
  // live count when it renders; until then it paints the intention alone.
  matchedIntention = { ...intentionInForce(partEntry), ...gateExtras(stored) };
  // Likewise minutes: unknown here, so painted as the whole day's, just as
  // opens paint as none used. Left undefined, the gate read a daily budget as
  // spent and sent them to the coach; the grant itself is checked by the
  // background against what was really used.
  if (matchedIntention.mode === 'dailyTime') {
    matchedIntention = { ...matchedIntention, minutesUsed: 0, minutesLeft: matchedIntention.dailyMinutes };
  }

  // Which part of the site this is, asked here for the same reason everything
  // else on this path is: Safari suspends the background page, so this is
  // where a part rule is actually enforced there. readGateStorage already
  // reads domainLimits, so the entry is in hand.
  //
  // Asked BEFORE the session below, and that order is the decision: a page a
  // part rule leaves open was never blocked, so it must show nothing at all —
  // not a countdown badge, and above all not the scope-drift screen, which
  // would otherwise appear on a page the user is entitled to be on the moment
  // they hold a page-scoped pass elsewhere on the site.
  //
  // resolvePartVerdict fails closed: a malformed entry, an id from a newer
  // build inside an 'only' list, an address it cannot parse, all gate.
  //
  // An always-allowed account opens its pages here too, wherever the address
  // names the account. A YouTube video does not, and its channel can only be
  // looked up by the worker — so with the worker dead that one case gates,
  // which is the direction this path has to be wrong in.
  matchedPartRule = hasPageRule(partEntry) ? pageRuleFor(partEntry) : null;
  const partVerdict = resolvePartVerdict(partEntry, window.location.href);
  matchedPartId = partVerdict.partId;
  if (!partVerdict.gated) {
    matchedTrustedAllowed = !!(partVerdict.account || partVerdict.channelId || partVerdict.playlist);
    applyPageEnvironment({
      rule: partEntry,
      host: matched,
      trustedAllowed: matchedTrustedAllowed
    });
    armUrlWatch("parts", matchedPartRule || pageRuleFor(partEntry));
    subscribePartRuleChanges();
    setupInterruptionListener();
    return;
  }

  // Now that this address is known to be gated, the unfinished-setup screen
  // is the honest thing to show — and the worker-awake path would have shown
  // it too. See the comment on renderSetupNeeded above.
  if (setupIncomplete) {
    renderSetupNeeded();
    return;
  }

  // Which per-tab key a live pass was granted under isn't knowable from
  // inside the page — a content script cannot ask for its own tab id, and on
  // this path there is no worker to ask — so any unexpired session for this
  // domain counts. Erring towards letting a granted pass through beats
  // re-gating someone who has already made their case to the coach.
  //
  // ONE rule, for BOTH branches below, and the symmetry is the point.
  //
  // The drift branch used to demand the tab-agnostic `target:<domain>` key
  // before it would render, on the reasoning that a `tab:<id>:<domain>` pass
  // might belong to some other tab whose session key none of the drift
  // screen's buttons could act on. The reasoning was sound and the effect was
  // backwards: every pass granted from a content-script gate carries a tab id,
  // so that test excluded the ordinary case and admitted almost nothing. The
  // tab that really did hold a scoped pass was handed the full coach gate
  // instead of the free drift screen — and winning that gate makes
  // grantSession bank the running pass as 'extended' and overwrite it, so the
  // scoped pass is destroyed and a grant is spent for a screen that costs
  // neither.
  //
  // It was also incoherent with the branch above it, which hands a page a
  // FULL PASS off a session it equally cannot prove this tab owns. Refusing
  // the strictly more restrictive screen on evidence the permissive one does
  // not ask for is a rule that only ever fails open. So both branches now read
  // the same session, and the cost of that is stated rather than hidden: in a
  // tab that is not the owner, "I'm done here" and "Ask about this instead"
  // act on a session key this tab does not have, and end nothing. Both still
  // block the page, which is the half that matters.
  const sessions = stored.activeSessions || {};
  const isLive = (s) => s && s.domain === matched && passIsLive(s);
  const liveEntries = Object.entries(sessions).filter(([, s]) => isLive(s));
  // Preferred in the same order readSession prefers them, so that when both
  // exist the page reads the one the worker would have picked. readSession
  // tries sessionKeyFor(tabId, domain) — a `tab:<id>:<domain>` key — FIRST, and
  // `target:<domain>` only after it. This used to have the order backwards,
  // and the cell it got wrong failed open on the platform that relies on this
  // path most: a tab holding a page-scoped pass under `tab:A:youtube.com`,
  // alongside an unscoped `target:youtube.com` written by a coaching page that
  // could not learn its own tab id (Safari does not populate sender.tab for
  // extension pages, so coaching.js leaves selfTabId null), read the unscoped
  // one and painted a "this page only" badge over a video the pass was never
  // for. Awake, the worker would have shown the drift screen.
  //
  // A content script cannot know its own tab id, so it cannot reproduce
  // readSession's lookup exactly — it can only prefer the *shape*. That is
  // enough: where this tab is the owner the two now agree, and where the
  // `tab:` key belongs to some other tab, preferring it still errs towards the
  // narrower pass, which is the direction a fail-safe path has to take.
  const chosenEntry =
    liveEntries.find(([key]) => key.startsWith('tab:') && key.endsWith(`:${matched}`))
    || liveEntries.find(([key]) => key === `target:${matched}`)
    || liveEntries[0]
    || null;
  const live = chosenEntry ? chosenEntry[1] : null;
  // Same split as applyCheckResult, and this is the copy that matters most:
  // Safari suspends the background page, so this is the path a scoped pass is
  // actually enforced on there. parts.js is in the content_scripts list ahead
  // of this file precisely so sessionCoversUrl can be asked here, with nothing
  // else running.
  if (live && coversThisPage(live)) {
    markHandled();
    currentSession = live;
    applyPageEnvironment({
      rule: partEntry,
      host: matched,
      session: live
    });
    subscribePartRuleChanges();
    runWhenBodyExists(() => {
      try {
        injectOverlayStyle();
        renderStatusBadge(live);
      } catch (e) {
        console.error(INT_LOG, "failed to render status badge:", e);
      } finally {
        setupInterruptionListener();
      }
    });
    return;
  }
  // A live pass that does not cover this page. Same session the badge branch
  // above would have honoured, judged by the same rule — see the comment on
  // `chosenEntry` for why the two may not disagree about which pass is this
  // tab's.
  if (live) {
    currentSession = live;
    setupInterruptionListener();
    showScopeDrift(live);
    return;
  }

  showGate("background unreachable (storage fail-safe)");
}

// ---------------------------------------------------------------------------
// The URL watcher. ONE of them, deliberately.
// ---------------------------------------------------------------------------
//
// A page-scoped pass is enforced by noticing that the address stopped being
// the one it was granted for. On the sites this matters most for, that change
// happens without a single network request: YouTube autoplays into the next
// video, Reddit opens the next post, an SPA swaps its whole view — all of it
// through history.pushState, which commits nothing and reloads nothing.
//
// Patching history.pushState does not work and is not a shortcut worth
// trying: content scripts run in an isolated world in Chrome, Firefox and
// Safari alike, so the function we would be patching is not the function the
// page calls. What is left is polling, plus the events the browser does give
// us, plus a message from the background when webNavigation notices
// (onHistoryStateUpdated) — three signals into one callback, because a page
// under a pass must not carry three timers.
//
// 600ms is the compromise: fast enough that the next video is stopped inside a
// second, slow enough to be invisible next to the work an SPA does anyway.
const URL_WATCH_MS = 600;

// ...and a slower one while the tab is hidden. Slower, because nothing on
// screen is waiting on it — but NOT off, which is what this used to be.
//
// The reasoning for skipping it outright was that "a hidden tab cannot be
// autoplaying its way anywhere the user can see". True, and beside the point:
// it can autoplay its way somewhere the user can HEAR. Take a twelve-minute
// scoped pass on one video, switch tabs, and YouTube plays the whole chain
// with audio while the badge quietly goes on saying THIS PAGE ONLY. The only
// other signal is the background's urlChanged message, which comes from
// webNavigation.onHistoryStateUpdated — an event whose Safari support is
// explicitly unverified — so on the platform where this overlay is the only
// enforcement there is, this poll was the whole of it, and it was asleep.
//
// 3s in the background is the battery answer to the same question 600ms
// answers in the foreground: five times cheaper, and still inside the length
// of the average autoplay lead-in.
const URL_WATCH_HIDDEN_MS = 3000;

// reason -> the state that reason needs to reach a verdict. 'scope' holds the
// live session; 'parts' holds the target's part rule ({ scope, parts }), as
// sanitized by parts.js. Empty means there is nothing to watch and no timer
// runs — this file is injected into every page on the web, and a timer on all
// of them for a feature almost none of them are using would be indefensible.
const urlWatchReasons = {};
let urlWatchTimer = null;
// The interval the running timer was installed at, so a visibility change can
// tell "already at the right pace" from "needs re-pacing" without tearing a
// working timer down and putting an identical one back.
let urlWatchTimerMs = 0;
let urlWatchListening = false;
// The address the last verdict was reached for. Compared before any work is
// done, so the ordinary case (nothing moved) is one string comparison.
let watchedUrl = "";

// The single callback, and the ONE order of questions.
//
// The part question comes first — the same order checkFromStorage asks it in,
// and for the same reason it spells out there: an address the user's own rule
// leaves open was never blocked, so nothing at all may be put over it. Not a
// countdown badge, and above all not the drift screen.
//
// This used to ask scope first, on the reasoning that a pass which has stopped
// applying is the stronger fact about the page. It isn't, and the difference
// was visible from the address bar: with "only r/rust" blocked and a scoped
// pass live on an r/rust post, clicking through to r/cats — a pushState, since
// Reddit is an SPA — drifted, while typing that same r/cats address rendered
// nothing. The two paths have to agree, and the path that documents the
// invariant is the one that is right.
//
// Once the address IS gated, scope decides, exactly as it did.
function onUrlMaybeChanged() {
  let href;
  try {
    href = window.location.href;
  } catch (e) {
    return;
  }
  // A pass can run out without the address moving at all — the user simply
  // sits on the granted video until the twelve minutes are up. On Chrome the
  // check-in alarm handles that; on Safari, where the background page is
  // suspended, no alarm fires and nothing else in the page is watching the
  // clock, so the badge used to sit at 12:00 / 12:00 over a live site
  // indefinitely. So expiry is asked before the address is even compared, and
  // "nothing moved" is no longer a reason to say nothing.
  const session = urlWatchReasons.scope;
  const expired = !!session && !passIsLive(session);
  if (href === watchedUrl && !expired) return;
  watchedUrl = href;
  if (autoplayActive) sweepAutoplay();
  if (xForYouActive) sweepXForYou();

  // The part half. This page was allowed a moment ago; the SPA has moved, and
  // the address it moved to may be one the user asked to be stopped at. No
  // request was made, nothing committed, and no content script re-ran — this
  // callback is the only thing that can notice. resolvePartVerdict fails
  // closed, so an unreadable rule gates rather than opens.
  //
  // Asked before the pass questions below, expiry included: an address the
  // user's own rule leaves open was never blocked, so a pass ending is not
  // news about it and nothing may be put over it.
  const rule = urlWatchReasons.parts;
  if (rule && typeof resolvePartVerdict === "function") {
    const verdict = resolvePartVerdict(rule, href);
    // Open under their own rule. Whatever pass may be running elsewhere on the
    // site, this page is not blocked and nothing is rendered over it.
    if (!verdict.gated) {
      // ...including the countdown badge, which the invariant above names
      // explicitly and this arm used to leave painted: an SPA move from the
      // granted reel to the DM inbox kept a ticking THIS PAGE ONLY badge over
      // a page the rule leaves entirely open. The badge goes; the watcher
      // stays, because the next move may land back on a part that IS blocked
      // and this callback is still the only thing that can see it.
      if (badgeTeardown) badgeTeardown({ keepWatching: true });
      // A pass that has run out is not news about a page that never needed
      // it — but it must not be re-asked on every tick for as long as the tab
      // is open either. Forget it and leave the poll watching the part rule
      // alone, which is the only question this page still has.
      if (expired) delete urlWatchReasons.scope;
      return;
    }
    matchedPartId = verdict.partId;
  }

  // The scope half. This address is blocked; the only thing that can let the
  // user stay on it is the pass they are holding.
  //
  // Whether that pass is still running comes first. The drift screen is a
  // statement about a LIVE pass — "you have got 4:12 left, and it was for
  // that video" — and rendering it off an expired one produced exactly the
  // frozen "You've got 0:00 left" screen with a "Back to it" button that
  // leads back to a page the pass no longer covers. When the pass is over the
  // honest screen is the check-in, which is the same one the background's
  // alarm asks for and has a coach behind it.
  if (session && expired) {
    showPassExpired(session);
    return;
  }
  if (session && typeof sessionCoversUrl === "function") {
    if (!sessionCoversUrl(session, href)) {
      showScopeDrift(session);
      return;
    }
    // Back on the page the pass was granted for, and blocked — so the badge
    // belongs here. It is re-rendered rather than assumed still present,
    // because the excursion arm above tears it down: a move onto a page the
    // part rule leaves open removes the badge (it must — nothing may sit over
    // an unblocked page), and badgeTeardown nulls itself on the way out, so
    // nothing was left to bring it back. That left a user on a live pass with
    // no timer, no scope label and, worse, no "Finished" button — the one
    // affordance the whole scoped-pass idea is sold on, which is ending early
    // and keeping the minutes you did not spend. Closing the tab was the only
    // way left to it.
    if (!badgeTeardown) renderStatusBadge(session);
    return;
  }

  if (!rule) return;
  // The old page's title, video and snippet describe somewhere they no longer
  // are, and the coach would quote them back with confidence.
  capturedPageCtx = null;
  // Not showGate() directly: the background may have a live session, a locked
  // account or an intention already spent here, and runCheck is what
  // knows how to ask. It falls back to checkFromStorage on its own when the
  // worker is dead, and both paths reach this same verdict again.
  runCheck();
}

// How often the poll should be running right now. A document that does not
// report visibility at all is treated as visible — the faster of the two, so
// an engine we cannot ask is watched properly rather than leniently.
function urlWatchIntervalMs() {
  try {
    return document.visibilityState === "hidden" ? URL_WATCH_HIDDEN_MS : URL_WATCH_MS;
  } catch (e) {
    return URL_WATCH_MS;
  }
}

// One timer, re-paced. Visibility changes what it costs, never whether it runs.
function installUrlWatchTimer() {
  const ms = urlWatchIntervalMs();
  if (urlWatchTimer != null && urlWatchTimerMs === ms) return;
  if (urlWatchTimer != null) clearInterval(urlWatchTimer);
  urlWatchTimerMs = ms;
  urlWatchTimer = setInterval(onUrlMaybeChanged, ms);
}

// A tab changing visibility re-paces the poll and then asks immediately: on
// the way back because the answer is wanted now, and on the way out because
// the move that hid the tab may be the very one that left the granted page.
function onUrlWatchVisibilityChange() {
  installUrlWatchTimer();
  onUrlMaybeChanged();
}

function startUrlWatch() {
  if (!Object.keys(urlWatchReasons).length) return;
  if (!urlWatchListening) {
    // popstate and hashchange are the two in-page navigations the browser does
    // announce; the poll is for pushState, which it does not.
    window.addEventListener("popstate", onUrlMaybeChanged);
    window.addEventListener("hashchange", onUrlMaybeChanged);
    document.addEventListener("visibilitychange", onUrlWatchVisibilityChange);
    urlWatchListening = true;
  }
  installUrlWatchTimer();
}

// Idempotent: arming twice for the same reason replaces the state and leaves
// one timer running.
function armUrlWatch(reason, state) {
  urlWatchReasons[reason] = state;
  try {
    watchedUrl = window.location.href;
  } catch (e) {
    watchedUrl = "";
  }
  startUrlWatch();
}

// A part rule edited in Settings while this page is open.
//
// Nothing else can deliver that here. A host carrying a part rule has no
// declarativeNetRequest redirect (see domainsNeedingRedirect), and the gate
// backstop only runs on a navigation that commits — so a tab sitting on an
// allowed part of a site would keep the rule it was given until something
// happened to it, and a user who had just tightened the rule in another tab
// would watch the page they meant to shut stay open.
//
// Registered lazily, and only on a page a part rule actually let through: this
// file runs on every page on the web, and a storage listener on all of them
// for a feature almost none of them use is the same cost the timer above is
// careful about.
let partRuleWatchSubscribed = false;
function subscribePartRuleChanges() {
  if (partRuleWatchSubscribed) return;
  partRuleWatchSubscribed = true;
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes || !changes.domainLimits || !matchedDomain) return;
      const entry = limitEntryFor(matchedDomain, { domainLimits: changes.domainLimits.newValue || {} });
      if ((currentSession || !handled) && !document.getElementById("intention-root")) applyGrayscale(isGrayscaleOn(entry));
      if (openBySchedule) {
        if (isScheduleActive(entry)) runCheck();
        return;
      }
      // Always re-apply UI hiding & autoplay settings live (including during active passes).
      if (currentSession || !handled) {
        applyPageEnvironment({
          rule: entry,
          host: matchedDomain,
          session: currentSession,
          trustedAllowed: matchedTrustedAllowed
        });
      }
      if (!urlWatchReasons.parts || handled) return;
      if (!hasPageRule(entry)) {
        // No rule left to be outside of: either the whole host is blocked
        // again, or it is not blocked at all. Both answers come from the
        // ordinary path, so hand it back to it.
        stopUrlWatch();
        runCheck();
        return;
      }
      armUrlWatch("parts", pageRuleFor(entry));
      // armUrlWatch banks the current address as "already judged", which is
      // exactly wrong here: the address has not moved, the RULE has, and this
      // page has to be judged again under it.
      watchedUrl = "";
      onUrlMaybeChanged();
    });
  } catch (e) {
    /* no storage listener available — the next navigation re-reads the rule */
  }
}

// Everything, not just one reason. Whatever put Intention's own UI on this
// page has taken the decision over, and a timer that outlives it can only
// re-cover an overlay that replaced it — the exact failure the badge's own
// teardown exists to prevent.
function stopUrlWatch() {
  for (const key of Object.keys(urlWatchReasons)) delete urlWatchReasons[key];
  if (urlWatchTimer != null) {
    clearInterval(urlWatchTimer);
    urlWatchTimer = null;
  }
  urlWatchTimerMs = 0;
  if (urlWatchListening) {
    window.removeEventListener("popstate", onUrlMaybeChanged);
    window.removeEventListener("hashchange", onUrlMaybeChanged);
    document.removeEventListener("visibilitychange", onUrlWatchVisibilityChange);
    urlWatchListening = false;
  }
}

// The pass is still running; this is just no longer the page it was for.
//
// Deliberately LLM-free and instant. The user did not do anything wrong and
// there is nothing to talk about: they were told the pass was for one page,
// they left it, and the block came back exactly as described. A coach
// conversation here would read as the tool having changed its mind.
function showScopeDrift(session) {
  // The badge's re-attach observer would put it back on top of the overlay,
  // still counting, so it goes first — same ordering the check-in path uses.
  if (badgeTeardown) badgeTeardown();
  stopUrlWatch();
  markHandled();
  try {
    // This is what stops the next video: ensureBodyAndHush pauses and mutes
    // everything playing, then empties the document behind the overlay.
    ensureBodyAndHush();
    injectOverlayStyle();
    renderScopeDriftUI(session);
  } catch (e) {
    console.error(INT_LOG, "failed to render the scope drift screen:", e);
  }
}

// The pass ran out while this page was still open.
//
// The same screen the background's check-in alarm asks for, reached from
// inside the page because on Safari that alarm may never fire: the background
// page is suspended, nothing is counting, and the badge would otherwise go on
// showing a finished pass over a live site. The user is not stranded by it —
// the check-in is a coach conversation, so more time is one message away, and
// closing the tab banks the minutes exactly as it does on the alarm path.
function showPassExpired(session) {
  const domain =
    (session && session.domain) || matchedDomain || window.location.hostname;
  renderCheckinTakeover(domain);
}

// Puts the check-in up over the page, the way the gate goes up over it.
//
// Returns whether it actually rendered, which is not decoration: the caller in
// setupInterruptionListener answers the background with it, and the background
// banks the pass when the answer is no. See the comment there.
function renderCheckinTakeover(domain) {
  // The pass has run out, so this has to block the page the same way the gate
  // does. Rendering the panel alone left the site fully live behind it: video
  // kept playing, the page kept scrolling, and an SPA re-render could drop the
  // panel entirely — leaving no block at all.
  //
  // Order matters. The badge's own observer re-attaches it whenever it leaves
  // the body, so it must be stopped before ensureBodyAndHush() wipes the body,
  // or it reappears on top of the overlay still counting a session that has
  // ended.
  if (badgeTeardown) badgeTeardown();
  markHandled();
  try {
    // The page they actually ended up on is the whole point of a check-in —
    // capture it before the overlay empties the document, otherwise the coach
    // can't tell they drifted off what they asked for.
    capturePageContext();
    ensureBodyAndHush();
    injectOverlayStyle();
    renderIntentionGateUI({ mode: "checkin", domain });
    return true;
  } catch (e) {
    console.error(INT_LOG, "failed to render the check-in:", e);
    return false;
  }
}

runCheck();

if (typeof document.visibilityState !== "undefined") {
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible" && !handled) {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      runCheck();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
}

// Safari restores back/forward navigations from the page cache without
// re-running content scripts, so a page that slipped through unchecked (or
// whose pass has since expired) would come back ungated. `persisted` marks
// exactly those restores.
window.addEventListener("pageshow", (event) => {
  if (event.persisted && !handled) runCheck();
});

// The document_start pass can lose its race outright: Safari runs a cross-site
// navigation in a fresh web process, and the check can go out before the
// background page on the other end is listening. These two cost nothing once
// the page has been decided — runCheck returns on `handled` — and give a lost
// first check somewhere to be picked up rather than being the whole visit's
// only attempt.
document.addEventListener("DOMContentLoaded", () => {
  if (!handled) runCheck();
});
window.addEventListener("load", () => {
  if (!handled) runCheck();
});

function ensureBodyAndHush() {
  // Silence first: after the wipe below, anything already playing is no longer
  // findable in the document — and a check-in goes up over a page that is
  // usually mid-video.
  stopAutoplayKiller();
  stopXForYouHiding();
  applyGrayscale(false);
  hushPage();
  document.documentElement.style.overflow = "hidden";
  if (!document.body) {
    const body = document.createElement("body");
    document.documentElement.appendChild(body);
  } else {
    document.body.innerHTML = "";
  }
  document.body.style.overflow = "hidden";
}

// The gate goes up while the page underneath it is usually still loading, and
// the obvious move — window.stop() — is the one thing that must not happen
// here. Safari runs a cross-site navigation in a fresh web process and keeps
// the page you were already on up on screen until that load commits to the
// browser. Stopping it first cancels the swap outright: the tab sits on the
// *previous* page with the progress bar stuck, the address bar naming a site
// that never arrives, and the gate rendered into a document nobody is ever
// shown. That is the "typing a blocked domain just hangs on loading" failure,
// and it is worse than no gate at all — the navigation can't finish either,
// so there is nothing to gate and nothing to go back to.
//
// Waiting for a frame or two doesn't help: those frames run in the process
// that hasn't been swapped in yet. So let the page finish arriving behind the
// overlay, which covers it completely, and take away the one part of it that
// can still get through — sound. Media is paused and muted the moment it
// tries to play, including whatever the rest of the load brings in.
//
// The document-level listener alone was not enough, because the wipe that
// follows (ensureBodyAndHush) DETACHES every element it removes rather than
// destroying it. A site's player keeps its own reference to its <video>, and
// a detached element can still play — audio and all — while its `play` event
// no longer passes through the document, so the capture listener never hears
// it. So every element hushed here also gets a listener of its own, which
// fires wherever the element now lives. Media created detached and never
// inserted (`new Audio()` in the page's own world) is out of reach of an
// isolated-world content script entirely.
//
// Nothing removes these. Lifting a gate is always a reload (see the drift
// screen's way back, and onGranted), which takes the listeners, the elements
// and this whole script with it — so a release path would only ever run on a
// page that is about to stop existing.
let hushedMedia = null;

function hushMedia(media) {
  if (!media || typeof media.pause !== "function") return;
  try {
    media.pause();
    media.muted = true;
  } catch (e) {
    /* not every element that fires play answers to both */
  }
  if (hushedMedia.has(media)) return;
  hushedMedia.add(media);
  try {
    media.addEventListener("play", () => hushMedia(media));
  } catch (e) {}
}

function hushPage() {
  // Once per page: the gate and a later check-in both come through here, and
  // a second document listener would only hush everything twice.
  if (!hushedMedia) {
    hushedMedia = new WeakSet();
    document.addEventListener("play", (event) => hushMedia(event.target), true);
  }
  document.querySelectorAll("video, audio").forEach(hushMedia);
}

function runWhenBodyExists(callback) {
  if (document.body) {
    callback();
  } else {
    const observer = new MutationObserver((mutations, obs) => {
      if (document.body) {
        obs.disconnect();
        callback();
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }
}

// Only reachable on a site that is already on the blocklist (see
// applyCheckResult) — so the blocking half of setup clearly ran, and what is
// missing is the rest of the wizard.
function showFocusBlocked(focusSession) {
  if (handled) return;
  if (badgeTeardown) badgeTeardown();
  if (driftTeardown) driftTeardown();
  if (focusTeardown) { focusTeardown(); focusTeardown = null; }
  markHandled();
  try {
    ensureBodyAndHush();
    injectOverlayStyle();
    const existing = document.getElementById("intention-root");
    if (existing) existing.remove();
    const root = document.createElement("div");
    root.id = "intention-root";
    const column = document.createElement("div");
    column.className = "int-column";
    const heading = document.createElement("h1");
    heading.textContent = "Focus running";
    const mount = document.createElement("div");
    mount.className = "int-focus";
    column.appendChild(heading);
    column.appendChild(mount);
    root.appendChild(column);
    document.body.appendChild(root);
    const detach = keepAttached(root);
    const stopView = typeof renderFocusGateView === "function"
      ? renderFocusGateView(mount, focusSession, {
        targetLabel: matchedDomain || window.location.hostname,
        closeLabel: "Back to work",
        onWalkAway: () => {
          chrome.runtime.sendMessage({ action: "closeCurrentTab" });
          try { window.close(); } catch (e) {}
        },
        onRequestEarlyExit: () => askBackground({ action: "requestFocusEarlyExit" }, 5000).catch(() => null),
        onStopEarly: (reason) => askBackground({ action: "stopFocusSession", reason }, 5000),
        onFocusEnded: () => {
          window.location.reload();
        }
      })
      : () => {};
    focusTeardown = () => {
      stopView();
      detach();
      root.remove();
    };
  } catch (e) {
    console.error(INT_LOG, "failed to render focus screen:", e);
  }
}

function renderSetupNeededUI() {
  renderInterstitial(
    "This site is blocked, but setup was never finished, so there's no coach here to talk to yet.",
    "Finish setup",
  );
}

// No AI access on this device. A content script can't run a purchase — it has
// no store bridge and lives inside an arbitrary web page — so it hands the user
// to the settings page, which does. The site stays blocked either way.
function renderAccessNeededUI() {
  renderInterstitial(
    "Your coach needs either coaching credit or your own API key. Set one up and this page will let you talk your way through.",
    "Set up access",
    "settings",
  );
}

function renderInterstitial(subtitle, buttonLabel, section) {
  const existing = document.getElementById("intention-root");
  if (existing) existing.remove();
  const root = document.createElement("div");
  root.id = "intention-root";
  const column = document.createElement("div");
  column.className = "int-column";
  const heading = document.createElement("h1");
  heading.textContent = "Intention";
  const subtitleEl = document.createElement("p");
  subtitleEl.className = "int-subtitle";
  subtitleEl.textContent = subtitle;
  const button = document.createElement("button");
  button.id = "int-open-options";
  button.textContent = buttonLabel;
  column.appendChild(heading);
  column.appendChild(subtitleEl);
  column.appendChild(button);
  root.appendChild(column);
  document.body.appendChild(root);
  // An SPA re-rendering <body> must not be able to drop the block.
  keepAttached(root);
  button.addEventListener("click", () => {
    chrome.runtime.sendMessage(
      section ? { action: "openOptions", section } : { action: "openOptions" },
    );
  });
}

// The page-scoped counterpart to the gate: the pass is still running, this is
// simply not the page it was granted for.
//
// Three ways out, and the order is the argument. Going back to what they asked
// for is the primary action, because it is what they said they wanted ten
// minutes ago. Talking to the coach about THIS page is a real option rather
// than a trap — a scoped pass with no escape hatch reads as one — and it
// spends a grant, exactly as any other conversation would. Stopping is the
// third, and it banks the minutes they did not use.
function renderScopeDriftUI(session) {
  // Whatever this replaces goes first, its re-attach observer included: an
  // observer left running puts the screen it belongs to straight back on top
  // of this one the next time the body is re-rendered.
  if (driftTeardown) driftTeardown();
  const existing = document.getElementById("intention-root");
  if (existing) existing.remove();

  const scope = (session && session.scope) || {};
  const remainingMs = Math.max(
    0,
    session.startTime + Number(session.intervalMinutes || 0) * 60000 - Date.now(),
  );
  const remainingMin = Math.floor(remainingMs / 60000);
  const remainingSec = Math.floor((remainingMs % 60000) / 1000);
  const remaining = `${remainingMin}:${String(remainingSec).padStart(2, "0")}`;

  const root = document.createElement("div");
  root.id = "intention-root";
  const column = document.createElement("div");
  column.className = "int-column";

  // h1 is the gate's micro-label eyebrow; it says what state they are in, not
  // what went wrong.
  const eyebrow = document.createElement("h1");
  eyebrow.textContent = "Pass still running";
  const heading = document.createElement("p");
  heading.className = "int-subtitle";
  heading.textContent = "That pass was for one page";

  const messages = document.createElement("div");
  messages.className = "int-messages";
  const body = document.createElement("div");
  body.className = "int-msg int-msg-assistant";
  // The label came off the page, so it is only ever set as text — and it is
  // quoted rather than asserted, because it is their words for it, not ours.
  body.textContent = scope.label
    ? `You've got ${remaining} left, and it was for "${scope.label}". This is somewhere else.`
    : `You've got ${remaining} left, and it was for the page you asked about. This is somewhere else.`;
  messages.appendChild(body);

  const actions = document.createElement("div");
  actions.className = "int-drift-actions";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "int-primary-btn";
  backBtn.textContent = "Back to it";

  const askBtn = document.createElement("button");
  askBtn.type = "button";
  askBtn.className = "int-secondary";
  askBtn.textContent = "Ask about this instead";

  const doneBtn = document.createElement("button");
  doneBtn.type = "button";
  doneBtn.className = "int-secondary";
  doneBtn.textContent = "I'm done here";

  actions.appendChild(backBtn);
  // Withheld when there is demonstrably no coach to ask. This screen is
  // reached before applyCheckResult's `locked` branch, so a balance that ran
  // out mid-pass still renders a fully live "Ask about this instead" — and
  // pressing it ends the pass FIRST and discovers there is no coach second.
  // The minutes are banked, the drift screen is gone, and with it "Back to
  // it": the user cannot return to the page they had eight minutes left on.
  // Nothing lied to them about money; the button just spent something it
  // could not deliver on. A null route means we have not asked, which is not
  // the same as knowing, so the offer stands there.
  if (matchedAccessRoute !== "locked") actions.appendChild(askBtn);
  actions.appendChild(doneBtn);

  const note = document.createElement("p");
  note.className = "int-drift-note";
  note.textContent = "You are only charged for the minutes you actually used.";

  column.appendChild(eyebrow);
  column.appendChild(heading);
  column.appendChild(messages);
  column.appendChild(actions);
  column.appendChild(note);
  root.appendChild(column);
  document.body.appendChild(root);
  // An SPA re-rendering <body> must not be able to drop the block.
  const detach = keepAttached(root);

  // The way out, for the one thing that outranks this screen. See the check-in
  // handler in setupInterruptionListener: a check-in has a conversation to
  // have and minutes to bank, and this screen has neither, so it stands down
  // rather than swallowing it. Cleared as soon as it is spent, so that a
  // check-in arriving later cannot mistake the gate this screen handed over to
  // for a drift screen it may walk over.
  function teardown() {
    detach();
    root.remove();
    if (driftTeardown === teardown) driftTeardown = null;
  }
  driftTeardown = teardown;

  const domain = session.domain || matchedDomain || window.location.hostname;

  // A real navigation, not a history entry: the page underneath has been
  // emptied by ensureBodyAndHush, so the way back is to load it again. The
  // session is left alone — they are returning to the thing it is for.
  backBtn.addEventListener("click", () => {
    if (scope.url) window.location.href = scope.url;
    else window.location.reload();
  });

  // Ends the scoped pass on its own terms (banking the minutes actually used
  // under its own outcome) and opens a normal gate for where they are now.
  //
  // WAITED FOR, not fired off. Both halves of this touch the same session key:
  // endSession retires it, and a grant won at the gate that replaces this
  // screen writes a new one under it. Started together, the order they land in
  // is the storage queue's business — and the losing order has retireSessionKey
  // deleting the pass the user just won, or grantSession banking it a second
  // time as 'extended'. One round trip is cheap next to a conversation.
  //
  // It must not become a trap if the worker never answers, so the gate is
  // rendered on the failure path too (askBackground rejects on a timeout, and
  // both paths run `proceed`). Until then the drift screen stays up: the user
  // is never left looking at a page with nothing on it.
  askBtn.addEventListener("click", () => {
    askBtn.disabled = true;
    const proceed = () => {
      // Something else took the page while we waited — a check-in, or a second
      // drift render. Whatever it is owns the page now; do not paint over it.
      if (driftTeardown !== teardown) return;
      currentSession = null;
      // This screen is spent: what replaces it is a conversation, and a
      // conversation is not something a check-in may sweep away.
      teardown();
      renderChatUI({ mode: "gate", domain });
    };
    askBackground(
      { action: "endSession", domain, reason: "left_page" },
      END_SESSION_HANDOVER_MS,
    ).then(proceed, proceed);
  });

  // Same as the badge's "Finished": the background banks the time and closes
  // the tab.
  doneBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({
      action: "endSession",
      domain,
      reason: "fulfilled",
    });
  });
}

// The coach. Only ever reached from the intention gate once today's opens are
// spent (or from the scope-drift screen, which is already past them), and only
// by the user choosing it — a conversation spends credit, so it never starts
// on its own.
function renderChatUI({ mode, domain }) {
  if (document.getElementById("intention-root")) {
    document.getElementById("intention-root").remove();
  }

  // At the gate, name the PART when there is one. "instagram.com — let's check
  // in" is a sentence about a site they may well have every right to be on
  // under their own rule; "Reels on instagram.com" is the thing they actually
  // asked to be stopped at, and saying so is the difference between the block
  // reading as arbitrary and reading as theirs.
  //
  // Not at check-in: a pass covers the whole target for its length, so the
  // part that opened the gate half an hour ago may be nowhere near where they
  // are now, and naming it there would be stale.
  const partHere = mode === "gate" && matchedPartId && typeof partLabel === "function"
    ? partLabel(matchedPartId)
    : "";
  const subtitle =
    mode === "gate"
      ? `${partHere ? `${partHere} on ` : ""}${domain}: let's check in before you go through`
      : `${domain}: your time is up`;

  const root = document.createElement("div");
  root.id = "intention-root";
  // The subtitle carries a domain name, which reaches us from stored config —
  // set it as text below rather than interpolating markup into innerHTML.
  root.innerHTML = `
    <div class="int-column">
      <h1>Intention</h1>
      <p class="int-subtitle"></p>
      <div class="int-stats-row" id="int-stats-row" style="display: none;"></div>
      <div class="int-credit-note" id="int-credit-note" hidden></div>
      <div class="int-messages" id="int-messages"></div>
      <div class="int-composer">
        <input type="text" id="int-input" placeholder="Type your reply…" autocomplete="off">
        <button id="int-send">Send</button>
      </div>
      <div class="int-close-row">
        <button id="int-close" class="int-secondary">Close tab</button>
      </div>
    </div>
  `;
  root.querySelector(".int-subtitle").textContent = subtitle;
  document.body.appendChild(root);
  // An SPA re-rendering <body> must not be able to drop the block.
  keepAttached(root);

  const messagesEl = document.getElementById("int-messages");
  const inputEl = document.getElementById("int-input");
  const sendBtn = document.getElementById("int-send");
  const closeBtn = document.getElementById("int-close");

  loadStatsRow(domain, (stats) => { domainStats = stats; });

  // The hardcoded greetings the gate used to open with, kept as the offline
  // fallback: if the LLM opener can't be fetched, this line still stands the
  // gate up.
  const OPENER_FALLBACK =
    mode === "gate"
      ? `Hey. I see you've opened ${domain}. What's going on? What are you hoping to get out of it?`
      : `Time check. Your time on ${domain} is up. Did you get what you came for?`;

  // The loop itself is gate-ui.js's, shared with coaching.js. What is
  // host-specific is here: the transport — this gate is injected into the page
  // it is standing on, so it has a page worth describing and a real
  // sender.tab, and needs neither the tab-id dance nor an app label — and what
  // a locked account or a granted pass means from inside that page.
  const conversation = createGateConversation({
    messages: messagesEl,
    input: inputEl,
    sendButton: sendBtn,
    openerFallback: OPENER_FALLBACK,
    sendChat: (userMessage) =>
      sendChatMessage({
        action: "chat",
        mode,
        domain,
        // capturePageContext() merges rather than replaces, so this picks up
        // anything the page has revealed since — at check-in the page ran
        // fully — without discarding what was captured before the overlay
        // wiped it.
        pageContext: capturePageContext(),
        // Absent rather than empty when opening the conversation: the
        // background reads the missing key as "no user turn yet" and records
        // its own marker turn instead.
        ...(userMessage ? { userMessage } : {}),
      }),
    onLocked: renderAccessNeededUI,
    // The gate is drawn over the page it is gating, so getting the user
    // through is a reload: the check runs again, finds the pass, and stands
    // down.
    // A pass pinned somewhere else (the coach's open_page) goes there; any
    // other pass reloads the page it was granted on.
    onGranted: (session) => setTimeout(() => {
      const pinned = session && session.scope && session.scope.url;
      if (pinned && !sessionCoversUrl(session, window.location.href)) window.location.href = pinned;
      else window.location.reload();
    }, 600),
    onOpenSettings: () =>
      chrome.runtime.sendMessage({ action: "openOptions", section: "settings" }),
  });

  conversation.wireComposer();

  closeBtn.addEventListener("click", () => {
    if (mode === "checkin") {
      chrome.runtime.sendMessage({ action: "endSession", domain, reason: "fulfilled" });
      window.close();
      return;
    }
    // Closing the gate without taking time is a walk-away, the exact habit
    // this tool exists to build. Record it first — 'walked_away' no longer
    // auto-closes the tab on the background side — then show the moment and
    // ask the background to close the tab, because a content script can't
    // reliably window.close() a user-opened tab.
    chrome.runtime.sendMessage({ action: "endSession", domain, reason: "walked_away" });
    showWalkAwayMoment(() => {
      chrome.runtime.sendMessage({ action: "closeCurrentTab" });
      window.close();
    }, domainStats);
  });
  inputEl.focus();

  // Every visit opens on an empty chat and the coach speaks first. The day's
  // earlier conversation stays in the coach's transcript (see transcriptKeyFor
  // in background.js), so it is remembered without being replayed on screen.
  conversation.attemptOpen();
}

// The gate. What it offers is decided by the intention and nothing else:
//
//   opens left       one tap for a pass of the intention's length — no
//                    conversation, no credit
//   spent, coachable the coach, offered and never started unasked
//   spent, locked    a top-up, because the coach is the only way past
//
// A check-in is the same screen at the other end of a pass: another open if
// one is left, otherwise the same offer of the coach.
function renderIntentionGateUI({ mode, domain }) {
  const existing = document.getElementById("intention-root");
  if (existing) existing.remove();

  const partHere = mode === "gate" && matchedPartId && typeof partLabel === "function"
    ? partLabel(matchedPartId)
    : "";

  const root = document.createElement("div");
  root.id = "intention-root";
  root.innerHTML = `
    <div class="int-column">
      <h1>Intention</h1>
      <div class="int-intention">
        <p class="int-target"></p>
        <p class="int-count"></p>
        <div class="int-dots" aria-hidden="true"></div>
        <p class="int-lede"></p>
      </div>
      <div class="int-judge" id="int-judge" hidden></div>
      <div class="int-messages" id="int-messages"></div>
      <div class="int-actions" id="int-gate-actions"></div>
      <p class="int-note" hidden></p>
      <div class="int-usage" id="int-usage" hidden></div>
    </div>
  `;
  document.body.appendChild(root);
  // An SPA re-rendering <body> must not be able to drop the block.
  keepAttached(root);

  const targetEl = root.querySelector(".int-target");
  const countEl = root.querySelector(".int-count");
  const dotsEl = root.querySelector(".int-dots");
  const ledeEl = root.querySelector(".int-lede");
  const judgeEl = root.querySelector("#int-judge");
  const messagesEl = root.querySelector("#int-messages");
  const actionsEl = root.querySelector("#int-gate-actions");
  const noteEl = root.querySelector(".int-note");
  const visitDraft = { reason: "", minutes: null };
  // The check-in asks "did you get what you came for?" before it offers
  // anything; more time only appears once they say they need it.
  let checkinAnswered = mode !== "checkin";
  let lastPassReason = "";
  let shownIntention = null;

  renderTargetHeading(targetEl, {
    domain,
    label: mode === "checkin"
      ? `Time's up on ${domain}`
      : `${partHere ? `${partHere} on ` : ""}${domain}`,
  });

  loadStatsRow(domain, (stats) => { domainStats = stats; });
  // The last seven days on this site, under the actions. A browser has no
  // device-wide record of time on a site, so there is no device source to
  // hand in: the strip draws Intention's own tracking of passes.
  loadUsageHistory(domain);

  const leave = (onTime) => {
    if (mode === "checkin") {
      chrome.runtime.sendMessage({ action: "endSession", domain, reason: "fulfilled" });
      const close = () => {
        chrome.runtime.sendMessage({ action: "closeCurrentTab" });
        window.close();
      };
      if (onTime === true) showWalkAwayMoment(close, domainStats, ON_TIME_LINE);
      else close();
      return;
    }
    // Closing the gate without taking time is a walk-away, the exact habit
    // this tool exists to build. Recorded first, then the moment, then the
    // background closes the tab — a content script can't reliably
    // window.close() a user-opened tab.
    chrome.runtime.sendMessage({ action: "endSession", domain, reason: "walked_away" });
    showWalkAwayMoment(() => {
      chrome.runtime.sendMessage({ action: "closeCurrentTab" });
      window.close();
    }, domainStats);
  };

  const button = (label, className, onClick) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = className;
    el.textContent = label;
    el.addEventListener("click", onClick);
    actionsEl.appendChild(el);
    return el;
  };

  const paint = (intention) => {
    shownIntention = intention;
    const { opens, minutesEach } = intention;
    const isDailyTime = intention.mode === "dailyTime";
    const used = Math.min(opens, Math.max(0, Number(intention.opensUsed) || 0));
    const left = isDailyTime
      ? Math.max(0, Math.min(Number(intention.minutesLeft) || 0,
        intention.visitMinutesMax == null ? Infinity : Number(intention.visitMinutesMax) || 0))
      : Math.max(0, opens - used);

    dotsEl.textContent = "";
    for (let i = 0; i < opens; i++) {
      const dot = document.createElement("span");
      dot.className = i < used ? "int-dot int-dot-used" : "int-dot";
      dotsEl.appendChild(dot);
    }
    actionsEl.textContent = "";
    messagesEl.textContent = "";

    if (!checkinAnswered) {
      countEl.textContent = "";
      ledeEl.textContent = "";
      renderCheckinQuestion(actionsEl, {
        reason: lastPassReason,
        onDone: () => leave(true),
        onMore: () => {
          checkinAnswered = true;
          paint(shownIntention);
        },
      });
      return;
    }

    const pause = mode === "checkin" ? 0 : intention.gatePauseSeconds;
    const ownLine = mode === "checkin" ? "" : fillGateLine(intention.gateLine, intention);
    const longerAvailable = !!(intention.longerAllowance && intention.longerAllowance.available);
    if (left > 0 || longerAvailable) {
      countEl.textContent = left <= 0 && longerAvailable
        ? `Longer allowance available \u00b7 up to ${intention.longerAllowance.minutes} min`
        : isDailyTime
          ? `${left} of ${intention.dailyMinutes} minutes left today`
          : mode === "checkin"
            ? `${left} of ${opens} ${opens === 1 ? "open" : "opens"} left today · ${minutesEach} min`
            : `Open ${used + 1} of ${opens} today · ${minutesEach} min`;
      ledeEl.textContent = mode === "checkin"
        ? isDailyTime ? "Done, or use some of today's remaining time?" : "Done, or another open?"
        : ownLine || "You set this intention yourself. Is this one of those times?";
      let take;
      const paintTake = (state) => {
        if (!take || gatePauseLeft(pause) > 0) return;
        take.disabled = !state.valid;
        take.textContent = intentionTakeLabel(intention, mode, state.minutes);
      };
      const form = createIntentionVisitForm(actionsEl, intention, visitDraft, paintTake);
      // Leaving is the outcome this tool exists for, so it is the button with
      // the weight, and it comes first. Taking the time is still one tap.
      const choices = document.createElement("div");
      choices.className = "int-choice-row";
      actionsEl.appendChild(choices);
      const leaveBtn = button(mode === "checkin" ? "I'm done after all" : "Leave", "int-solid-btn", leave);
      choices.appendChild(leaveBtn);
      take = button(
        intentionTakeLabel(intention, mode, form.read().minutes),
        "int-outline-btn",
        () => {
          const visit = form.read();
          if (!visit.valid) return;
          take.disabled = true;
          const seen = capturePageContext() || {};
          chrome.runtime.sendMessage({ action: "intentionGrant", domain, isApp: false, reason: visit.reason, minutes: visit.minutes, useLongerAllowance: !!visit.useLongerAllowance, startedOn: seen.videoTitle || seen.threadTitle || seen.title || undefined }, (resp) => {
            if (chrome.runtime.lastError) {
              take.disabled = !form.read().valid;
              addMessage(messagesEl, "assistant", "Couldn't open a pass. Please try again.");
              return;
            }
            if (resp && resp.grantedSession) {
              window.location.reload();
              return;
            }
            if (resp && resp.intention) {
              paint(resp.intention);
              return;
            }
            take.disabled = !form.read().valid;
            addMessage(messagesEl, "assistant", "Couldn't open a pass. Please try again.");
          });
        },
      );
      choices.appendChild(take);
      holdForGatePause(take, pause, () => paintTake(form.read()));
      return;
    }

    if (intention.noPasses) {
      countEl.textContent = "Never opens";
      ledeEl.textContent = ownLine || "You set this site to stay closed.";
      button("Close", "int-solid-btn", leave);
      return;
    }

    countEl.textContent = isDailyTime
      ? intention.visitMinutesMax === 0 && intention.minutesLeft > 0
        ? "No time left for a visit today"
        : `All ${intention.dailyMinutes} minutes used today`
      : opens === 0
      ? "Blocked · no opens"
      : `All ${opens} ${opens === 1 ? "open" : "opens"} used today`;

    if (matchedAccessRoute === "locked") {
      ledeEl.textContent = isDailyTime
        ? "Today's time is used. More time means talking to the coach, which needs coaching credit or your own API key."
        : opens === 0
        ? "You chose not to open this at all. Getting past that means talking to the coach, which needs coaching credit or your own API key."
        : "That was today's intention. More time today means talking to the coach, which needs coaching credit or your own API key.";
      button("Top up", "int-solid-btn", () => {
        chrome.runtime.sendMessage({ action: "openOptions", section: "unlock" });
      });
    } else {
      ledeEl.textContent = ownLine ? ownLine : isDailyTime
        ? "Today's time is used. If something genuinely needs more, you can make your case to the coach."
        : opens === 0
        ? "You chose not to open this at all. If something genuinely needs it, you can make your case to the coach."
        : "That was today's intention. If something genuinely needs more, you can make your case to the coach.";
      const ask = button("Ask the coach", "int-solid-btn", () => renderChatUI({ mode, domain }));
      holdForGatePause(ask, pause, () => {
        ask.disabled = false;
        ask.textContent = "Ask the coach";
      });
    }
    button(mode === "checkin" ? "I'm done after all" : "Close", "int-secondary", leave);
  };

  paint(matchedIntention || { opens: 0, minutesEach: 10, opensUsed: 0 });

  // The live count. The check result carried one, but a check-in arrives a
  // whole pass later and the storage fallback never had one at all.
  try {
    chrome.runtime.sendMessage({ action: "getBlockInfo", domain }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.intention) return;
      if (!document.body.contains(root)) return;
      matchedIntention = resp.intention;
      if (resp.lastPass && resp.lastPass.reason) lastPassReason = resp.lastPass.reason;
      paint(resp.intention);
    });
  } catch (e) {}

  // Automatic YouTube video check (P3.2): runs in the background when enabled,
  // while leaving the normal gate buttons live immediately. Falls back cleanly
  // to today's gate whenever offline, locked, disabled, or not a video.
  if (
    mode === "gate" &&
    matchedAutoJudgeYouTube &&
    typeof renderVideoJudgeCard === "function" &&
    typeof hostOnDomain === "function" &&
    hostOnDomain(domain, "youtube.com") &&
    typeof extractYouTubeVideoId === "function" &&
    extractYouTubeVideoId(window.location.href) &&
    !/\/shorts(?:\/|$)/i.test(window.location.pathname)
  ) {
    renderVideoJudgeCard(judgeEl, { status: "checking" });
    try {
      chrome.runtime.sendMessage(
        {
          action: "judgeYouTubeVideo",
          domain,
          url: window.location.href,
          pageContext: capturedPageCtx || capturePageContext() || undefined
        },
        (verdict) => {
          if (chrome.runtime.lastError || !document.body.contains(root)) {
            renderVideoJudgeCard(judgeEl, null);
            return;
          }
          renderVideoJudgeCard(judgeEl, verdict, {
            onStartStudyPass: (v, btn) => {
              if (!v || !v.pageScope || !v.pageScope.key) return;
              if (btn) btn.disabled = true;
              chrome.runtime.sendMessage(
                { action: "claimStudyPass", domain, scopeKey: v.pageScope.key },
                (resp) => {
                  if (chrome.runtime.lastError || !resp || !resp.grantedSession) {
                    if (btn) btn.disabled = false;
                    addMessage(messagesEl, "assistant", "Couldn't open that study pass. Please try again.");
                    return;
                  }
                  window.location.reload();
                }
              );
            },
            onAskCoach: () => renderChatUI({ mode, domain })
          });
        }
      );
    } catch (e) {
      renderVideoJudgeCard(judgeEl, null);
    }
  }

  // The streak, quietly, and only while there is an open to take: next to a
  // spent intention it would read as pressure rather than as a fact.
  try {
    chrome.runtime.sendMessage({ action: "getStatsSummary" }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.streak) return;
      const days = Number(resp.streak.days) || 0;
      const left = matchedIntention?.mode === "dailyTime"
        ? Math.min(matchedIntention.minutesLeft, matchedIntention.visitMinutesMax ?? Infinity)
        : matchedIntention ? matchedIntention.opens - (matchedIntention.opensUsed || 0) : 0;
      if (days < 2 || left <= 0) return;
      noteEl.textContent = `Day ${days} of keeping your intentions.`;
      noteEl.hidden = false;
    });
  } catch (e) {}
}

// Today's stats for the gated domain, kept for showWalkAwayMoment below: the
// walk-away line must render instantly, so it reads what was already fetched
// at load rather than asking anything at close time.
let domainStats = null;

// Tears down whatever the running badge left behind: its ticking timer, its
// re-attach observer and the node itself. Stored module-side because the
// check-in overlay has to stop the badge before it wipes the page — otherwise
// the observer below faithfully re-attaches a badge, still counting an ended
// session, on top of the overlay.
let badgeTeardown = null;

// The same, for the scope-drift screen: its node and its re-attach observer.
// It is the one overlay that another overlay is allowed to replace, so it is
// the one that has to be able to take itself down on request.
let driftTeardown = null;

function renderStatusBadge(session) {
  const badge = document.createElement("div");
  badge.id = "intention-badge";

  // What the pass is FOR, when it is for one thing in particular. The badge on
  // a scoped pass has to name the page, or "the block came back" a minute
  // later looks like a fault rather than the deal they agreed to. Absent
  // entirely on a site-wide pass — there is no one page to name.
  const scope = session && session.scope;
  if (scope) {
    const scopeEl = document.createElement("span");
    scopeEl.id = "intention-badge-scope";
    scopeEl.textContent = session.category === "worthwhile" || session.source === "study"
      ? "Study pass · This page only"
      : session.scope.kind === "account" && session.scope.label
        ? `Only ${session.scope.label}`
        : "This page only";
    badge.appendChild(scopeEl);
  }

  const timeEl = document.createElement("span");
  timeEl.id = "intention-badge-time";
  badge.appendChild(timeEl);

  const reason = typeof session?.reason === "string" ? session.reason.trim() : "";
  if (reason) {
    const reasonEl = document.createElement("span");
    reasonEl.id = "intention-badge-reason";
    reasonEl.textContent = `Reason: ${reason}`;
    badge.appendChild(reasonEl);
  }

  // Study and planned time are kept out of the day's limits, so a line about
  // those limits would only be wrong there.
  const todayEl = document.createElement("span");
  todayEl.id = "intention-badge-today";
  todayEl.hidden = true;
  badge.appendChild(todayEl);
  let today = null;

  const finishBtn = document.createElement("button");
  finishBtn.id = "intention-badge-finish";
  finishBtn.type = "button";
  finishBtn.textContent = "Finished";
  badge.appendChild(finishBtn);

  // More time, from their own allowance. Shown only once the background says
  // there is some to add: never on a coach pass, never past today's intention.
  const moreBtn = document.createElement("button");
  moreBtn.id = "intention-badge-more";
  moreBtn.type = "button";
  moreBtn.textContent = "+ time";
  moreBtn.hidden = true;
  moreBtn.style.display = "none";
  badge.appendChild(moreBtn);

  const warnEl = document.createElement("span");
  warnEl.id = "intention-badge-warn";
  warnEl.hidden = true;
  badge.appendChild(warnEl);

  const extendRow = document.createElement("div");
  extendRow.id = "intention-badge-extend";
  extendRow.hidden = true;
  badge.appendChild(extendRow);

  let offer = null;
  let warned = false;
  let extending = false;

  const remainingMs = () =>
    Number(session.startTime) + Number(session.intervalMinutes) * 60000 - Date.now();
  // A minute's notice, or half a minute on a pass of two minutes or less,
  // where a whole minute would be half the visit.
  const warnAtMs = () => (Number(session.intervalMinutes) <= 2 ? 30000 : 60000);

  // The video still to play past the end of the pass, in whole minutes, or 0.
  // Read straight off the page's own player: the longest media element that
  // has a known length and is not finished.
  function videoOverrunMinutes() {
    let best = 0;
    for (const media of document.querySelectorAll("video")) {
      const left = Number(media.duration) - Number(media.currentTime);
      if (!Number.isFinite(left) || left <= 0 || media.ended) continue;
      best = Math.max(best, left);
    }
    if (!best) return 0;
    const overrunSec = best - remainingMs() / 1000;
    return overrunSec > 0 ? Math.ceil(overrunSec / 60) : 0;
  }

  function videoTotalDurationSeconds() {
    let best = 0;
    for (const media of document.querySelectorAll("video")) {
      const dur = Number(media.duration);
      if (Number.isFinite(dur) && dur > 0) best = Math.max(best, dur);
    }
    return best ? Math.floor(best) : 0;
  }

  function paintExtendRow() {
    extendRow.textContent = "";
    if (!offer || !offer.available) {
      if (offer && offer.why) {
        const note = document.createElement("span");
        note.id = "intention-badge-extend-note";
        note.textContent = offer.why === "coach pass"
          ? "The coach gave this time, so more means asking the coach."
          : "Nothing left of today's intention to add.";
        extendRow.appendChild(note);
      }
      return;
    }
    const chip = (label, minutes) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "intention-badge-chip";
      el.textContent = label;
      el.addEventListener("click", () => extend(minutes));
      extendRow.appendChild(el);
    };
    const max = Number(offer.maxMinutes) || 0;
    if (offer.mode === "study") {
      if (max >= 1) chip(`Finish this video (+${max} min)`, max);
      const note = document.createElement("span");
      note.id = "intention-badge-extend-note";
      note.textContent = "Matches full video length (does not use your waste limit).";
      extendRow.appendChild(note);
      return;
    }
    const video = videoOverrunMinutes();
    if (video >= 1 && video <= max) chip(`Finish this video (+${video} min)`, video);
    const steps = offer.mode === "opens" ? [max] : [2, 5, 10].filter((m) => m <= max);
    if (offer.mode !== "opens" && max > 0 && !steps.includes(max) && max < 10) steps.push(max);
    for (const m of steps) chip(`+${m} min`, m);
    const note = document.createElement("span");
    note.id = "intention-badge-extend-note";
    note.textContent = offer.mode === "opens"
      ? `Uses one of your opens (${offer.opensLeft} left).`
      : `From today's intention: ${offer.minutesLeft} min left.`;
    extendRow.appendChild(note);
  }

  function refreshOffer(open) {
    try {
      const videoDurationSeconds = videoTotalDurationSeconds();
      const msg = { action: "getExtension", domain: session.domain };
      if (videoDurationSeconds > 0) msg.videoDurationSeconds = videoDurationSeconds;
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError || !resp) return;
        offer = resp;
        const can = !!resp.available;
        moreBtn.hidden = !can;
        moreBtn.style.display = can ? "" : "none";
        if (open) extendRow.hidden = false;
        paintExtendRow();
      });
    } catch (e) {}
  }

  function refreshToday() {
    if (!isWasteCategory(session.category)) return;
    try {
      chrome.runtime.sendMessage({ action: "getBlockInfo", domain: session.domain }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.intention) return;
        today = { intention: resp.intention, at: Date.now() };
        paintToday();
      });
    } catch (e) {}
  }

  function paintToday() {
    const line = today ? todaySoFarLine(today.intention, (Date.now() - today.at) / 60000) : "";
    if (todayEl.textContent !== line) todayEl.textContent = line;
    todayEl.hidden = !line;
  }

  function extend(minutes) {
    if (extending) return;
    extending = true;
    for (const b of extendRow.querySelectorAll("button")) b.disabled = true;
    const videoDurationSeconds = videoTotalDurationSeconds();
    const msg = { action: "extendSession", domain: session.domain, minutes };
    if (videoDurationSeconds > 0) msg.videoDurationSeconds = videoDurationSeconds;
    chrome.runtime.sendMessage(
      msg,
      (resp) => {
        extending = false;
        if (chrome.runtime.lastError || !resp || !resp.extendedSession) {
          if (resp && resp.extension) offer = resp.extension;
          paintExtendRow();
          return;
        }
        session.intervalMinutes = resp.extendedSession.intervalMinutes;
        warned = false;
        badge.classList.remove("is-ending");
        warnEl.hidden = true;
        extendRow.hidden = true;
        update();
        refreshOffer(false);
        refreshToday();
      },
    );
  }

  moreBtn.addEventListener("click", () => {
    extendRow.hidden = !extendRow.hidden;
    if (!extendRow.hidden) refreshOffer(true);
  });

  function update() {
    // Count UP from when the session started — show elapsed time, not
    // remaining — with the granted length alongside ("03:12 / 10:00"): the
    // boundary is the useful number during a bounded pass. A session without
    // one (shouldn't happen, but tolerate it) falls back to elapsed alone.
    const totalSec = Math.max(
      0,
      Math.round((Date.now() - session.startTime) / 1000),
    );
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    const timeStr = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    const boundary = Number(session.intervalMinutes) > 0
      ? ` / ${String(session.intervalMinutes).padStart(2, "0")}:00`
      : "";
    // A scoped pass also names its destination; the user's reason appears on
    // its own line above. Both strings are assigned as text, never as markup.
    const tail = scope
      ? ` · ${scope.verb || "On"} "${scope.label || "this page"}"`
      : "";
    timeEl.textContent = `⏱ ${timeStr}${boundary}${tail}`;
    paintToday();

    // The warning: once, as the last minute starts. The page keeps running —
    // this is notice, not a block — and the ways to finish properly or to add
    // their own time open with it.
    if (!warned && Number(session.intervalMinutes) > 0 && remainingMs() <= warnAtMs()) {
      warned = true;
      badge.classList.add("is-ending");
      warnEl.textContent = remainingMs() > 45000 ? "About a minute left. Time to wrap up." : "Nearly time. Time to wrap up.";
      warnEl.hidden = false;
      refreshOffer(true);
    }
  }
  update();
  refreshOffer(false);
  refreshToday();
  // The badge's own tick is also what ends a site pass on the page. The
  // check-in alarm was the only other thing that could, and it does not
  // survive Safari quitting: reopened, the restored tab came back under a live
  // pass with nothing left to end it, and the page stayed open for as long as
  // nobody hard-navigated. Checked on the tick rather than in the first
  // update() above, which runs before this badge is the one teardown names.
  const intervalId = setInterval(() => {
    if (!passIsLive(session)) {
      showPassExpired(session);
      return;
    }
    update();
  }, 1000);
  document.body.appendChild(badge);

  // The enforcement half of the badge. Armed only for a scoped pass, so an
  // ordinary site pass runs no timer at all.
  if (scope) {
    armUrlWatch("scope", session);
    // The part rule rides along, because on a site that is only partly blocked
    // the scope question cannot be asked on its own. Left off, every in-page
    // move was judged by the pass alone: r/rust post -> r/cats put the drift
    // screen over a page the user's own rule leaves entirely open, while the
    // SAME address reached by a real navigation rendered nothing at all. One
    // URL, two verdicts, decided by how they got there.
    if (matchedPartRule) armUrlWatch("parts", matchedPartRule);
  }

  // "Finished" means the user is done here: end the session and let the
  // background close the tab. Stop the timer and the re-attach observer first
  // so neither keeps running against a tab on its way out.
  finishBtn.addEventListener("click", () => {
    teardown();
    chrome.runtime.sendMessage({
      action: "endSession",
      domain: session.domain,
      reason: "fulfilled"
    });
  });

  // SPA sites (Twitter, YouTube, …) re-render <body> and can drop our node.
  // Re-attach it whenever it goes missing so the timer stays visible.
  const observer = new MutationObserver(() => {
    if (!document.body.contains(badge)) document.body.appendChild(badge);
  });
  observer.observe(document.body, { childList: true });

  // `keepWatching` is for the one caller that is taking the badge down WITHOUT
  // taking the page over: the URL watcher, on an address the user's own part
  // rule leaves open. Everything else that calls this is about to render an
  // overlay, and for those the watcher must die with the badge — a timer that
  // outlives it would keep asking about a session that has ended, and could
  // re-cover a check-in overlay with a drift screen for a pass already over.
  function teardown(options) {
    clearInterval(intervalId);
    observer.disconnect();
    badge.remove();
    if (!(options && options.keepWatching)) stopUrlWatch();
    if (badgeTeardown === teardown) badgeTeardown = null;
  }
  badgeTeardown = teardown;
}

// Keeps a node attached to a body the page keeps re-rendering. Same hazard the
// badge already guards against, but the gate and check-in overlays need it
// more: if an SPA drops #intention-root, the block is simply gone.
function keepAttached(node) {
  const observer = new MutationObserver(() => {
    if (!document.body.contains(node)) document.body.appendChild(node);
  });
  observer.observe(document.body, { childList: true });
  return () => observer.disconnect();
}

// Registered from four places now — a badge, a drift, a gate, and a page a
// part rule let through — and at most once per page. Two listeners would ask
// the URL watcher the same question twice on every in-page navigation and
// answer a check-in twice.
let interruptionListening = false;
function setupInterruptionListener() {
  if (interruptionListening) return;
  interruptionListening = true;
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // webNavigation noticed an in-page navigation before the poll did. Same
    // callback, so there is one verdict and one place it is reached; the poll
    // is what makes this a fast path rather than a dependency, since Safari's
    // support for the event it comes from is not something to rely on.
    if (message.action === "recheckFocus") {
      if (focusTeardown) {
        focusTeardown();
        focusTeardown = null;
        handled = false;
        runCheck();
        return;
      }
      if (badgeTeardown || !handled) {
        if (badgeTeardown) badgeTeardown();
        handled = false;
        runCheck();
      }
      return;
    }
    if (message.action === "urlChanged") {
      onUrlMaybeChanged();
      return;
    }
    if (message.action === "showCheckin") {
      // WHETHER THE CHECK-IN WENT UP IS THE ANSWER, and the background acts on
      // it: a `false` here is what makes bankExpiredSession run, so the pass's
      // minutes are recorded and the session is dropped instead of sitting in
      // activeSessions with no endedAt forever.
      //
      // The old contract was "a delivered message means a rendered check-in",
      // and it was not true of any of the three arms that decline to render.
      // A registered listener that returns still resolves
      // chrome.tabs.sendMessage on the other side, so its catch never ran and
      // the banking that lives in that catch was skipped every time this page
      // said no. A resolved sendMessage is proof that a content script exists,
      // and nothing else.
      const shown = handleCheckinRequest(message);
      try {
        sendResponse({ shown });
      } catch (e) {
        /* the sender is gone; the background's own catch banks it */
      }
      return;
    }
  });
}

// Should the check-in take this page over, and did it?
//
// Three ways to answer no, and the first is the one that matters most.
function handleCheckinRequest(message) {
  // 1. This page may not be gated at all.
  //
  // The listener is registered from four places now, and one of them is a page
  // a part rule LEAVES OPEN — armed there so an SPA move onto a blocked part
  // is noticed. Nothing downstream re-asked the question, so a check-in for a
  // pass earned on Reels landed on the DM thread the user's own rule allows,
  // erased it, and offered a Close tab button. The invariant this file states
  // three times over — a page the rule leaves open must show nothing at all —
  // has to hold for a message just as much as for a poll tick.
  if (!checkinAppliesHere(message && message.domain)) return false;

  // 2. A check-in always wins over the drift screen, and only over the drift
  //    screen. Nothing else here may be replaced: a gate or an earlier
  //    check-in is a conversation in progress, and a screen that says "your
  //    time is up" is not worth losing one for.
  if (driftTeardown) driftTeardown();
  else if (document.getElementById("intention-root")) return false;

  // 3. ...and rendering can still throw, in which case nothing is over the
  //    page and the honest answer is still no.
  return renderCheckinTakeover(
    (message && message.domain) ||
      currentSession?.domain ||
      matchedDomain ||
      window.location.hostname,
  );
}

// Is this check-in about the page this tab is actually on?
//
// Two questions, and both fail towards showing it — a check-in that appears
// where it need not have is a screen with a coach behind it, while one that is
// wrongly withheld is a pass that never ends.
//
//   * The DOMAIN. A tab may hold passes on two blocked sites at once, and the
//     alarm names one of them. Blanking the site they are on now to announce
//     that a pass on some other site has expired would take away a page they
//     are entitled to be on; the background banks those minutes instead.
//     Absent (an older sender) means "no opinion", not "no".
//   * The PART RULE, asked exactly as the poll asks it, so the message path
//     and the poll path cannot reach different verdicts about one address.
//     resolvePartVerdict fails closed, so an unreadable rule shows the
//     check-in.
function checkinAppliesHere(domain) {
  let href = "";
  let host = "";
  try {
    href = window.location.href;
    host = window.location.hostname;
  } catch (e) {
    return true;
  }
  if (domain && !hostOnDomain(host, domain)) return false;
  const rule = urlWatchReasons.parts || matchedPartRule;
  if (!rule || typeof resolvePartVerdict !== "function") return true;
  try {
    return !!resolvePartVerdict(rule, href).gated;
  } catch (e) {
    return true;
  }
}
