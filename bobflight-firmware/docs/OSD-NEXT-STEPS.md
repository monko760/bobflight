# OSD integration handoff

This document is the starting point for the next contributor working on OSD.
Read [OSD.md](OSD.md) first for the current core API and limits. The shared
renderer and host fake-transport test are present; no board has a flight-ready
OSD path yet. The owner has authorized continued OSD development. The next
contributor should use this plan to take the shared core through one verified
board integration. This authorization does not establish support for any board
by itself.

Published references:

- [Shared analog/digital OSD core and host test](https://github.com/monko760/bobflight/commit/a8d0d2a)
- [Initialization and bearing follow-up](https://github.com/monko760/bobflight/commit/773d233)
- [Analog retry coverage and this contributor handoff](https://github.com/monko760/bobflight/commit/13d35bf)
- [OSD core guide](OSD.md)

The published code remains a host-tested core. It has no board-owned transport,
runtime scheduler task, live telemetry mapping, or user configuration path, and
has not been hardware-qualified. Continue with the work order and acceptance
checks below.

## Current state

- `src/drivers/osd.c` renders a 30 by 16 character screen with validity-aware
  telemetry, configurable item placement, a simple attitude horizon, and
  prioritized warnings.
- The digital backend encodes MSPv1 `DISPLAYPORT` command 182, emits
  `WRITE_STRING` spans with row/column/attribute/text fields, then `DRAW`.
- The analog backend configures a MAX7456/AT7456E and writes changed character
  spans. It writes 16 visible rows in PAL and 13 in NTSC.
- `tests/host_osd.c` checks rendering, packet encoding, dirty-span behavior,
  failure retry, PAL/NTSC bounds, and default placement edges using fake
  transports.
- The code is compiled in the common firmware source list, but there is no
  board transport, runtime scheduler task, live telemetry mapping, or user
  configuration path. A passing host test is not board qualification.

## Host verification

The OSD host test passed with the installed C compiler in both a strict C11
warning build and an AddressSanitizer/UndefinedBehaviorSanitizer build. CMake
was unavailable in the validation environment, so the registered CTest target
was not run there. In a configured firmware build, run
`cmake --build build --target bobflight_osd_test` followed by
`ctest --test-dir build -R '^osd_render_and_backends$' --output-on-failure`.
Re-run the target after changing the renderer, protocol encoding, or transport
failure behavior.

## Work in order

1. **Select and document one exact board revision.** Obtain a schematic,
   manufacturer pinout, or direct continuity measurements for its display
   controller, SPI bus and chip-select, video standard, camera/video wiring,
   and any digital display UART. Record citations and mark unknown facts
   absent. The Kakute F7 HDV definition currently lacks these OSD resources.
   The Matek F722-PX definition mentions UART6 for Frsky Pixel OSD but excludes
   it; confirm its electrical and protocol role before reusing it.
2. **Coordinate board resources before writing a board adapter.** Add verified
   OSD facts to the board definition and resource model, then run the board
   schema and resource-conflict checks. Check SPI/UART/pin ownership against
   gyro, flash, receiver, motors and other active peripherals. Keep a board
   without verified resources fail-closed. Do not add guessed pins or assume
   all F7 boards share the same display hardware.
3. **Add a board-owned transport adapter.** The MAX7456 callback must acquire
   the correct SPI bus, assert/deassert chip select, and return transport
   failure without corrupting the OSD cache. The digital path needs a UART/MSP
   owner and a bounded DisplayPort lifecycle (open/clear/options as required by
   the selected receiver or VTX), link-loss handling, and reconnect behavior.
   Keep blocking transfers and formatting out of the gyro/PID deadline path.
4. **Map live telemetry in one place.** Feed fresh flight mode, arm timer,
   battery/current/consumption, receiver link quality, GPS, attitude and
   failsafe state from existing APIs. Set each validity bit from source health
   and age; do not substitute zero for unavailable or stale data. Reuse the
   existing configured battery warning and cell-count source.
5. **Schedule and budget updates.** Render at a bounded low-priority rate and
   flush dirty spans only. Respect the SPI/UART bus owner and the scheduler's
   background budget. Measure worst-case transfer time and verify PID/gyro
   deadlines with the existing timing profile while logging and telemetry are
   active.
6. **Add user configuration after the transport works.** Persist item
   enable/position and the chosen video/display transport using append-only
   schema migration. Add Configurator controls and a 30-column grid preview
   that match the firmware bounds. Keep defaults usable without Configurator.

## Acceptance checks

- Host test covers MSP field order/checksum, complete initial redraw, unchanged
  frame suppression, partial-write retry, invalid placement values, and
  default layouts at maximum realistic field lengths.
- Analog fake-transport checks configuration failure, write failure retry,
  PAL row 15 and NTSC row 12 as the last visible rows, and no writes past the
  selected video standard.
- Digital adapter test covers DisplayPort lifecycle, link loss/reconnect,
  serial backpressure, and no cache commit after a failed write.
- Board-definition validation rejects missing or conflicting resource claims.
- Bench checks show readable output on the selected board and video system,
  correct OSD placement, safe boot/disarm/failsafe warnings, no stale values,
  and no scheduler overrun increase beyond the measured baseline.
- Document board model/revision, wiring, protocol/firmware peer, PAL/NTSC
  mode, and results. A host fake transport alone does not qualify hardware.

## Boundaries for the next contributor

Keep the renderer independent of board registers. Do not move OSD work into
`loop_pid` or `loop_gyro`. Do not claim analog or digital board support from the
presence of this shared core, from a board marketing name, or from the Matek
UART6 comment. Do not upload glyphs to MAX7456 NVM until a separate bounded
font-provisioning design and recovery behavior are tested.

If the board definition or resource model cannot describe the verified OSD
hardware, document the missing fields and coordinate that schema change with
the board-support maintainers before adding a board-specific transport.
