/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Abstract HAL — buses and peripherals only. No board pins here.
 * Pin numbers arrive as opaque handles from board_t / IR codegen.
 */
#ifndef BOBFLIGHT_HAL_H
#define BOBFLIGHT_HAL_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef uint16_t hal_pin_t;
#define HAL_PIN_INVALID ((hal_pin_t)0xFFFFu)

/* MCU-generic pack: port 0=A .. 10=K, pin 0..15.
 * Drivers never call HAL_PIN_PACK with literals — IR / board_t only. */
#define HAL_PIN_PACK(port, num) \
    ((hal_pin_t)(((((unsigned)(port)) & 0x0Fu) << 4) | (((unsigned)(num)) & 0x0Fu)))
#define HAL_PIN_PORT(p) ((unsigned)(((p) >> 4) & 0x0Fu))
#define HAL_PIN_NUM(p)  ((unsigned)((p) & 0x0Fu))

static inline bool hal_pin_valid(hal_pin_t pin)
{
    return pin != HAL_PIN_INVALID;
}

/* ---- time / clock ---- */
/** Returns even on startup failure. Verified F722 startup reports an
 * unconfirmed source as 0 Hz. Stop before time or peripheral init then. */
void hal_clock_init(uint32_t hse_mhz); /* 0 = host / HSI stub */
/** USB/SYSCLK source tag: "hse-pll" | "hsi-pll" | "hsi-raw" | "host" | "unknown". */
const char *hal_clock_usb_src(void);
void hal_time_init(void);
uint32_t hal_millis(void);
uint64_t hal_micros(void);
/** Clock metadata, not a hardware frequency measurement. Zero Hz = unknown/host. */
uint32_t hal_core_clock_hz(void);
bool hal_time_high_resolution(void);
const char *hal_time_source(void);
void hal_delay_ms(uint32_t ms);
void hal_power_adc_init(hal_pin_t voltage, hal_pin_t current);
bool hal_power_adc_poll(uint16_t *voltage, uint16_t *current);

/* ---- GPIO ---- */
typedef enum {
    HAL_GPIO_IN = 0,
    HAL_GPIO_OUT,
    HAL_GPIO_AF
} hal_gpio_mode_t;

typedef enum {
    HAL_GPIO_PULL_NONE = 0,
    HAL_GPIO_PULL_UP,
    HAL_GPIO_PULL_DOWN
} hal_gpio_pull_t;

typedef enum {
    HAL_GPIO_SPEED_LOW = 0,
    HAL_GPIO_SPEED_MED,
    HAL_GPIO_SPEED_HIGH,
    HAL_GPIO_SPEED_VERYHIGH
} hal_gpio_speed_t;

typedef struct {
    hal_gpio_mode_t  mode;
    hal_gpio_pull_t  pull;
    hal_gpio_speed_t speed;
    uint8_t          af; /* 0 if unused */
} hal_gpio_cfg_t;

void hal_gpio_init(hal_pin_t pin, hal_gpio_mode_t mode);
bool hal_gpio_configure(hal_pin_t pin, const hal_gpio_cfg_t *cfg);
void hal_gpio_write(hal_pin_t pin, bool high);
bool hal_gpio_read(hal_pin_t pin);

/* ---- SPI ---- */
typedef struct hal_spi_bus hal_spi_bus_t;

typedef struct {
    unsigned bus_index; /* 1..N from board IR */
    uint32_t hz;
    uint8_t  cpol;
    uint8_t  cpha;
    uint8_t  bits; /* 8 typical */
} hal_spi_cfg_t;

hal_spi_bus_t *hal_spi_open(unsigned bus_index);
hal_spi_bus_t *hal_spi_open_cfg(const hal_spi_cfg_t *cfg);
bool hal_spi_transfer(hal_spi_bus_t *bus, hal_pin_t cs,
                      const uint8_t *tx, uint8_t *rx, size_t len);
/** Re-clock an open, idle bus to the fastest rate <= max_hz. Returns the
 *  actual SCK rate in Hz, or 0 (bus unchanged) when not possible. */
uint32_t hal_spi_set_hz(hal_spi_bus_t *bus, uint32_t max_hz);

/* ---- UART ---- */
typedef struct hal_uart hal_uart_t;

typedef struct {
    unsigned  instance; /* 1..N; 0 invalid */
    uint32_t  baud;
    hal_pin_t rx;
    hal_pin_t tx;
} hal_uart_cfg_t;

hal_uart_t *hal_uart_open(unsigned instance, uint32_t baud);
hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *cfg);
size_t hal_uart_read(hal_uart_t *u, uint8_t *buf, size_t maxlen);
size_t hal_uart_write(hal_uart_t *u, const uint8_t *buf, size_t len);

/* ---- TIM + DMA (DShot path) ---- */
typedef struct hal_tim_dma hal_tim_dma_t;

typedef struct {
    unsigned  tim;     /* 1..N; 0 invalid */
    unsigned  channel; /* 1..4; 0 invalid */
    hal_pin_t pin;
    uint32_t  bit_hz;  /* e.g. 600000 for DShot600 */
} hal_tim_dma_cfg_t;

hal_tim_dma_t *hal_tim_dma_open(unsigned tim, unsigned channel);
hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *cfg);
bool hal_tim_dma_start_burst(hal_tim_dma_t *t, const uint16_t *words, size_t n);
/* F1: optional. True if the last failed start_burst only dropped the frame
 * because the previous burst was still running. Backends without it (weak
 * default in dshot.c) report false: every failure counts as a hard failure. */
bool hal_tim_dma_last_failure_busy(void);
/* F1: optional. Drive the motor outputs idle: disable the TX DMA streams and
 * the motor timers, clear the compare registers and load them (UG), and reset
 * the busy-drop/pending state. Backends without DMA (weak default in dshot.c)
 * do nothing. Called by dshot.c when a sustained busy-drop run latches. */
void hal_tim_dma_stop(void);
/** Re-time the DShot bit clock (300000 or 600000 Hz); false if invalid. */
bool hal_tim_dma_set_bit_rate(uint32_t hz);

/* ---- DShot M1–M4 bidir receive: DMA input capture (Kakute, B2) ----
 * Pins (IR lock; AF already set by TX path — do not remap):
 *   M1 PB0 AF2 TIM3_CH3 | M2 PB1 AF2 TIM3_CH4 | share TIM3_UP DMA1 S2/C5
 *   M3 PE9 AF1 TIM1_CH1 | M4 PE11 AF1 TIM1_CH2 | share TIM1_UP DMA2 S5/C6
 * Capture DMA (RM0385 DMA1/DMA2 request mapping tables):
 *   TIM3_CH3 DMA1 S7/C5 | TIM3_CH4 DMA1 S2/C5 (same request line as
 *   TIM3_UP, reused after the TX transfer completes) | TIM1_CH1 DMA2 S1/C6 |
 *   TIM1_CH2 DMA2 S2/C6.
 *
 * NON-BLOCKING contract (B2): nothing here waits for the TX frame or for an
 * ESC reply.
 *   hal_dshot_ic_arm()     register a capture buffer for the NEXT TX frame.
 *                          The TX DMA transfer-complete IRQ switches the
 *                          channel to input capture; DMA stores timer
 *                          timestamps while the CPU runs the gyro slot.
 *   hal_dshot_ic_collect() harvest: stop capture DMA, restore TX (PWM)
 *                          mode. Called once per cycle before the next TX.
 *   hal_dshot_ic_take()    number of raw 16-bit timer TIMESTAMPS (CCR values,
 *                          not deltas) in the motor's buffer; collects that
 *                          motor's timer group first if still capturing.
 *   hal_dshot_ic_result()  why a window produced nothing (capture fault vs
 *                          plain silence).
 *   hal_dshot_ic_tail_ticks() ticks between the last captured edge and the
 *                          harvest (0xFFFF = quiet/unknown); lets the decoder
 *                          tell an unterminated final GCR run from a reply
 *                          cut off by the harvest.
 * Host provides inject stubs. */
#define HAL_DSHOT_IC_MOTOR_COUNT 4u
#define HAL_DSHOT_IC_MAX_EDGES 64u
#define HAL_DSHOT_M1_IC_MAX_EDGES HAL_DSHOT_IC_MAX_EDGES /* R0b alias */
#define HAL_DSHOT_IC_TAIL_QUIET 0xFFFFu

typedef enum {
    HAL_DSHOT_IC_OK = 0,        /* window ran; 0..n timestamps captured */
    HAL_DSHOT_IC_NOT_ARMED,     /* nothing was armed for this motor */
    HAL_DSHOT_IC_TX_NOT_DONE,   /* harvest before the TX frame finished: no window */
    HAL_DSHOT_IC_DMA_ERROR,     /* capture stream error / could not stop */
    HAL_DSHOT_IC_NO_HW          /* board has no capture path (arm refused) */
} hal_dshot_ic_result_t;

bool hal_dshot_ic_arm(unsigned motor, uint16_t *edge_buf, size_t cap);
/** Non-blocking harvest of every armed motor (stop DMA, restore TX mode). */
void hal_dshot_ic_collect(void);
size_t hal_dshot_ic_take(unsigned motor); /* timestamp count after collect */
hal_dshot_ic_result_t hal_dshot_ic_result(unsigned motor);
uint16_t hal_dshot_ic_tail_ticks(unsigned motor);
void hal_dshot_ic_cancel(unsigned motor);
void hal_dshot_ic_cancel_all(void);
uint16_t hal_dshot_ic_bit_period_ticks(unsigned motor); /* telem bit = 4/5 DShot */
/** Bidirectional DShot line polarity: inverted = idle high, pull-up (BDShot). */
void hal_tim_dma_set_inverted(bool inverted);

/* M1 wrappers → motor 0 */
static inline bool hal_dshot_m1_ic_arm(uint16_t *edge_buf, size_t cap)
{
    return hal_dshot_ic_arm(0u, edge_buf, cap);
}
static inline size_t hal_dshot_m1_ic_take(void)
{
    return hal_dshot_ic_take(0u);
}
static inline void hal_dshot_m1_ic_cancel(void)
{
    hal_dshot_ic_cancel(0u);
}
static inline uint16_t hal_dshot_m1_ic_bit_period_ticks(void)
{
    return hal_dshot_ic_bit_period_ticks(0u);
}

/* ---- EXTI ---- */
typedef void (*hal_exti_cb_t)(void *ctx);
bool hal_exti_attach(hal_pin_t pin, hal_exti_cb_t cb, void *ctx);

/* ---- USB CDC ---- */
bool   hal_usb_cdc_init(void);
void   hal_usb_cdc_poll(void);
size_t hal_usb_cdc_read(uint8_t *buf, size_t maxlen);
size_t hal_usb_cdc_write(const uint8_t *buf, size_t len);
bool   hal_usb_cdc_connected(void);

/** Software-only ROM bootloader entry: no flash writes; successful request resets. */
bool hal_bootloader_supported(void);
bool hal_bootloader_request(void);

/* ---- configuration storage: backend-owned logical offsets/erase geometry ----
 * Two disjoint independently erasable regions reserved outside firmware. Reads
 * are physical readback; writes obey program_unit and cannot fake cached success.
 * v2 requires power-of-two programming granules <=32 bytes. Wider granules fail closed.
 * Future HALs must handle their cache, ECC, voltage and watchdog requirements. */
typedef struct { uint32_t offset[2], bytes[2], program_unit; } hal_flash_geometry_t;
bool hal_flash_geometry(hal_flash_geometry_t *geometry);
bool hal_flash_supported(void);
const char *hal_flash_backend(void);
bool hal_flash_erase_slot(unsigned slot);
bool hal_flash_read(uint32_t offset, void *dst, size_t len);
bool hal_flash_write(uint32_t offset, const void *src, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* BOBFLIGHT_HAL_H */
