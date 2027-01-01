# Gyro: BMI270 and ICM-42688-P arm-readiness (W4-001)

Status: software only. Host-tested against SPI register models. None of the
BMI270 / ICM-42688-P boards has run on real hardware, and nothing here is
hardware-qualified.

## What changed

Before W4-001, `src/drivers/gyro.c` fed `sample_seq` and the calibration
(`sc_feed`) only for the MPU6000 path, and the BMI270 path never uploaded the
BMI270 configuration file. Boards with a BMI270 (`speedybee_f405_v3`) or an
ICM-42688-P (`speedybee_f405_v4`) therefore never produced fresh samples for
calibration and could not become arm-ready.

Now:

- **BMI270** (`configure_bmi270`): SPI priming read, soft reset (CMD 0x7E =
  0xB6, BST-BMI270-DS000-08 Section 4.17), priming read and CHIP_ID 0x24 check,
  PWR_CONF.adv_power_save off and >= 450 us wait, INIT_CTRL = 0x00, upload of
  the 8 KiB configuration file in 16-byte chunks with INIT_ADDR_0/1 set to
  index/2 before each chunk, INIT_CTRL = 0x01, then INTERNAL_STATUS.message
  must become 0b0001 (init_ok) within about 25 ms, otherwise init fails closed
  (Section 4.4). Then PWR_CTRL = 0x0E (acc + gyr + temp), ACC_CONF 1600 Hz,
  ACC_RANGE +/-8 g (4096 LSB/g), GYR_CONF 3200 Hz performance mode, GYR_RANGE
  +/-2000 dps (16.4 LSB/dps), each read back (Sections 5.2.41-5.2.44, 5.2.85).
  Samples: STATUS.drdy_gyr (5.2.3) gates fresh samples; DATA_8..DATA_19 are
  accel then gyro, little-endian (5.2.12-5.2.23). The old stub read 0x0C,
  which is the accelerometer, as gyro data.
- **ICM-42688-P** (`configure_icm42688`): DEVICE_CONFIG soft reset and >= 1 ms
  wait (DS-000347 rev 1.2 Section 14.1), REG_BANK_SEL = bank 0 (14.59),
  WHO_AM_I 0x47 re-check (14.58), GYRO_CONFIG0 +/-2000 dps / 1 kHz (14.37),
  ACCEL_CONFIG0 +/-8 g / 1 kHz (14.38), PWR_MGMT0 gyro + accel Low Noise
  (14.36), 200 us no-write gap and about 45 ms gyro start-up allowance (3.1),
  read-back verification. Samples: INT_STATUS.DATA_RDY_INT (14.21) gates fresh
  samples; ACCEL_DATA_X1 0x1F..GYRO_DATA_Z0 0x2A is accel then gyro,
  big-endian (TEMP_DATA is at 0x1D/0x1E).
- Both chips now feed `sample_seq`, `sample_ms`, raw accel and `sc_feed`
  exactly like the MPU6000 path, and the level accelerometer calibration
  accepts them. The MPU6000 code path itself is unchanged.
- STM32F722 firmware still probes the MPU6000 revision only.
- Data-ready interrupt pins are not used; the existing EXTI attach has no
  callback and readiness is polled over SPI, as for the MPU6000.

## Additive CLI/status field `gyro_type`

| Reply | Position | Values |
|---|---|---|
| `status` | right after `gyro_bind` | `MPU6000`, `BMI270`, `ICM42688`, `unknown` |
| `sensors` / `calibration` | right before `sensors_end` / `calibration_end` | same |

`unknown` means no gyro detected, configuration failed, or the gyro is
unhealthy. Existing keys are unchanged, except that `sensor_chip` in
`calibration` now prints `BMI270` / `ICM42688` instead of
`BMI270-calibration-unsupported` / `ICM42688-calibration-unsupported`, and
`cal_accel_level_supported` / `accel_counts_per_g` (4096) now apply to any
configured chip instead of only `MPU6K-class`.

The Configurator shows "Detected gyro" on the Sensors tab and a `gyro_type`
card after `gyro_bind` on Setup. Missing, duplicated or unknown tokens show
`unknown`. Display only.

## BMI270 configuration file: source and license

`src/drivers/bmi270_config.c` contains the 8192-byte BMI270 initialization
configuration file, byte-for-byte from Bosch Sensortec's official
BMI270_SensorAPI:

- Repository: https://github.com/boschsensortec/BMI270_SensorAPI
- File: `bmi270.c`, array `bmi270_config_file[]`
- Tag `v2.113.0`, commit `41129fcfe39c583ee5462d79195741945d51c1fe`
- SHA-256 of the 8192 bytes: `2d75e68e343a13ff99be98261dfbd99d9e8c6f267da9e3c5aeb883276ad178db`
- License: BSD-3-Clause (verified from the upstream `LICENSE`), which is
  compatible with Apache-2.0.

Only the data array is taken; the driver logic is BobFlight clean-room code
written from the datasheet. Upstream BSD-3-Clause notice (verbatim):

```
Copyright (c) 2023 Bosch Sensortec GmbH. All rights reserved.

BSD-3-Clause

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in the
    documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
    contributors may be used to endorse or promote products derived from
    this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING
IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

## Tests

`tests/host_gyro_bmi_icm.c` (ctest `gyro_bmi_icm`) models both chips over SPI:
detection, init sequence including the BMI270 upload (content, chunk
addressing, APS off during upload), failure when INTERNAL_STATUS never reads
init_ok or the upload is corrupted, scaling, fresh-sample gating of
`sample_seq`, gyro and level calibration convergence, and rejection of a wrong
chip ID. On STM32F722 host builds it checks that both chips stay unbound.
