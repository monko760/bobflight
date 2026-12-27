/* Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0 */
/*
 * STM32H743 foundation scaffold register definitions. Clean-room, written from
 * ST RM0433 Rev 9 (reference manual) and DS12110 Rev 11 (datasheet).
 *
 * FOUNDATION / SCAFFOLD ONLY. Not a flight HAL, not flight-ready and not
 * hardware-qualified. Nothing in the flight firmware links this header.
 */
#ifndef BOBFLIGHT_STM32H743_REGS_H
#define BOBFLIGHT_STM32H743_REGS_H

#include <stdint.h>

#define H743_REG32(addr) (*(volatile uint32_t *)(uintptr_t)(addr))

/* Memory map (RM0433 Rev 9 Table 7). */
#define H743_ITCM_BASE        0x00000000u   /* 64 KiB instruction TCM */
#define H743_FLASH_BASE       0x08000000u   /* bank 1: 0x08000000..0x080FFFFF */
#define H743_FLASH_BANK2_BASE 0x08100000u   /* bank 2: 0x08100000..0x081FFFFF */
#define H743_DTCM_BASE        0x20000000u   /* 128 KiB data TCM */
#define H743_DTCM_SIZE        (128u * 1024u)
#define H743_AXI_SRAM_BASE    0x24000000u   /* 512 KiB AXI SRAM (D1) */
#define H743_AXI_SRAM_SIZE    (512u * 1024u)
#define H743_SRAM1_BASE       0x30000000u   /* 128 KiB (D2) */
#define H743_SRAM2_BASE       0x30020000u   /* 128 KiB (D2) */
#define H743_SRAM3_BASE       0x30040000u   /* 32 KiB (D2) */
#define H743_SRAM4_BASE       0x38000000u   /* 64 KiB (D3) */
#define H743_BACKUP_SRAM_BASE 0x38800000u   /* 4 KiB */

/* Flash layout: two banks of 8 x 128 KiB sectors (RM0433 Rev 9 Table 15). */
#define H743_FLASH_SECTOR_SIZE (128u * 1024u)
#define H743_SETTINGS_BASE     0x08020000u  /* bank 1 sector 1, reserved for settings */
#define H743_SETTINGS_END      0x08040000u
#define H743_APP_BASE          0x08040000u  /* bank 1 sector 2, firmware start */

/* Peripheral register boundary addresses (RM0433 Rev 9 Table 8). */
#define H743_TIM2_BASE      0x40000000u
#define H743_SPI2_BASE      0x40003800u
#define H743_SPI3_BASE      0x40003C00u
#define H743_USART2_BASE    0x40004400u
#define H743_USART3_BASE    0x40004800u
#define H743_UART4_BASE     0x40004C00u
#define H743_UART5_BASE     0x40005000u
#define H743_I2C1_BASE      0x40005400u
#define H743_I2C2_BASE      0x40005800u
#define H743_I2C3_BASE      0x40005C00u
#define H743_UART7_BASE     0x40007800u
#define H743_UART8_BASE     0x40007C00u
#define H743_TIM1_BASE      0x40010000u
#define H743_USART1_BASE    0x40011000u
#define H743_USART6_BASE    0x40011400u
#define H743_SPI1_BASE      0x40013000u
#define H743_SPI4_BASE      0x40013400u
#define H743_SPI5_BASE      0x40015000u
#define H743_DMA1_BASE      0x40020000u
#define H743_DMA2_BASE      0x40020400u
#define H743_DMAMUX1_BASE   0x40020800u
#define H743_ADC1_ADC2_BASE 0x40022000u
#define H743_USB1_OTG_HS_BASE 0x40040000u
#define H743_USB2_OTG_FS_BASE 0x40080000u
#define H743_FLASH_R_BASE   0x52002000u   /* flash interface registers */
#define H743_SYSCFG_BASE    0x58000400u
#define H743_LPUART1_BASE   0x58000C00u
#define H743_SPI6_BASE      0x58001400u
#define H743_I2C4_BASE      0x58001C00u
#define H743_GPIOA_BASE     0x58020000u
#define H743_GPIOB_BASE     0x58020400u
#define H743_GPIOC_BASE     0x58020800u
#define H743_GPIOD_BASE     0x58020C00u
#define H743_GPIOE_BASE     0x58021000u
#define H743_GPIOF_BASE     0x58021400u
#define H743_GPIOG_BASE     0x58021800u
#define H743_GPIOH_BASE     0x58021C00u
#define H743_GPIOI_BASE     0x58022000u
#define H743_GPIOJ_BASE     0x58022400u
#define H743_GPIOK_BASE     0x58022800u
#define H743_GPIO_STRIDE    0x400u
#define H743_RCC_BASE       0x58024400u
#define H743_PWR_BASE       0x58024800u
#define H743_BDMA_BASE      0x58025400u
#define H743_DMAMUX2_BASE   0x58025800u
#define H743_ADC3_BASE      0x58026000u

/* Cortex-M7 system control space (Armv7-M architecture; RM0433 Rev 9 section 19). */
#define H743_SYST_CSR   H743_REG32(0xE000E010u)
#define H743_SYST_RVR   H743_REG32(0xE000E014u)
#define H743_SYST_CVR   H743_REG32(0xE000E018u)
#define H743_SCB_VTOR   H743_REG32(0xE000ED08u)
#define H743_SCB_CPACR  H743_REG32(0xE000ED88u)   /* FPU coprocessor access */
#define H743_SYST_CSR_ENABLE    (1u << 0)
#define H743_SYST_CSR_TICKINT   (1u << 1)
#define H743_SYST_CSR_CLKSOURCE (1u << 2)         /* 1: processor clock */

#endif /* BOBFLIGHT_STM32H743_REGS_H */
