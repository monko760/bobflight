# R05 maturity evidence

**Open at [`3e8adc46`](https://github.com/monko760/bobflight/commit/3e8adc46ce38a126a744b571080312f8287a1359).** The [roadmap](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L96-L97) leaves two dependencies open for R05. R04 still needs a reference-board baseline, and independent safety review remains pending. The [R05 assignment](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L49-L59) covers documentation only.

## Software and review history

| Evidence | What the record supports | Limit at the reviewed revision |
| --- | --- | --- |
| [Single-build report](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/SINGLE-BUILD-VALIDATION.md#L1-L10) · baseline `0f9639cb` | The report records 82 of 82 native tests passing for each of dummy, Kakute and TMotor. Those 246 executions include repeated tests across configurations. | Host results include modeled behavior. The report names a baseline and supplies no result for `3e8adc46`. |
| [Wave 3](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L17) · `c4c1b8ea` | The roadmap records six merged software milestones. | These results apply to the reported software scope. They establish no physical board qualification. |
| [Audit inventory](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L76-L85) · `65c2735` | The owner accepted the findings for planning. The independent inventory counted 1,068 files and 161,056 physical lines. | The missing file and range ledger prevents verification of the historical 72.1% or full review claims. File counts cannot measure behavior. |
| [R02 findings](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L136-L147) · `72189be` | R02 records two limitations in test assertions at that revision. | Their wider effect remains unresolved in the cited record. Neither finding establishes a current production defect. |

[CI for the reviewed revision](https://github.com/monko760/bobflight/actions/runs/52430496614) has its own run record. This inventory carries no historical pass count forward and assigns no new [evidence tier](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L128-L134).

## Physical evidence and outstanding decisions

- **Kakute F7 HDV — historical observation.** The [baseline](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/BASELINE.md#L1-L15) records user confirmation of USB connection and live sensor display. The saved image has a recorded hash. Its source revision remains unverified. The observation applies only to that build and board.
- **Mateksys F722-PX — December 27, 2026.** The [reference-board handoff](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L263) limits `242c2e5` to T1 software evidence within its tested scope. The owner’s earlier use involved another build.
- **Mateksys F722-PX — December 28, 2026.** The [R04 installation record](https://github.com/monko760/bobflight/blob/8c2700c39b61aa0c1115eae81d8bbf0f04c207d6/R04-MATEK-F722-PX-EVIDENCE.md#L9-L23) identifies image revision `304e26b`. Dot relayed the owner’s screen observations for one USB-only installation. The screen showed completed write and readback verification, then a USB connection with Bobflight disarmed. These observations cover that session only.
- **[R04 remains open](https://github.com/monko760/bobflight/blob/8c2700c39b61aa0c1115eae81d8bbf0f04c207d6/R04-MATEK-F722-PX-EVIDENCE.md#L3-L7).** The physical revision is unknown. Board functions and restoration remain untested, and persistence and recovery remain unverified. The USB session establishes no T2 bench verification, qualification or support change.
- **Independent review — pending.** The [capability baseline](https://github.com/monko760/bobflight/blob/3e8adc46ce38a126a744b571080312f8287a1359/LIVE-ROADMAP.md#L116) records incomplete evidence. The cited records establish neither safety approval nor configuration-specific qualification. Implementation, support and release decisions remain with the owner.

**Not tested in this inventory:** software behavior and hardware. Codex R05 reviewed published records only.
