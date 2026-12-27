/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 flight HAL helpers. Register layouts and bases: ST RM0090.
 * Alternate functions: ST DS8626 table 9. Not a board pinout: every pin arrives
 * from boards/<id>.yaml through board_t. MMIO is gated on board_mmio_permitted().
 */
#ifndef BOBFLIGHT_HAL_F4_PRIV_H
#define BOBFLIGHT_HAL_F4_PRIV_H

#include "hal/hal.h"
#include <stddef.h>
#include <stdint.h>
#include "cmsis_cm4_device.h"
#include "core_cm4.h"

#define HAL_F4_REG32(a) (*(volatile uint32_t *)(uintptr_t)(a))
#define HAL_F4_REG16(a) (*(volatile uint16_t *)(uintptr_t)(a))

#define HAL_F4_PART          "STM32F405"
#define HAL_F4_GPIO_PORTS    9u           /* GPIOA..GPIOI */
#define HAL_F4_GPIOA_BASE    0x40020000u
#define HAL_F4_GPIO_STRIDE   0x400u
#define HAL_F4_RCC_BASE      0x40023800u
#define HAL_F4_PWR_BASE      0x40007000u
#define HAL_F4_FLASH_BASE    0x40023C00u
#define HAL_F4_SYSCFG_BASE   0x40013800u
#define HAL_F4_EXTI_BASE     0x40013C00u
#define HAL_F4_USB_OTG_FS_BASE 0x50000000u
/* Device identity: DBGMCU_IDCODE DEV_ID 0x413, FLASHSIZE in KiB. */
#define HAL_F4_DBGMCU_IDCODE 0xE0042000u
#define HAL_F4_DEV_ID        0x413u
#define HAL_F4_REV_A         0x1000u      /* ES0182: prefetch must stay off */
#define HAL_F4_FLASHSIZE     0x1FFF7A22u
#define HAL_F4_FLASH_KIB     1024u

typedef struct {
    volatile uint32_t MODER;   /* 0x00 */
    volatile uint32_t OTYPER;  /* 0x04 */
    volatile uint32_t OSPEEDR; /* 0x08 */
    volatile uint32_t PUPDR;   /* 0x0C */
    volatile uint32_t IDR;     /* 0x10 */
    volatile uint32_t ODR;     /* 0x14 */
    volatile uint32_t BSRR;    /* 0x18 */
    volatile uint32_t LCKR;    /* 0x1C */
    volatile uint32_t AFR[2];  /* 0x20 */
} hal_f4_gpio_regs_t;

typedef struct {
    volatile uint32_t CR;         /* 0x00 */
    volatile uint32_t PLLCFGR;    /* 0x04 */
    volatile uint32_t CFGR;       /* 0x08 */
    volatile uint32_t CIR;        /* 0x0C */
    volatile uint32_t AHB1RSTR;   /* 0x10 */
    volatile uint32_t AHB2RSTR;   /* 0x14 */
    volatile uint32_t AHB3RSTR;   /* 0x18 */
    uint32_t          RESERVED0;  /* 0x1C */
    volatile uint32_t APB1RSTR;   /* 0x20 */
    volatile uint32_t APB2RSTR;   /* 0x24 */
    uint32_t          RESERVED1[2];
    volatile uint32_t AHB1ENR;    /* 0x30 */
    volatile uint32_t AHB2ENR;    /* 0x34 */
    volatile uint32_t AHB3ENR;    /* 0x38 */
    uint32_t          RESERVED2;  /* 0x3C */
    volatile uint32_t APB1ENR;    /* 0x40 */
    volatile uint32_t APB2ENR;    /* 0x44 */
    uint32_t          RESERVED3[2];
    volatile uint32_t AHB1LPENR;  /* 0x50 */
    volatile uint32_t AHB2LPENR;  /* 0x54 */
    volatile uint32_t AHB3LPENR;  /* 0x58 */
    uint32_t          RESERVED4;
    volatile uint32_t APB1LPENR;  /* 0x60 */
    volatile uint32_t APB2LPENR;  /* 0x64 */
    uint32_t          RESERVED5[2];
    volatile uint32_t BDCR;       /* 0x70 */
    volatile uint32_t CSR;        /* 0x74 */
    uint32_t          RESERVED6[2];
    volatile uint32_t SSCGR;      /* 0x80 */
    volatile uint32_t PLLI2SCFGR; /* 0x84. No DCKCFGR on STM32F405. */
} hal_f4_rcc_regs_t;
_Static_assert(offsetof(hal_f4_gpio_regs_t, AFR) == 0x20u, "GPIO AFR offset");
_Static_assert(offsetof(hal_f4_rcc_regs_t, AHB1ENR) == 0x30u, "RCC AHB1ENR offset");
_Static_assert(offsetof(hal_f4_rcc_regs_t, APB2ENR) == 0x44u, "RCC APB2ENR offset");
_Static_assert(offsetof(hal_f4_rcc_regs_t, CSR) == 0x74u, "RCC CSR offset");
_Static_assert(offsetof(hal_f4_rcc_regs_t, PLLI2SCFGR) == 0x84u, "RCC PLLI2SCFGR offset");

#define HAL_F4_RCC ((hal_f4_rcc_regs_t *)(uintptr_t)HAL_F4_RCC_BASE)

/* SPI and I2S share this block. STM32F405 has no CR2.DS/FRXTH packing FIFO:
 * the frame size is CR1.DFF (0 = 8 bit) and DR is a plain one-frame buffer. */
typedef struct {
    volatile uint32_t CR1, CR2, SR, DR, CRCPR, RXCRCR, TXCRCR, I2SCFGR, I2SPR;
} hal_f4_spi_regs_t;
_Static_assert(offsetof(hal_f4_spi_regs_t, I2SCFGR) == 0x1Cu, "SPI I2SCFGR offset");
#define HAL_F4_SPI_CR1_CPHA (1u << 0)
#define HAL_F4_SPI_CR1_CPOL (1u << 1)
#define HAL_F4_SPI_CR1_MSTR (1u << 2)
#define HAL_F4_SPI_CR1_BR(n) ((uint32_t)(n) << 3)
#define HAL_F4_SPI_CR1_SPE  (1u << 6)
#define HAL_F4_SPI_CR1_SSI  (1u << 8)
#define HAL_F4_SPI_CR1_SSM  (1u << 9)
#define HAL_F4_SPI_SR_RXNE  (1u << 0)
#define HAL_F4_SPI_SR_TXE   (1u << 1)
#define HAL_F4_SPI_SR_MODF  (1u << 5)
#define HAL_F4_SPI_SR_OVR   (1u << 6)
#define HAL_F4_SPI_SR_BSY   (1u << 7)

typedef struct {
    hal_f4_spi_regs_t *regs;
    uint8_t af;   /* AF5 for SPI1/SPI2, AF6 for SPI3 */
    bool apb2;    /* SPI1: PCLK2; SPI2/SPI3: PCLK1 */
    uint32_t bit; /* RCC enable/reset bit on that bus */
} hal_f4_spi_route_t;

/** Resolve a bus and its three signal pins to an implemented STM32F405 route. */
bool hal_f4_spi_route(unsigned bus, hal_pin_t sck, hal_pin_t miso, hal_pin_t mosi,
                      hal_f4_spi_route_t *out);
/** Enable the bus clock, pulse the peripheral reset and leave SPE = 0. */
void hal_f4_spi_reset(const hal_f4_spi_route_t *route);
/** Smallest BR giving SCK <= max_hz; returns that SCK, or 0 when impossible. */
uint32_t hal_f4_spi_prescaler(const hal_f4_spi_route_t *route, uint32_t max_hz, unsigned *br);

bool hal_f4_pin_decode(hal_pin_t pin, unsigned *port, unsigned *num);
bool hal_f4_mmio_ok(hal_pin_t pin, unsigned *port, unsigned *num);
void hal_f4_rcc_gpio_enable(unsigned port);
hal_f4_gpio_regs_t *hal_f4_gpio(unsigned port);
/** True when the board definition selects this MCU and MMIO is permitted. */
bool hal_f4_board_ok(void);
/** Silicon check: STM32F405/407 DEV_ID and 1 MiB FLASHSIZE. */
bool hal_f4_device_ok(void);

extern uint32_t SystemCoreClock;
static inline uint32_t hal_f4_pclk(bool apb2)
{
    unsigned n = (HAL_F4_RCC->CFGR >> (apb2 ? 13 : 10)) & 7u;
    return SystemCoreClock >> (n < 4u ? 0u : n - 3u);
}
/* TIMPRE does not exist on STM32F405: timers run at 2 x PCLK when PPRE != 1. */
static inline uint32_t hal_f4_timclk(bool apb2)
{
    uint32_t p = hal_f4_pclk(apb2);
    return p == SystemCoreClock ? p : p * 2u;
}

/* DShot bidir capture <-> TX coupling (hal_tim_ic.c / hal_tim_dma.c).
 * group 0 = TIM3 (TX DMA1 S2), group 1 = TIM1 (TX DMA2 S5). */
bool hal_f4_dshot_ic_tc_irq_wanted(unsigned group);
void hal_f4_dshot_ic_quiesce(unsigned group);

#endif /* BOBFLIGHT_HAL_F4_PRIV_H */
