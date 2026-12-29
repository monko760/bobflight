# BobFlight release evidence index

**2026-12-29 02:07 UTC · R10 · Hold support claims.** This snapshot covers
selected GitHub Actions jobs and project records. No release candidate,
distributed artifact identity, hardware qualification or owner support
decision was verified. Physical testing for the indexed CI revisions is
**Not tested** in this review.

## Main and its preceding revision

| Main push | CI observed at snapshot | What the result covers |
| --- | --- | --- |
| [3e8adc46ce38a126a744b571080312f8287a1359](https://github.com/monko760/bobflight/commit/3e8adc46ce38a126a744b571080312f8287a1359) | [Run 52430496614](https://github.com/monko760/bobflight/actions/runs/52430496614) in progress, 7 passed, 7 running, 1 skipped | The merge changed only the roadmap. Its push checks were still incomplete. |
| [8b7cd59d0e8a9f0aec63da1394cbdd0778b18f58](https://github.com/monko760/bobflight/commit/8b7cd59d0e8a9f0aec63da1394cbdd0778b18f58) | [Run 52428863364](https://github.com/monko760/bobflight/actions/runs/52428863364) in progress, 13 passed, 1 running, 1 skipped | Configurator typecheck, smoke and build remained in progress. |

Both pushes skipped the PR scope and documentation job. For merged
[#160](https://github.com/monko760/bobflight/pull/160), the separate
[PR run 52430117879](https://github.com/monko760/bobflight/actions/runs/52430117879)
at head `146e37a1b8b2152deb9c7f8a9d957d2222f252cc` passed documentation
validation and skipped 11 jobs. That result establishes documentation scope only.

## Proposals outside this main snapshot

PR heads identify the submitted changes. GitHub may test a merge checkout.
Confirm the checkout and run attempt before associating any artifact with it.

| Proposal and head | PR CI | Remaining limitation |
| --- | --- | --- |
| [#156](https://github.com/monko760/bobflight/pull/156) draft, `6a97d7a2e0e0716ff331f131d49a56a8d3ab2c59` | [Run 52424828584](https://github.com/monko760/bobflight/actions/runs/52424828584) passed all 15 jobs | The [handoff](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#timestamped-handoff-log) reports a separate Windows Power page mock timeout on base and candidate. Backup identity checks cannot establish migration or physical persistence. |
| [#158](https://github.com/monko760/bobflight/pull/158) open, `7a22ce874a9457cd0b947aaa5fc05af7c044edfc` | [Run 52429211352](https://github.com/monko760/bobflight/actions/runs/52429211352) in progress, 14 passed, Configurator job running | Proposed older-firmware mock assertion change only. Keep the main evidence limitation open pending revision-specific review. |

The [R02 record](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L136-L148)
also flags a separate storage-stress assertion and missing historical audit
coverage records. A passing job cannot resolve an ineffective assertion.
Neither finding alone establishes a product defect.

## Historical evidence and its limits

- **Matek F722-PX** — At [242c2e5b4cc05dbce44aeadf258daa65e3c826d2](https://github.com/monko760/bobflight/commit/242c2e5b4cc05dbce44aeadf258daa65e3c826d2),
  [run 52147215706](https://github.com/monko760/bobflight/actions/runs/52147215706)
  failed overall. The Matek host and storage-model jobs passed, but
  [Audit 3 failed](https://github.com/monko760/bobflight/actions/runs/52147215706/job/161249558954)
  (13 passed, 1 failed, 1 skipped). The cause was not assessed here.
  The reference unit's physical revision remains unknown. Only the passing
  software checks support T1 within their tested scope.
- **Single-image validation** — The [local report](https://github.com/monko760/bobflight/blob/f0b06568f4d8d092542956d7763dfb22855e14e2/SINGLE-BUILD-VALIDATION.md)
  names `0f9639cb2c55b3b41da8d4918eb745bf91ece25b` as its baseline.
  It reports 246 native test executions, 45 validation steps and two local
  output hashes. The report distinguishes these results from PR CI and
  records no physical tests. Its baseline alone cannot identify a tested candidate.
- **Kakute F7 HDV** — The [historical observation](https://github.com/monko760/bobflight/blob/eaf5a59521eebdb88b246dbb2c690166a4699c49/BASELINE.md)
  records USB connection and live sensor display on a saved, untracked image.
  The recorded digest identifies that image. Reproduction from source remains
  unverified. No later revision inherits the observation.

## Maintenance and support boundaries

Apply the [roadmap tiers](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L127-L134)
per board and configuration. Catalog entries and successful builds cannot
establish bench verification, qualification or official support. T4 requires
owner acceptance, a maintenance commitment and documented scope.

The [Configurator](bobflight-configurator/SECURITY.md) and
[firmware](bobflight-firmware/SECURITY.md) security policies cover the latest
release, describe main as best effort and allow announced exceptions for
older versions. Firmware also mentions discretionary prior-stable fixes.
Both list placeholder email addresses. Private reporting availability remains
unverified. Keep vulnerabilities out of public issues.

No general commitment is established here for supported version pairs,
upgrade or rollback paths, backports, retirement dates, triage ownership or
response times. Record explicit owner decisions before promising these.

For a new revision, append dated results with exact links and preserve earlier
failures, skips and retests. Recheck pending jobs directly in the linked runs.
Use the existing [release review](RELEASE-REVIEW.md) for candidate identity
and decisions, and the [blocker form](.github/ISSUE_TEMPLATE/release-blocker.yml)
for missing or conflicting non-sensitive evidence.
