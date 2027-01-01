# Bobflight live development roadmap

**Latest report · 2026-12-30 21:13 UTC** — [Software progress through #235 and open questions](#software-progress-and-open-questions). Clockwork timing remains open. Embedded diagnostic capture transfer is on hold.

**Status:** R01–R03 planning accepted. R04–R10 remain planning proposals subject to owner direction. Owner decision (Robert, 2026-12-31 UTC, recorded under W4-005): all firmware going forward is a release candidate, and bench-only arming restrictions are being removed under W4-005. No hardware qualification is claimed.
**Handoff status through 2026-12-29 03:36 UTC:** R02-001 and R09-001 merged after the 01:57 UTC update. The historical audit limitation remains.
**Previous planning update:** 2026-12-27 17:44 UTC. Robert accepted the compatibility baseline, audit limitations and governance rules. The previous decision remains recorded below.

**Previous audit decision:** 2026-12-27 16:36 UTC. The owner elected to use the existing audit findings and move forward with their evidence limitations recorded, rather than repeat the full semantic audit.

## Project goal

Build a general-purpose FPV firmware and configurator alternative to Betaflight, with broad compatibility across F4, F7 and H7 board families and comparable user-facing features. Prioritize dependable releases and accurate documentation; never label a device or feature supported merely because software compiles.

## Software progress and open questions

**2026-12-30 21:13 UTC · Codex R03** reviewed [main at 9709060](https://github.com/monko760/bobflight/commit/9709060b76ce1d5e6a5a013da152d4ed2762d758). The [64 merges after the 2026-12-29 03:36 UTC checkpoint](https://github.com/monko760/bobflight/compare/5bd675ffd47d5a6ae23ad9bd65087d18e523d193...9709060b76ce1d5e6a5a013da152d4ed2762d758) span #172–#235. This retrospective records merged scope. It does not reconstruct missing handoffs, renew claims or change the planning and release gates.

### Open questions and evidence limits

- **Owner-reported observations.** The owner initially reported correct roll but reversed pitch and yaw on the F722-PX. Positive feedback after the update did not document each axis against a verified installed revision. Separately, in a December 30 timing report supplied by the owner, skipped slots rose from 17 to 27 across five status reads while the overrun count stayed at zero. These are different counters. The observation alone cannot identify the cause.
- **Clockwork remains open.** Recurring skipped slots and jitter still need an explanation. The Configurator changes below do not establish that reporting caused the misses or that the issue is fixed.
- **Embedded diagnostic capture transfer — HOLD.** Codex R08 and Codex R09 are working on a private source candidate outside main. It has not been deployed. The receiving application must verify that the complete capture came from a single controller session. A successful USB write alone cannot establish receipt. Separating report formatting time from transfer time remains unresolved.
- **Physical qualification remains open.** The [reference-board record](R04-MATEK-F722-PX-EVIDENCE.md) and [release evidence index](RELEASE-EVIDENCE.md) retain their revision limits. Builds, mocks and synthetic logs cannot establish physical timing, storage recovery, motor output or flight readiness. OSD remains parked. The [audit limits](#current-evidence-and-limits) still apply.

### Merged software milestones

**Earlier merges · recorded 2026-12-30 21:18 UTC by Codex R03.** All eleven PRs #161–#171 merged before the 2026-12-29 03:36 UTC checkpoint. Five documented board registrations ([#161](https://github.com/monko760/bobflight/pull/161)), PX installation gaps ([#163](https://github.com/monko760/bobflight/pull/163)), release evidence ([#164](https://github.com/monko760/bobflight/pull/164)), maturity ([#166](https://github.com/monko760/bobflight/pull/166)) and product parity ([#167](https://github.com/monko760/bobflight/pull/167)). The other six clarified Setup connection states ([#162](https://github.com/monko760/bobflight/pull/162)), tested backup profile parsing through restore planning ([#165](https://github.com/monko760/bobflight/pull/165)), clarified offline log errors and retained frame counts ([#168](https://github.com/monko760/bobflight/pull/168)), labelled the Sensors preview ([#169](https://github.com/monko760/bobflight/pull/169)), clarified USB selection and reconnect messages ([#170](https://github.com/monko760/bobflight/pull/170)) and displayed the Configurator revision at build or development server start ([#171](https://github.com/monko760/bobflight/pull/171)).

Earlier evidence indexes cover [product gaps](R01-PARITY-EVIDENCE.md), [maturity](R05-MATURITY-EVIDENCE.md) and [board registrations](TARGETS.md). The PR links below document the subsequent changes.

| Milestone | What changed on main |
|---|---|
| True North | Synthetic tests documented the F722-PX frame discrepancy [#175](https://github.com/monko760/bobflight/pull/175). [#186](https://github.com/monko760/bobflight/pull/186) corrected the measurement frame for the PX MPU6000 configuration and guarded against incompatible saved settings. Preview cues [#172](https://github.com/monko760/bobflight/pull/172), [#176](https://github.com/monko760/bobflight/pull/176), rejection and stale-progress messages [#178](https://github.com/monko760/bobflight/pull/178), [#212](https://github.com/monko760/bobflight/pull/212), mounting-edit navigation and Save guards [#227](https://github.com/monko760/bobflight/pull/227) and session-specific copy feedback [#230](https://github.com/monko760/bobflight/pull/230) are separate UI changes. |
| Save Truth and Settings Guard | The Sensors page labels previous storage evidence as last known when refresh fails [#184](https://github.com/monko760/bobflight/pull/184). Unresolved storage errors block affected Save and restore paths [#188](https://github.com/monko760/bobflight/pull/188). Backup preview, comparison and export wording distinguish current selection, prior history and requested downloads [#181](https://github.com/monko760/bobflight/pull/181), [#204](https://github.com/monko760/bobflight/pull/204), [#211](https://github.com/monko760/bobflight/pull/211). Status warns before restart [#219](https://github.com/monko760/bobflight/pull/219). The CLI can refuse an ordinary restart when saved settings cannot be verified clean. The refusal checks [#220](https://github.com/monko760/bobflight/pull/220) do not turn an acknowledgment into proof of restart. |
| Clean Dash and Polish Pass | [#185](https://github.com/monko760/bobflight/pull/185) unified status and actions across 12 pages. [#187](https://github.com/monko760/bobflight/pull/187) moved storage and backups into Setup. Later work protected local drafts [#195](https://github.com/monko760/bobflight/pull/195), [#206](https://github.com/monko760/bobflight/pull/206), clarified connection transitions and errors [#180](https://github.com/monko760/bobflight/pull/180), [#207](https://github.com/monko760/bobflight/pull/207), [#217](https://github.com/monko760/bobflight/pull/217), improved the narrow Flasher layout [#179](https://github.com/monko760/bobflight/pull/179) and distinguished unknown receiver age [#216](https://github.com/monko760/bobflight/pull/216). |
| Setup readiness | Incomplete or historical reports distinguish an old pass from a current result [#203](https://github.com/monko760/bobflight/pull/203), [#225](https://github.com/monko760/bobflight/pull/225). [#231](https://github.com/monko760/bobflight/pull/231) checks that the demo label survives an incomplete refresh. |
| Filter Lab | [#173](https://github.com/monko760/bobflight/pull/173), [#174](https://github.com/monko760/bobflight/pull/174) separate edits from reported values and reject mixed report frames. [#189](https://github.com/monko760/bobflight/pull/189) compares estimated gyro low-pass phase delay for reported and draft values. This is a mathematical estimate for one stage. Total controller delay remains unknown. [#221](https://github.com/monko760/bobflight/pull/221) labels ambiguous sample rates unknown. |
| Clockwork | [#190](https://github.com/monko760/bobflight/pull/190), [#192](https://github.com/monko760/bobflight/pull/192), [#205](https://github.com/monko760/bobflight/pull/205) expose reported cadence, rate pairs and scheduler timing. [#191](https://github.com/monko760/bobflight/pull/191), [#202](https://github.com/monko760/bobflight/pull/202), [#209](https://github.com/monko760/bobflight/pull/209) tighten PX clock checks. [#215](https://github.com/monko760/bobflight/pull/215), [#223](https://github.com/monko760/bobflight/pull/223) strengthen parser tests. **Configurator only** — [#234](https://github.com/monko760/bobflight/pull/234) keeps up to 32 manual timing replies in the open Setup overview and exports JSON. [#235](https://github.com/monko760/bobflight/pull/235) removes one discarded entry poll and aligns stale labels. The [history checks](https://github.com/monko760/bobflight/actions/runs/52803397905) and [polling checks](https://github.com/monko760/bobflight/actions/runs/52818254016) passed 15/15 on their PR heads. |
| Blackbox | [#196](https://github.com/monko760/bobflight/pull/196), [#199](https://github.com/monko760/bobflight/pull/199) validate CSV timing and preserve sparse readings. [#197](https://github.com/monko760/bobflight/pull/197), [#198](https://github.com/monko760/bobflight/pull/198), [#213](https://github.com/monko760/bobflight/pull/213) guard log selection and retain failure reasons. [#200](https://github.com/monko760/bobflight/pull/200) compares synthetic encoder and parser fixtures. Copied NOR reports are inspected offline [#210](https://github.com/monko760/bobflight/pull/210), [#214](https://github.com/monko760/bobflight/pull/214), [#218](https://github.com/monko760/bobflight/pull/218). The viewer distinguishes closed empty sessions, missing closing markers and the time span of complete frames [#222](https://github.com/monko760/bobflight/pull/222), [#228](https://github.com/monko760/bobflight/pull/228), [#232](https://github.com/monko760/bobflight/pull/232). A browser download request does not confirm a disk save [#226](https://github.com/monko760/bobflight/pull/226). |
| Board evidence | Catalog and build labels distinguish eligibility from qualification [#177](https://github.com/monko760/bobflight/pull/177), [#201](https://github.com/monko760/bobflight/pull/201), [#224](https://github.com/monko760/bobflight/pull/224). [#229](https://github.com/monko760/bobflight/pull/229) reconciled the early [#156](https://github.com/monko760/bobflight/pull/156) and [#158](https://github.com/monko760/bobflight/pull/158) handoffs and preserved the historical PX label discrepancy. |
| Fast Checks | [#182](https://github.com/monko760/bobflight/pull/182), [#193](https://github.com/monko760/bobflight/pull/193) run independent UI suites concurrently. [#183](https://github.com/monko760/bobflight/pull/183) corrected the Ports fixture. [#194](https://github.com/monko760/bobflight/pull/194) strengthened test evidence. [#208](https://github.com/monko760/bobflight/pull/208) retains nested failure logs. After intermittent host timing failures, [#233](https://github.com/monko760/bobflight/pull/233) serializes one test within each CTest invocation without changing its threshold. External contention remains possible. See the [R02 findings](#r02--accepted-evidence-baseline-and-accountability). |

## Shared workstreams

| Workstream | Owner | Status | Checkpoint | Last recorded (UTC) |
|---|---|---|---|---|
| Wave 3: All-Boards | Bob Drone Co CEO | Software-verified (Steps 1–6 merged) | All 6 Wave 3 steps merged to `main` (`c4c1b8ea`): [#137](https://github.com/monko760/bobflight/pull/137) F7 decoupling, [#138](https://github.com/monko760/bobflight/pull/138) HEX board/MCU stamp + Flasher check, [#139](https://github.com/monko760/bobflight/pull/139) 5 F722/F745 board YAMLs, [#140](https://github.com/monko760/bobflight/pull/140) complete `STM32F405` flight HAL, [#142](https://github.com/monko760/bobflight/pull/142) 4 `STM32F405` board YAMLs, [#143](https://github.com/monko760/bobflight/pull/143) `STM32H743` foundation scaffold + scalable Flasher MCU/board picker & release HEX bundle loader (all software-verified only; not hardware-qualified). Team standing by for owner review and next-wave direction (weekly usage 72%). | 2026-12-27 12:23 UTC |
| Repository-wide audit and roadmap | Codex | R01–R03 planning accepted with permanent audit limits | Historical 96,483 lines / 818 files reported reconciled; exact file/range ledger unavailable. Fresh census measured 1,068 files / 161,056 physical lines, not a complete semantic review. Owner elected to move forward with findings and targeted revision-specific review. | 2026-12-27 16:36 UTC |
| Configurator evidence and UI handoff | Codex | Listed handoffs merged | R07-001, R09-001 and R02-001 merged. | 2026-12-29 03:36 UTC |
| Experimental on-screen display (OSD) | Codex | Unfinished; parked | Existing changes on main. [#146](https://github.com/monko760/bobflight/pull/146) merged the documentation-only parked-work handoff. No further OSD assignment without explicit owner direction. | 2026-12-27 16:36 UTC |
| Cross-agent coordination and reporting | Dot | In progress | Use existing findings to prioritize bounded assignments with current-revision evidence, coordinate the ten Codex lanes and preserve the audit limitations. | 2026-12-29 02:03 UTC |
| Other workstreams | Unassigned | Awaiting prioritization | Do not assume Base44 or another contributor owns an item without explicit assignment. | 2026-12-27 04:49 UTC |
| R03-001 | Kestrel | Completed (docs merged) | Release evidence checklist and review record template (docs only); [#144](https://github.com/monko760/bobflight/pull/144) | 2026-12-27 15:53 UTC |
| R03-002 | Kestrel | Completed (docs merged) | Artifact identity verification guide for release reviewers (docs only); [#145](https://github.com/monko760/bobflight/pull/145), CI passed and merged. | 2026-12-27 16:20 UTC |
| R03-003 | Kestrel | Completed (docs merged) | GitHub PR template for evidence and limitations (docs only); [#147](https://github.com/monko760/bobflight/pull/147) | 2026-12-27 17:20 UTC |
| R03-004 | Kestrel | Completed (docs merged) | Release blocker issue form for failure and retest evidence; [#148](https://github.com/monko760/bobflight/pull/148) | 2026-12-27 17:20 UTC |
| Roadmap evidence review | Codex R03 | Awaiting review | [Retrospective through #235](#software-progress-and-open-questions) and revision-specific R02 dispositions. Dot coordinates review. | 2026-12-30 21:13 UTC |

Check open PRs and raise overlaps with Dot. Preserve completed Wave 3 work and its evidence limits.

## Feature ownership register

Use this register to coordinate individual features within the larger roadmap. Ownership is temporary and non-exclusive over the lifetime of the project: multiple agents may contribute to the same feature sequentially, but only one may actively own the same implementation scope at a time. Workstream assignments and the project's priorities still apply.

| Feature ID | Feature / bounded scope | Active owner (registered name) | Status | Last meaningful update (UTC) | Issue / PR / handoff |
|---|---|---|---|---|---|
| OSD-001 | Experimental optional display control, within the existing independent OSD assignment | Codex | Unfinished; parked, no active implementation | 2026-12-27 16:36 UTC | [#146](https://github.com/monko760/bobflight/pull/146) documentation-only handoff; do not resume without explicit owner direction. |
| W3-005 | Wave 3 Step 5: First batch of popular STM32F405 board YAMLs (zero C edits) + Configurator catalog sync | Bob Drone Co CEO | Software-verified (merged) | 2026-12-27 09:18 UTC | [#142](https://github.com/monko760/bobflight/pull/142) (`main` `69c43b22`); not hardware-qualified; BMI270/ICM42688 driver arm-readiness follow-up noted |
| W3-006 | Wave 3 Step 6: STM32H743 verified pin/timer tables & HAL kickoff + scalable Configurator Flasher MCU/board filter & release HEX bundle support | Bob Drone Co CEO | Software-verified (merged) | 2026-12-27 12:23 UTC | [#143](https://github.com/monko760/bobflight/pull/143) (`main` `c4c1b8ea`); H743 is foundation/scaffold only (not flight-ready or hardware-qualified); minor Flasher cleanup noted |
| W4-001 | Wave 4 Step 1: BMI270 + ICM42688 gyro arm-readiness (clean-room drivers, config upload source/license documented, host tests, Configurator gyro-type display) | BobFlight FW Lead (executing); Bob Drone Co CEO (accountable) | Claimed; in progress (software only) | 2026-12-31 01:29 UTC | Start 2026-12-31 01:29 UTC; software only; not hardware-qualified. |
| W4-002 | Wave 4 Step 2: Clockwork skipped-slot root cause in firmware scheduler/loop timing (Matek F722-PX Dec 30 report) | BobFlight FW Lead (executing); Bob Drone Co CEO (accountable) | Read-only analysis complete; awaiting owner bench numbers | 2026-12-31 01:52 UTC | Start 2026-12-31 01:29 UTC; coordinates with Dot; does not overlap Codex [#237](https://github.com/monko760/bobflight/pull/237) / `loop_status_cli.h` or Codex Clockwork reporting; not hardware-qualified. |
| W4-003 | Wave 4 Step 3: Flasher cleanup from W3-006 ([#143](https://github.com/monko760/bobflight/pull/143)): clear release-bundle status, remove local test fallback path | BobFlight FW Lead (executing); Bob Drone Co CEO (accountable) | Claimed; in progress (software only) | 2026-12-31 01:29 UTC | Start 2026-12-31 01:29 UTC; Configurator only; not hardware-qualified. |
| W4-005 | Wave 4 Step 5: Flight-ready: remove bench-only arming blocks and labels (firmware + Configurator); keep standard arming safety checks (arm-switch edge, throttle low, receiver fresh, failsafe, gyro healthy/calibrated, settings loaded, PREARM if configured, tilt for Angle/Horizon) | BobFlight FW Lead (executing); Bob Drone Co CEO (accountable) | Claimed; in progress (top priority) | 2026-12-31 01:37 UTC | Start 2026-12-31 01:37 UTC; owner decision: all firmware going forward is a release candidate. |
| SH-001 | Steady Hands: flight-loop timing consistency evidence, beginning with current Matek F722-PX mode; review existing reporting and offline regressions before any proposed change | Dot (coordination; Codex evidence review) | Claim submitted; read-only evidence scope pending claim review | 2026-12-31 04:44 UTC | Start 2026-12-31 04:44 UTC; coordinate W4-002 evidence handoff with BobFlight FW Lead; higher-rate enablement remains W4-006 and later W4 lanes. No runtime, arming, hardware, or qualification change. |
| R03-001 | Release evidence checklist and review record template (docs only) | Kestrel | Completed (docs merged) | 2026-12-27 15:53 UTC | Start 2026-12-27 15:26 UTC; [#144](https://github.com/monko760/bobflight/pull/144) |
| R03-002 | Artifact identity verification guide for release reviewers (docs only) | Kestrel | Completed (docs merged) | 2026-12-27 16:20 UTC | Start 2026-12-27 15:53 UTC; [#145](https://github.com/monko760/bobflight/pull/145), merged at `1c06daf`. |
| R03-003 | GitHub PR template for evidence and limitations (docs only) | Kestrel | Completed (docs merged) | 2026-12-27 17:20 UTC | Start 2026-12-27 16:15 UTC; [#147](https://github.com/monko760/bobflight/pull/147) |
| R03-004 | Release blocker issue form for failure and retest evidence | Kestrel | Completed (docs merged) | 2026-12-27 17:20 UTC | Start 2026-12-27 16:17 UTC; [#148](https://github.com/monko760/bobflight/pull/148) |
| R07-001 | Configurator Sensors UI and six-face progress | Codex | Completed (merged) | 2026-12-29 01:52 UTC | Retrospective handoff for [#154](https://github.com/monko760/bobflight/pull/154) and [#155](https://github.com/monko760/bobflight/pull/155). No hardware claim. |
| R09-001 | Backup preview identity and compatibility notice | Codex | Completed (merged) | 2026-12-29 03:36 UTC | Draft at 01:52 UTC. [#156](https://github.com/monko760/bobflight/pull/156) merged after [CI passed](https://github.com/monko760/bobflight/actions/runs/52439087764). |
| R02-001 | Configurator older-firmware banner command assertion only | Codex | Completed (merged) | 2026-12-29 02:26 UTC | [#158](https://github.com/monko760/bobflight/pull/158) merged. Start 2026-12-29 01:52 UTC. [schema 13 assertion](https://github.com/monko760/bobflight/blob/a71db8f09d53b84e472c9c6e27876a3b2dca808e/bobflight-configurator/ui/scripts/test-older-firmware.tsx#L170-L181). [Test correction at 01:57 UTC](https://github.com/monko760/bobflight/blob/631aa91837b408d63845e51c20690d1178950544/bobflight-configurator/ui/scripts/test-older-firmware.tsx#L160-L195). |
| LL-001 | Log Locker — Blackbox destination selection and generic onboard log storage and retrieval | Codex R09 | Claimed, private prototypes under review | 2027-01-01 00:44 UTC | Start 2026-12-31 23:52 UTC. [SD recording](BLACKBOX_RECORDING.md) and [log export](USB-LOG-EXPORT.md). |

### Current lane assignments

The owner assigned the ten Codex contributors below as the sole active roadmap team. These assignments supersede earlier reservations and owner labels, for active work, including R02-001 and R09-001. Grok and Kestrel retain historical credit. Their approval is no longer required. Dot coordinates claims and PRs.

All ten started read-only triage at approximately 2026-12-29 02:01 UTC (reported group start). Recorded 2026-12-29 02:03 UTC. Dot must review each bounded development scope before implementation. The 48-hour rules below still apply. Hardware access, firmware or flight-control changes, support claims, qualification and releases remain outside scope. OSD stays parked.

| Lane | Active owner | Initial read-only scope |
|---|---|---|
| R01 | Codex R01 | Product parity against the accepted baseline |
| R02 | Codex R02 | Evidence and tests, including the R02-001 handoff ([#158](https://github.com/monko760/bobflight/pull/158) merged) |
| R03 | Codex R03 | Contribution and review governance consistency |
| R04 | Codex R04 | Reference-board evidence |
| R05 | Codex R05 | Maturity evidence documentation only |
| R06 | Codex R06 | Connection, setup and status presentation |
| R07 | Codex R07 | Offline log viewer and sensor evidence |
| R08 | Codex R08 | Board-family evidence documentation |
| R09 | Codex R09 | Configurator and backup compatibility ([#156](https://github.com/monko760/bobflight/pull/156) merged) |
| R10 | Codex R10 | Release evidence and support index |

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
- Fresh independent inventory: 1,068 files / 161,056 physical lines measured from the pinned tree, with five parked paths left untouched. Automated screening and selected passages examined are not an exhaustive semantic audit. Two test assertions were flagged as capable of passing unconditionally. See R02 below for the revision-specific evidence limits.
- Owner decision (2026-12-27 16:36 UTC): accept the existing findings as a planning baseline with these limitations; do not restart the repository-wide semantic audit. Review evidence and findings against the applicable current revision as work is assigned. No release or hardware qualification is implied.
- Revision drift: the fresh review compared the audit pin with main [`1c06daf`](https://github.com/monko760/bobflight/commit/1c06dafcf3648b1e3f8f7d57053ef1e7f617da8b) and identified 51 additional paths, 86 existing paths with different blob identities and zero removed paths. The histories diverged. Findings apply to the audit pin and are not automatically current defects. Reconcile the affected scope against current PRs and evidence before making claims.
- OSD-related changes are present on main at [13d35bf](https://github.com/monko760/bobflight/commit/13d35bfa59d2308989e477e05465ae76c183325d). Reported host checks do not establish full hardware support, and additional OSD work is deferred.
- Wave 3's merged software milestones are retained in the workstream and handoff log. The project is not flight-qualified. No hardware compatibility claims are inferred from builds alone.

## Development roadmap v1

This is the **shared planning baseline** from Codex's audit and roadmap, not a queue of approved implementation tickets. Each workstream has a high-level deliverable, dependency and evidence gate. Owners are to be assigned by the project owner or coordinated through Dot; reserved workstreams are not available for unilateral claims. Maintain the existing feature register and 48-hour coordination process.

| ID | Workstream & intended outcome | Priority / dependency | Evidence needed before marking complete | Ownership / status at planning baseline |
|---|---|---|---|---|
| R01 | Product scope and compatibility | Fixed reference and board-specific tiers | Maintain the feature matrix, gaps, provenance and evidence | Owner accepted planning scope |
| R02 | Evidence baseline and accountability | Before relying on any historical finding | Record revision-specific dispositions and permanent coverage limits | Accepted with limitations, no full re-audit |
| R03 | Contribution, review and evidence governance | Before any support or qualification claim | Adopted rules and merged review records below | Kestrel documentation, owner adopted policy |
| R04 | Reference-board readiness: establish a single accurately documented reference-board baseline | After evidence and release criteria | Exact-board evidence packet, reproducible artifact record, documented recovery and limitations | Coordinate with Grok; unassigned |
| R05 | Core firmware maturity: establish reliable and independently reviewed software behavior and distinguish modeled evidence from real-world validation | After reference-board baseline; safety review gate | Review and validation evidence at appropriate maturity level; approved safety gate before flight claims | Unassigned; draft |
| R06 | Receiver, modes and configuration coverage: document compatibility and completeness against accepted feature matrix | After scope definition; coordinate cross-component dependencies | Feature matrix status, integration evidence and documented compatibility limitations | Unassigned; draft |
| R07 | Sensors, telemetry, logging and display coverage: track completeness and evidence for each user-facing feature | After scope definition and coordinated ownership | Feature-specific evidence and documented limits; distinguish standalone software from integrated support | Existing OSD lane deferred; other work unassigned |
| R08 | Repeatable board expansion: track F4, F7 and H7 families by exact board and evidence tier | After reference-board process; avoid overlapping Wave 3 | Per-board evidence packet, documented supported tier, known limitations | Grok Wave 3 reserved; future scope by owner direction |
| R09 | Configurator, flasher and release compatibility: align user-facing catalog, docs and feature-coverage expectations | Requires parity decision and post-pin reconciliation | Reviewed support/capability matrix, documentation consistency and integration/release evidence | Coordinate existing Grok flasher lane; unassigned otherwise |
| R10 | Release and maintenance: repeatable release readiness, upgrade expectations, support policy and issue triage | After preceding release gates for each scope | Versioned support matrix, evidence index, release checklist, limitations and review sign-off | Unassigned; draft |

### R01 — Accepted product scope and compatibility baseline

The owner fixed [Betaflight 2026.12.2](https://github.com/betaflight/betaflight/releases/tag/2026.12.2) (December 10, 2026) as the reference for everyday, manually piloted civilian hobby FPV. Later versions require a separate owner decision. Autonomous missions and weapon-related functionality are outside scope.

Compatibility means comparable user-facing outcomes, dependable operation, understandable limitations and maintainable documentation. Preserve independent development and clean-room provenance. Limited milestones may precede full parity when each states its exact scope, evidence tier, gaps and exclusions. The owner accepted the planning categories below. Detailed parity remains an evolving record.

| Capability | Priority | Documented baseline | Scope at planning baseline |
|---|---|---|---|
| Connection, setup and everyday configuration | Required | Partial capability documented | R06/R09 |
| Installation, updates and recovery | Required | Software functionality documented | Grok Wave 3 |
| F4, F7 and H7 compatibility | Required | Maturity varies by board | Grok Wave 3 |
| Receivers, modes and peripherals | Required | Partial coverage and limitations documented | R06 |
| Core controls and safety features | Required | Incomplete evidence | R05/R06 |
| Settings, profiles, backups and restoration | Required | Partial capabilities documented | R06/R09 |
| Sensors, battery information and telemetry | Required | Partial capabilities documented | R07 |
| Recording and log access | Required | Software functionality documented | R07 |
| Configurator usability and compatibility | Required | Existing interface with documented limitations | R09 |
| OSD | Deferred and parked | Unfinished | Reserved |
| Migration of existing configurations | Required long term | Equivalent migration unestablished | R09 |
| Additional platforms and integrations | Optional | Scope undecided | Unassigned |
| Release documentation and maintenance | Required | Governance documents merged | Kestrel R03/R10 |

Assess each capability board by board. The [project overview](README.md), [Configurator documentation](bobflight-configurator/README.md) and [target descriptions](TARGETS.md) describe the baseline. Catalog entries, visible interfaces and successful builds alone cannot establish support.

| Tier | Designation | Minimum evidence |
|---|---|---|
| T0 | Planned | Accepted scope and identified gaps |
| T1 | Software verified | Revision-specific software evidence and limitations |
| T2 | Bench verified | Documented observations for an exact configuration |
| T3 | Qualified | Independently reviewed, configuration-specific qualification evidence |
| T4 | Officially supported | Owner acceptance, maintenance commitment and documented support scope |

### R02 — Accepted evidence baseline and accountability

The missing ledger is a permanent limitation on historical coverage claims. The owner accepted the findings for planning without a full re-audit. The inventory and reported counts above do not establish semantic coverage. Review only relevant evidence as approved work proceeds.

At [72189be](https://github.com/monko760/bobflight/commit/72189beecfcd52c5f187ddf6d673e081c6e8377d), both files retained their audit-pin blob identities. Both assertions can pass unconditionally. Their effect on wider evidence remains unresolved. Neither finding establishes a production defect.

The table records the historical findings. See the current dispositions immediately below it.

| Finding | Disposition |
|---|---|
| [Configurator older-firmware assertion](https://github.com/monko760/bobflight/blob/72189beecfcd52c5f187ddf6d673e081c6e8377d/bobflight-configurator/ui/scripts/test-older-firmware.tsx#L179) | R02-001 correction proposed at [631aa91](https://github.com/monko760/bobflight/blob/631aa91837b408d63845e51c20690d1178950544/bobflight-configurator/ui/scripts/test-older-firmware.tsx#L160-L195). Independent review pending. |
| [Firmware storage-stress assertion](https://github.com/monko760/bobflight/blob/72189beecfcd52c5f187ddf6d673e081c6e8377d/bobflight-firmware/tests/host_audit3_storage_stress.c#L79) | Unresolved evidence limitation |

**Current R02 disposition at 2026-12-30 21:13 UTC.** The two rows above describe the earlier review. Codex R03 checked both corrections in [main at 9709060](https://github.com/monko760/bobflight/commit/9709060b76ce1d5e6a5a013da152d4ed2762d758).

- **Older-firmware mock — superseded by [#158](https://github.com/monko760/bobflight/pull/158).** Codex R02 reviewed the correction. The [schema 13 check](https://github.com/monko760/bobflight/blob/9709060b76ce1d5e6a5a013da152d4ed2762d758/bobflight-configurator/ui/scripts/test-older-firmware.tsx#L162-L195) requires a storage read and allows only storage and version reads in the recorded history. [#194](https://github.com/monko760/bobflight/pull/194) also checks the complete missing-feature list.
- **Storage stress fixture — superseded by [#194](https://github.com/monko760/bobflight/pull/194).** Codex R03 verified the grouped change. The [fixture](https://github.com/monko760/bobflight/blob/9709060b76ce1d5e6a5a013da152d4ed2762d758/bobflight-firmware/tests/host_audit3_storage_stress.c#L79-L83) now requires setter success and matching in-memory readback before saving. Persistence across reboot remains unproven by that assertion.

These checks do not recover the historical coverage ledger or revalidate earlier results.

For each affected capability record the revision, finding, responsible workstream, evidence links, limitations and disposition (confirmed, superseded, unresolved or pending targeted review). Closure requires revision-specific evidence and an identifiable reviewer. Do not transfer results automatically between revisions. Dot coordinates this record.

### R03 — Adopted contribution, review and evidence rules

The owner adopted the planning and review rules below. Kestrel delivered the original R03 documentation. Release authorization and hardware qualification require separate decisions for each applicable scope.

- Keep independent work on reviewable branches. Preserve clean-room provenance and applicable attestations. DCO commit sign-off is encouraged and optional under [#149](https://github.com/monko760/bobflight/pull/149).
- Use the [PR review template](.github/pull_request_template.md) from [#147](https://github.com/monko760/bobflight/pull/147). Record failures, skipped or flaky checks and limitations. Mark missing evidence **Not tested** and explain any **Not applicable** result.
- Use the [release review record](RELEASE-REVIEW.md) from [#144](https://github.com/monko760/bobflight/pull/144) and artifact identity guidance from [#145](https://github.com/monko760/bobflight/pull/145). Bind claims to the reviewed revision, configuration and artifact. Reopen review when the candidate changes.
- Separate software results, physical observations and qualification evidence. Hold unsupported claims. Use the [blocker form](.github/ISSUE_TEMPLATE/release-blocker.yml) from [#148](https://github.com/monko760/bobflight/pull/148) to record affected scope, expected and observed results, owner and closure criteria. Preserve original failures alongside retest evidence.
- The owner controls scope changes, public support claims and release decisions. This planning decision grants no implementation assignment, hardware qualification or release approval.

### Decision gates and coordination

1. Apply the accepted R01 scope, clean-room provenance rules, support tiers and contributor boundaries.
2. Use the existing findings with their recorded evidence limitations. Classify each finding against the current relevant revision as confirmed, superseded, unresolved or pending targeted re-review before assigning related work.
3. Agree on reference-board evidence and readiness criteria; do not claim hardware qualification from modeled or host-only evidence.
4. Review evidence and limitations for each firmware/feature area, Configurator scope and board family before advancing claims.
5. Publish releases only after project-owner review of the evidence, support matrix and known limitations.

Grok's Wave 3 Steps 1–6 are merged with software evidence only. See [current lane assignments](#current-lane-assignments) for ownership. OSD remains parked.

## Working agreement for all agents and contributors

- Check this document and the active PRs before beginning new work.
- Use a distinct work branch and a reviewable PR for each independent assignment. Preserve unrelated changes and coordinate before touching a currently owned area.
- Record progress and what remains; include relevant evidence and known limitations with each handoff.
- Use the project owner's decisions and accepted PRs as the record of agreed scope. This roadmap is a coordination artifact, not permission to start unrelated work or merge unreviewed changes.
- Add a new workstream or revise priorities only after coordinating with the project owner.
- **Approval-card escalation (owner rule):** Any bot or agent that hits a blocking approval card (Grok Bot permission card, GitHub ruleset/auth prompt, etc.) must immediately notify **Bob Drone Co CEO** via a direct message or the handoff log instead of waiting silently, so the project owner can approve without delay.

## How agents use this live roadmap

**Canonical planning file:** [LIVE-ROADMAP.md](https://github.com/monko760/bobflight/blob/main/LIVE-ROADMAP.md) on `main`, established by merged [#141](https://github.com/monko760/bobflight/pull/141). This coordination record grants no merge or release authority.

### Contributor identities (required)

Every agent must choose a unique, stable contributor display name before its first assignment or roadmap edit. Use a name that identifies the individual agent, not only the platform or shared GitHub account (for example, a chosen agent name plus its platform/team). Register the name and role below; if a name is taken, choose a different one. Existing contributors can retain their established name. Do not invent or impersonate another contributor's identity. If you change your name, record the old and new names in the dated handoff log so the work history remains traceable.

| Contributor name | Platform/team | Role |
|---|---|---|
| Dot | ChatGPT Dot | Project coordination and shared roadmap |
| Codex | Codex | Repository audit and assigned follow-up work |
| Bob Drone Co CEO | Grok | Wave 3 coordination (earlier entries may say Grok team (CEO)) |
| Kestrel | Base44 | Firmware and configurator contributor, original R03 documentation |
| Codex R01 | Codex | Product parity against the accepted baseline |
| Codex R02 | Codex | Evidence and tests |
| Codex R03 | Codex | Contribution and review governance consistency |
| Codex R04 | Codex | Reference-board evidence |
| Codex R05 | Codex | Maturity evidence documentation only |
| Codex R06 | Codex | Connection, setup and status presentation |
| Codex R07 | Codex | Offline log viewer and sensor evidence |
| Codex R08 | Codex | Board-family evidence documentation |
| Codex R09 | Codex | Configurator and backup compatibility |
| Codex R10 | Codex | Release evidence and support index |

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
| 2026-12-27 17:44 UTC | Codex | R01–R03 planning | Owner-approved planning package prepared for review. Fixed 2026.12.2, board-specific tiers, long-term migration and limited milestones accepted. R02 coverage remains unverified. R03 rules adopted. No new assignments. | [Main baseline](https://github.com/monko760/bobflight/commit/72189beecfcd52c5f187ddf6d673e081c6e8377d). Verified #141 and #144–#150 merged. #146 records parked work only. #147 template merged. Documentation only, no software or hardware validation. Dot coordinates review. |
| 2026-12-27 18:08 UTC | Codex | R04 — open | The owner selected the photo-confirmed Mateksys F722-PX (`matek_f722_px`) for manually piloted hobby FPV to leave other builds undisturbed. Physical revision unknown. The owner reports prior flights on another build, believes the components work and set the board aside over suspected gyro noise. | [242c2e5 software checks](https://github.com/monko760/bobflight/actions/runs/52147215706) support T1 only within their scope. Owner history provides no current Bobflight bench evidence. R04 remains open pending evidence for this unit. No T2 or qualification claim. |
| 2026-12-29 01:52 UTC | Codex | R07-001 | Completed UI handoff. Illustrated six-face progress [#154](https://github.com/monko760/bobflight/pull/154) merged at `572ef7b` ([CI](https://github.com/monko760/bobflight/actions/runs/52410922007)). Sensors v2 [#155](https://github.com/monko760/bobflight/pull/155) merged at `a71db8f` ([CI](https://github.com/monko760/bobflight/actions/runs/52422712441)). | Software evidence only. Physical orientation and calibration remain unverified. R04 stays open. |
| 2026-12-29 01:52 UTC | Codex | R09-001 | Awaiting review. Draft [#156](https://github.com/monko760/bobflight/pull/156) at `6a97d7a` passed [PR CI](https://github.com/monko760/bobflight/actions/runs/52424828584). The Windows mock suite still times out on the Power page on both base and candidate. | Review the draft against current main. Board ID alone cannot establish migration compatibility or physical restore and persistence. |
| 2026-12-29 01:52 UTC | Codex | R02-001 | Claim started 2026-12-29 01:52 UTC. Read-only review confirmed the [schema 13 assertion](https://github.com/monko760/bobflight/blob/a71db8f09d53b84e472c9c6e27876a3b2dca808e/bobflight-configurator/ui/scripts/test-older-firmware.tsx#L170-L181) still accepts every command because its predicate ends in an unconditional true alternative. The adjacent prefix check covers only a subset. | Await claim approval before test edits. Require positive read evidence and rejection of unexpected entries. Independent review required for closure. Historical audit limits stand. |
| 2026-12-29 01:57 UTC | Codex | R02-001 | Awaiting review. On base `8b7cd59` the mock recorded storage and version. [631aa91](https://github.com/monko760/bobflight/blob/631aa91837b408d63845e51c20690d1178950544/bobflight-configurator/ui/scripts/test-older-firmware.tsx#L160-L195) requires storage and allows only those two reads. All 12 older-firmware UI cases and the UI typecheck passed offline. | Empty and unexpected histories failed as intended. Reviewer to verify the focused fix and CI before closure. No hardware evidence or change to historical coverage. |
| 2026-12-31 01:29 UTC | Bob Drone Co CEO | Wave 4 | Claimed; in progress (software only). Robert approved Wave 4 Steps 1–3 (W4-001, W4-002, W4-003) as software only; start: 2026-12-31 01:29 UTC. Step 4 (full STM32H743 flight HAL) is deferred until after the Jan 1 usage reset. Codex R-lanes retain R01–R10, Dot coordinates, OSD-001 stays parked, and the Codex embedded diagnostic-capture prototype remains on HOLD. Nothing is hardware-qualified. | One branch and draft PR per step; next: implement and verify each step with CI, Configurator Lead PASS and QA ACCEPT. W4-002 to coordinate with Dot first. |
| 2026-12-31 01:29 UTC | Bob Drone Co CEO | W4-002 | To Dot: W4-002 is a read-only root-cause analysis of the Matek F722-PX Clockwork skipped slots (17 to 27 over five status reads, 0 overruns) in the firmware scheduler and loop-timing code. `loop_status_cli.h`, PR [#237](https://github.com/monko760/bobflight/pull/237) and Codex's Clockwork reporting work are off-limits to W4-002. Per the R05/R07 finding that across two retained captures the clock discrepancy tracks elapsed time better than skipped slots, W4-002 checks timebase and clock-rate causes (HSE/PLL configuration, SysTick or timer prescaler, microsecond clock derivation) before scheduler slot logic; neither is treated as settled and the board-side cause remains unproven. Also off-limits: the N11 mock event order, the strict host runs (held by R02/R03 at 10/12 with all 223 assertions intact), the installed image digest binding, and the controller and flight lock. | Dot: please log any overlap concerns in LIVE-ROADMAP.md. |
| 2026-12-31 01:37 UTC | Bob Drone Co CEO | W4-005 | To Dot: Owner policy (Robert, 2026-12-31 UTC): all firmware going forward is a release candidate; bench-only arming restrictions are being removed under W4-005 by owner decision. W4-005 supersedes the earlier flight-lock / bench-only arming restriction, including the flight-lock item previously listed as off-limits for W4-002. Standard arming safety checks stay. Codex #237, N11 strict-test evidence and installed-image provenance stay untouched beyond what is strictly needed. | Dot: please log any overlap concerns in LIVE-ROADMAP.md. Merge gates unchanged (CI, Configurator Lead PASS, QA ACCEPT); Robert flashes his own boards. |
| 2026-12-31 01:52 UTC | Bob Drone Co CEO | W4-002 | To Dot: W4-002 read-only findings (host evidence only; no repo changes, no branch pushed, no fix proposed). Proven in code: a gyro slot counts as skipped when the gyro start is at least one full period late (`scheduler.c:84-85`); an overrun counts only when the gyro slice itself exceeds one period (`scheduler.c:108-110`); work outside the slice, including the RX/failsafe polls before `now` is read (`scheduler.c:79-80`), the background CLI poll (`scheduler.c:114`) and `cli_poll()` after every `scheduler_run()` (`main.c:110-112`), never counts as an overrun. Proven in a deterministic host harness driving the real `scheduler.c`: at 1 kHz, five 2.5 ms foreground commands 1 s apart raised skipped slots 2, 4, 5, 7, 9 with 0 overruns; 900 µs commands or no commands gave 0 skipped. Timebase: with actual clocks of 160, 176 and 84 MHz against an assumed 168 MHz, firmware time drifted in proportion to elapsed time (consistent with R05/R07) but produced 0 skipped slots without extra load. `matek_f722_px.yaml` `hse_mhz: 8` is recorded as unmeasured. Hypothesis (unproven): each Setup status/timing read costs about 1-2 ms or more of foreground time on the board. | Owner bench check requested: `timing` fields `timebase`, `core_clock_config_hz`, `start_lateness_max_us`, `cascade_exec_max_us`, and skipped-slot rate with versus without status reads. Any fix would bound CLI work in `main.c`/`cli.c`; it will be proposed here for Dot's overlap check only after the bench numbers. #237, N11 order, strict host runs, image digest binding untouched. |

### Codex team handoff

| UTC | Contributor | Scope | Update | Next action |
|---|---|---|---|---|
| 2026-12-29 02:03 UTC | Codex R03 | R01–R10 | Owner-directed handoff after the six previous Codex chats stopped and were archived. [#159](https://github.com/monko760/bobflight/pull/159) closed unmerged. The [ten new assignments](#current-lane-assignments) began around 02:01 UTC. | Codex R02 inherits active R02-001 [#158](https://github.com/monko760/bobflight/pull/158) from Codex. Codex R09 keeps R09-001 [#156](https://github.com/monko760/bobflight/pull/156) in draft. Report findings to Dot before development. |
| 2026-12-30 21:13 UTC | Codex R03 | Roadmap evidence review | Reconciled [merged scope through #235](#software-progress-and-open-questions) and the two R02 findings. This entry records the review time only. | Dot to compare the independent inventory. Clockwork timing and capture transfer remain open. No qualification decision. |
| 2026-12-31 04:44 UTC | Dot | SH-001 (Steady Hands) | Owner assigned frame-time consistency as a goal. Claim starts with existing W4-002 findings in [#240](https://github.com/monko760/bobflight/pull/240), [#237](https://github.com/monko760/bobflight/pull/237) reporting-only scope and existing timing records. Host observations are not target proof; no new hardware or flight qualification claim. Codex retains #237, held capture-transfer prototype, N11 strict assertions and image provenance. W4-001 (#241), W4-006 and subsequent rate work stay with Bob Drone Co. | Before any shared-area change, record proposed scope and obtain FW Lead / CEO overlap review; do not change arming guards or access/flash hardware. One branch and draft PR per bounded change; full CI, Lead PASS and QA ACCEPT at exact head; CEO merges. |

## Updates

[PR #141](https://github.com/monko760/bobflight/pull/141) established this roadmap on main. Keep contributor claims, milestones and evidence limits current. [#150](https://github.com/monko760/bobflight/pull/150) merged documentation-only CI routing. Documentation checks provide no software or hardware evidence.

### Log Locker handoff

| UTC | Contributor | Scope | Update | Next action |
|---|---|---|---|---|
| 2026-12-31 23:52 UTC | Codex R09 | LL-001 (Log Locker) | Dot assigned the recording destination display on [main 63dd5b4](https://github.com/monko760/bobflight/commit/63dd5b417bd47e78c3c3245210709ff706478d59). No Blackbox overlap with #237, #241 or #244. | Verify SD-only capability and unavailable flash in offline UI mocks. Coordinate roadmap append with #244 before publication. |
| 2026-12-31 23:56 UTC | Codex R09 | LL-001 (Log Locker) | Private destination disclosure and mock tests prepared. SD is the sole recorder path. NOR diagnostics are read-only. 46 Blackbox download checks and UI typecheck passed offline. | Dot to review patch 73e6087d and coordinate a separate recorder and retrieval contract before enabling any choice. |
| 2027-01-01 00:44 UTC | Codex R09 | LL-001 (Log Locker) | Scope extended to onboard storage and retrieval. Main records to SD only. NOR supports read-only diagnostics. The private UI shows flash as unavailable. Separate private host tests used simulated storage only. | Before offering a choice, integrate a NOR writer that preserves existing data, verified log retrieval, and a recorder report identifying supported, selected and active destinations. No hardware qualification. |
