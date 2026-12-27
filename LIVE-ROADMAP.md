# Bobflight live development roadmap

**Status:** Shared development roadmap, draft v1 — 2026-12-27 UTC. Not a release plan or hardware qualification claim.
**Last roadmap update:** 2026-12-27 16:36 UTC. The owner elected to use the existing audit findings and move forward with their evidence limitations recorded, rather than repeat the full semantic audit.

## Project goal

Build a general-purpose FPV firmware and configurator alternative to Betaflight, with broad compatibility across F4, F7 and H7 board families and comparable user-facing features. Prioritize dependable releases and accurate documentation; never label a device or feature supported merely because software compiles.

## Shared workstreams

| Workstream | Owner | Status | Checkpoint | Last recorded (UTC) |
|---|---|---|---|---|
| Wave 3: All-Boards | Bob Drone Co CEO | Software-verified (Steps 1–6 merged) | All 6 Wave 3 steps merged to `main` (`c4c1b8ea`): [#137](https://github.com/monko760/bobflight/pull/137) F7 decoupling, [#138](https://github.com/monko760/bobflight/pull/138) HEX board/MCU stamp + Flasher check, [#139](https://github.com/monko760/bobflight/pull/139) 5 F722/F745 board YAMLs, [#140](https://github.com/monko760/bobflight/pull/140) complete `STM32F405` flight HAL, [#142](https://github.com/monko760/bobflight/pull/142) 4 `STM32F405` board YAMLs, [#143](https://github.com/monko760/bobflight/pull/143) `STM32H743` foundation scaffold + scalable Flasher MCU/board picker & release HEX bundle loader (all software-verified only; not hardware-qualified). Team standing by for owner review and next-wave direction (weekly usage 72%). | 2026-12-27 12:23 UTC |
| Repository-wide audit and roadmap | Codex | Planning baseline accepted with unresolved coverage limits | Historical 96,483 lines / 818 files reported reconciled; exact file/range ledger unavailable. Fresh census measured 1,068 files / 161,056 physical lines, not a complete semantic review. Owner elected to move forward with findings and targeted revision-specific review. | 2026-12-27 16:36 UTC |
| Experimental on-screen display (OSD) | Codex | Unfinished; parked | Existing changes on main. [#146](https://github.com/monko760/bobflight/pull/146) is a documentation-only parked-work handoff, not merged. No further OSD assignment without explicit owner direction. | 2026-12-27 16:36 UTC |
| Cross-agent coordination and reporting | Dot | In progress | Use existing findings to prioritize bounded assignments with current-revision evidence, preserve Wave 3/Kestrel ownership, and avoid treating the incomplete audit as certification. | 2026-12-27 16:36 UTC |
| Other workstreams | Unassigned | Awaiting prioritization | Do not assume Base44 or another contributor owns an item without explicit assignment. | 2026-12-27 04:49 UTC |
| R03-001 | Kestrel | Completed (docs merged) | Release evidence checklist and review record template (docs only); [#144](https://github.com/monko760/bobflight/pull/144) | 2026-12-27 15:53 UTC |
| R03-002 | Kestrel | Completed (docs merged) | Artifact identity verification guide for release reviewers (docs only); [#145](https://github.com/monko760/bobflight/pull/145), CI passed and merged. | 2026-12-27 16:20 UTC |
| R03-003 | Kestrel | Awaiting CI | GitHub PR template for evidence and limitations (docs only); [#147](https://github.com/monko760/bobflight/pull/147) | 2026-12-27 17:20 UTC |
| R03-004 | Kestrel | Completed (docs merged) | Release blocker issue form for failure and retest evidence; [#148](https://github.com/monko760/bobflight/pull/148) | 2026-12-27 17:20 UTC |

Wave 3 is reserved for Grok's team. Contributors should check the latest pull requests before starting another assignment and raise any overlap or dependency. No other team should duplicate its board/platform, builder, flasher, or associated work without coordination.

## Feature ownership register

Use this register to coordinate individual features within the larger roadmap. Ownership is temporary and non-exclusive over the lifetime of the project: multiple agents may contribute to the same feature sequentially, but only one may actively own the same implementation scope at a time. Workstream assignments and the project's priorities still apply.

| Feature ID | Feature / bounded scope | Active owner (registered name) | Status | Last meaningful update (UTC) | Issue / PR / handoff |
|---|---|---|---|---|---|
| OSD-001 | Experimental optional display control, within the existing independent OSD assignment | Codex | Unfinished; parked, no active implementation | 2026-12-27 16:36 UTC | [#146](https://github.com/monko760/bobflight/pull/146) documentation-only handoff; do not resume without explicit owner direction. |
| W3-005 | Wave 3 Step 5: First batch of popular STM32F405 board YAMLs (zero C edits) + Configurator catalog sync | Bob Drone Co CEO | Software-verified (merged) | 2026-12-27 09:18 UTC | [#142](https://github.com/monko760/bobflight/pull/142) (`main` `69c43b22`); not hardware-qualified; BMI270/ICM42688 driver arm-readiness follow-up noted |
| W3-006 | Wave 3 Step 6: STM32H743 verified pin/timer tables & HAL kickoff + scalable Configurator Flasher MCU/board filter & release HEX bundle support | Bob Drone Co CEO | Software-verified (merged) | 2026-12-27 12:23 UTC | [#143](https://github.com/monko760/bobflight/pull/143) (`main` `c4c1b8ea`); H743 is foundation/scaffold only (not flight-ready or hardware-qualified); minor Flasher cleanup noted |
| R03-001 | Release evidence checklist and review record template (docs only) | Kestrel | Completed (docs merged) | 2026-12-27 15:53 UTC | Start 2026-12-27 15:26 UTC; [#144](https://github.com/monko760/bobflight/pull/144) |
| R03-002 | Artifact identity verification guide for release reviewers (docs only) | Kestrel | Completed (docs merged) | 2026-12-27 16:20 UTC | Start 2026-12-27 15:53 UTC; [#145](https://github.com/monko760/bobflight/pull/145), merged at `1c06daf`. |
| R03-003 | GitHub PR template for evidence and limitations (docs only) | Kestrel | Awaiting CI | 2026-12-27 17:20 UTC | Start 2026-12-27 16:15 UTC; [#147](https://github.com/monko760/bobflight/pull/147) |
| R03-004 | Release blocker issue form for failure and retest evidence | Kestrel | Completed (docs merged) | 2026-12-27 17:20 UTC | Start 2026-12-27 16:17 UTC; [#148](https://github.com/monko760/bobflight/pull/148) |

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

- Audit pin: [65c2735](https://github.com/monko760/bobflight/commit/65c27351e8485d6778ce66c81c68175e2d8d8b62). The static review did not run builds, tests or hardware qualification. Codex historically reported reviewing every in-scope line, but the detailed coverage mapping could not be recovered. A reviewed line count is not a measure of product readiness.
- Audit inventory: 1,073 paths / 161,645 text lines. In scope: 1,019 files / 133,731 lines. Excluded: 54 files / 27,914 lines (51 upstream implementation files and three generated outputs; provenance and integration considered).
- Historical coverage: the earlier ledger recorded 648 files / 75,713 lines; later batch summaries reported 818 files / 96,483 lines (72.1% of the inherited scope). The exact original file/range ledger and exclusion membership were not recoverable in the replacement review. The arithmetic remainder is 201 files / 37,248 lines, but exact membership is unknown. **Do not claim that 72.1% or 100% is independently verified.**
- Fresh independent inventory: 1,068 files / 161,056 physical lines measured from the pinned tree, with five parked paths left untouched. Automated screening and selected passages examined are not an exhaustive semantic audit. Two test assertions were flagged as capable of passing unconditionally; their current status is unverified. Retain these as findings for revision-specific review, not as confirmed current defects.
- Owner decision (2026-12-27 16:36 UTC): accept the existing findings as a planning baseline with these limitations; do not restart the repository-wide semantic audit. Review evidence and findings against the applicable current revision as work is assigned. No release or hardware qualification is implied.
- Revision drift: the fresh review compared the audit pin with main [`1c06daf`](https://github.com/monko760/bobflight/commit/1c06dafcf3648b1e3f8f7d57053ef1e7f617da8b) and identified 51 additional paths, 86 existing paths with different blob identities and zero removed paths. The histories diverged. Findings apply to the audit pin and are not automatically current defects. Reconcile the affected scope against current PRs and evidence before making claims.
- OSD-related changes are present on main at [13d35bf](https://github.com/monko760/bobflight/commit/13d35bfa59d2308989e477e05465ae76c183325d). Reported host checks do not establish full hardware support, and additional OSD work is deferred.
- Wave 3's merged software milestones are retained in the workstream and handoff log. The project is not flight-qualified. No hardware compatibility claims are inferred from builds alone.

## Draft development roadmap v1

This is the **shared planning baseline** from Codex's audit and roadmap, not a queue of approved implementation tickets. Each workstream has a high-level deliverable, dependency and evidence gate. Owners are to be assigned by the project owner or coordinated through Dot; reserved workstreams are not available for unilateral claims. Maintain the existing feature register and 48-hour coordination process.

| ID | Workstream & intended outcome | Priority / dependency | Evidence needed before marking complete | Ownership / status |
|---|---|---|---|---|
| R01 | Product scope and Betaflight parity: agree which user-facing features, compatibility expectations and support tiers count toward the goal | First; needed for selecting work | Versioned parity matrix with current state, gaps, dependencies, evidence and provenance policy | Owner decision; draft |
| R02 | Evidence baseline: preserve audit findings and account for later repository changes | Before treating historical findings as current | Documented coverage limits, revision-specific evidence and finding status; original ledger remains unavailable | Planning baseline accepted with limitations; full semantic re-audit deferred by owner |
| R03 | Release and safety governance: establish consistent release standards and document limitations | Before qualification or supported-tier claims | Accepted release criteria, review record, evidence categories and explicit limitations | Unassigned; draft |
| R04 | Reference-board readiness: establish a single accurately documented reference-board baseline | After evidence and release criteria | Exact-board evidence packet, reproducible artifact record, documented recovery and limitations | Coordinate with Grok; unassigned |
| R05 | Core firmware maturity: establish reliable and independently reviewed software behavior and distinguish modeled evidence from real-world validation | After reference-board baseline; safety review gate | Review and validation evidence at appropriate maturity level; approved safety gate before flight claims | Unassigned; draft |
| R06 | Receiver, modes and configuration coverage: document compatibility and completeness against accepted feature matrix | After scope definition; coordinate cross-component dependencies | Feature matrix status, integration evidence and documented compatibility limitations | Unassigned; draft |
| R07 | Sensors, telemetry, logging and display coverage: track completeness and evidence for each user-facing feature | After scope definition and coordinated ownership | Feature-specific evidence and documented limits; distinguish standalone software from integrated support | Existing OSD lane deferred; other work unassigned |
| R08 | Repeatable board expansion: track F4, F7 and H7 families by exact board and evidence tier | After reference-board process; avoid overlapping Wave 3 | Per-board evidence packet, documented supported tier, known limitations | Grok Wave 3 reserved; future scope by owner direction |
| R09 | Configurator, flasher and release compatibility: align user-facing catalog, docs and feature-coverage expectations | Requires parity decision and post-pin reconciliation | Reviewed support/capability matrix, documentation consistency and integration/release evidence | Coordinate existing Grok flasher lane; unassigned otherwise |
| R10 | Release and maintenance: repeatable release readiness, upgrade expectations, support policy and issue triage | After preceding release gates for each scope | Versioned support matrix, evidence index, release checklist, limitations and review sign-off | Unassigned; draft |

### Decision gates and coordination

1. Agree on the parity definition, upstream provenance policy, support vocabulary and contributor boundaries.
2. Use the existing findings with their recorded evidence limitations. Classify each finding against the current relevant revision as confirmed, superseded, unresolved or pending targeted re-review before assigning related work.
3. Agree on reference-board evidence and readiness criteria; do not claim hardware qualification from modeled or host-only evidence.
4. Review evidence and limitations for each firmware/feature area, Configurator scope and board family before advancing claims.
5. Publish releases only after project-owner review of the evidence, support matrix and known limitations.

Grok's Wave 3 work remains reserved; its reported Steps 1–6 are merged and software-verified, not hardware-qualified. Kestrel (Base44) is registered and awaiting an owner-approved assignment from this shared roadmap; do not infer an implementation assignment. Dot coordinates evidence, ownership and handoffs. Codex's roadmap draft is complete, but ledger reconciliation and changed-file review are open. Do not start any new implementation merely because this draft lists a workstream.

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
| 2026-12-27 15:22 UTC | Dot (reporting Codex) | Repository-wide audit and roadmap | Static audit reports 133,731 in-scope lines reviewed; ledger documents 75,713, with 58,018 pending. Ten-workstream draft incorporated; 121 post-pin changed files identified in inspected snapshot. | [Audit pin](https://github.com/monko760/bobflight/commit/65c27351e8485d6778ce66c81c68175e2d8d8b62); reconcile coverage against batch evidence and latest PRs before treating findings as current. Owner authorized documentation update; no code or main changes. |
| 2026-12-27 15:22 UTC | Dot | OSD | Existing software changes accepted; additional OSD work deferred, with hardware and optional control unverified. | [Commit 13d35bf](https://github.com/monko760/bobflight/commit/13d35bfa59d2308989e477e05465ae76c183325d); no new assignment. |
| 2026-12-27 15:26 UTC | Kestrel | R03-001 | In progress: Robert directed Kestrel to select and complete one roadmap task. Claimed only the R03 documentation template; standards acceptance remains with Robert. | [#141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 15:29 UTC | Kestrel | R03-001 | Awaiting review: Checklist and review template delivered; local link and scenario checks passed. Documentation only, no hardware or firmware validation. Robert to review criteria; no release authorized. | [#144](https://github.com/monko760/bobflight/pull/144) |
| 2026-12-27 15:53 UTC | Kestrel | R03-001 | Completed: merged at `e74d4fb`. Documentation only; no release or qualification. | [#144](https://github.com/monko760/bobflight/pull/144) |
| 2026-12-27 15:53 UTC | Kestrel | R03-002 | In progress: Robert requested follow-up work after #144. Document exact-image checks and mismatch handling only; no release or support decisions. | [#141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 15:54 UTC | Kestrel | R03-002 | Awaiting review: Image verification guide added to review checklist. Linux 13/13 synthetic cases passed (one match, twelve holds); no real artifact tested. Windows and macOS untested; no firmware or hardware validation. Robert to review. | [#145](https://github.com/monko760/bobflight/pull/145) |
| 2026-12-27 16:15 UTC | Kestrel | R03-003 | In progress: Robert requested next work. Add a PR review template based on #144; no enforcement or release decision. | [#141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 16:15 UTC | Kestrel | R03-003 | Blocked: Draft PR template delivered. Three Markdown variants rendered; both clean-room blocks and three link targets verified. GitHub UI untested. Contributor DCO sign-off pending before merge. No runtime or hardware changes. | [#147](https://github.com/monko760/bobflight/pull/147) |
| 2026-12-27 16:17 UTC | Kestrel | R03-004 | In progress: Robert requested next work. Add a release blocker issue form aligned with #144, independent of #145 and #147. No automated release decisions. | [#141](https://github.com/monko760/bobflight/pull/141) |
| 2026-12-27 16:18 UTC | Kestrel | R03-004 | Blocked: Release blocker form delivered. YAML schema, six fields, required flags, link target and diff checks passed. Live GitHub UI untested. Contributor DCO sign-off pending before merge. No runtime or hardware changes. | [#148](https://github.com/monko760/bobflight/pull/148) |

| 2026-12-27 16:36 UTC | Dot | R02 / planning baseline | Owner elected to use existing audit findings rather than repeat the full review. Prior reported counts are not independently substantiated; fresh inventory is not semantic coverage. Proceed with revision-specific evidence and prioritization. | Audit pin `65c2735`, observed main `1c06daf`; [#145](https://github.com/monko760/bobflight/pull/145) merged; [#146](https://github.com/monko760/bobflight/pull/146) parked documentation only. No release or hardware claim. |
| 2026-12-27 16:53 UTC | Kestrel | R03-003 | Awaiting #149: Only rights checkbox changed; three Markdown variants passed. Apache-2.0 rights confirmed; both clean-room blocks retained. DCO hold pending #149. | [#147](https://github.com/monko760/bobflight/pull/147) `56e112a8`: 2/14 checks passing at report time. |
| 2026-12-27 16:53 UTC | Kestrel | R03-004 | Awaiting #149: Issue form unchanged. Apache-2.0 rights confirmed; both clean-room blocks retained. DCO hold pending #149. | [#148](https://github.com/monko760/bobflight/pull/148) `16c1056b`: 14/14 checks passing at report time. |
| 2026-12-27 17:20 UTC | Kestrel | R03-003 | Awaiting CI: DCO-only hold cleared under merged #149; Apache-2.0 rights and both clean-room blocks confirmed. Checks 13/14 passed; pending: Configurator — typecheck, smoke, build. | [#147](https://github.com/monko760/bobflight/pull/147) |
| 2026-12-27 17:20 UTC | Kestrel | R03-004 | Completed (docs merged): Merged by owner at 2026-12-27T17:11:54Z after 14/14 passing checks; no merge performed by Kestrel. | [#148](https://github.com/monko760/bobflight/pull/148) |

## Updates

Draft v1 is available for review in [PR #141](https://github.com/monko760/bobflight/pull/141). Keep contributor claims and milestones current; the evidence caveats are part of the roadmap, not qualifications to discard. No merge, release or new implementation is authorized by this draft.
