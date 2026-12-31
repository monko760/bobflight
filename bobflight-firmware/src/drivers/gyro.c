/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Gyro driver — clean-room register maps from public vendor datasheets only.
 * Never paste Betaflight / InvenSense driver sources. Pins from board_get().
 *
 * Public WHOAMI / chip-id (one-line cites):
 *   MPU6000-class: WHO_AM_I 0x75 → 0x68 (PS-MPU-6000A); MPU6500 → 0x70.
 *   ICM-42688-P: WHO_AM_I 0x75 → 0x47 (TDK DS-000347).
 *   BMI270: CHIP_ID 0x00 → 0x24 (Bosch BST-BMI270-DS000); SPI needs priming read.
 */
#include "drivers/gyro.h"
#include "drivers/imu_orientation.h"
#include "drivers/sensor_calibration.h"
#include "board/board.h"
#include "board/measurement_frame.h"
#include "hal/hal.h"
#include "flight/arming.h"
#include "flight/config.h"
#include "flight/filter.h"
#include "sched/loop_rate.h"
#include "sched/scheduler.h"

#include <string.h>
#include <stdio.h>
#include <math.h>
static float g_acc[3], g_latest[3], g_filter[3];
/* Manual gyro notches (2 x 3 axes), in series after the soft gyro LPF. */
static filter_notch_bank_t g_notch;
/* Optional post-filter after the notches (RPM filter, registered at init). */
static gyro_post_filter_fn g_post_filter;
static void gyro_notch_refresh(void);
/* Gyro sample period (safety S1: the chain runs on every gyro sample). Until
 * the first loop_filter() call: the scheduler's fallback gyro period. */
static float g_filter_dt = 1.f / (float)SCHEDULER_DEFAULT_GYRO_HZ;
static sensor_calibration_t g_cal;
static uint8_t g_sensor_id;
static bool g_manual;
static uint32_t g_client_ms;
static gyro_diagnostics_t g_diag;

typedef enum {
    GYRO_CHIP_NONE = 0,
    GYRO_CHIP_MPU6K,
    GYRO_CHIP_ICM42688,
    GYRO_CHIP_BMI270
} gyro_chip_kind_t;

static bool g_healthy;
static hal_spi_bus_t *g_spi;
static hal_pin_t g_cs;
static const char *g_bind = "unbound";
static gyro_chip_kind_t g_kind;
static float g_dps_per_lsb = 1.f / 16.4f; /* ±2000 dps common scale */

/* Gyro sanity state (see gyro.h). */
static gyro_health_t g_health;
static uint64_t g_sat_count;
static bool g_stuck_window;
static int16_t g_stuck_raw[3];
static uint32_t g_stuck_since_ms;
static bool g_health_polled;
static uint32_t g_health_last_ms;
static unsigned g_health_step;
/* F7: consecutive failed SPI sample reads (a clean read resets it). Below
 * GYRO_SPI_FAIL_LATCH_READS the last good sample is reused and the gyro stays
 * healthy, so a transient glitch neither latches nor disarms. At the limit the
 * gyro latches unhealthy until reboot (existing invalid-gyro disarm path). */
static unsigned g_spi_fail_run;
static bool g_have_latest;
static bool gyro_spi_read_failed(float dps[3])
{
    if (g_spi_fail_run < GYRO_SPI_FAIL_LATCH_READS) g_spi_fail_run++;
    if (g_spi_fail_run >= GYRO_SPI_FAIL_LATCH_READS) {
        g_healthy = false;
        arming_set_gyro_healthy(false);
        return false;
    }
    if (!g_have_latest) {
        return false; /* no good sample yet to reuse; existing invalid-sample path */
    }
    memcpy(dps, g_latest, sizeof(g_latest)); /* ride through: reuse last good sample */
    return true;
}

#if BOBFLIGHT_HOST
static bool g_host_inject;
static float g_host_dps[3];
#endif

/* Invensense SPI: address bit7 = read. */
static bool gyro_spi_read_regs(uint8_t start_reg, uint8_t *dst, size_t n)
{
    uint8_t tx[16];
    uint8_t rx[16];
    size_t i;
    if (!g_spi || !dst || n == 0 || n + 1u > sizeof(tx)) {
        return false;
    }
    memset(tx, 0, n + 1u);
    tx[0] = (uint8_t)(start_reg | 0x80u);
    if (!hal_spi_transfer(g_spi, g_cs, tx, rx, n + 1u)) {
        return false;
    }
    for (i = 0; i < n; i++) {
        dst[i] = rx[i + 1u];
    }
    return true;
}

static bool gyro_spi_write_reg(uint8_t reg, uint8_t val)
{
    uint8_t tx[2];
    uint8_t rx[2];
    if (!g_spi) {
        return false;
    }
    tx[0] = (uint8_t)(reg & 0x7Fu);
    tx[1] = val;
    return hal_spi_transfer(g_spi, g_cs, tx, rx, 2);
}

/* BMI270 SPI: after address, one dummy clocked byte then payload (datasheet SPI). */
static bool bmi_spi_read_regs(uint8_t start_reg, uint8_t *dst, size_t n)
{
    uint8_t tx[17];
    uint8_t rx[17];
    size_t i;
    if (!g_spi || !dst || n == 0 || n + 2u > sizeof(tx)) {
        return false;
    }
    memset(tx, 0, n + 2u);
    tx[0] = (uint8_t)(start_reg | 0x80u);
    if (!hal_spi_transfer(g_spi, g_cs, tx, rx, n + 2u)) {
        return false;
    }
    for (i = 0; i < n; i++) {
        dst[i] = rx[i + 2u];
    }
    return true;
}

static uint8_t gyro_whoami_inv(void)
{
    uint8_t id = 0;
    if (!gyro_spi_read_regs(0x75u, &id, 1)) {
        return 0;
    }
    g_sensor_id=id;
    return id;
}

static uint8_t gyro_chipid_bmi(void)
{
    uint8_t id = 0;
    uint8_t discard = 0;
    /* Priming read switches interface from I2C default to SPI (Bosch DS). */
    (void)bmi_spi_read_regs(0x00u, &discard, 1);
    if (!bmi_spi_read_regs(0x00u, &id, 1)) {
        return 0;
    }
    g_sensor_id=id;
    return id;
}

/* MPU6000 register map (RM-MPU-6000A-00): CONFIG 0x1A DLPF_CFG sets the gyro
 * output rate: 8 kHz when DLPF_CFG = 0 (gyro bandwidth 256 Hz), 1 kHz with the
 * DLPF enabled (DLPF_CFG = 3: 42 Hz). SMPLRT_DIV 0x19 = 0 keeps that rate.
 * Product spec (PS-MPU-6000A-00) SPI clock: 1 MHz for all register access,
 * 20 MHz for reading sensor and interrupt registers only. */
#define MPU6K_DLPF_8K 0u
#define MPU6K_DLPF_1K 3u
#define MPU6K_SPI_SENSOR_READ_MAX_HZ 20000000u
#define MPU6K_SPI_REGISTER_MAX_HZ 1000000u
static bool configure_mpu6k(bool fast)
{
    const uint8_t dlpf = fast ? MPU6K_DLPF_8K : MPU6K_DLPF_1K;
    g_diag.chip="MPU6K-class";
    if(!gyro_spi_write_reg(0x6B,0x80))return false;
    hal_delay_ms(100);
    if(!gyro_spi_write_reg(0x68,0x07))return false;
    hal_delay_ms(100);
    if(!gyro_spi_write_reg(0x6B,0x01) || !gyro_spi_write_reg(0x6C,0) ||
       !gyro_spi_write_reg(0x6A,0x10) || !gyro_spi_write_reg(0x19,0) ||
       !gyro_spi_write_reg(0x1A,dlpf) || !gyro_spi_write_reg(0x1B,0x18) ||
       !gyro_spi_write_reg(0x1C,0x10) || !gyro_spi_write_reg(0x38,1))return false;
    hal_delay_ms(20);
    uint8_t pwr, divider, filter;
    g_diag.gyro_config = g_diag.accel_config = 0xff;
    if(!gyro_spi_read_regs(0x1B,&g_diag.gyro_config,1) ||
       !gyro_spi_read_regs(0x1C,&g_diag.accel_config,1) ||
       !gyro_spi_read_regs(0x6B,&pwr,1) ||
       !gyro_spi_read_regs(0x19,&divider,1) ||
       !gyro_spi_read_regs(0x1A,&filter,1))return false;
    if(g_diag.gyro_config!=0x18 || g_diag.accel_config!=0x10 ||
       pwr!=0x01 || divider!=0 || filter!=dlpf)return false;
    g_diag.config_ok=true;
    g_diag.odr_hz = fast ? 8000u : 1000u;
    /* All configuration writes are done; sample reads touch only INT_STATUS
     * and sensor output registers, which the part allows up to 20 MHz. */
    if(fast)g_diag.spi_read_hz=hal_spi_set_hz(g_spi,MPU6K_SPI_SENSOR_READ_MAX_HZ);
    g_dps_per_lsb=1.f/16.4f;
    return true;
}

/* Persisted loop_rate_hz applied at boot (app/init.c, after persist_load):
 * 1000 -> DLPF_CFG 3 (1 kHz ODR), 4000/8000 -> DLPF_CFG 0 (8 kHz ODR, reads
 * re-clocked to <= 20 MHz). Only the MPU6000 on the 8 kHz-capable board
 * switches; the CONFIG write always happens at the <= 1 MHz register clock.
 * On failure config_ok drops and odr_hz reads 0, so the loop-rate policy
 * falls back to 1000 / 1 (gyro-odr-below-8k) and reports it. */
bool gyro_select_output_rate(bool fast)
{
    if (g_kind != GYRO_CHIP_MPU6K || !g_spi || !g_diag.config_ok) return false;
    fast = fast && loop_rate_board_fast(board_get());
    const uint32_t want_odr = fast ? 8000u : 1000u;
    if (g_diag.odr_hz == want_odr) return true;
    const uint8_t dlpf = fast ? MPU6K_DLPF_8K : MPU6K_DLPF_1K;
    uint8_t filter = 0xffu;
    g_diag.spi_read_hz = hal_spi_set_hz(g_spi, MPU6K_SPI_REGISTER_MAX_HZ);
    if (!g_diag.spi_read_hz || !gyro_spi_write_reg(0x1A, dlpf) ||
        !gyro_spi_read_regs(0x1A, &filter, 1) || filter != dlpf) {
        g_diag.config_ok = false;
        g_diag.odr_hz = 0u;
        return false;
    }
    g_diag.odr_hz = want_odr;
    if (fast) g_diag.spi_read_hz = hal_spi_set_hz(g_spi, MPU6K_SPI_SENSOR_READ_MAX_HZ);
    return true;
}

static bool configure_icm42688(void)
{
    /* Soft reset DEVICE_CONFIG; then LN gyro+accel; GYRO_CONFIG0 ±2000/1kHz. */
    (void)gyro_spi_write_reg(0x11u, 0x01u);
    hal_delay_ms(2);
    if (!gyro_spi_write_reg(0x4Eu, 0x0Fu)) {
        return false;
    }
    if (!gyro_spi_write_reg(0x4Fu, 0x06u)) {
        return false;
    }
    g_diag.odr_hz = 1000u; /* GYRO_CONFIG0 ODR field 0x6 = 1 kHz */
    g_dps_per_lsb = 1.f / 16.4f;
    return true;
}

static bool configure_bmi270(void)
{
    /*
     * Full BMI270 needs config-file load (deferred). Soft-reset + CMD path
     * only; sample may stay quiet until Hardware lands config blob.
     */
    if (!gyro_spi_write_reg(0x7Eu, 0xB6u)) {
        return false;
    }
    hal_delay_ms(2);
    g_dps_per_lsb = 1.f / 16.4f;
    return true;
}

static bool probe_and_configure(const char *chip_str)
{
    uint8_t id;
    const bool fast = loop_rate_board_fast(board_get());
    g_kind = GYRO_CHIP_NONE;
#if defined(BOBFLIGHT_TARGET_MCU_STM32F722)
    /* Initial target intentionally supports the MPU6000 revision only.
     * Other TMOTORF7V2 revisions must not silently use another driver's setup. */
    id=gyro_whoami_inv();
    if(id!=0x68u)return false;
    g_kind=GYRO_CHIP_MPU6K;
    return configure_mpu6k(fast);
#endif

    /* MULTI / unknown: try public IDs in order MPU → ICM → BMI. */
    if (!chip_str || chip_str[0] == '\0' ||
        strcmp(chip_str, "none") == 0 ||
        strstr(chip_str, "MULTI") != NULL) {
        id = gyro_whoami_inv();
        if (id == 0x68u || id == 0x70u || id == 0x71u) {
            g_kind = GYRO_CHIP_MPU6K;
            return configure_mpu6k(fast);
        }
        if (id == 0x47u) {
            g_kind = GYRO_CHIP_ICM42688;
            return configure_icm42688();
        }
        id = gyro_chipid_bmi();
        if (id == 0x24u) {
            g_kind = GYRO_CHIP_BMI270;
            return configure_bmi270();
        }
        return false;
    }

    if (strstr(chip_str, "MPU") != NULL || strstr(chip_str, "ICM206") != NULL) {
        id = gyro_whoami_inv();
        if (id == 0x68u || id == 0x70u || id == 0x71u) {
            g_kind = GYRO_CHIP_MPU6K;
            return configure_mpu6k(fast);
        }
        return false;
    }
    if (strstr(chip_str, "ICM42688") != NULL || strstr(chip_str, "ICM-42688") != NULL) {
        id = gyro_whoami_inv();
        if (id == 0x47u) {
            g_kind = GYRO_CHIP_ICM42688;
            return configure_icm42688();
        }
        return false;
    }
    if (strstr(chip_str, "BMI270") != NULL) {
        id = gyro_chipid_bmi();
        if (id == 0x24u) {
            g_kind = GYRO_CHIP_BMI270;
            return configure_bmi270();
        }
        return false;
    }

    /* Fallback probe for any other chip string. */
    id = gyro_whoami_inv();
    if (id == 0x68u || id == 0x70u || id == 0x71u) {
        g_kind = GYRO_CHIP_MPU6K;
        return configure_mpu6k(fast);
    }
    if (id == 0x47u) {
        g_kind = GYRO_CHIP_ICM42688;
        return configure_icm42688();
    }
    id = gyro_chipid_bmi();
    if (id == 0x24u) {
        g_kind = GYRO_CHIP_BMI270;
        return configure_bmi270();
    }
    return false;
}

static int16_t be16(const uint8_t *p)
{
    return (int16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static int16_t le16(const uint8_t *p)
{
    return (int16_t)(((uint16_t)p[1] << 8) | (uint16_t)p[0]);
}

/* Latch the first fault until reboot and take the existing invalid-gyro path. */
static void gyro_health_fault(gyro_health_t why)
{
    if (g_health == GYRO_HEALTH_OK) g_health = why;
    g_healthy = false;
    arming_set_gyro_healthy(false);
}

/* Every fresh raw sample: count saturation; stuck check only while armed. */
static void gyro_health_raw(int16_t x, int16_t y, int16_t z)
{
    const int16_t r[3] = {x, y, z};
    bool sat = false;
    for (unsigned i = 0; i < 3u; i++) sat = sat || r[i] == INT16_MAX || r[i] == INT16_MIN;
    if (sat) g_sat_count++;
    if (arming_state() != ARM_ARMED) {
        g_stuck_window = false;
        return;
    }
    const uint32_t now = hal_millis();
    if (!g_stuck_window || memcmp(r, g_stuck_raw, sizeof r) != 0) {
        memcpy(g_stuck_raw, r, sizeof r);
        g_stuck_since_ms = now;
        g_stuck_window = true;
        return;
    }
    if ((uint32_t)(now - g_stuck_since_ms) > GYRO_STUCK_MS) gyro_health_fault(GYRO_HEALTH_STUCK);
}

gyro_health_t gyro_health(void) { return g_health; }
uint64_t gyro_sat_count(void) { return g_sat_count; }
const char *gyro_health_name(gyro_health_t health)
{
    switch (health) {
    case GYRO_HEALTH_OK: return "ok";
    case GYRO_HEALTH_STUCK: return "stuck";
    case GYRO_HEALTH_WHOAMI_MISMATCH: return "whoami-mismatch";
    case GYRO_HEALTH_CONFIG_LOST: return "config-lost";
    default: return "config-lost";
    }
}

/* MPU6000 configuration registers are read at the <= 1 MHz register clock even
 * when sensor reads run at 20 MHz (PS-MPU-6000A-00); one 2-byte transfer. */
static bool mpu6k_read_config_reg(uint8_t reg, uint8_t *val)
{
    const bool fast = g_diag.spi_read_hz > MPU6K_SPI_REGISTER_MAX_HZ;
    if (fast && !hal_spi_set_hz(g_spi, MPU6K_SPI_REGISTER_MAX_HZ)) return false;
    const bool ok = gyro_spi_read_regs(reg, val, 1);
    if (fast) {
        g_diag.spi_read_hz = hal_spi_set_hz(g_spi, MPU6K_SPI_SENSOR_READ_MAX_HZ);
        if (!g_diag.spi_read_hz) return false;
    }
    return ok;
}

void gyro_health_poll(uint32_t budget_us)
{
    if (!g_healthy || !g_spi || g_kind == GYRO_CHIP_NONE) return; /* nothing bound, or already latched */
#if BOBFLIGHT_HOST
    if (g_host_inject) return;
#endif
    const uint32_t now = hal_millis();
    if (g_health_polled && (uint32_t)(now - g_health_last_ms) < GYRO_HEALTH_PERIOD_MS) return;
    if (budget_us < GYRO_HEALTH_MIN_BUDGET_US) return; /* retry on a later background pass */
    g_health_polled = true;
    g_health_last_ms = now;
    uint8_t v = 0;
    if (g_kind != GYRO_CHIP_MPU6K) {
        /* Chip ID only: these paths do not verify configuration readback at init. */
        const bool ok = g_kind == GYRO_CHIP_BMI270 ? bmi_spi_read_regs(0x00u, &v, 1) : gyro_spi_read_regs(0x75u, &v, 1);
        if (!ok || v != g_sensor_id) gyro_health_fault(GYRO_HEALTH_WHOAMI_MISMATCH);
        return;
    }
    /* MPU6000-class: WHO_AM_I, then each register gyro_init wrote and verified. */
    static const uint8_t regs[] = {0x75u, 0x6Bu, 0x19u, 0x1Au, 0x1Bu, 0x1Cu};
    const unsigned step = g_health_step % (unsigned)sizeof regs;
    g_health_step = (step + 1u) % (unsigned)sizeof regs;
    if (step != 0u && !g_diag.config_ok) return; /* no verified configuration to compare */
    const bool ok = mpu6k_read_config_reg(regs[step], &v);
    if (step == 0u) {
        if (!ok || v != g_sensor_id) gyro_health_fault(GYRO_HEALTH_WHOAMI_MISMATCH);
        return;
    }
    uint8_t want = 0;
    switch (regs[step]) {
    case 0x6Bu: want = 0x01u; break;                                              /* PWR_MGMT_1 */
    case 0x19u: want = 0x00u; break;                                              /* SMPLRT_DIV */
    case 0x1Au: want = g_diag.odr_hz == 8000u ? MPU6K_DLPF_8K : MPU6K_DLPF_1K; break; /* CONFIG */
    case 0x1Bu: want = 0x18u; break;                                              /* GYRO_CONFIG */
    default:    want = 0x10u; break;                                              /* ACCEL_CONFIG */
    }
    if (!ok || v != want) gyro_health_fault(GYRO_HEALTH_CONFIG_LOST);
}

/* uint64 in decimal without relying on printf %llu (newlib-nano). */
static void u64_dec(char out[21], uint64_t v)
{
    char tmp[21];
    unsigned n = 0;
    do { tmp[n++] = (char)('0' + (unsigned)(v % 10u)); v /= 10u; } while (v);
    for (unsigned i = 0; i < n; i++) out[i] = tmp[n - 1u - i];
    out[n] = '\0';
}

int gyro_status_lines(char *buf, unsigned len)
{
    char sat[21];
    u64_dec(sat, g_sat_count);
    const bool ok = g_healthy && g_health == GYRO_HEALTH_OK;
    const int n = snprintf(buf, len, "gyro_ok: %s\r\ngyro_health: %s\r\ngyro_sat_count: %s\r\n",
                           ok ? "yes" : "no", gyro_health_name(g_health), sat);
    return (n < 0 || (unsigned)n >= len) ? -1 : n;
}

static imu_orientation_t g_orientation = IMU_CW0;
static bool px_frame;

void gyro_init(void)
{
    px_frame = false;
    g_orientation = IMU_CW0;
    g_spi_fail_run = 0;
    g_have_latest = false;
    const board_t *b = board_get();
    memset(&g_diag,0,sizeof(g_diag));
    g_diag.chip="unavailable";
    g_diag.gyro_config=g_diag.accel_config=0xff;
    sc_init(&g_cal);g_manual=false;g_sensor_id=0;
    gyro_begin_calibration();
    memset(g_acc,0,sizeof(g_acc));
    memset(g_latest,0,sizeof(g_latest));
    memset(g_filter,0,sizeof(g_filter));
    /* Notch coefficients at init (from the current settings and filter dt). */
    filter_notch_bank_init(&g_notch);
    gyro_notch_refresh();
    g_spi = NULL;
    g_cs = HAL_PIN_INVALID;
    g_healthy = false;
    g_health = GYRO_HEALTH_OK;
    g_sat_count = 0;
    g_stuck_window = false;
    g_health_polled = false;
    g_health_step = 0;
    g_kind = GYRO_CHIP_NONE;
    g_bind = "unbound";
#if BOBFLIGHT_HOST
    g_host_inject = false;
    g_host_dps[0] = g_host_dps[1] = g_host_dps[2] = 0.f;
#endif

    if (!b || !board_pins_live()) {
        g_bind = b && b->is_dummy ? "dummy" : "unbound";
        arming_set_gyro_healthy(false);
        return;
    }
    const char *alignment = b->gyro_align;
#if BOBFLIGHT_HOST
    /* Existing host-only sensor fixtures omit the physical mounting field. */
    if (!alignment[0]) alignment = "CW0_DEG";
#endif
    if (!imu_orientation_parse(alignment, &g_orientation)) {
        g_bind = "bad-alignment";
        arming_set_gyro_healthy(false);
        return;
    }
    if (!hal_pin_valid(b->gyro_cs_pin)) {
        g_bind = "no-cs";
        arming_set_gyro_healthy(false);
        return;
    }
    if (b->gyro_spi_bus == 0) {
        g_bind = "no-spi";
        arming_set_gyro_healthy(false);
        return;
    }

    g_spi = hal_spi_open(b->gyro_spi_bus);
    g_cs = b->gyro_cs_pin;
    if (!g_spi) {
        g_bind = "no-spi";
        arming_set_gyro_healthy(false);
        return;
    }

    if (hal_pin_valid(b->gyro_exti_pin) && board_mmio_permitted()) {
        (void)hal_exti_attach(b->gyro_exti_pin, NULL, NULL);
    }

    if (probe_and_configure(b->gyro_chip)) {
        if (board_frame3_tag(b)) {
            if (b->is_dummy || strcmp(b->gyro_chip, "MPU6000") ||
                b->gyro_spi_bus != 1 || b->gyro_cs_pin != HAL_PIN_PACK(1, 2) ||
                g_kind != GYRO_CHIP_MPU6K || g_sensor_id != 0x68 ||
                !g_diag.config_ok || g_orientation != IMU_CW180_FLIP) {
                g_bind = "px-frame-mismatch";
                arming_set_gyro_healthy(false);
                return;
            }
            px_frame = true;
        }
        g_diag.chip=g_kind==GYRO_CHIP_MPU6K ? "MPU6K-class" :
                    g_kind==GYRO_CHIP_ICM42688 ? "ICM42688-calibration-unsupported" : "BMI270-calibration-unsupported";
        g_healthy = true;
        g_bind = "ok";
        arming_set_gyro_healthy(true);
        return;
    }

    /* Host SPI zeros → WHOAMI fail-closed. Keep CLI contract labels. */
    g_healthy = false;
    g_bind = b->ir_bf_derived ? "bf-derived" : "unbound";
    arming_set_gyro_healthy(false);
}

bool gyro_sample(float dps[3])
{
    uint8_t raw[14];
    int16_t x, y, z;

    if (dps) {
        dps[0] = dps[1] = dps[2] = 0.f;
    }
#if BOBFLIGHT_HOST
    if (g_host_inject) {
        if (!g_healthy || !dps) {
            return false;
        }
        dps[0] = g_host_dps[0];
        dps[1] = g_host_dps[1];
        dps[2] = g_host_dps[2];
        return true;
    }
#endif
    if (!g_healthy || !g_spi || !dps) {
        return false;
    }

    switch (g_kind) {
    case GYRO_CHIP_MPU6K: {
        /* Count only fresh hardware samples, not repeated reads of output regs.
         * INT_STATUS.DATA_RDY (MPU register map RM-MPU-6000A-00, 0x3A). */
        uint8_t ready=0;
        if(!gyro_spi_read_regs(0x3A,&ready,1)) {
            return gyro_spi_read_failed(dps); /* F7: transient unless sustained */
        }
        if(!(ready & 1u)) {
            if(g_diag.sample_seq && (uint32_t)(hal_millis()-g_diag.sample_ms)<=20u) {
                memcpy(dps,g_latest,sizeof(g_latest)); return true;
            }
            return false;
        }
        /* GYRO_XOUT_H @ 0x43 — big-endian. */
        if (!gyro_spi_read_regs(0x3Bu, raw, 14)) {
            return gyro_spi_read_failed(dps); /* F7: transient unless sustained */
        }
        memcpy(g_diag.accel_register_bytes,raw,6);
        for(unsigned axis=0;axis<3;axis++) {
            g_diag.accel_counts[axis]=be16(raw+axis*2u);
            g_acc[axis]=(float)g_diag.accel_counts[axis]/4096.f;
        }
        x=be16(raw+8); y=be16(raw+10); z=be16(raw+12);
        break;
    }
    case GYRO_CHIP_ICM42688:
        /* GYRO_DATA_X1 @ 0x25 — big-endian. */
        if (!gyro_spi_read_regs(0x25u, raw, 6)) {
            return gyro_spi_read_failed(dps); /* F7 */
        }
        x = be16(&raw[0]);
        y = be16(&raw[2]);
        z = be16(&raw[4]);
        break;
    case GYRO_CHIP_BMI270:
        /* DATA_8..DATA_13 (0x0C) gyr — little-endian. */
        if (!bmi_spi_read_regs(0x0Cu, raw, 6)) {
            return gyro_spi_read_failed(dps); /* F7 */
        }
        x = le16(&raw[0]);
        y = le16(&raw[2]);
        z = le16(&raw[4]);
        break;
    default:
        return false;
    }

    g_spi_fail_run = 0; /* clean SPI read ends a transient error run */
    gyro_health_raw(x, y, z);
    if (!g_healthy) {
        dps[0] = dps[1] = dps[2] = 0.f;
        return false; /* just latched (stuck): the existing invalid-gyro path */
    }
    dps[0] = (float)x * g_dps_per_lsb;
    dps[1] = (float)y * g_dps_per_lsb;
    dps[2] = (float)z * g_dps_per_lsb;
    if (!imu_orientation_apply(g_orientation, dps) ||
        !imu_orientation_apply(g_orientation, g_acc)) {
        g_healthy = false;
        memset(dps, 0, 3 * sizeof(*dps));
        arming_set_gyro_healthy(false);
        return false;
    }
    if (px_frame) {
        /* PX MPU6000: factory FLU to FRD rates and negative FRD specific
         * force (down at rest). Apply once before mounting and calibration. */
        dps[1] = -dps[1];
        dps[2] = -dps[2];
        g_acc[0] = -g_acc[0];
    }
    config_board_alignment_apply(dps);
    config_board_alignment_apply(g_acc);
    if(g_kind==GYRO_CHIP_MPU6K) {
        memcpy(g_diag.raw_acc_g,g_acc,sizeof(g_acc));
        g_diag.sample_ms=hal_millis();
        ++g_diag.sample_seq;
        if(!g_diag.sample_seq) ++g_diag.sample_seq; /* zero means no sample */
    }
    if(g_kind==GYRO_CHIP_MPU6K) {
        sc_feed(&g_cal,dps,g_diag.raw_acc_g,g_diag.sample_ms);
        sc_correct_accel(&g_cal,g_diag.raw_acc_g,g_acc);
    }
    for(unsigned i=0;i<3;i++){dps[i]-=g_cal.gyro_bias[i];g_latest[i]=dps[i];}
    g_have_latest = true;
    return true;
}

bool gyro_is_healthy(void)
{
    return g_healthy;
}

const char *gyro_bind_state(void)
{
    return g_bind;
}

void gyro_filter_set_dt(float dt)
{
    if (dt > 0.f && dt < 0.02f) {
        g_filter_dt = dt;
    }
}

float gyro_filter_sample_hz(void)
{
    return 1.f / g_filter_dt;
}

float gyro_filter_dt(void)
{
    return g_filter_dt;
}

/* Recompute notch coefficients when a notch setting or the filter dt (gyro
 * sample period from the scheduler) changed; otherwise a handful of compares. The
 * settings are never modified here: an invalid/above-nyquist notch is only
 * disabled at runtime and reported. Cooperative scheduler: the CLI and the
 * PID cascade never preempt each other, so the CLI may refresh too. */
static void gyro_notch_refresh(void)
{
    const bf_config_t *cfg = config_get();
    const float center[FILTER_NOTCH_COUNT] = {cfg ? cfg->gyro_notch1_hz : 0.f, cfg ? cfg->gyro_notch2_hz : 0.f};
    const float cutoff[FILTER_NOTCH_COUNT] = {cfg ? cfg->gyro_notch1_cutoff_hz : 0.f, cfg ? cfg->gyro_notch2_cutoff_hz : 0.f};
    (void)filter_notch_bank_update(&g_notch, center, cutoff, g_filter_dt);
}

bool gyro_notch_status(unsigned idx, bool *active, const char **reason)
{
    if (idx < 1u || idx > FILTER_NOTCH_COUNT) {
        return false;
    }
    gyro_notch_refresh();
    const filter_notch_reason_t r = g_notch.reason[idx - 1u];
    if (active) *active = r == FILTER_NOTCH_OK;
    if (reason) *reason = filter_notch_reason_name(r);
    return true;
}

bool gyro_notch_active_snapshot(unsigned idx)
{
    return idx >= 1u && idx <= FILTER_NOTCH_COUNT && g_notch.configured &&
           g_notch.reason[idx - 1u] == FILTER_NOTCH_OK;
}

uint32_t gyro_notch_recomputes(void)
{
    return g_notch.recomputes;
}

void gyro_filter(const float in_dps[3], float out_dps[3])
{
    if (!in_dps || !out_dps) {
        return;
    }
    /* Same point in the chain for both: LPF, then the notches in series,
     * then the registered post-filter (RPM notches).
     * Coefficients follow the loop rate (g_filter_dt) and the settings. */
    gyro_notch_refresh();
#if BOBFLIGHT_HOST && !BOBFLIGHT_HOST_GYRO_CHAIN
    /* Host inject/cascade tests expect bit-exact passthrough (the notch DSP
     * and RPM DSP are covered by the filter_notch / rpm_filter host tests).
     * BOBFLIGHT_HOST_GYRO_CHAIN=1 (test gyro_post_filter_chain only) runs
     * the target chain below on the host. */
    memcpy(out_dps, in_dps, 3 * sizeof(float));
#else
    {
        const bf_config_t *cfg = config_get();
        const float fc = cfg ? cfg->gyro_lpf_hz : 320.f;
        filter_gyro_chain_step(g_filter, &g_notch, fc, g_filter_dt, in_dps, out_dps);
        if (g_post_filter) g_post_filter(out_dps, g_filter_dt);
    }
#endif
}

void gyro_set_post_filter(gyro_post_filter_fn fn)
{
    g_post_filter = fn;
}

#if BOBFLIGHT_HOST
void gyro_host_set_sat_count(uint64_t count) { g_sat_count = count; }

void gyro_host_inject_dps(const float dps[3], bool healthy)
{
    g_host_inject = true;
    g_healthy = healthy;
    if (dps) {
        g_host_dps[0] = dps[0];
        g_host_dps[1] = dps[1];
        g_host_dps[2] = dps[2];
    } else {
        g_host_dps[0] = g_host_dps[1] = g_host_dps[2] = 0.f;
    }
    arming_set_gyro_healthy(healthy);
}
#endif

/* Gyro-only readiness for rate (Acro) control: calibrated, healthy, live samples.
 * Deliberately excludes accelerometer qualification. */
bool gyro_rate_ready(void) {
#if BOBFLIGHT_ACCEL_BENCH_RELAXED
    return false;
#else
    if(!gyro_calibrated() || !g_healthy || !g_diag.config_ok ||
       !g_diag.sample_seq || (uint32_t)(hal_millis()-g_diag.sample_ms)>100u)return false;
    for(unsigned i=0;i<3;i++){if(!isfinite(g_latest[i]))return false;}
    return true;
#endif
}

void gyro_begin_calibration(void){sc_begin_gyro(&g_cal,hal_millis());}
bool gyro_calibrated(void){return g_cal.gyro_valid && g_cal.mode!=SC_GYRO && !g_manual;}
bool gyro_flight_ready(void) {
    /* W4-005 (owner decision 2026-12-31 UTC): the relaxed host-test policy uses
     * the same accel-norm readiness check as every other build. */
    if(!gyro_calibrated() || !g_cal.accel_valid || !g_healthy || !g_diag.config_ok ||
       !g_diag.sample_seq || (uint32_t)(hal_millis()-g_diag.sample_ms)>100u)return false;
    float norm=0.f;
    for(unsigned i=0;i<3;i++){if(!isfinite(g_acc[i]))return false;norm+=g_acc[i]*g_acc[i];}
    return norm>=0.81f && norm<=1.21f;
}
const float *gyro_accel_g(void){return g_acc;}
const float *gyro_latest_dps(void){return g_latest;}
const gyro_diagnostics_t *gyro_diagnostics(void){return &g_diag;}
static bool manual_sensor_ready(void) {
    return !config_board_alignment_pending() && g_healthy && g_diag.config_ok && g_diag.sample_seq &&
        (uint32_t)(hal_millis()-g_diag.sample_ms)<=100u &&
        arming_state()!=ARM_ARMED && hal_usb_cdc_connected();
}
void gyro_calibration_tick(void) {
    uint32_t now=hal_millis();sc_tick(&g_cal,now);
    if(g_manual) {
        if(g_cal.mode==SC_COMPLETE || g_cal.mode==SC_ERROR || g_cal.mode==SC_IDLE)g_manual=false;
        else if(!manual_sensor_ready() || (uint32_t)(now-g_client_ms)>2000u) {
            sc_cancel(&g_cal,"cancelled-unsafe-stale-or-session-expired");g_manual=false;
        }
    }
}
void gyro_calibration_touch(void){g_client_ms=hal_millis();}
bool gyro_manual_calibration_active(void){return g_manual;}
bool gyro_start_manual_calibration(void) {
    if(g_manual || !manual_sensor_ready())return false;
    sc_begin_gyro(&g_cal,hal_millis());g_manual=true;gyro_calibration_touch();return true;
}
bool gyro_start_accel_level_calibration(void) {
    if(g_manual || !manual_sensor_ready() || g_kind!=GYRO_CHIP_MPU6K ||
       !g_cal.gyro_valid || g_cal.mode==SC_GYRO)return false;
    sc_begin_accel_level(&g_cal,hal_millis());g_manual=true;gyro_calibration_touch();return true;
}
bool gyro_start_accel_calibration(void) {
    if(g_manual || !manual_sensor_ready())return false;
    sc_begin_accel(&g_cal,hal_millis());g_manual=true;gyro_calibration_touch();return true;
}
bool gyro_capture_accel_face(unsigned face) {
    if(!g_manual || !manual_sensor_ready())return false;
    bool ok=sc_capture_face(&g_cal,face,hal_millis());if(ok)gyro_calibration_touch();return ok;
}
bool gyro_apply_accel_calibration(void) {
    if(!g_manual || !manual_sensor_ready())return false;
    bool ok=sc_apply_accel(&g_cal);if(ok){g_manual=false;sc_correct_accel(&g_cal,g_diag.raw_acc_g,g_acc);}return ok;
}
void gyro_cancel_manual_calibration(void){sc_cancel(&g_cal,"cancelled");g_manual=false;}
void gyro_calibration_info(gyro_calibration_info_t *info) {
    if(!info)return;
    info->apply_detail=g_cal.apply_detail;
    float bias2=0.f;for(unsigned i=0;i<3;i++)bias2+=g_cal.accel_bias[i]*g_cal.accel_bias[i];
    if(g_cal.accel_valid&&bias2>0.01f&&!g_cal.apply_detail[0])info->apply_detail="Applied/restored accelerometer correction has a large offset; calibration storage is not flight qualification.";
    info->gyro_bias_valid=g_cal.gyro_valid;
    info->candidate_valid=g_cal.candidate_valid;
    memcpy(info->candidate_bias,g_cal.candidate_bias,sizeof(info->candidate_bias));
    memcpy(info->candidate_scale,g_cal.candidate_scale,sizeof(info->candidate_scale));
    memcpy(info->face_mean,g_cal.face_mean,sizeof(info->face_mean));
    info->state=sc_state_name(&g_cal);info->reason=g_cal.reason;
    info->samples=g_cal.samples;info->required=sc_required(&g_cal);
    info->faces=g_cal.faces;info->face=g_cal.face;info->accel_valid=g_cal.accel_valid;
    memcpy(info->gyro_bias,g_cal.gyro_bias,sizeof(info->gyro_bias));
    memcpy(info->accel_bias,g_cal.accel_bias,sizeof(info->accel_bias));
    memcpy(info->accel_scale,g_cal.accel_scale,sizeof(info->accel_scale));
}

/* Bind persisted correction to the detected sensor ID, configured range and
 * versioned aligned-frame correction model. No gyro bias, readiness flags or
 * calibration session is restored. */
static uint32_t gyro_accel_binding_for_model(uint32_t model) {
 if(!g_healthy||!g_diag.config_ok||g_kind!=GYRO_CHIP_MPU6K)return 0;
 const board_t *b=board_get();if(!b)return 0;
 uint32_t h=2166136261u;
 /* Coefficients are in aligned axes; a target alignment change invalidates them. */
 for(const unsigned char *p=(const unsigned char*)b->gyro_align;*p;p++)h=(h^*p)*16777619u;
 uint32_t resource[2]={b->gyro_spi_bus,(uint32_t)b->gyro_cs_pin};
 for(unsigned i=0;i<2;i++)for(unsigned shift=0;shift<32;shift+=8)h=(h^((resource[i]>>shift)&255u))*16777619u;
 h=(h^model)*16777619u;h=(h^g_sensor_id)*16777619u;h=(h^g_diag.accel_config)*16777619u;
 return h;
}
static bool gyro_has_new_orientation_model(void) {
 return g_orientation==IMU_CW90||g_orientation==IMU_CW180;
}
uint32_t gyro_accel_calibration_binding(void) {
 /* Model 3 coefficients are in the corrected PX measurement frame. */
 if(px_frame)return gyro_accel_binding_for_model(3u);
 /* Preserve existing CW0/CW270 bindings. Old CW90/CW180 meant identity. */
 return gyro_accel_binding_for_model(gyro_has_new_orientation_model()?2u:1u);
}
bool gyro_accel_legacy_orientation_valid(const float bias[3],const float scale[3],uint32_t binding) {
 /* Migration eligibility only: these coefficients MUST NOT be applied. */
 return !BOBFLIGHT_ACCEL_BENCH_RELAXED && gyro_has_new_orientation_model() &&
        binding && binding==gyro_accel_binding_for_model(1u) &&
        sc_accel_coefficients_valid(bias,scale);
}
bool gyro_accel_restore_valid(const float bias[3],const float scale[3],uint32_t binding) {
 return !BOBFLIGHT_ACCEL_BENCH_RELAXED && binding && binding==gyro_accel_calibration_binding() && sc_accel_coefficients_valid(bias,scale);
}
void gyro_restore_accel_calibration(const float bias[3],const float scale[3],bool valid) {
 /* Only persist_load calls after complete payload validation and safe-state checks. */
 memcpy(g_cal.accel_bias,bias,sizeof(g_cal.accel_bias));
 memcpy(g_cal.accel_scale,scale,sizeof(g_cal.accel_scale));g_cal.accel_valid=valid;
 /* Do not mark gyro complete or create fake captured faces. gyro startup continues. */
 sc_correct_accel(&g_cal,g_diag.raw_acc_g,g_acc);
}
