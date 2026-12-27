/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Owned Cortex-M4F device macros so ARM CMSIS Core compiles without ST Cube or
 * CMSIS-Device. IRQ numbers: RM0090 STM32F405xx/07xx vector table.
 */
#ifndef BOBFLIGHT_CMSIS_CM4_DEVICE_H
#define BOBFLIGHT_CMSIS_CM4_DEVICE_H

#include <stdint.h>

#define __CM4_REV              0x0001U
#define __MPU_PRESENT          1U
#define __NVIC_PRIO_BITS       4U
#define __Vendor_SysTickConfig 0U
#define __FPU_PRESENT          1U

typedef enum {
    NonMaskableInt_IRQn   = -14,
    HardFault_IRQn        = -13,
    MemoryManagement_IRQn = -12,
    BusFault_IRQn         = -11,
    UsageFault_IRQn       = -10,
    SVCall_IRQn           = -5,
    DebugMonitor_IRQn     = -4,
    PendSV_IRQn           = -2,
    SysTick_IRQn          = -1,
    /* External interrupts used by this backend. */
    EXTI0_IRQn            = 6,
    EXTI1_IRQn            = 7,
    EXTI2_IRQn            = 8,
    EXTI3_IRQn            = 9,
    EXTI4_IRQn            = 10,
    DMA1_Stream2_IRQn     = 13,
    EXTI9_5_IRQn          = 23,
    USART1_IRQn           = 37,
    USART2_IRQn           = 38,
    USART3_IRQn           = 39,
    EXTI15_10_IRQn        = 40,
    UART4_IRQn            = 52,
    UART5_IRQn            = 53,
    OTG_FS_IRQn           = 67,
    DMA2_Stream5_IRQn     = 68,
    USART6_IRQn           = 71,
    FPU_IRQn              = 81  /* last STM32F405 vector */
} IRQn_Type;

#endif /* BOBFLIGHT_CMSIS_CM4_DEVICE_H */
