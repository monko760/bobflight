# R04 · Mateksys F722-PX evidence

**R04 remains open.** The December 28, 2026 record covers one USB-only installation. The screen showed completed write and readback verification, followed by a USB connection with Bobflight disarmed. Physical validation and restoration remain untested. No [T2 bench verification](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L130-L134), qualification or support change follows from this record.

## Selected unit

The [December 27 handoff](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L263) identifies the model from a photo. The Bobflight target is `matek_f722_px`. **Physical revision unknown.** The owner reported prior use on another build and suspected gyro noise. The cause and current condition remain unknown.

## December 28 installation record

Dot relayed the owner's approval, screen observations and verified image digest. This index records that evidence secondhand. The author did not inspect the original screens or independently recompute the digest.

| Item | Recorded evidence | Limit |
| --- | --- | --- |
| Reference firmware | `BTFL 2026.12.2 MATEKF722HD` | Identifies the prior baseline only. |
| ROM and capacity | ROM access and return were observed. Capacity was reported as the default. | Capacity was not independently measured. A restore was not tested. |
| Bobflight image | [Source revision](https://github.com/monko760/bobflight/commit/304e26b2c38039077b65aafbd615e2eef6bfb044) from [CI run 52150361495](https://github.com/monko760/bobflight/actions/runs/52150361495) | The digest below identifies the image in the handoff. CI alone cannot identify what ran on the unit. |
| Owner-approved USB-only installation | The screen confirmed completed write and readback verification. | No physical validation of board functions. |
| USB session | The screen showed a connection and disarmed status. | This observation covers that session only. Persistence and recovery remain unverified. |

**Image revision** `304e26b2c38039077b65aafbd615e2eef6bfb044`

**Verified image SHA-256 (handoff)** `a708c4989e3a6b3380af06cdc348f3f9c4f58d4d597052792cd19ace88083b18`

## Revision-specific software evidence

| Revision and overall CI result | Matek jobs | Audit 3 |
| --- | --- | --- |
| [242c2e5](https://github.com/monko760/bobflight/commit/242c2e5b4cc05dbce44aeadf258daa65e3c826d2) · [Failed](https://github.com/monko760/bobflight/actions/runs/52147215706) | [Host tests](https://github.com/monko760/bobflight/actions/runs/52147215706/job/161249559501) and [firmware and storage model](https://github.com/monko760/bobflight/actions/runs/52147215706/job/161249559365) passed. | [Failed](https://github.com/monko760/bobflight/actions/runs/52147215706/job/161249558954). Root cause and relevance to the selected unit are unknown. |
| [304e26b](https://github.com/monko760/bobflight/commit/304e26b2c38039077b65aafbd615e2eef6bfb044) · [Passed](https://github.com/monko760/bobflight/actions/runs/52150361495) | [Host tests](https://github.com/monko760/bobflight/actions/runs/52150361495/job/161259617186) and [firmware and storage model](https://github.com/monko760/bobflight/actions/runs/52150361495/job/161259617282) passed. | [Passed](https://github.com/monko760/bobflight/actions/runs/52150361495/job/161259617237) on this revision. The earlier failure remains unexplained. |

Both push runs skipped the PR-only documentation check. Passing software jobs support T1 only within their tested scope. The [review record](RELEASE-REVIEW.md#copyable-review-record) distinguishes artifact identity from physical observations. The missing physical revision, exact-configuration validation and tested restore remain open gaps.
