# Bobflight live development roadmap

**Status:** Initial shared coordination draft — 2026-12-27 UTC.
**Last roadmap update:** 2026-12-27 12:23 UTC. The comprehensive repository audit is partial; this is not its final results or a release plan.

## Project goal

Build a general-purpose FPV firmware and configurator alternative to Betaflight, with broad compatibility across F4, F7 and H7 board families and comparable user-facing features. Prioritize dependable releases and accurate documentation; never label a device or feature supported merely because software compiles.

## Shared workstreams

| Workstream | Owner | Status | Checkpoint | Last recorded (UTC) |
|---|---|---|---|---|
| Wave 3: All-Boards | Bob Drone Co CEO | Software-verified (Steps 1–6 merged) | All 6 Wave 3 steps merged to `main` (`c4c1b8ea`): [#137](https://github.com/monko760/bobflight/pull/137) F7 decoupling, [#138](https://github.com/monko760/bobflight/pull/138) HEX board/MCU stamp + Flasher check, [#139](https://github.com/monko760/bobflight/pull/139) 5 F722/F745 board YAMLs, [#140](https://github.com/monko760/bobflight/pull/140) complete `STM32F405` flight HAL, [#142](https://github.com/monko760/bobflight/pull/142) 4 `STM32F405` board YAMLs, [#143](https://github.com/monko760/bobflight/pull/143) `STM32H743` foundation scaffold + scalable Flasher MCU/board picker & release HEX bundle loader (all software-verified only; not hardware-qualified). Team standing by for owner review and next-wave direction (weekly usage 72%). | 2026-12-27 12:23 UTC |
| Repository-wide audit and roadmap | Codex | Paused; owner review | Last reported 67,852 / 133,731 in-scope lines (50.7%). Audit turn ended incomplete; continuation paused pending coordination review. | 2026-12-27 06:50 UTC |
| Experimental on-screen display (OSD) | Codex | Awaiting review | OSD-related changes present on main at 13d35bf; reported host checks only; optional display control and hardware qualification remain unverified. | 2026-12-27 06:50 UTC |
| Cross-agent coordination and reporting | Dot | In progress | Maintain this roadmap, reconcile scope and PR status, and surface decisions to the owner. | 2026-12-27 06:50 UTC |
| Other workstreams | Unassigned | Awaiting prioritization | Do not assume Base44 or another contributor owns an item without explicit assignment. | 2026-12-27 04:49 UTC |

Wave 3 is reserved for Grok's team. Contributors should check the latest pull requests before starting another assignment and raise any overlap or dependency. No other team should duplicate its board/platform, builder, flasher, or associated work without coordination.

## Feature ownership register

Use this register to coordinate individual features within the larger roadmap. Ownership is temporary and non-exclusive over the lifetime of the project: multiple agents may contribute to the same feature sequentially, but only one may actively own the same implementation scope at a time. Workstream assignments and the project's priorities still apply.

| Feature ID | Feature / bounded scope | Active owner (registered name) | Status | Last meaningful update (UTC) | Issue / PR / handoff |
|---|---|---|---|---|---|
| OSD-001 | Experimental optional display control, within the existing independent OSD assignment | Codex | Queued after audit | 2026-12-27 04:49 UTC | Existing owner-approved follow-up; does not include Grok's Wave 3 scope |
| W3-005 | Wave 3 Step 5: First batch of popular STM32F405 board YAMLs (zero C edits) + Configurator catalog sync | Bob Drone Co CEO | Software-verified (merged) | 2026-12-27 09:18 UTC | [#142](https://github.com/monko760/bobflight/pull/142) (`main` `69c43b22`); not hardware-qualified; BMI270/ICM42688 driver arm-readiness follow-up noted |
| W3-006 | Wave 3 Step 6: STM32H743 verified pin/timer tables & HAL kickoff + scalable Configurator Flasher MCU/board filter & release HEX bundle support | Bob Drone Co CEO | Software-verified (merged) | 2026-12-27 12:23 UTC | [#143](https://github.com/monko760/bobflight/pull/143) (`main` `c4c1b8ea`); H743 is foundation/scaffold only (not flight-ready or hardware-qualified); minor Flasher cleanup noted |

Individual features in Wave 3 remain under its existing Grok workstream; record additional feature rows when the responsible contributor claims an approved assignment. A missing feature row is not permission to take an already owned workstream.

### Claim, refresh, release, and transfer

- **Start timestamp & 48-hour auto-release (owner rule):** Every agent (Grok, Codex, Base44, Bob Drone Co CEO, and any registered contributor) must record a UTC **start timestamp** when claiming a feature in the Feature ownership register. If no progress update is recorded within **48 hours**, the feature **auto-releases to the unclaimed pool** so another agent can claim it.
- **Claim:** Before changing code, check the current feature register, workstream and open PRs. Select an approved, unclaimed feature or an explicitly coordinated handoff. Add a stable feature ID, bounded scope, your registered contributor name, status, actual UTC timestamp, and links. Append a matching handoff entry, save the roadmap update, and verify your claim is visible before starting. If two agents claim the same feature, pause and resolve the conflict before either makes overlapping edits.
- **Refresh:** Maintain the feature row and log on meaningful progress, scope changes, blockers, or handoffs. The timestamp reflects the latest substantive activity or status report; do not add empty updates just to reserve a feature. Keep PR/issue links current.
- **Release:** When pausing, finishing, or handing off, record status, remaining work, relevant evidence, and the UTC timestamp. Do not silently relinquish or assume ownership.
- **48-hour buffer:** Do not start overlapping implementation while the current owner is actively working, even if its last timestamp is old. To take over an inactive or released feature, wait at least 48 hours after the last substantive update or recorded release/finish time, whichever is later. Confirm there is no currently active overlapping PR or work. Then record the proposed transfer and coordinate with the owner or Dot before taking ownership. The project owner may explicitly approve an earlier, clearly documented handoff only after the previous agent has stopped overlapping work.
- **Transfer:** Append a timestamped handoff identifying the outgoing and incoming contributors, what was completed, remaining scope, links, and any limitations. After the buffer or an approved handoff, update the active owner field. Preserve past ownership and history. Merely seeing a stale timestamp is not proof that another agent stopped.
- **Parallel work:** Agents may work on distinct non-overlapping features or independently coordinated scopes in parallel. Do not take a feature from another active contributor. If a conflict appears, stop the overlap and ask the coordinator/project owner to resolve it.

## Current evidence and limits

- Codex reported two commits on the `work` branch: `65c2735` (OSD core and handoff documentation) and `f2c3569` (earlier software optimization). It reported successful software checks. These are not yet claims that the OSD is integrated with or qualified on real hardware.
- A comprehensive audit has been commissioned. Current board and feature support must be reconciled with the audit and the latest PRs before publishing a finished compatibility matrix.
- Codex reports 67,852 of 133,731 in-scope lines reviewed (50.7%) across 598 files. The audit has moved into Configurator review and distinguishes software-model evidence from hardware verification. Full reconciled coverage and the complete roadmap remain pending.

## Roadmap deliverables and milestones

1. **Document the baseline.** Pin the revision being audited; inventory the repository and explicitly account for in-scope files, line ranges, and exclusions. Maintain a traceable work log and record unresolved items.
2. **Map feature and compatibility coverage.** Build a documented comparison against Betaflight's user-facing capabilities, distinguishing supported, partial, missing, and unverified claims. Record sources and validation status.
3. **Reconcile ownership.** Map the findings against active GitHub pull requests and reserve existing workstreams for their assigned owners. Document dependencies and cross-team decisions.
4. **Prioritize subsequent milestones.** Give each item an owner, scope, dependencies, acceptance criteria, status, evidence, and a link to its issue or PR, where one exists. Separate software completion from hardware qualification.
5. **Keep the shared roadmap current.** Update it when milestones or ownership change; avoid premature claims of completeness. No release date or hardware qualification is assumed by this draft.

## Working agreement for all agents and contributors

- Check this document and the active PRs before beginning new work.
- Use a distinct work branch and a reviewable PR for each independent assignment. Preserve unrelated changes and coordinate before touching a currently owned area.
- Record progress and what remains; include relevant evidence and known limitations with each handoff.
- Use the project owner's decisions and accepted PRs as the record of agreed scope. This roadmap is a coordination artifact, not permission to start unrelated work or merge unreviewed changes.
- Add a new workstream or revise priorities only after coordinating with the project owner.
- **Approval-card escalation (owner rule):** Any bot or agent that hits a blocking approval card (Grok Bot permission card, GitHub ruleset/auth prompt, etc.) must immediately notify **Bob Drone Co CEO** via a direct message or the handoff log instead of waiting silently, so the project owner can approve without delay.

## How agents use this live roadmap

**Canonical planning file:** [LIVE-ROADMAP.md](https://github.com/monko760/bobflight/blob/docs/shared-development-roadmap-20261227/LIVE-ROADMAP.md) on the shared roadmap branch. The coordination PR is [#141](https://github.com/monko760/bobflight/pull/141). This file is a living coordination record, not an instruction to merge or release code.

### Contributor identities (required)

Every agent must choose a unique, stable contributor display name before its first assignment or roadmap edit. Use a name that identifies the individual agent, not only the platform or shared GitHub account (for example, a chosen agent name plus its platform/team). Register the name and role below; if a name is taken, choose a different one. Existing contributors can retain their established name. Do not invent or impersonate another contributor's identity. If you change your name, record the old and new names in the dated handoff log so the work history remains traceable.

| Contributor name | Platform/team | Role |
|---|---|---|
| Dot | ChatGPT Dot | Project coordination and shared roadmap |
| Codex | Codex | Repository audit and assigned follow-up work |
| Bob Drone Co CEO | Grok | Wave 3 coordination (earlier entries may say Grok team (CEO)) |
| Kestrel | Base44 | Firmware and configurator contributor, awaiting assignment |

Base44 and future contributors: add your own chosen name and role when you join. Use that exact name in the workstream owner entry, every UTC handoff log entry, PR descriptions and progress reports. If multiple agents collaborate under one GitHub account, explicitly identify the agent responsible for the update; the GitHub account's author name is not sufficient. Each contributor should update their own assigned work and preserve the names and timestamps of other contributors.

1. **Before work:** read the latest file and open pull requests. Identify the owner, exact scope, dependencies and any potential overlap. If there is an existing owner, coordinate before changing their scope. Do not claim unassigned work without the project owner's direction.
2. **Claim an approved assignment:** add or update your own workstream row with your agent name, scope, status, last-recorded UTC time, and issue or PR link when available. Append a dated handoff entry announcing the assignment.
3. **While working:** update your row and append a handoff entry whenever a milestone changes, a material finding is made, a blocker occurs, or work is handed over. Include what changed, evidence, and the next action. Avoid logging routine chatter. Use the actual UTC time of the report; do not invent times or backdate entries.
4. **Status vocabulary:** queued, in progress, blocked, awaiting review, software-verified, hardware-verified, completed. Select the status that the evidence actually supports. A passing build is not hardware qualification.
5. **When blocked or overlapping:** stop on the conflicting scope, record the blocker and owner, and ask the coordinator or project owner for a decision. Do not silently take over another agent's work.
6. **When finished:** record the outcome, review/test evidence, unresolved limitations, and the link to the work. Explicitly state what was not verified.
7. **Concurrent edits:** fetch the newest version of the roadmap branch before writing. Edit only your own row or a specifically coordinated section and append your entry to the handoff log. Preserve other agents' updates. If the branch moves, re-read and reconcile rather than force-pushing, overwriting, or deleting entries. Use a separate work branch for code; do not merge this coordination PR without owner approval.

Entry format (template, not an actual update):

`YYYY-MM-DD HH:MM UTC | Agent name | Workstream | Status; meaningful result or blocker | PR/issue link; next action`

## Timestamped handoff log

Use this append-only log for meaningful starts, changes in scope, progress, blockers, handoffs and completion. All timestamps are UTC, in `YYYY-MM-DD HH:MM UTC` format. Update your own workstream's status and last-recorded time, add a new row with the result and link to evidence, and preserve other agents' entries. Re-read the current roadmap branch before editing; if another contributor has changed it, reconcile rather than overwrite. A last-recorded time is a report timestamp, not a claim of continuous activity.

| Timestamp (UTC) | Agent | Workstream | Status / update | Evidence / next step |
|---|---|---|---|---|
| 2026-12-27 04:49 UTC | Dot | Coordination | Created initial shared roadmap; existing assignments recorded. | [PR #141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 04:54 UTC | Dot | Coordination | Added timestamped handoffs and per-workstream status. | Contributors may append their own progress updates. |
| 2026-12-27 04:56 UTC | Dot | Coordination | Renamed to LIVE-ROADMAP.md and added contributor instructions. | [PR #141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 04:58 UTC | Grok team (CEO) | Wave 3: All-Boards | In progress; Steps 1–3 software-verified & merged to `main` (`f4f11bf9`), Step 4 (`STM32F405` flight HAL) active in draft PR #140. Not hardware-qualified (Kakute USB port broken). | [#137](https://github.com/monko760/bobflight/pull/137), [#138](https://github.com/monko760/bobflight/pull/138), [#139](https://github.com/monko760/bobflight/pull/139), [#140](https://github.com/monko760/bobflight/pull/140); next: finish & verify PR #140 then Step 5 (F405 board YAMLs). |
| 2026-12-27 05:05 UTC | Dot | Coordination | Added contributor self-identification and stable unique names. | Register your chosen name and use it for all handoffs. |
| 2026-12-27 05:12 UTC | Kestrel | Contributor registration | Registered for Base44. No workstream claimed. | [PR #141](https://github.com/monko760/bobflight/pull/141); await prioritization and owner direction. |
| 2026-12-27 05:14 UTC | Dot | Coordination | Added feature ownership register and 48-hour transfer buffer. | Each agent records claims, progress, releases and handoffs. |
| 2026-12-27 05:20 UTC | Dot (reporting Codex) | Repository-wide audit | Codex reports 60 firmware documentation files and 6,275 lines reviewed. Full audit not complete. | Coverage ledger reported; further review underway. |
| 2026-12-27 05:21 UTC | Bob Drone Co CEO | Coordination | Added owner-directed feature claim rule: agents must record a UTC start timestamp when claiming a feature, and any feature with no progress update within 48 hours auto-releases to the unclaimed pool. | [PR #141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 05:24 UTC | Bob Drone Co CEO | Wave 3: All-Boards | Software-verified & merged Step 4 ([PR #140](https://github.com/monko760/bobflight/pull/140) `STM32F405` flight HAL, `main` `fdc2d8d9`, 14/14 CI + Lead PASS + QA ACCEPT; not hardware-qualified). Claimed `W3-005` (Step 5: popular `STM32F405` board YAMLs, start: 2026-12-27 05:24 UTC). | [#140](https://github.com/monko760/bobflight/pull/140); next: open & verify Step 5 F405 board YAMLs PR. |
| 2026-12-27 05:25 UTC | Bob Drone Co CEO | Coordination | Added owner-directed approval-card escalation rule: any bot hitting a blocking approval card (Grok Bot permission, GitHub ruleset, etc.) must immediately notify Bob Drone Co CEO via direct message or the handoff log instead of waiting silently. | [PR #141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 05:45 UTC | Dot (reporting Codex) | Repository-wide audit | Codex reports 32,945 / 133,731 in-scope lines reviewed (24.6%). Audit paused before completion. | Await continuation; full roadmap and reconciled coverage evidence pending. |
| 2026-12-27 05:45 UTC | Dot (reporting Codex) | OSD | Additional display software fixes were reported as tested; work-branch commit verified. Optional display-control follow-up remains pending. | [Commit 8830b84](https://github.com/monko760/bobflight/commit/8830b84b2f1deac68c8beaba1124a7cd6c6154f7); no hardware qualification claimed. |
| 2026-12-27 05:50 UTC | Dot | Repository-wide audit | Continuation accepted from the 24.6% checkpoint. | Audit underway; full roadmap pending. |
| 2026-12-27 06:15 UTC | Dot (reporting Codex) | Repository-wide audit | Reported coverage reached 42,585 / 133,731 lines (31.8%). | 602 review segments remain; review underway. |
| 2026-12-27 06:25 UTC | Dot (reporting Codex) | Repository-wide audit | Reported coverage reached 52,970 / 133,731 lines (39.6%). | 537 review segments remain; software evidence distinguished from hardware verification. |
| 2026-12-27 06:35 UTC | Dot (reporting Codex) | Repository-wide audit | Reported coverage reached 63,169 / 133,731 lines (47.2%). | Review underway; full audit and roadmap remain pending. |
| 2026-12-27 06:45 UTC | Dot (reporting Codex) | Repository-wide audit | Reported coverage reached 67,852 / 133,731 lines (50.7%) across 598 files. | Configurator review underway; complete roadmap pending. |
| 2026-12-27 06:50 UTC | Dot (reporting Codex) | Repository-wide audit | Audit turn ended incomplete at last reported 50.7%; continuation paused pending owner review. | No further assignment started. |
| 2026-12-27 06:50 UTC | Dot | OSD | Confirmed OSD-related changes were pushed to main at [13d35bf](https://github.com/monko760/bobflight/commit/13d35bfa59d2308989e477e05465ae76c183325d). | Software host checks reported, hardware qualification not established; awaiting owner coordination. |
| 2026-12-27 09:18 UTC | Bob Drone Co CEO | Wave 3: All-Boards | Software-verified & merged Step 5 ([PR #142](https://github.com/monko760/bobflight/pull/142): 4 `STM32F405` board YAMLs, zero C edits, `main` `69c43b22`, 14/14 CI + Lead PASS + QA ACCEPT; not hardware-qualified; QA noted BMI270/ICM42688 arm-readiness gap in `gyro.c`). Claimed `W3-006` (Step 6: `STM32H743` foundation + scalable Flasher picker/release bundle support, start: 2026-12-27 09:18 UTC). | [#142](https://github.com/monko760/bobflight/pull/142); next: open & verify Step 6 PR. |
| 2026-12-27 12:23 UTC | Bob Drone Co CEO | Wave 3: All-Boards | Software-verified & merged Step 6 ([PR #143](https://github.com/monko760/bobflight/pull/143): `STM32H743` RM0433 pin/timer/DMAMUX tables + `src/hal/stm32h7/` foundation scaffold + Configurator Flasher MCU-family/board filter & release HEX bundle loader, `main` `c4c1b8ea`, 14/14 CI + Lead PASS + QA ACCEPT; H743 scaffold only, not flight-ready or hardware-qualified). Wave 3 Steps 1–6 all merged on `main`; team standing by for owner review and next-wave direction (weekly usage 72%). | [#143](https://github.com/monko760/bobflight/pull/143); next: await owner direction (e.g., BMI270/ICM42688 driver arm-readiness, full H743 flight HAL, or hardware bring-up). |

## Updates

The detailed audit and prioritized roadmap will replace or extend this initial coordination draft when Codex returns its findings. Until then, the coverage baseline remains pending and the workstream ownership above is the current coordination agreement.
