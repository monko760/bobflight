#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif
/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host (gcc) HAL stubs for smoke builds — no MCU hardware.
 */
#include "hal/hal.h"
void hal_power_adc_init(hal_pin_t voltage, hal_pin_t current) { (void)voltage; (void)current; }
bool hal_power_adc_poll(uint16_t *voltage, uint16_t *current) { (void)voltage; (void)current; return false; }

#include <stdio.h>
#include <string.h>
#include <time.h>
#include <errno.h>

#if defined(_WIN32)
#include <windows.h>
#include <io.h>
#include <fcntl.h>
#else
#include <sys/time.h>
#include <unistd.h>
#include <fcntl.h>
#endif

static uint64_t g_start_us,g_host_last;
static bool g_host_clock_ok=true;

static uint64_t host_now_us(void)
{
#if defined(_WIN32)
    static LARGE_INTEGER freq, start;
    static int init;
    LARGE_INTEGER now;
    if (!init) {
        if(!QueryPerformanceFrequency(&freq) || freq.QuadPart<=0 || !QueryPerformanceCounter(&start)){g_host_clock_ok=false;return g_host_last;}
        init = 1;
    }
    if(!QueryPerformanceCounter(&now) || now.QuadPart<start.QuadPart){g_host_clock_ok=false;return g_host_last;}
    uint64_t ticks=(uint64_t)(now.QuadPart-start.QuadPart),f=(uint64_t)freq.QuadPart;
    uint64_t result=(ticks/f)*1000000ull+(ticks%f)*1000000ull/f;
#else
    struct timespec ts;
    if(clock_gettime(CLOCK_MONOTONIC,&ts)!=0){g_host_clock_ok=false;return g_host_last;}
    uint64_t result=(uint64_t)ts.tv_sec*1000000ull+(uint64_t)ts.tv_nsec/1000ull;
#endif
    if(result<g_host_last){g_host_clock_ok=false;return g_host_last;}
    g_host_last=result;return result;
}

void hal_clock_init(uint32_t hse_mhz)
{
    (void)hse_mhz;
}

const char *hal_clock_usb_src(void)
{
    return "host";
}

uint32_t hal_core_clock_hz(void){return 0;}
bool hal_time_high_resolution(void){return g_host_clock_ok;}
const char *hal_time_source(void){return "host-monotonic";}
void hal_time_init(void)
{
    g_start_us = host_now_us();
}

uint32_t hal_millis(void)
{
    return (uint32_t)((host_now_us() - g_start_us) / 1000ull);
}

uint64_t hal_micros(void)
{
    return host_now_us() - g_start_us;
}

void hal_delay_ms(uint32_t ms)
{
    uint32_t start = hal_millis();
    while ((hal_millis() - start) < ms) {
        /* spin */
    }
}

bool hal_gpio_configure(hal_pin_t pin, const hal_gpio_cfg_t *cfg)
{
    return cfg && hal_pin_valid(pin);
}

void hal_gpio_init(hal_pin_t pin, hal_gpio_mode_t mode)
{
    hal_gpio_cfg_t cfg;
    cfg.mode = mode;
    cfg.pull = HAL_GPIO_PULL_NONE;
    cfg.speed = HAL_GPIO_SPEED_HIGH;
    cfg.af = 0;
    (void)hal_gpio_configure(pin, &cfg);
}

void hal_gpio_write(hal_pin_t pin, bool high)
{
    (void)pin;
    (void)high;
}

bool hal_gpio_read(hal_pin_t pin)
{
    (void)pin;
    return false;
}

struct hal_spi_bus { unsigned index; };

hal_spi_bus_t *hal_spi_open_cfg(const hal_spi_cfg_t *cfg)
{
    static hal_spi_bus_t buses[4];
    if (!cfg || cfg->bus_index == 0 || cfg->bus_index > 4) {
        return NULL;
    }
    buses[cfg->bus_index - 1].index = cfg->bus_index;
    return &buses[cfg->bus_index - 1];
}

hal_spi_bus_t *hal_spi_open(unsigned bus_index)
{
    hal_spi_cfg_t cfg;
    cfg.bus_index = bus_index;
    cfg.hz = 1000000u;
    cfg.cpol = 0;
    cfg.cpha = 0;
    cfg.bits = 8;
    return hal_spi_open_cfg(&cfg);
}

bool hal_spi_transfer(hal_spi_bus_t *bus, hal_pin_t cs,
                      const uint8_t *tx, uint8_t *rx, size_t len)
{
    (void)bus;
    (void)cs;
    (void)tx;
    if (rx && len) {
        memset(rx, 0, len);
    }
    return bus != NULL && cs != HAL_PIN_INVALID;
}

/* Host: no SCK to re-clock; report the requested ceiling for an open bus. */
uint32_t hal_spi_set_hz(hal_spi_bus_t *bus, uint32_t max_hz)
{
    return bus ? max_hz : 0u;
}

struct hal_uart { unsigned instance; };

hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *cfg)
{
    static hal_uart_t uarts[8];
    if (!cfg || cfg->instance == 0 || cfg->instance > 8) {
        return NULL;
    }
    if (!hal_pin_valid(cfg->rx) && !hal_pin_valid(cfg->tx)) {
        return NULL;
    }
    uarts[cfg->instance - 1].instance = cfg->instance;
    return &uarts[cfg->instance - 1];
}

hal_uart_t *hal_uart_open(unsigned instance, uint32_t baud)
{
    (void)baud;
    (void)instance;
    return NULL; /* host: require open_cfg with board pins */
}

size_t hal_uart_read(hal_uart_t *u, uint8_t *buf, size_t maxlen)
{
    (void)u;
    (void)buf;
    (void)maxlen;
    return 0;
}

size_t hal_uart_write(hal_uart_t *u, const uint8_t *buf, size_t len)
{
    (void)u;
    (void)buf;
    return len;
}

struct hal_tim_dma { unsigned tim; unsigned ch; };

hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *cfg)
{
    static hal_tim_dma_t slots[8];
    static unsigned n;
    if (!cfg || cfg->tim == 0 || cfg->channel == 0 || cfg->channel > 4 || n >= 8) {
        return NULL;
    }
    if (!hal_pin_valid(cfg->pin)) {
        return NULL;
    }
    slots[n].tim = cfg->tim;
    slots[n].ch = cfg->channel;
    return &slots[n++];
}

hal_tim_dma_t *hal_tim_dma_open(unsigned tim, unsigned channel)
{
    (void)tim;
    (void)channel;
    return NULL; /* require pin via open_cfg */
}

bool hal_tim_dma_start_burst(hal_tim_dma_t *t, const uint16_t *words, size_t n)
{
    (void)t;
    (void)words;
    (void)n;
    return false;
}

bool hal_tim_dma_set_bit_rate(uint32_t hz)
{
    return hz == 300000u || hz == 600000u;
}

/* ---- DShot M1–M4 bidir capture (host: test inject / no TIM) ----
 * Mirrors the MCU contract: arm registers a buffer, collect/take harvest
 * without waiting, the buffer holds raw timer TIMESTAMPS. Tests inject
 * either deltas (converted to timestamps) or timestamps, and can force a
 * HAL capture result (TX_NOT_DONE / DMA_ERROR) or a non-quiet tail. */
typedef struct {
    uint16_t *buf;
    size_t cap;
    size_t n;
    uint16_t bit_ticks;
    uint16_t tail_ticks;
    hal_dshot_ic_result_t forced;
    hal_dshot_ic_result_t last;
    bool armed;
} host_ic_slot_t;

static host_ic_slot_t g_ic[HAL_DSHOT_IC_MOTOR_COUNT];
static bool g_dshot_inverted;
static unsigned g_ic_collects;

bool hal_dshot_ic_arm(unsigned motor, uint16_t *edge_buf, size_t cap)
{
    host_ic_slot_t *s;
    if (motor >= HAL_DSHOT_IC_MOTOR_COUNT || !edge_buf || cap == 0u) {
        return false;
    }
    s = &g_ic[motor];
    s->buf = edge_buf;
    s->cap = cap > HAL_DSHOT_IC_MAX_EDGES ? HAL_DSHOT_IC_MAX_EDGES : cap;
    s->n = 0u;
    s->armed = true;
    s->tail_ticks = HAL_DSHOT_IC_TAIL_QUIET;
    s->forced = HAL_DSHOT_IC_OK;
    if (s->bit_ticks == 0u) {
        s->bit_ticks = 1u;
    }
    return true;
}

void hal_dshot_ic_collect(void)
{
    /* Host: edges were injected into per-motor bufs; nothing to stop. */
    g_ic_collects++;
}

size_t hal_dshot_ic_take(unsigned motor)
{
    host_ic_slot_t *s;
    size_t n;
    if (motor >= HAL_DSHOT_IC_MOTOR_COUNT) {
        return 0u;
    }
    s = &g_ic[motor];
    if (!s->armed) {
        s->last = HAL_DSHOT_IC_NOT_ARMED;
        return 0u;
    }
    s->armed = false;
    s->last = s->forced;
    n = s->last == HAL_DSHOT_IC_OK ? s->n : 0u;
    s->n = 0u;
    return n;
}

hal_dshot_ic_result_t hal_dshot_ic_result(unsigned motor)
{
    return motor < HAL_DSHOT_IC_MOTOR_COUNT ? g_ic[motor].last : HAL_DSHOT_IC_NOT_ARMED;
}

uint16_t hal_dshot_ic_tail_ticks(unsigned motor)
{
    return motor < HAL_DSHOT_IC_MOTOR_COUNT ? g_ic[motor].tail_ticks : HAL_DSHOT_IC_TAIL_QUIET;
}

void hal_dshot_ic_cancel(unsigned motor)
{
    host_ic_slot_t *s;
    if (motor >= HAL_DSHOT_IC_MOTOR_COUNT) {
        return;
    }
    s = &g_ic[motor];
    s->armed = false;
    s->n = 0u;
    s->buf = NULL;
    s->cap = 0u;
    s->forced = HAL_DSHOT_IC_OK;
    s->tail_ticks = HAL_DSHOT_IC_TAIL_QUIET;
}

void hal_dshot_ic_cancel_all(void)
{
    unsigned i;
    for (i = 0u; i < HAL_DSHOT_IC_MOTOR_COUNT; i++) {
        hal_dshot_ic_cancel(i);
    }
}

uint16_t hal_dshot_ic_bit_period_ticks(unsigned motor)
{
    host_ic_slot_t *s;
    if (motor >= HAL_DSHOT_IC_MOTOR_COUNT) {
        return 1u;
    }
    s = &g_ic[motor];
    return s->bit_ticks == 0u ? 1u : s->bit_ticks;
}

void hal_tim_dma_set_inverted(bool inverted)
{
    g_dshot_inverted = inverted;
}

bool hal_host_dshot_inverted(void)
{
    return g_dshot_inverted;
}

unsigned hal_host_dshot_ic_collects(void)
{
    return g_ic_collects;
}

/** Host-test helper: queue raw capture timestamps for an armed motor. */
void hal_host_dshot_ic_inject_timestamps(unsigned motor, const uint16_t *ts, size_t n,
                                         uint16_t bit_ticks, uint16_t tail_ticks)
{
    host_ic_slot_t *s;
    size_t i;
    if (motor >= HAL_DSHOT_IC_MOTOR_COUNT) {
        return;
    }
    s = &g_ic[motor];
    s->bit_ticks = bit_ticks == 0u ? 1u : bit_ticks;
    s->tail_ticks = tail_ticks;
    if (!s->armed || !s->buf) {
        return;
    }
    if (n > s->cap) {
        n = s->cap;
    }
    for (i = 0u; i < n; i++) {
        s->buf[i] = ts[i];
    }
    s->n = n;
}

/** Host-test helper: queue synthetic edge deltas (converted to timestamps). */
void hal_host_dshot_ic_inject(unsigned motor, const uint16_t *deltas, size_t n,
                              uint16_t bit_ticks)
{
    uint16_t ts[HAL_DSHOT_IC_MAX_EDGES];
    size_t i;
    uint16_t t = 1000u;
    if (n + 1u > HAL_DSHOT_IC_MAX_EDGES) {
        n = HAL_DSHOT_IC_MAX_EDGES - 1u;
    }
    ts[0] = t;
    for (i = 0u; i < n; i++) {
        t = (uint16_t)(t + deltas[i]);
        ts[i + 1u] = t;
    }
    hal_host_dshot_ic_inject_timestamps(motor, ts, n ? n + 1u : 0u, bit_ticks,
                                        HAL_DSHOT_IC_TAIL_QUIET);
}

/** Host-test helper: force the HAL capture result of the next harvest. */
void hal_host_dshot_ic_force_result(unsigned motor, hal_dshot_ic_result_t r)
{
    if (motor < HAL_DSHOT_IC_MOTOR_COUNT) {
        g_ic[motor].forced = r;
    }
}

void hal_host_dshot_m1_ic_inject(const uint16_t *deltas, size_t n, uint16_t bit_ticks)
{
    hal_host_dshot_ic_inject(0u, deltas, n, bit_ticks);
}

bool hal_exti_attach(hal_pin_t pin, hal_exti_cb_t cb, void *ctx)
{
    (void)pin;
    (void)cb;
    (void)ctx;
    return pin != HAL_PIN_INVALID;
}

static int g_stdin_nb;

static void host_stdin_nonblock(void)
{
    if (g_stdin_nb) {
        return;
    }
#if defined(_WIN32)
    /* Host smoke is POSIX; Windows path stays best-effort. */
#else
    int flags = fcntl(STDIN_FILENO, F_GETFL, 0);
    if (flags >= 0) {
        (void)fcntl(STDIN_FILENO, F_SETFL, flags | O_NONBLOCK);
    }
#endif
    g_stdin_nb = 1;
}

bool hal_usb_cdc_init(void)
{
    host_stdin_nonblock();
    return true;
}

void hal_usb_cdc_poll(void)
{
}

size_t hal_usb_cdc_read(uint8_t *buf, size_t maxlen)
{
    if (!buf || maxlen == 0) {
        return 0;
    }
    host_stdin_nonblock();
#if defined(_WIN32)
    /* Read redirected test input without blocking the scheduler on a console. */
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    DWORD available = 0, count = 0;
    if (GetFileType(input) != FILE_TYPE_PIPE ||
        !PeekNamedPipe(input, NULL, 0, NULL, &available, NULL) || !available) return 0;
    if (available > maxlen) available = (DWORD)maxlen;
    return ReadFile(input, buf, available, &count, NULL) ? (size_t)count : 0;
#else
    ssize_t n = read(STDIN_FILENO, buf, maxlen);
    if (n < 0) {
        return 0; /* EAGAIN / EWOULDBLOCK / EINTR */
    }
    return (size_t)n;
#endif
}

size_t hal_usb_cdc_write(const uint8_t *buf, size_t len)
{
    if (buf && len) {
        fwrite(buf, 1, len, stdout);
        fflush(stdout);
    }
    return len;
}

bool hal_usb_cdc_connected(void)
{
    return true;
}

/* Process-local flash model: only for host tests, never labeled hardware durable. */
static uint8_t config_flash[2u*256u*1024u];
static bool config_flash_ready;
static void config_flash_init(void){if(!config_flash_ready){memset(config_flash,255,sizeof(config_flash));config_flash_ready=true;}}
bool hal_flash_geometry(hal_flash_geometry_t*g){if(!g)return false;*g=(hal_flash_geometry_t){{0,262144},{262144,262144},1};return true;}
bool hal_flash_supported(void){return true;}
const char *hal_flash_backend(void){return "host_sim";}
bool hal_flash_erase_slot(unsigned slot){if(slot>=2)return false;config_flash_init();memset(config_flash+slot*256u*1024u,255,256u*1024u);return true;}
bool hal_flash_read(uint32_t offset,void *dst,size_t len){if(!dst||offset>sizeof(config_flash)||len>sizeof(config_flash)-offset)return false;config_flash_init();memcpy(dst,config_flash+offset,len);return true;}
bool hal_flash_write(uint32_t offset,const void *src,size_t len){if(!src||offset>sizeof(config_flash)||len>sizeof(config_flash)-offset)return false;config_flash_init();const uint8_t*p=src;for(size_t i=0;i<len;i++)if((config_flash[offset+i]&p[i])!=p[i])return false;for(size_t i=0;i<len;i++)config_flash[offset+i]&=p[i];return true;}

/* Host is not an STM32 and must never claim to enter ROM DFU. */
bool hal_bootloader_supported(void){return false;}
bool hal_bootloader_request(void){return false;}

/* F1: this backend never drops a frame for a busy burst. */
bool hal_tim_dma_last_failure_busy(void) { return false; }
