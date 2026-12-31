# BobFlight release review (R03-001)

**Owner policy (2026-12-31 UTC, Bob Drone Co CEO): All firmware going forward is a release candidate; bench-only arming restrictions removed by owner decision.**

Firmware no longer refuses arming because of a bench-only build status, and `status` reports
`flight_mode: release-candidate`. The standard arming checks (fresh ARM switch edge, throttle low,
receiver fresh, failsafe, gyro healthy and calibrated, settings loaded, PREARM when configured, and
attitude/tilt for Angle/Horizon) are unchanged. Sensor-only images without motor output still report
`no-motor-output`.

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

## Verify an all-boards image before review (R03-002)

Use this check to answer one question: **Is the proposed HEX byte-for-byte
consistent with the selected board image from the reviewed build?** No board,
USB connection or flashing is required.

1. Start from the trusted run of the [CI workflow](.github/workflows/ci.yml) for the commit
   that was tested. Record its URL, run attempt and full checkout SHA. For a
   PR build, the checkout may be a merge commit, not the branch tip. If you
   cannot tie the test evidence to that checkout and artifact, hold the claim.
2. Extract `bobflight-all-boards-hex` from that run into a fresh directory.
   Use its `boards.json`, **not** an index supplied with an unverified download.
   Keep the proposed distribution file separate. Do not compare ZIP digests,
   edit the HEX or normalize line endings. The [builder](bobflight-firmware/scripts/build_all_boards.py)
   hashes the original file bytes.
3. Confirm the intended `board_id` and `image_profile` against the review
   record, not the candidate filename. Check the exact hardware revision and
   MCU separately. A shared MCU is not sufficient. Host-only builds have no
   distributed HEX and cannot pass this check.
4. Save the following as `check_image.py` outside the extracted directory.
   Run with Python 3.9 or later. Replace all five arguments with your values:
   `python3 check_image.py INDEX_PATH FULL_SHA BOARD_ID IMAGE_PROFILE CANDIDATE_PATH`.
   Quote paths containing spaces. Use `py -3` instead of `python3` on Windows
   if appropriate. Only a zero exit with `MATCH` counts as a match.

```python
import hashlib, json, re, sys
from pathlib import Path


def check(condition, reason):
    if not condition:
        raise SystemExit('HOLD: ' + reason)


check(len(sys.argv) == 6, 'expected index, commit, board, profile and candidate')
index, commit, board, profile, candidate = sys.argv[1:]
try:
    root = Path(index).resolve(strict=True).parent
    data = json.loads(Path(index).read_text(encoding='utf-8'))
    check(data['schema_version'] == 1 and data['ok'] is True, 'index or build')
    check(data['tracked_source_dirty'] is False, 'unverified source state')
    check(re.fullmatch('[0-9a-f]{40}', commit) and data['git_commit'] == commit,
          'checkout mismatch')
    rows = [r for r in data['flashable'] if r['board_id'] == board]
    check(len(rows) == 1, 'missing or ambiguous board')
    row = rows[0]
    check(row['image_profile'] == profile, 'wrong profile')
    expected = row['sha256']
    check(re.fullmatch('[0-9a-f]{64}', expected), 'invalid digest')
    image = (root / row['hex']).resolve(strict=True)
    check(image.is_relative_to(root) and image.suffix == '.hex', 'image path')
    for label, path in [('CI', image), ('candidate', Path(candidate))]:
        raw = path.read_bytes()
        actual = hashlib.sha256(raw).hexdigest()
        print(label, path, actual)
        check(raw and actual == expected, label + ' image mismatch')
    print('MATCH', commit, board, profile)
except (OSError, ValueError, TypeError, KeyError, RuntimeError) as error:
    raise SystemExit('HOLD: ' + str(error))
```

**Record the outcome.** Attach the command, output, run and artifact links,
index row and candidate source to the review record. On any error or mismatch,
keep both files and logs, hold the candidate and ask the build owner to trace
or replace the artifact. Recheck against a trusted run and reopen review for
any new candidate. Never replace the expected digest with the observed one.

A match establishes file identity against the selected index, not publisher
authenticity, correct board wiring, successful tests, boot or flight safety.
If the image and index came from the same untrusted source, a match is not
independent evidence. The other review checks still apply.
