/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * W4-001: real gyro.c against BMI270 and ICM-42688-P SPI register models.
 * Detection, init sequence (BMI270 config-file upload, INTERNAL_STATUS check),
 * fresh-sample feed into sample_seq, calibration convergence, wrong chip ID. */
#include "drivers/gyro.h"
#include "drivers/bmi270_config.h"
#include "flight/arming.h"
#include "board/board.h"
#include "hal/hal.h"
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

static uint32_t now, delay_total;
uint32_t hal_millis(void){return now;}
bool hal_usb_cdc_connected(void){return true;}
arm_state_t arming_state(void){return ARM_DISARMED;}
static board_t b; static bool healthy, broken;
const board_t *board_get(void){return &b;}
bool board_pins_live(void){return true;} bool board_mmio_permitted(void){return false;}
void arming_set_gyro_healthy(bool h){healthy=h;}
hal_spi_bus_t *hal_spi_open(unsigned n){return n?(hal_spi_bus_t*)&b:0;}
bool hal_exti_attach(hal_pin_t p,hal_exti_cb_t cb,void *ctx){(void)p;(void)cb;(void)ctx;return false;}
void hal_delay_ms(uint32_t ms){delay_total+=ms;now+=ms;}
uint32_t hal_spi_set_hz(hal_spi_bus_t *bus,uint32_t max_hz){(void)bus;return max_hz;}

enum { MODEL_BMI, MODEL_ICM } model;
static uint8_t regs[128];
static uint8_t upload[BMI270_CONFIG_FILE_SIZE + 64];
static unsigned upload_len, addr_writes, init_ctrl_done;
static uint16_t init_word;
static bool bmi_spi_mode, aps_on_during_upload, upload_corrupt, status_never_ok;
static unsigned bmi_init_ctrl_ones;
/* sensor data */
static int16_t acc[3], gyr[3]; static bool drdy = true;
static unsigned max_len;

bool hal_spi_transfer(hal_spi_bus_t *bus, hal_pin_t cs, const uint8_t *tx, uint8_t *rx, size_t n)
{
    (void)bus; (void)cs;
    if (broken) return false;
    if (n > max_len) max_len = (unsigned)n;
    memset(rx, 0, n);
    const uint8_t reg = tx[0] & 0x7Fu;
    const bool rd = tx[0] & 0x80u;
    if (model == MODEL_BMI) {
        if (rd) {
            if (!bmi_spi_mode) { bmi_spi_mode = true; return true; } /* priming read: garbage */
            for (size_t i = 2; i < n; i++) {
                const uint8_t r = (uint8_t)(reg + i - 2);
                if (r == 0x03) rx[i] = drdy ? 0x40 : 0x00;
                else if (r >= 0x0C && r <= 0x11) { int16_t v = acc[(r - 0x0C) / 2]; rx[i] = ((r - 0x0C) & 1) ? (uint8_t)((uint16_t)v >> 8) : (uint8_t)v; }
                else if (r >= 0x12 && r <= 0x17) { int16_t v = gyr[(r - 0x12) / 2]; rx[i] = ((r - 0x12) & 1) ? (uint8_t)((uint16_t)v >> 8) : (uint8_t)v; }
                else if (r == 0x21) rx[i] = status_never_ok ? 0x00 : (init_ctrl_done ? 0x01 : 0x00);
                else rx[i] = regs[r];
            }
            return true;
        }
        if (reg == 0x7E && n == 2 && tx[1] == 0xB6) { /* soft reset */
            memset(regs, 0, sizeof regs); regs[0x00] = 0x24; regs[0x7C] = 0x03; regs[0x40] = 0xA8; regs[0x42] = 0xA9; regs[0x41] = 0x02;
            bmi_spi_mode = false; init_ctrl_done = 0; upload_len = 0; bmi_init_ctrl_ones = 0; return true;
        }
        if (reg == 0x5B) { init_word = (uint16_t)((tx[1] & 0x0F) | (tx[2] << 4)); addr_writes++; return true; }
        if (reg == 0x5E) {
            if (regs[0x7C] & 1u) aps_on_during_upload = true;
            for (size_t i = 1; i < n; i++) {
                const unsigned pos = (unsigned)init_word * 2u + (unsigned)(i - 1);
                if (pos < sizeof upload) upload[pos] = tx[i];
                if (pos + 1 > upload_len) upload_len = pos + 1;
            }
            return true;
        }
        if (n == 2) {
            regs[reg] = tx[1];
            if (reg == 0x59 && tx[1] == 0x01) {
                bmi_init_ctrl_ones++;
                init_ctrl_done = !upload_corrupt && upload_len == BMI270_CONFIG_FILE_SIZE &&
                                 memcmp(upload, bmi270_config_file, BMI270_CONFIG_FILE_SIZE) == 0;
            }
        }
        return true;
    }
    /* ICM-42688-P: no dummy byte. */
    if (rd) {
        for (size_t i = 1; i < n; i++) {
            const uint8_t r = (uint8_t)(reg + i - 1);
            if (r == 0x2D) rx[i] = drdy ? 0x08 : 0x00;
            else if (r >= 0x1F && r <= 0x24) { int16_t v = acc[(r - 0x1F) / 2]; rx[i] = ((r - 0x1F) & 1) ? (uint8_t)v : (uint8_t)((uint16_t)v >> 8); }
            else if (r >= 0x25 && r <= 0x2A) { int16_t v = gyr[(r - 0x25) / 2]; rx[i] = ((r - 0x25) & 1) ? (uint8_t)v : (uint8_t)((uint16_t)v >> 8); }
            else rx[i] = regs[r];
        }
        return true;
    }
    if (n == 2) {
        if (reg == 0x11 && (tx[1] & 1u)) { memset(regs, 0, sizeof regs); regs[0x75] = 0x47; regs[0x4F] = 0x06; regs[0x50] = 0x06; return true; }
        regs[reg] = tx[1];
    }
    return true;
}

#define CHECK(x) do {if(!(x)){fprintf(stderr,"failed line %d: %s\n",__LINE__,#x);return 1;}} while(0)

static void setup(int m, const char *chip)
{
    model = m; broken = false; drdy = true; upload_corrupt = false; status_never_ok = false;
    upload_len = 0; addr_writes = 0; init_ctrl_done = 0; aps_on_during_upload = false; bmi_spi_mode = false; max_len = 0;
    memset(regs, 0, sizeof regs); memset(upload, 0xAA, sizeof upload); delay_total = 0;
    memset(&b, 0, sizeof b);
    b.gyro_spi_bus = 1; b.gyro_cs_pin = HAL_PIN_PACK(0, 4);
    strcpy(b.gyro_chip, chip); strcpy(b.gyro_align, "CW0_DEG"); strcpy(b.board_id, "test");
    if (m == MODEL_BMI) { regs[0x00] = 0x24; regs[0x7C] = 0x03; }
    else { regs[0x75] = 0x47; regs[0x4F] = 0x06; regs[0x50] = 0x06; }
    acc[0] = 0; acc[1] = 0; acc[2] = 4096; gyr[0] = 0; gyr[1] = 0; gyr[2] = 0;
}

static bool run_samples(unsigned ms){float d[3];for(unsigned i=0;i<ms;i++){now++;if(!gyro_sample(d))return false;}return true;}

static int test_bmi(void)
{
    float d[3];
    setup(MODEL_BMI, "BMI270");
    gyro_init();
    CHECK(gyro_is_healthy() && healthy);
    CHECK(gyro_diagnostics()->config_ok);
    CHECK(!strcmp(gyro_diagnostics()->chip, "BMI270"));
    CHECK(!strcmp(gyro_type_name(), "BMI270"));
    CHECK(upload_len == BMI270_CONFIG_FILE_SIZE && memcmp(upload, bmi270_config_file, BMI270_CONFIG_FILE_SIZE) == 0);
    CHECK(addr_writes == BMI270_CONFIG_FILE_SIZE / 16u);
    CHECK(!aps_on_during_upload);
    CHECK(bmi_init_ctrl_ones == 1);
    CHECK(regs[0x7D] == 0x0E && regs[0x42] == 0xED && regs[0x43] == 0x00 && regs[0x41] == 0x02);
    CHECK((regs[0x7C] & 1u) == 0);
    CHECK(gyro_diagnostics()->odr_hz == 3200);
    CHECK(max_len <= 17u);

    /* scaling: 16.4 LSB/dps, accel 4096 LSB/g */
    gyr[0] = 164; gyr[1] = -328; gyr[2] = 492;
    now++; CHECK(gyro_sample(d));
    CHECK(fabsf(d[0] - 10) < .01f && fabsf(d[1] + 20) < .01f && fabsf(d[2] - 30) < .01f);
    CHECK(fabsf(gyro_accel_g()[2] - 1.f) < .001f);
    CHECK(gyro_diagnostics()->accel_counts[2] == 4096);

    /* not ready: no new sample counted */
    uint32_t seq = gyro_diagnostics()->sample_seq;
    drdy = false; now++; CHECK(gyro_sample(d)); CHECK(gyro_diagnostics()->sample_seq == seq);
    now += 21; CHECK(!gyro_sample(d)); CHECK(gyro_diagnostics()->sample_seq == seq);
    drdy = true;

    /* calibration converges on still samples */
    gyr[0] = 16; gyr[1] = 0; gyr[2] = 0;
    gyro_begin_calibration();
    seq = gyro_diagnostics()->sample_seq;
    CHECK(run_samples(1001));
    CHECK(gyro_diagnostics()->sample_seq == seq + 1001u);
    CHECK(gyro_calibrated());
    now++; CHECK(gyro_sample(d)); CHECK(fabsf(d[0]) < .001f);
    CHECK(gyro_rate_ready());
    CHECK(gyro_flight_ready() == false); /* accel not calibrated yet */
    CHECK(gyro_start_accel_level_calibration());
    for (unsigned i = 0; i < 1001; i++) { now++; CHECK(gyro_sample(d)); gyro_calibration_touch(); gyro_calibration_tick(); }
    CHECK(gyro_flight_ready());
    { /* QA #241: persisted accel calibration must bind to this chip, or every
       * later save fails invalid_settings. Same check persist.c encode/load uses. */
      gyro_calibration_info_t ci; gyro_calibration_info(&ci);
      uint32_t bind = gyro_accel_calibration_binding();
      CHECK(ci.accel_valid && bind != 0u);
      CHECK(gyro_accel_restore_valid(ci.accel_bias, ci.accel_scale, bind));
      CHECK(!gyro_accel_restore_valid(ci.accel_bias, ci.accel_scale, bind ^ 1u)); }

    /* INTERNAL_STATUS never init_ok: fail closed */
    setup(MODEL_BMI, "BMI270"); status_never_ok = true;
    gyro_init();
    CHECK(!gyro_is_healthy() && !gyro_diagnostics()->config_ok);
    CHECK(!strcmp(gyro_type_name(), "unknown"));

    /* corrupted upload: model reports init not ok */
    setup(MODEL_BMI, "BMI270"); upload_corrupt = true;
    gyro_init(); CHECK(!gyro_is_healthy());

    /* wrong CHIP_ID rejected */
    setup(MODEL_BMI, "BMI270"); regs[0x00] = 0x20;
    gyro_init(); CHECK(!gyro_is_healthy());
    setup(MODEL_BMI, "BMI270"); regs[0x00] = 0x00;
    gyro_init(); CHECK(!gyro_is_healthy());
    return 0;
}

static int test_icm(void)
{
    float d[3];
    setup(MODEL_ICM, "ICM42688");
    gyro_init();
    CHECK(gyro_is_healthy() && healthy);
    CHECK(gyro_diagnostics()->config_ok);
    CHECK(!strcmp(gyro_diagnostics()->chip, "ICM42688"));
    CHECK(!strcmp(gyro_type_name(), "ICM42688"));
    CHECK(regs[0x4E] == 0x0F && regs[0x4F] == 0x06 && regs[0x50] == 0x26 && regs[0x76] == 0x00);
    CHECK(gyro_diagnostics()->odr_hz == 1000);
    CHECK(delay_total >= 45u);

    gyr[0] = 164; gyr[1] = -328; gyr[2] = 492; acc[2] = 4096;
    now++; CHECK(gyro_sample(d));
    CHECK(fabsf(d[0] - 10) < .01f && fabsf(d[1] + 20) < .01f && fabsf(d[2] - 30) < .01f);
    CHECK(fabsf(gyro_accel_g()[2] - 1.f) < .001f);

    uint32_t seq = gyro_diagnostics()->sample_seq;
    drdy = false; now++; CHECK(gyro_sample(d)); CHECK(gyro_diagnostics()->sample_seq == seq);
    now += 21; CHECK(!gyro_sample(d));
    drdy = true;

    gyr[0] = 16; gyr[1] = 0; gyr[2] = 0;
    gyro_begin_calibration();
    seq = gyro_diagnostics()->sample_seq;
    CHECK(run_samples(1001));
    CHECK(gyro_diagnostics()->sample_seq == seq + 1001u);
    CHECK(gyro_calibrated());
    now++; CHECK(gyro_sample(d)); CHECK(fabsf(d[0]) < .001f);
    CHECK(gyro_rate_ready());
    CHECK(gyro_start_accel_level_calibration());
    for (unsigned i = 0; i < 1001; i++) { now++; CHECK(gyro_sample(d)); gyro_calibration_touch(); gyro_calibration_tick(); }
    CHECK(gyro_flight_ready());
    { /* QA #241: persisted accel calibration must bind to this chip, or every
       * later save fails invalid_settings. Same check persist.c encode/load uses. */
      gyro_calibration_info_t ci; gyro_calibration_info(&ci);
      uint32_t bind = gyro_accel_calibration_binding();
      CHECK(ci.accel_valid && bind != 0u);
      CHECK(gyro_accel_restore_valid(ci.accel_bias, ci.accel_scale, bind));
      CHECK(!gyro_accel_restore_valid(ci.accel_bias, ci.accel_scale, bind ^ 1u)); }

    /* wrong WHO_AM_I rejected (e.g. an MPU6000 0x68 on an ICM board) */
    setup(MODEL_ICM, "ICM42688"); regs[0x75] = 0x68;
    gyro_init(); CHECK(!gyro_is_healthy()); CHECK(!strcmp(gyro_type_name(), "unknown"));
    setup(MODEL_ICM, "ICM42688"); regs[0x75] = 0x00;
    gyro_init(); CHECK(!gyro_is_healthy());
    return 0;
}

int main(void)
{
#if defined(BOBFLIGHT_TARGET_MCU_STM32F722)
    /* STM32F722 firmware intentionally probes the MPU6000 revision only. */
    setup(MODEL_BMI, "BMI270"); gyro_init(); CHECK(!gyro_is_healthy());
    setup(MODEL_ICM, "ICM42688"); gyro_init(); CHECK(!gyro_is_healthy());
    puts("PASS: STM32F722 keeps MPU6000-only probe; BMI270/ICM42688 stay unbound");
    return 0;
#endif
    if (test_bmi()) return 1;
    if (test_icm()) return 1;
    /* blob sanity: 8192 bytes */
    CHECK(BMI270_CONFIG_FILE_SIZE == 8192u);
    puts("PASS: BMI270 + ICM42688 detection, init, config upload, sample feed, calibration, reject wrong ID");
    return 0;
}
