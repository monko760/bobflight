/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 USB CDC: TinyUSB (MIT) on OTG_FS, PA11/PA12 AF10 (RM0090 section 34).
 * This core (v1.2) differs from F7: GCCFG bit 21 is NOVBUSSENS and must be SET to
 * ignore VBUS (F7 clears VBDEN there), and GOTGCTL has no B-valid override. PA9 is
 * therefore never sampled as VBUS and stays free for the board.
 */
#include "hal_f4_priv.h"
#include "board/board.h"
#include "flight/config.h"
#include "tusb.h"
#include <string.h>

_Static_assert(CFG_TUD_CDC_TX_BUFSIZE >= CONFIG_EXPORT_MAX_BYTES, "a full dump all must fit the CDC transmit FIFO");

#define USB_REG(off) HAL_F4_REG32(HAL_F4_USB_OTG_FS_BASE + (off))
#define USB_GUSBCFG  USB_REG(0x00Cu)
#define USB_GCCFG    USB_REG(0x038u)
#define USB_DCTL     USB_REG(0x804u)
#define GUSBCFG_FHMOD     (1u << 29)
#define GUSBCFG_FDMOD     (1u << 30)
#define GCCFG_PWRDWN      (1u << 16) /* 1 = transceiver active */
#define GCCFG_VBUSASEN    (1u << 18)
#define GCCFG_VBUSBSEN    (1u << 19)
#define GCCFG_NOVBUSSENS  (1u << 21)
#define DCTL_SDIS         (1u << 1)
#define OTGFS_BIT         (1u << 7)  /* RCC AHB2ENR / AHB2RSTR */

static bool g_usb_up;

static void usb_wait_ms(uint32_t ms) { hal_delay_ms(ms); }

static void usb_force_device_phy(void)
{
    USB_GUSBCFG = (USB_GUSBCFG & ~GUSBCFG_FHMOD) | GUSBCFG_FDMOD;
    USB_GCCFG = (USB_GCCFG & ~(GCCFG_VBUSASEN | GCCFG_VBUSBSEN)) | GCCFG_PWRDWN | GCCFG_NOVBUSSENS;
}

bool hal_usb_cdc_init(void)
{
    static const tusb_rhport_init_t rh_init = {.role = TUSB_ROLE_DEVICE, .speed = TUSB_SPEED_FULL};
    static const tud_configure_param_t dwc2_cfg = {.dwc2 = {.bm_double_buffered = 0, .vbus_sensing = false}};
    const hal_gpio_cfg_t af = {HAL_GPIO_AF, HAL_GPIO_PULL_NONE, HAL_GPIO_SPEED_VERYHIGH, 10};

    g_usb_up = false;
    if (!hal_f4_board_ok() || !strcmp(hal_clock_usb_src(), "hsi-raw")) {
        return false; /* no 48 MHz clock */
    }
    if (!hal_gpio_configure(HAL_PIN_PACK(0u, 11u), &af) || !hal_gpio_configure(HAL_PIN_PACK(0u, 12u), &af)) {
        return false;
    }
    HAL_F4_RCC->AHB2ENR |= OTGFS_BIT;
    (void)HAL_F4_RCC->AHB2ENR;
    /* Core reset: leaving the ROM bootloader can keep the D+ pull-up active. */
    HAL_F4_RCC->AHB2RSTR |= OTGFS_BIT;
    usb_wait_ms(1u);
    HAL_F4_RCC->AHB2RSTR &= ~OTGFS_BIT;
    usb_wait_ms(2u);

    usb_force_device_phy();
    usb_wait_ms(25u); /* RM0090: FDMOD takes effect after at least 25 ms */
    USB_DCTL |= DCTL_SDIS;

    NVIC_SetPriority(OTG_FS_IRQn, 5);
    (void)tud_configure(0, TUD_CFGID_DWC2, &dwc2_cfg);
    if (!tusb_init(0, &rh_init)) {
        return false;
    }
    NVIC_EnableIRQ(OTG_FS_IRQn);
    usb_force_device_phy(); /* TinyUSB core reset may clear these */

    /* Stay detached long enough for the host to drop a stale DFU address. */
    (void)tud_disconnect();
    for (unsigned i = 0; i < 70u; i++) {
        tud_task();
        usb_wait_ms(1u);
    }
    (void)tud_connect();
    for (unsigned i = 0; i < 300u; i++) {
        tud_task();
        usb_wait_ms(1u);
    }
    g_usb_up = true;
    return true;
}

void OTG_FS_IRQHandler(void) { tusb_int_handler(0, true); }

void hal_usb_cdc_poll(void)
{
    if (g_usb_up) {
        tud_task();
    }
}

size_t hal_usb_cdc_read(uint8_t *buf, size_t maxlen)
{
    if (!g_usb_up || !buf || !maxlen || !tud_cdc_available()) {
        return 0;
    }
    return tud_cdc_read(buf, (uint32_t)maxlen);
}

/* Bytes for an absent host are reported as sent, so callers never retry them. */
size_t hal_usb_cdc_write(const uint8_t *buf, size_t len)
{
    if (!g_usb_up || !buf || !len || !tud_cdc_connected()) {
        return len;
    }
    const uint32_t n = tud_cdc_write(buf, (uint32_t)len);
    (void)tud_cdc_write_flush();
    return n;
}

bool hal_usb_cdc_connected(void) { return g_usb_up && tud_cdc_connected(); }

/* Terminal path only: interrupts are already masked and a reset follows. */
void hal_usb_cdc_bootloader_disconnect(void);
void hal_usb_cdc_bootloader_disconnect(void)
{
    if (g_usb_up) {
        USB_DCTL |= DCTL_SDIS;
        g_usb_up = false;
    }
}
