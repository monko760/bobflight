# Declarative target foundation

This describes the modern BobFlight target architecture: shared MCU backends, board definitions compiled into firmware defaults, and separate persistent aircraft settings. It is not universal F4/F7/H7 support, hardware qualification, or flight readiness.

## Scope and compatibility

The registry replaces the CMake board-name selection list and generates both the configurator catalog and protocol board-to-MCU map. The original registry foundation did not change firmware runtime. Subsequent [board-defined IMU orientation and calibration migration](bobflight-firmware/docs/imu-orientation.md) preserve unrelated aircraft settings; [explicit MCU backend selection and common HAL contracts](bobflight-firmware/docs/mcu-backends.md) preserve the existing F7 executable behavior. Arming/failsafe policy, PID timing, NVM layout and `diff all` / `save` remain unchanged. Existing targets remain for compatibility; this PR does not expand their hardware capabilities. The old `build-main.ps1` helper is unchanged.

The [shared sensor transform](bobflight-firmware/src/drivers/imu_orientation.h#L6-L16) supports four Z-axis quarter turns and one defined flipped orientation, `CW180_DEG_FLIP`. [PR #186](https://github.com/monko760/bobflight/pull/186) added a separate [Matek F722-PX measurement-frame correction](bobflight-firmware/src/drivers/gyro.c#L653-L661) for the MPU6000 before mounting alignment and calibration. Other flipped and arbitrary transforms, runtime receiver-routing refactoring and additional MCU drivers remain deferred.

Raspberry Pico remains outside this architecture. Remaining board-specific driver guards and the bounded existing F7 image validator are intentionally retained. Adding a new JSON definition alone does not port its drivers or authorize a hardware build as qualified.

### Board registration and evidence

At [`3e8adc4`](https://github.com/monko760/bobflight/commit/3e8adc46ce38a126a744b571080312f8287a1359), the [15 board definitions](bobflight-firmware/boards/) select 12 main images, two USB diagnostics and one host build. The YAML `support` field describes the intended scope of each profile. The [build recipes](bobflight-firmware/scripts/build_all_boards.py) determine which outputs to expect. Registration alone establishes neither a successful build nor physical compatibility.

| MCU | YAML `support` | Expected output | Board IDs |
| --- | --- | --- | --- |
| STM32F405 | `development` | Main HEX | [`matek_f405_ctr`](bobflight-firmware/boards/matek_f405_ctr.yaml), [`matek_f405_se`](bobflight-firmware/boards/matek_f405_se.yaml), [`speedybee_f405_v3`](bobflight-firmware/boards/speedybee_f405_v3.yaml), [`speedybee_f405_v4`](bobflight-firmware/boards/speedybee_f405_v4.yaml) |
| STM32F405 | `diagnostic` | USB diagnostic HEX only | [`custom_f405xg_usb`](bobflight-firmware/boards/custom_f405xg_usb.yaml), [`mltempf4`](bobflight-firmware/boards/mltempf4.yaml) |
| STM32F722 | `sensor-only` | Main HEX | [`kakute_f7_mini_v3`](bobflight-firmware/boards/kakute_f7_mini_v3.yaml), [`matek_f722_mini`](bobflight-firmware/boards/matek_f722_mini.yaml), [`matek_f722_se`](bobflight-firmware/boards/matek_f722_se.yaml), [`tmotor_f7_v2`](bobflight-firmware/boards/tmotor_f7_v2.yaml) |
| STM32F722 | `development` | Main HEX | [`matek_f722_px`](bobflight-firmware/boards/matek_f722_px.yaml) |
| STM32F722 | `host-only` | Host simulation, no HEX | [`dummy`](bobflight-firmware/boards/dummy.yaml) |
| STM32F745 | `development` | Main HEX | [`kakute_f7_hdv`](bobflight-firmware/boards/kakute_f7_hdv.yaml), [`kakute_f7_v15`](bobflight-firmware/boards/kakute_f7_v15.yaml), [`speedybee_f745_aio`](bobflight-firmware/boards/speedybee_f745_aio.yaml) |

**Planned MCUs.** [STM32F411](bobflight-firmware/targets/mcus/stm32f411.json) and [STM32H743](bobflight-firmware/targets/mcus/stm32h743.json) have no registered toolchain or board definition. The [H743 foundation](bobflight-firmware/docs/BOARDS.md#stm32h743-foundation-scaffold-wave-3-step-6) covers a scaffold and synthetic tests only.

**Matek F722-PX · T1 software evidence only.** At [4e83fd1](https://github.com/monko760/bobflight/commit/4e83fd136cbe41cc6205b69548ad1a422596d674), the [board definition](https://github.com/monko760/bobflight/blob/4e83fd136cbe41cc6205b69548ad1a422596d674/bobflight-firmware/boards/matek_f722_px.yaml#L16-L20) sets `motor_output: true` while its build label says “no motor output.” The [generated catalog](https://github.com/monko760/bobflight/blob/4e83fd136cbe41cc6205b69548ad1a422596d674/bobflight-configurator/ui/src/targets/catalog.generated.json#L259-L269) repeats both statements. [#201](https://github.com/monko760/bobflight/pull/201) corrected the build label and generated catalog. [#224](https://github.com/monko760/bobflight/pull/224) corrected the Configurator catalog wording. Motor output remains unverified. The `development` label and [successful CI run](https://github.com/monko760/bobflight/actions/runs/52665811175) do not establish hardware qualification.

The general calibration migration description above gives no recovery guarantee for this board. When storage reports [`frame_mismatch`](bobflight-firmware/src/drivers/persist.c#L434-L440), the [Configurator blocks Save and restore](bobflight-configurator/protocol/src/storage.ts#L253-L263). Treat previous settings and calibration as unverified. Do not assume automatic migration, erasure or downgrade recovery. Physical sensor orientation and recovery on a device remain unverified.

**Historical build evidence.** [#142](https://github.com/monko760/bobflight/pull/142) and [#143](https://github.com/monko760/bobflight/pull/143) each reported 14 HEX files, including the two diagnostic images. These results apply to the revisions tested. This inventory establishes no fresh build result, hardware qualification or flight readiness.

## Source of truth

- `bobflight-firmware/targets/mcus/*.json`: schema version, canonical MCU backend ID/part, family, core, toolchain and implementation state.
- `bobflight-firmware/boards/<board_id>.yaml`: one file per board with identity, MCU reference, support level, capabilities, Configurator/HEX-builder data and all pin, sensor and oscillator facts. See [bobflight-firmware/docs/BOARDS.md](bobflight-firmware/docs/BOARDS.md).
- `scripts/target_registry.py`: standard-library-only validation and resolution.

MCU `id`/`part` identify a canonical backend such as `stm32f722`/`STM32F722`, not a complete package ordering code. Package/bonded-pin validation and broader timer/DMA resource validation remain future work. Do not imply that this registry proves physical wiring or flash size on a connected controller.

Validation rejects unknown JSON fields, duplicate keys, wrong types or schema versions, missing references, path traversal, escaping symlinks, conflicting IR identities, inappropriate support/capability combinations and missing toolchains. Cross builds also require the expected MCU and exact registered toolchain path. No target is guessed when validation fails.

```sh
python3 bobflight-firmware/scripts/target_registry.py list --json
python3 bobflight-firmware/scripts/target_registry.py resolve tmotor_f7_v2 --hardware --json
python3 bobflight-firmware/tests/test_target_registry.py
python3 bobflight-firmware/tests/test_target_artifact.py
```

## Referencing upstream routing facts

Use matching Betaflight board definitions as traceable hardware references, not as proof that BobFlight drivers work. The [current config repository](https://github.com/betaflight/config) supplies build-time board defaults; older releases may use [legacy unified targets](https://github.com/betaflight/unified-targets). Pin the relevant revision rather than treating a moving branch as evidence for a specific controller.

For each new profile:

1. Establish exact target/manufacturer identity, PCB/sensor revision and MCU package/density. Do not infer the physical variant from an MCU family or similar board name.
2. Record the source URL/commit and whether each mapping is upstream-reported, corroborated by manufacturer documentation/readback, or physically verified. Keep provenance in IR comments or accompanying documentation; do not add unsupported fields to the strict registry schema.
3. Independently express hardware facts in BobFlight's schema: pin/bus connections, chip selects, sensor identity/orientation, oscillator assumptions, pad numbering and peripheral constraints. Translate timer/DMA option identifiers into actual STM32 resources; Betaflight-specific option numbers are not hardware addresses.
4. Check package pins, alternate functions, driver capabilities and timer/DMA/resource conflicts before enabling the target. Existing registry checks are not a complete physical resource validator.
5. Bench-verify BobFlight boot/USB, sensor identity/orientation, relevant UART/ADC/output routing, saved settings and guarded bootloader entry, with an independent recovery path. A working Betaflight target is evidence about that implementation, not BobFlight qualification.

The current Betaflight config repository is GPL-3.0 licensed. Do not copy its configuration files, implementation code or executable initialization logic into Apache-2.0 BobFlight and merely relabel them. Factual-reference work and independently authored mappings remain separate from any proposal for bulk source reuse, which needs its own licensing review. No bulk importer or new board qualification is introduced by this policy.

Aircraft mounting rotation, custom motor reordering, receiver choices, tuning and calibration remain persistent aircraft settings, not facts borrowed from another aircraft's configuration. Supported remapping still requires an implemented and validated routing path.

## Configurator

The existing flash-target selector now draws its board choices from the validated catalog and starts empty. An explicit supported target is required for live and mock flashing; an unknown selection never falls back to the first board. The family browser is informational and cannot select, download, flash, or activate planned hardware. Actual flashing retains its existing MCU and image guards. The protocol MCU union and flash limits must be explicitly implemented before a future family can be enabled.

Run from `bobflight-configurator`:

```sh
npm ci --no-audit --no-fund
npm run targets:check
npm run typecheck
npm --prefix ui run test:targets
npm run build
```

`npm run targets:generate` refreshes checked-in generated files after intentional definition edits. Build/dev hooks regenerate them; CI separately rejects stale committed copies. There is no fallback catalog when the firmware registry is missing or invalid. Building the configurator requires the complete repository and Python 3.

## Windows review/build procedure

No firmware installation is required to review this build-system PR. Use a fresh worktree to keep existing source and build caches intact. The following assumes the existing repository location; these commands do not flash hardware:

```powershell
Set-Location 'C:\Users\Monko\BF ChatGPt'
git fetch origin
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed' }
git worktree add '..\bobflight-target-foundation' origin/feat/target-foundation
if ($LASTEXITCODE -ne 0) { throw 'Worktree creation failed; do not overwrite an existing folder' }
Set-Location '..\bobflight-target-foundation'

powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-target.ps1 -ListTargets
if ($LASTEXITCODE -ne 0) { throw 'Catalog validation failed' }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-target.ps1 -Target tmotor_f7_v2 -ValidateOnly
if ($LASTEXITCODE -ne 0) { throw 'Target selection rejected' }

# Optional source build of the existing sensor-only target. No automatic flashing.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-target.ps1 -Target tmotor_f7_v2
if ($LASTEXITCODE -ne 0) { throw 'Build failed. Do not use an older artifact.' }
```

Requirements: Python 3.8+, Git, CMake, ARM GCC and MinGW Make. The build helper uses tools on PATH or the existing `BF ChatGPt\tools` installation. `-ListTargets` and `-ValidateOnly` do not require ARM tooling. No implicit target is chosen, no build cache is deleted, and no flash operation is called. Existing cache metadata must identify the selected board, MCU and ARM compiler.

Successful builds validate the HEX and atomically publish a complete HEX/JSON pair under:

```text
artifacts/<board-id>/<artifact-id>/bobflight-<board-id>-main.hex
artifacts/<board-id>/<artifact-id>/bobflight-<board-id>-main.hex.json
```

The helper prints the exact paths. Publication uses a same-filesystem directory rename; interrupted packaging does not expose half a pair. Identical reruns reuse the same directory. Existing conflicting contents are never overwritten. The manifest records the HEX SHA256, target/capabilities, programmed range, observed Git commit and tracked-dirty state, plus definition, IR and toolchain hashes. It is provenance at packaging time, not a signed attestation or reproducible-build proof. Source archives without Git are deliberately not supported by this publishing helper. Outputs are ignored by Git.

Expected results: selecting the sensor target resolves STM32F722 with motor output false; `dummy`, unknown targets and unimplemented backends are rejected for hardware builds. Catalog capability labels must agree with firmware definitions. Build failures leave earlier artifacts alone; never mistake an earlier artifact for a successful new build. Verify the manifest hash against the chosen HEX before a separate installation decision.

## Optional physical installation checks

**Known recovery blocker:** Robert reports that the physical BOOT button on his TMOTORF7V2 is broken. Do not install experimental firmware on that board until a working independent recovery route has been established. Software `bl` requires functioning firmware and USB; it cannot recover failed startup or unavailable USB. The build commands above do not authorize or require installation.

Do not flash a board merely because it has the same MCU. Only use a definition and sensor revision known to match its hardware. Back up `diff all` and existing logs first. Remove propellers, disarm, stop motor tests/calibration, and let recording finish before disconnecting power. Use the existing documented DFU installation process; this script neither enters `bl` nor writes a controller.

After an independently chosen installation, check `version` and `status` identity, actual sensor communication and orientation, and retained configuration against the backup. Verify software `bl` entry on the physical target before relying on it; host tests and HEX vector checks do not demonstrate successful USB re-enumeration. The sensor-only target must not enable motor output. Stop on wrong identity, failed sensor/USB checks, lost settings, unexpected outputs or reset loops. Recover only through an independently verified recovery route with a previously known matching image and configuration backup. Physical BOOT/ROM DFU is an option only on boards where that route actually works. No claim of physical bootloader or flight validation is made by this PR.
