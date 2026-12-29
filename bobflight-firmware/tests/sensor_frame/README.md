# F722-PX sensor frame characterization

Run from the repository root with a native C11 compiler, libm, awk and a POSIX shell.

```sh
sh bobflight-firmware/tests/sensor_frame/run.sh
```

This standalone diagnostic records a **known disagreement**. A zero exit means
the six controls and the historical results reproduced within 0.03 degrees on
every axis. Four rows should print `DISAGREES`. A changed result requires
review, including when a future correction resolves the discrepancy. The runner
is outside the normal build and CI test list. It conveys no hardware qualification.

## What the two columns mean

[Board alignment](../../docs/BOARD-ALIGNMENT.md) specifies forward, right and
down (FRD) with right-handed rotations. Positive roll lowers the right side,
positive pitch raises the nose, and [positive yaw](../../docs/SENSOR-YAW-VIEW.md)
turns clockwise viewed from above. Each row starts with a fresh estimator and
runs 1,000 samples at 1 ms. Bank and pitch are static. The two yaw rows start
level and apply a constant rate for one second.

- **FRD** supplies the estimator with the ideal body-down direction and body
  angular rate. At rest, specific force points opposite gravity. For example,
  a nose-up tilt of 30 degrees puts +0.5 g of specific force along forward
  and gives the down direction a forward component of −0.5.
- **Factory** assumes the synthetic package axes coincide with stock FRD.
  It sends the synthetic specific force and angular rate through the existing
  [orientation helper](../../src/drivers/imu_orientation.h) using the
  [owned board entry](../../boards/matek_f722_px.yaml), then into the same
  [estimator](../../src/flight/attitude.c). Mounting is zero and correction
  is absent. Both columns produce the same level vertical component. That
  agreement alone cannot establish the rotation convention.

The package-axis assumption is conditional. The fixture does not establish
chip placement, distinguish hardware variants or generalize to other targets.
It exercises the helper and estimator directly. It skips register decoding,
calibration, scheduler timing, cached samples, telemetry and the display.

## Evidence and integration limits

At the baseline firmware tree `51b1e838454bf748bf575952ef89e05a9a5bf6cd`,
both roll signs agreed. Both pitch and yaw signs disagreed. A separate offline
review (R05) independently reproduced the earlier synthetic register experiment
across 44 trajectories and four mounts, including wraparound. Its experimental
interpretation matched that reference within 0.03 degrees. That result is
context only. This six-row runner does not reproduce the larger experiment
or introduce its experimental interface.

A change to displayed angles alone could leave reported rates inconsistent
with attitude. Shared measurement consumers, mounting order, cached reads,
calibration bindings, persisted-record compatibility and external reporting
all require review before any runtime change. Existing records and production
behavior are untouched.
