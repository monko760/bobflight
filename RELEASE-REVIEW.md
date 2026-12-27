# BobFlight release review (R03-001)

**Proposal for owner review.** This checklist does not authorize a release or
qualify a board. Copy the record below for each candidate and board revision.
Write the proposed public claim first, then check what the evidence supports.

## Review checklist

- [ ] Pin the source commit, configurator revision, target, MCU, board revision,
  build flags, toolchain and SHA-256 of the distributed image. Match the image
  to the intended board, not just its MCU. Identify the previous known-good
  artifact and recovery procedure. If the candidate changes, reopen the review.
- [ ] Link the exact CI run and test logs. List failed, skipped and flaky checks,
  configuration or storage compatibility changes, and unresolved regressions.
  Compare against the baseline; do not transfer its results to a new image.
- [ ] For each claim, record the required evidence below. Mark missing results
  **Not tested**, never Pass. Explain any **Not applicable** entry. Record
  expected versus observed results, including failures and retests.
- [ ] Check safety-relevant changes for effects on arming, disarm, receiver loss,
  invalid sensors, motor inhibition and timing. Include regression evidence
  for affected paths and identify what still needs a physical bench check.
- [ ] Compare the proposed release notes, target list and Flasher labels with
  the evidence. State excluded configurations, known limitations and recovery
  instructions. Assign each blocker an owner and a retest condition.

## What each result can establish

| Evidence | Required record | Limit of the claim |
|---|---|---|
| Build | Target, toolchain, build log and artifact identity | Compiles and links only; no proof of boot or output |
| Software tests | Commands, environment, fixtures, counts and logs | Tested behavior only; simulated peripherals are not hardware |
| Physical bench | Board revision, exact image, wiring, props-off setup, operator and measurements | Observed functions on this setup only; not flight qualification |
| Flight qualification | Separately approved protocol, exact aircraft configuration, limits, signed results and logs | Only the approved configuration and tested envelope; no family-wide inference |

**Decision rule:** Hold a claim if required evidence is absent, mismatched or
failed. Hold the candidate for unresolved safety regressions or uncertain
artifact identity. Otherwise recommend only the verified scope for owner
review. A narrower claim requires revised notes and a new decision. A merge,
a green build or a reviewer recommendation is not release authorization.

## Copyable review record

```text
Candidate / PR / full commit / configurator revision:
Board / revision / MCU / target / configuration:
Toolchain / flags / artifact URL / SHA-256:
Baseline / recovery procedure / compatibility notes:
Proposed public claim and exclusions:
Reviewer / UTC date and time:

Repeat for each required check:
  Category / check / acceptance criterion:
  Setup / command or protocol / operator / UTC:
  Expected / observed / result (Pass, Fail, Not tested, Not applicable + reason):
  Evidence permalink / log / skipped cases:

Safety impact and remaining hardware checks:
Blockers / owner / retest conditions / issue links:
Release note wording and limitations:
Reviewer recommendation: HOLD or SUBMIT FOR OWNER REVIEW, with rationale:
Owner decision: PENDING, REJECTED or APPROVED for stated scope only:
Owner / UTC / decision link / superseded record:
```

## Examples for reviewers

- **Build only:** A target produces a HEX file but has no boot log. Record
  Build: Pass and Physical bench: Not tested. Hold the hardware support claim.
- **Historical bench result:** [Kakute baseline](BASELINE.md) reports USB and
  sensor observations. A different candidate cannot inherit those results.
  [Single-image software checks](SINGLE-BUILD-VALIDATION.md) are also tied to
  their recorded revision. Neither establishes flight qualification.
- **Failed disarm regression:** Even if the image builds, hold the candidate.
  Link the failure, identify the fix revision and require a passing retest
  before reconsideration. Keep the original failure in the record.
