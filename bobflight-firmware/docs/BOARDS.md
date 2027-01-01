<!-- SPDX-License-Identifier: Apache-2.0 -->
# Board definitions: one file per board

Every board BobFlight knows about is described by exactly one file,
`bobflight-firmware/boards/<board_id>.yaml`. That file is the only board input to:

| Consumer | Reads it through |
| --- | --- |
| Pin header codegen (`pins_generated.h`, incl. the selectable-UART table) | `scripts/ir_codegen.py` → `scripts/board_def.py` |
| Target registry / CMake target resolution / artifact manifests | `scripts/target_registry.py` → `scripts/board_def.py` |
| Configurator board list, target catalog and protocol board→MCU map | `npm run targets:generate` → `target_registry.py list --json` → `ui/src/targets/catalog.generated.json` |
| Configurator local HEX builder (board list, labels, custom limits, artifact names) | `scripts/local-hex-builder.mjs` and `ui/src/flasher/HexBuilder.tsx` → the generated catalog |

MCU backends stay in `targets/mcus/<mcu>.json` (they describe silicon, not boards).

## Adding a board

1. Copy the closest existing file to `boards/<board_id>.yaml`. `board_id` must equal the
   file name (lower case, `[a-z][a-z0-9_]*`).
2. Fill in facts **only** from owned, cited sources (OEM docs, a pinned reference
   revision, or bench readback). Put the citation in the header comments. Never guess a
   pin: anything unknown is `absent`. Do not paste GPL target files; restate facts.
3. Validate: `python3 scripts/board_def.py` (all boards) or
   `python3 scripts/board_def.py boards/<board_id>.yaml`.
4. `python3 scripts/target_registry.py validate`, then from `bobflight-configurator/`
   `npm run targets:generate` and commit the regenerated catalog files.
5. Host build: `cmake -B build -DBOBFLIGHT_BOARD=<board_id> && cmake --build build -j2 && ctest --test-dir build`.

An MCU whose `targets/mcus/*.json` status is `planned` can never produce a hardware build.

### New STM32F722 / STM32F745 boards need no C edits (Wave 3 Step 1)

Firmware drivers no longer select behaviour by board name. A new STM32F722 or
STM32F745 board is added purely by `boards/<board_id>.yaml` plus the headers
generated from it (`generated/board/pins_generated.h`); no file under `src/`
or `CMakeLists.txt` has to change. What each subsystem reads:

| Subsystem | Selected from |
| --- | --- |
| ADC (VBAT / current) | `adc:` pins, mapped to ADC1 channels (IN0–7 PA0–7, IN8–9 PB0–1, IN10–15 PC0–5). The power ADC backend is the audited STM32F745 one, so it starts only when `mcu.family` is `STM32F745` and both pins are distinct ADC1 inputs. |
| Bootloader entry (`bl`) | `BOARD_GENERATED_MCU_FAMILY`: system-memory ROM device id, FLASHSIZE address and RAM end for STM32F722 or STM32F745 (checked before `board_init()`). |
| Config flash | MCU family plus the linker script named by `mcu.linker_script`: `cmake/stm32f745.ld` reserves the F745 settings sectors, `cmake/stm32f722_config.ld` reserves the F722 settings sectors, `cmake/stm32f722.ld` reserves none. |
| DShot bidirectional input capture | Motor timer/channel layout from the generated motor table (capture backend: M1/M2 TIM3 CH3/CH4, M3/M4 TIM1 CH1/CH2). Other layouts refuse `set dshot_bidir on`. |
| CLI UART limits (`persist.c`, `ports`) | The selectable `uarts:` table generated from the YAML; an empty table means the receiver UART is fixed by `receiver.uart`. Port labels come from the generated pins. |
| SPI NOR flash | `nor_flash:` bus, CS, SCK, MISO, MOSI. Implemented routes: SPI1, SPI2 and SPI4 on AF5, and SPI3 on AF6 (PD6 MOSI is AF5) (not SPI2 only). |
| I2C barometer | `baro:` bus, SCL, SDA. Implemented routes: I2C1, I2C2 and I2C3 on their AF4 pin sets (not I2C1 only). |
| Gyro SPI | `gyro:` bus and pins on the implemented SPI1 / SPI4 AF5 routes. |
| Early boot LED (F722 startup) | `BOARD_GENERATED_LED0_PORT` / `BOARD_GENERATED_LED0_NUM`. |
| Clock / gyro probe policy, flight enable | MCU family: STM32F722 boards use the F722 168 MHz clock policy and MPU6000-only probe; motor output (flight) is enabled on STM32F745 boards whose YAML sets `capabilities.motor_output: true`; sensor-only boards cannot arm. |

`tests/test_new_f7_board_zero_c_edits.py` (ctest `new_f7_board_zero_c_edits`, dummy host
suite) enforces this: it fails if any non-comment `kakute` / `matek` / `tmotor` board-name
selection remains in `src/` or `include/` (the legacy per-board version string in
`include/bobflight/version.h` is the only exception), then synthesizes one new STM32F745
board and two new STM32F722 boards (NOR on SPI4, baro on I2C2, different ADC pins) in a
temporary copy of the tree, validates them, generates their headers, builds them as host
targets and runs the host suite, and cross-builds them to HEX when `arm-none-eabi-gcc` is
on `PATH`. It checks that no source changed and that the real `boards/` directory is
untouched. Host tests that pin the shipped board catalog or look up expected values by an
existing board id are skipped for the synthesized boards.

### New STM32F405 boards need no C edits (Wave 3 Step 4)

An STM32F405 (1 MiB) board is also added purely by `boards/<board_id>.yaml`. Its main image
uses the flight HAL in `src/hal/stm32f4/` (details and evidence:
[f405-flight-hal.md](f405-flight-hal.md)). The YAML needs, besides the normal pins:

```yaml
support: development          # or sensor-only when capabilities.motor_output is false
configurator:
  image_profile: main
  build_label: "..."
mcu:
  target: stm32f405
  part: STM32F405
  hse_mhz: 8                  # the board's crystal; required, never guessed
  flash_kib: 1024             # required
  linker_script: cmake/stm32f405.ld
```

`scripts/board_def.py` accepts only routes the drivers implement, so a pin with no driver
is an error at validation time and not a dead peripheral in the air:

| Subsystem | Implemented on STM32F405 |
| --- | --- |
| Gyro, NOR flash, SD card | SPI1, SPI2 (AF5) and SPI3 (AF6), every pin set of the part; one device per bus |
| Barometer | I2C1, I2C2, I2C3 (AF4), 100 kHz |
| Receiver and CLI UARTs | USART1/2/3, UART4/5, USART6 |
| Motors | TIM1, TIM2, TIM3, TIM4, TIM5 and TIM8, main (not complementary) outputs. One DMA stream per timer, up to four timers. TIM2 and TIM5 are 32-bit and handled as such |
| Bidirectional DShot | Same layout as F7: M1/M2 on TIM3 CH3/CH4, M3/M4 on TIM1 CH1/CH2. Other layouts refuse `set dshot_bidir on` |
| ADC | ADC1 inputs PA0-PA7, PB0, PB1, PC0-PC5 |
| Gyro interrupt | Any pin; one pin per EXTI line |
| USB | PA11/PA12. VBUS sensing is off, so PA9 is free |

Flash layout (`cmake/stm32f405.ld`, RM0090 table 5):

| Sector | Address | Size | Use |
| --- | --- | --- | --- |
| 0 | `0x08000000` | 16 KiB | vector table |
| 1 | `0x08004000` | 16 KiB | settings slot A |
| 2 | `0x08008000` | 16 KiB | settings slot B |
| 3 to 11 | `0x0800C000` to `0x080FFFFF` | 976 KiB | firmware, including the `BFBID01` record |

No HEX record touches sectors 1 and 2, so a normal flash keeps the settings. There is no
flat `.bin` output, because it would fill that gap. RAM: stack top `0x20020000`; the
blackbox ring is in CCM (`0x10000000`), which DMA cannot reach, and every DMA buffer is in
the 128 KiB main SRAM.

`tests/test_new_f405_board_zero_c_edits.py` (CI job "F4 components") adds three synthetic
boards as YAML only, builds them with no compiler warnings, checks image, stamp and
manifest, compares the route tables above with the C tables, and runs the built firmware
on a register model.

The `f405-usb-diagnostic` profiles (`mltempf4`, `custom_f405xg_usb`) are unchanged: they
still use `cmake/components/f405xg.ld` and their own USB-only firmware.

The legacy board-name macros `BOBFLIGHT_TARGET_TMOTORF7V2` and
`BOBFLIGHT_TARGET_MATEKF722PX` remain only to pick those two boards' version strings.

## Board inventory

| board_id | MCU | Gyro | Support | Notes |
| --- | --- | --- | --- | --- |
| `dummy` | STM32F722 (host) | none | host-only | host simulation, never flashable |
| `kakute_f7_hdv` | STM32F745 | MPU6000 (SPI4) | development | SD on SPI1 |
| `matek_f722_px` | STM32F722 | MPU6000 (SPI1) | development | BMP280, NOR on SPI2, settings storage |
| `tmotor_f7_v2` | STM32F722 | MPU6000 (SPI1) | sensor-only | fixed receiver UART |
| `mltempf4` | STM32F405 | none used | diagnostic | USB-only diagnostic image |
| `custom_f405xg_usb` | STM32F405 | none | diagnostic | USB-only reference profile |
| `matek_f722_se` | STM32F722 | MPU6000 (SPI1) | sensor-only | Wave 3 Step 3; MicroSD on SPI3 (not driven) |
| `matek_f722_mini` | STM32F722 | MPU6000 (SPI1) | sensor-only | Wave 3 Step 3; NOR on SPI3 |
| `kakute_f7_mini_v3` | STM32F722 | MPU6000 (SPI1) | sensor-only | Wave 3 Step 3; BMP280, NOR on SPI2 |
| `kakute_f7_v15` | STM32F745 | MPU6000 (SPI4) | development | Wave 3 Step 3; BMP280, SD on SPI1 |
| `speedybee_f745_aio` | STM32F745 | MPU6000 (SPI4) | development | Wave 3 Step 3; BMP280, NOR on SPI1 |
| `matek_f405_ctr` | STM32F405 | MPU6000 (SPI1) | development | Wave 3 Step 5; BMP280, MicroSD on SPI3 |
| `matek_f405_se` | STM32F405 | MPU6000 (SPI1) | development | Wave 3 Step 5; MicroSD on SPI3; DPS310 baro not driven |
| `speedybee_f405_v3` | STM32F405 | BMI270 (SPI1) | development | Wave 3 Step 5; MicroSD on SPI2; SPL06 baro not driven |
| `speedybee_f405_v4` | STM32F405 | ICM42688 (SPI1) | development | Wave 3 Step 5; MicroSD on SPI3; DPS310 baro not driven |

The Wave 3 Step 3 boards were added as `boards/<board_id>.yaml` only, with no C or header
edits. Their citations are in each YAML header. Pins that the cited references do not state
(for example every new board's gyro interrupt pin) are `absent`. The three new STM32F722
boards are sensor-only because all four of their motor outputs are on TIM3, while the DShot
backend needs two timer groups. STM32F722 firmware also probes the MPU6000 only.

The Wave 3 Step 5 boards (`matek_f405_ctr`, `matek_f405_se`, `speedybee_f405_v3`,
`speedybee_f405_v4`) were added the same way: one `boards/<board_id>.yaml` each, no C or
header edits. Each is an STM32F405 `main` image (`cmake/stm32f405.ld`, 1024 KiB, 8 MHz HSE)
with settings in sectors 1 and 2 and a `BFBID01` stamp. Citations are in each YAML header.
They are development boards with motor output enabled; none has run on real hardware.

W4-001: `speedybee_f405_v3` (BMI270) and `speedybee_f405_v4` (ICM-42688-P) now get a full
gyro init (including the BMI270 configuration-file upload), fresh `sample_seq` and
calibration, so they can become arm-ready in host tests. Neither board has run on real
hardware; neither is hardware-qualified. See `docs/GYRO-BMI270-ICM42688.md`.

## Schema (schema_version 1)

Every top-level key is required; optional blocks are written as `absent`, never omitted.
Pins are `P<port><0-15>` (e.g. `PE4`) or `absent`. Unknown keys are rejected.

| Key | Contents |
| --- | --- |
| `schema_version` | `1` |
| `board_id`, `display_name`, `manufacturer` | identity (`manufacturer` may be `absent`) |
| `status` | `stub` / `draft` (no pins packed) or `bf-derived` / `verified` / `golden` / `ready` |
| `support` | `host-only`, `sensor-only`, `development`, or `diagnostic` (F4 USB-only image profile, never a CMake target) |
| `capabilities` | `{motor_output, usb_cdc, sd_logging}` booleans |
| `configurator` | `image_profile` (`main` / `f405-usb-diagnostic`), `build_label` (present ⇒ the local HEX builder offers it); diagnostic only: `artifact_name`, `mcu_display`, `support_label`, `menu_order`, `custom {mcu, flash_kib, hse_hz}` |
| `mcu` | `target` (id in `targets/mcus`), `part`, `hse_mhz` (4..26), `flash_kib` (generated as `BOARD_GENERATED_FLASH_KIB`, checked at boot where the board has a FLASHSIZE gate; `absent` = unverified, not checked), `linker_script` (the only linker-script source: CMake and the F405 diagnostic tool read it) |
| `usb` | `cdc`, `dm`, `dp` |
| `gyro` | `chip`, `spi_bus`, `cs`, `exti`, `sck`, `miso`, `mosi`, `orientation` (`CW0_DEG`, `CW90_DEG`, `CW180_DEG`, `CW270_DEG`, `CW180_DEG_FLIP`); optional `loop_8k` (bool: 8 kHz MPU6000 path, allows `loop_rate_hz` 4000/8000; only MPU6000 on SPI1/SPI4 of an STM32F722/F745) and `loop_default_hz` (1000 or 4000; 4000 needs `loop_8k`). See [LOOP-RATE.md](LOOP-RATE.md). |
| `baro` | `chip`, `i2c_bus`, `scl`, `sda` |
| `nor_flash` | `spi_bus`, `cs`, `sck`, `miso`, `mosi` |
| `sd` | `spi_bus`, `cs`, `sck`, `miso`, `mosi`, `detect` |
| `adc` | `vbat`, `current` |
| `motors` | list of `{index, pin, timer, channel, dma}`; indices 1..N in order (firmware packs the first 4) |
| `led` | `led0` |
| `beeper` | `{pin, inverted}` or `absent` |
| `uarts` | runtime-selectable serial-RX UARTs `{uart, tx, rx}`; `[]` means the receiver UART is fixed |
| `receiver` | default `{uart, tx, rx, protocol}`; must equal its `uarts` row when one exists |

## Validator rules (`scripts/board_def.py`, CI: `tests/test_board_schema.py`)

- Missing required field, required field set to `absent`, unknown field, duplicate key,
  tab indentation, or YAML outside the strict subset → rejected.
- Any pin used twice (sensors, buses, USB, ADC, LED, beeper, motors, UART rows) → rejected.
- Any timer/channel pair used by two motors, motor channel outside 1..4, or a timer that is
  not `TIM1`..`TIM14` → rejected. Two devices on one SPI bus → rejected.
- Support/status/capability policy (host-only has no hardware capability; hardware targets
  need a packable status and a gyro with one orientation; sensor-only has no motor output).
- Existing driver routing guards are preserved (external NOR only SPI2 PB12/PB13/PB14/PC3
  on F722; barometer only I2C1 PB8/PB9 on F722).

## Migration proof

`tests/test_board_migration_equivalence.py` (CTest `board_migration_equivalence` and the CI
"Board definitions" job) compares against frozen outputs of main 5bea523 in
`tests/golden/boards/`: generated pin headers are byte-identical apart from the source
path comment and the new UART block; main's hand-written UART tables and the new
generated table give identical `board_init()` state and `board_select_rx_uart(0..255)`
results; and the registry/catalog matches apart from the `ir` path and the new
`build_label` / `diagnostic_profiles` data.

## Validation rules (scripts/board_def.py)

- Pins: `P[A-K](0..15)`, no leading zeros, only ports the MCU has (largest package; the schema has no package field, so package-only limits are not checked).
- Buses and timers: SPI/I2C/UART numbers and timer channels must exist on the part (per-part tables from RM0090/RM0431/RM0385). MCUs without a verified table (F411, H743) cannot carry pins yet.
- DMA: `DMA1_S0`..`DMA2_S7`, each stream once; leave `absent` unless verified.
- Allowlists: gyro `MPU6000`/`ICM42688`/`BMI270`, baro `BMP280`, receiver `CRSF` (the drivers in src/drivers).
- Capabilities: `motor_output` needs motors, `sd_logging` needs `sd`, `usb.cdc` equals `capabilities.usb_cdc` (host-only exempt).
- Strings: no empty or quoted `absent`, no quotes/backslashes, max 200 chars. YAML 1.1 traps (`010`, `1:30`, `NO`, `On`, `8.0`) are errors.
- `menu_order` only on diagnostic profiles; display names unique; only `<board_id>.yaml` files (and README.md) in boards/.

## Building every board (`scripts/build_all_boards.py`, CI: "Firmware — every boards/*.yaml builds")

One command builds every `boards/*.yaml` and fails if any board does not build:

```sh
cd bobflight-firmware
python3 scripts/build_all_boards.py --out build-all-boards     # build; exit 0 only if every board built
python3 scripts/build_all_boards.py --list-flashable           # expected flashable list, builds nothing
python3 scripts/build_all_boards.py --plan                     # per-board recipe, builds nothing
```

Requirements are the same as the per-board builds: Python 3, CMake with Make or Ninja, and
`arm-none-eabi-gcc`/`objcopy` on `PATH` (CI uses the pinned toolchain from
`.github/actions/setup-arm-toolchain`). Nothing is flashed and no device is accessed.

Each board uses the recipe the repository already has for it, chosen from its definition
(no board list is written anywhere else):

| Definition | Recipe | Output |
| --- | --- | --- |
| `support: host-only` (`dummy`) | host build of `bobflight_host` | none: the target registry refuses host-only targets for hardware builds, so it is never flashable |
| `support: diagnostic` (`mltempf4`, `custom_f405xg_usb`) | `tools/build_f405_usb_diagnostic.py`, Intel HEX checked against `mcu.flash_kib` | `hex/<board_id>/<configurator.artifact_name>` |
| anything else, `image_profile: main` (`kakute_f7_hdv`, `matek_f722_px`, `tmotor_f7_v2`) | CMake cross build with the registry toolchain, `check_bootloader_image`, `scripts/publish_target_image.py` | `hex/<board_id>/bobflight-<board_id>-main.hex` and its `.hex.json` provenance manifest |

The two diagnostic profiles are built by the same tool from the same firmware, but since the
Wave 3 Step 2 board identity stamp each image carries its own `board_id` (`mltempf4` or
`custom_f405xg_usb`), so the two HEX files and their SHA-256 values differ, as do their file names.

### Output contract

`--out` must be a new or empty directory, so an older HEX can never be mistaken for this
build. Inside it:

```text
boards.json                                     index (always written once building starts)
hex/<board_id>/bobflight-<board_id>-main.hex    main images
hex/<board_id>/bobflight-<board_id>-main.hex.json
hex/<board_id>/<configurator.artifact_name>     diagnostic images
logs/<board_id>.log                             build log per board
work/<board_id>/                                build trees (not part of the contract)
```

`boards.json` (`schema_version: 1`) has `ok`, `git_commit`, `tracked_source_dirty`,
`flashable` (board ids with a device HEX, sorted by `board_id`: `board_id`,
`image_profile`, `hex` path relative to the output directory, `sha256`), and `boards`
(every definition with `result` `hex`, `host-build` or `failed`, plus its log path).
`--list-flashable` prints the same `flashable` list without `sha256` and without
building, so a consumer can compare its own board list against it. Use the HEX files only
when `ok` is `true`.

### CI rule

The `firmware-all-boards` job runs `tests/test_build_all_boards.py` and then the real
build. The job fails when any board definition is invalid, any board fails to configure,
compile, link or pass its image check, any expected HEX or manifest is missing, or the
set of results differs from `boards/*.yaml`. On success the `bobflight-all-boards-hex`
artifact holds `boards.json` and `hex/`; on failure `bobflight-all-boards-logs` holds the
per-board logs.

Every device HEX written here carries exactly one embedded `BFBID01` board identity record
(`board_id`, `mcu`, `image_profile`, CRC-32); see "Embedded HEX board identity stamp" below.
`build_all_boards.py` verifies the stamp of every HEX it writes and records it in `boards.json`.
The board identity is also available from the file location, `boards.json`, the main-image
manifest, and the firmware's `version` reply after flashing.

## Embedded HEX board identity stamp (Wave 3 Step 2)

Every compiled device `.hex` carries exactly one checksummed board identity record, so the
Configurator Flasher can tell which board, MCU and image profile a file was built for.

### Record format (112 bytes, little-endian)

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 8 | magic `BFBID01\0` (`42 46 42 49 44 30 31 00`) |
| 8 | 2 | `format_version` = 1 |
| 10 | 2 | `record_size` = 112 |
| 12 | 48 | `board_id`, NUL-terminated ASCII, zero padded (`boards/<board_id>.yaml` `board_id`) |
| 60 | 24 | `mcu`, NUL-terminated ASCII, lower-case `mcu.part` (e.g. `stm32f745`) |
| 84 | 24 | `image_profile`, NUL-terminated ASCII (`configurator.image_profile`: `main` or `f405-usb-diagnostic`) |
| 108 | 4 | CRC-32 (IEEE 802.3, zlib) over bytes 0..107 |

### Where it lives

- `scripts/board_identity_stamp.py generate --board <board_id> -o <file.c>` writes a generated C file
  with the record as a constant byte array (the CRC is computed at generation time, so no post-link
  patching). The array is `const`, `used`, and placed in `.rodata.bobflight_board_id`.
- CMake generates it into the build tree for `bobflight.elf`; `tools/build_f405_usb_diagnostic.py`
  generates it per diagnostic board (`--board mltempf4|custom_f405xg_usb`).
- Each device linker script (`cmake/stm32f745.ld`, `cmake/stm32f722.ld`, `cmake/stm32f722_config.ld`,
  `cmake/stm32f405.ld`, `cmake/components/f4-component-sections.ld`) has `KEEP(*(.rodata.bobflight_board_id))` inside `.text`,
  so `--gc-sections` cannot drop it. It sits in `.rodata` after the vector table, inside the main
  application flash window (on Matek F722-PX, after the reserved settings sectors), and never in the
  vector table or configuration sectors.
- New STM32F722/F745/F405 boards added only as `boards/<board_id>.yaml` get their stamp automatically.

### Verification

- `scripts/board_identity_stamp.py verify <image.hex> --board <board_id> [--profile <image_profile>]`
  parses the Intel HEX, finds the magic, checks version, size, NUL-terminated strings and CRC-32, and
  requires exactly one record whose `(board_id, mcu, image_profile)` matches the board definition.
- It runs after every ARM `bobflight.elf` link that produces a HEX, inside
  `tools/build_f405_usb_diagnostic.py`, in `scripts/publish_target_image.py`, and for every HEX written
  by `scripts/build_all_boards.py` (which records the stamp in `boards.json`).
- Unit tests: `tests/test_board_identity_stamp.py` (dummy host suite). `tests/test_new_f7_board_zero_c_edits.py`
  also checks the stamp of synthesized new F7 boards.

### Configurator Flasher behavior

`bobflight-configurator/ui/src/flasher/hexBoardStamp.ts` reads the record from the loaded HEX:

- **Valid and matching** the selected board: accepted; the Flasher shows
  `verified board_id <id>, mcu <mcu>, image_profile <profile>` as the firmware file board marker.
- **Valid but different** `board_id`, `mcu` or `image_profile`: flashing is blocked with an error naming
  both the HEX's embedded identity and the selected target.
- **Corrupt** (magic found but bad CRC, version, size, strings, truncation, or more than one record):
  flashing is blocked with a "corrupt" error.
- **Legacy / untagged** (no magic): the previous checks apply unchanged; the Flasher labels the file
  `legacy/untagged` and says its board cannot be verified from the file.

## STM32H743 foundation scaffold (Wave 3 Step 6)

**Status: foundation / scaffold only. NOT flight-ready and NOT hardware-qualified.**
No STM32H743 board has been run, and no STM32H743 board definition ships in `boards/`.

- `targets/mcus/stm32h743.json` keeps `status: "planned"` and an empty `toolchain`, so
  `target_registry.py resolve --hardware` and `build_all_boards.py` refuse every STM32H743
  hardware build. The optional `foundation` block records the verified specs from ST RM0433
  Rev 9 and DS12110 Rev 11: Cortex-M7F up to 480 MHz (HSI 64 MHz after reset, HSE 4-48 MHz),
  2 MiB flash in two banks of 8 x 128 KiB sectors, 64 KiB ITCM, 128 KiB DTCM, 512 KiB AXI SRAM,
  SRAM1/2 (128 KiB each), SRAM3 (32 KiB), SRAM4 (64 KiB), backup SRAM (4 KiB), SPI1-6,
  USART1/2/3/6 + UART4/5/7/8 + LPUART1, I2C1-4, TIM1-8 and TIM12-17, ADC1-3,
  USB1 OTG_HS / USB2 OTG_FS, DMA1/DMA2 + DMAMUX1 (plus BDMA/DMAMUX2 in D3 and MDMA).
- `scripts/board_def.py` has STM32H743 resource tables: ports A-K, SPI/I2C/UART counts,
  timer channel counts (including TIM15 CH1/CH2 and TIM16/TIM17 CH1), and pin routes with
  their alternate-function numbers for SPI1-6, the serial ports, I2C1-4, timer outputs,
  ADC inputs and the USB OTG_FS (PA11/PA12) and OTG_HS (PB14/PB15) pins, plus the DMAMUX1
  request ids (RM0433 Table 103). Sources: DS12110 Table 10 and ST `STM32_open_pin_data`.
  An STM32H743 board definition is checked against these tables. F4/F7 rules are unchanged
  (for example TIM15 is still rejected on F4/F7).
- `src/hal/stm32h7/` is the scaffold: `stm32h743_regs.h` (RM0433 Table 7/8 base addresses and
  the Cortex-M7 SysTick/SCB registers), `startup_stm32h743.c` (166-word vector table from
  RM0433 Table 147, VTOR setup, .data copy, .bss clear) and `scaffold_clock.c` (stays on the
  64 MHz reset clock; SysTick 1 ms polled timebase).
- `cmake/stm32h743.ld`: bank 1 sector 0 (`0x08000000`, 128 KiB) holds the vector table and boot
  code; bank 1 sector 1 (`0x08020000`-`0x0803FFFF`, 128 KiB) is the reserved settings gap and is
  left out of the HEX; firmware `.text`, including the `BFBID01` stamp section, starts at
  `0x08040000`. RAM: DTCM `0x20000000` (128 KiB, stack top `0x20020000`) and AXI SRAM
  `0x24000000` (512 KiB).
- `tests/test_h743_foundation.py` (CI job "Board definitions") validates a synthetic STM32H743
  board, rejects wrong pins/routes, checks that the registry refuses an STM32H743 hardware
  build, and links the scaffold with `arm-none-eabi-gcc` and `cmake/stm32h743.ld`. It checks
  the initial SP `0x20020000`, the `BFBID01` stamp and CRC-32, and the empty settings gap.
  The 14 existing flashable HEX files are unchanged by this step.

## Configurator Flasher: MCU family filter, search and release HEX bundle (Wave 3 Step 6)

- **Board picker.** Stage 2 has MCU family buttons (`All`, `STM32F4`, `STM32F7`, `STM32H7`,
  each with a count) and a search box that matches board display name, board id,
  manufacturer (from `boards/<id>.yaml`, carried in the generated catalog) or MCU. Filtering
  never changes the selected board: if the filter hides the selected board, it stays in the
  list with a note. When nothing matches, an explicit empty message is shown; `STM32H7`
  says that H743 support is a foundation scaffold. Logic: `ui/src/flasher/boardPicker.ts`.
- **Release HEX bundle.** Stage 3 can load the output of `scripts/build_all_boards.py` from
  the user's computer (multi-file or folder picker, no server): `boards.json`
  (`schema_version: 1`) plus the `.hex` files. For the selected board the loader checks the
  manifest structure, finds the entry's `hex` file, compares the SHA-256 of the file bytes
  with the entry's `sha256`, and requires exactly one valid `BFBID01` stamp that matches both
  the manifest entry and the selected target board/MCU/profile. The verified HEX then goes
  through the same load path as a manual `.hex` pick, so all existing validation and flash
  guards still apply. Errors name the problem: missing `boards.json`, unsupported
  `schema_version`, failed build (`ok: false`), no entry for the board, missing HEX,
  SHA-256 mismatch, or stamp mismatch. Logic: `ui/src/flasher/releaseBundle.ts`.
  Tests: `npm --prefix ui run test:flasher-picker-bundle`.
