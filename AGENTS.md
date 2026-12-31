# PM Collab Engineering & Design Rules (Taste + Ponytail)

This project (`pm-collab-poc`) is an entry-level PM collaboration web app designed so first-time project leads can plan, delegate, track delays, and review deliverables without prior PM training.

---

## 1. Ponytail Discipline (Lean, Complete, Safe Changes)

Before writing code:
- Read the task and the code it touches. List every caller, test, route, and shared component the change must reach (e.g. home, planner `/plan/new` & `/project/[projectId]/plan`, workspace `/project/[projectId]`, assignee view, `/join`).
- Never leave half-updated flows where one route uses a new shared component and another keeps an old copy.

Decision ladder (stop at the first rung that fully works):
1. **Does it need to exist?** Skip unrequested options, configs, wrappers, or "for later" abstractions.
2. **Already in this codebase?** Reuse shared components (`SharedWbsGanttSheet`, `TaskInspectorDrawer`, `CascadeRescheduleModal`, `EmptyStateCard`, `CuteLoadingScreen`) and helpers (`src/lib/dates.ts`, `src/lib/plan-diagnostics.ts`) instead of duplicating logic.
3. **Platform / browser / installed dependency?** Use native HTML/browser capabilities (`<details>`, `<input type="date">`, native scroll/keyboard) and existing packages before adding dependencies or reimplementing widgets.
4. **Minimum complete diff:** Deletion beats addition. When fixing a bug, grep all callers first and fix the root cause once in shared code.

Never cut:
- Validation at trust boundaries (Google auth, share codes, invite tokens, collaborator permissions).
- Error handling that prevents data loss (saving dates, tasks, milestones, versions).
- Security, accessibility (`aria-*`, keyboard navigation, 44px touch targets), or requested UX features.

Verification & honesty:
- Every non-trivial logic or UI flow change must pass `npm run typecheck`, `npm run build`, and `node scripts/journey-e2e-verify.mjs` before reporting done.
- Report what was verified, any skipped/unverified paths, and any remaining risk.
- Mark deliberate deferred shortcuts as `// shortcut: <limit>, <when to revisit>`.

---

## 2. Taste Design & Copywriting Rules (Adapted for PM Collab)

Visual hierarchy & anti-slop:
- **Start inside the task:** Put today's priority action first (Focus Hero, urgent review/blocker items, immediate deliverable actions) rather than burying users under explanations.
- **Pair answers with evidence, edits with effects:** Whenever the UI suggests a schedule change or shows Delay Rescue options, show the concrete impact (affected downstream tasks, milestone/deadline delta) right beside the control.
- **Keep controls by results:** Date inputs, confirm buttons, and checklist actions belong right next to the task row or preview they modify.
- **Eliminate decorative noise:**
  - Do NOT add uppercase English eyebrows/kickers (e.g. `SETUP GUIDE`, `ONBOARDING`) above Traditional Chinese headings.
  - Do NOT add routine `↗` arrows on internal buttons/drawer/route triggers (reserve `↗` strictly for external `target="_blank"` URLs).
  - Avoid redundant capsule/pill badges next to titles or headings when plain muted text communicates the same note; reserve high-contrast pills for genuine status signals (`逾期`, `卡關`, `等你驗收`).
  - Avoid preset purple/neon gradients; preserve the clean slate/ink/teal/warm-paper palette (`globals.css`).
- **Tailored exceptions for beginner PMs:** Keep numbered `01`–`04` step clarity in Setup Guide / 4-step Planner and keep 3-option Choice Cards in Delay Rescue — structure reduces beginner anxiety when labels are concise.

`taste-copywriting` (Traditional Chinese, `zh-Hant-TW`):
- **Actionable 2–4 word buttons:** Name the action and object clearly (`確認交付`, `修改規劃`, `任務詳情`, `拆解階段`). A label read alone must match what happens on click.
- **Plain everyday wording:** Prefer clear Chinese over unnecessary English jargon (e.g. `總期限` instead of `Deadline` unless referring to the named `Delay 急救助手`).
- **Drafts & confirmation clarity:** Tell users how drafts work, what changed, and what needs confirmation (`確認改到 M/D` actually saves).
- **Consistent counts & denominators:** Ensure filtered task counts, completion ratios (`已完成 X / Y`), and checklist counters match actual visible/active records.
- **Responsive discipline:** Preserve mobile usability (no horizontal overflow, readable labels, interactive targets reachable near the top on phone widths).
