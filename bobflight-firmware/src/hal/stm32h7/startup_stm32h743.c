/* Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0 */
/*
 * STM32H743 foundation scaffold startup: vector table, reset memory init, and a
 * spin in the scaffold entry. Vector positions follow RM0433 Rev 9 Table 147
 * (16 system entries + IRQ positions 0..149 = 166 words).
 *
 * FOUNDATION / SCAFFOLD ONLY. Not flight-ready and not hardware-qualified.
 * Not linked by any board build.
 */
#include <stdint.h>
#include "stm32h743_regs.h"

extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
extern const uint32_t bf_h743_vectors[];
void bf_h743_scaffold_clock_init(void);
void bf_h743_scaffold_timebase_init(void);
void Reset_Handler(void);
void Default_Handler(void);

void Default_Handler(void) { for (;;) { __asm volatile("nop"); } }
#define WEAK_HANDLER(name) void name(void) __attribute__((weak, alias("Default_Handler")))
WEAK_HANDLER(NMI_Handler);
WEAK_HANDLER(HardFault_Handler);
WEAK_HANDLER(MemManage_Handler);
WEAK_HANDLER(BusFault_Handler);
WEAK_HANDLER(UsageFault_Handler);
WEAK_HANDLER(SVC_Handler);
WEAK_HANDLER(DebugMon_Handler);
WEAK_HANDLER(PendSV_Handler);
WEAK_HANDLER(SysTick_Handler);
WEAK_HANDLER(WWDG_IRQHandler);
WEAK_HANDLER(PVD_AVD_IRQHandler);
WEAK_HANDLER(TAMP_STAMP_IRQHandler);
WEAK_HANDLER(RTC_WKUP_IRQHandler);
WEAK_HANDLER(FLASH_IRQHandler);
WEAK_HANDLER(RCC_IRQHandler);
WEAK_HANDLER(EXTI0_IRQHandler);
WEAK_HANDLER(EXTI1_IRQHandler);
WEAK_HANDLER(EXTI2_IRQHandler);
WEAK_HANDLER(EXTI3_IRQHandler);
WEAK_HANDLER(EXTI4_IRQHandler);
WEAK_HANDLER(DMA1_Stream0_IRQHandler);
WEAK_HANDLER(DMA1_Stream1_IRQHandler);
WEAK_HANDLER(DMA1_Stream2_IRQHandler);
WEAK_HANDLER(DMA1_Stream3_IRQHandler);
WEAK_HANDLER(DMA1_Stream4_IRQHandler);
WEAK_HANDLER(DMA1_Stream5_IRQHandler);
WEAK_HANDLER(DMA1_Stream6_IRQHandler);
WEAK_HANDLER(ADC_IRQHandler);
WEAK_HANDLER(FDCAN1_IT0_IRQHandler);
WEAK_HANDLER(FDCAN2_IT0_IRQHandler);
WEAK_HANDLER(FDCAN1_IT1_IRQHandler);
WEAK_HANDLER(FDCAN2_IT1_IRQHandler);
WEAK_HANDLER(EXTI9_5_IRQHandler);
WEAK_HANDLER(TIM1_BRK_IRQHandler);
WEAK_HANDLER(TIM1_UP_IRQHandler);
WEAK_HANDLER(TIM1_TRG_COM_IRQHandler);
WEAK_HANDLER(TIM1_CC_IRQHandler);
WEAK_HANDLER(TIM2_IRQHandler);
WEAK_HANDLER(TIM3_IRQHandler);
WEAK_HANDLER(TIM4_IRQHandler);
WEAK_HANDLER(I2C1_EV_IRQHandler);
WEAK_HANDLER(I2C1_ER_IRQHandler);
WEAK_HANDLER(I2C2_EV_IRQHandler);
WEAK_HANDLER(I2C2_ER_IRQHandler);
WEAK_HANDLER(SPI1_IRQHandler);
WEAK_HANDLER(SPI2_IRQHandler);
WEAK_HANDLER(USART1_IRQHandler);
WEAK_HANDLER(USART2_IRQHandler);
WEAK_HANDLER(USART3_IRQHandler);
WEAK_HANDLER(EXTI15_10_IRQHandler);
WEAK_HANDLER(RTC_Alarm_IRQHandler);
WEAK_HANDLER(TIM8_BRK_TIM12_IRQHandler);
WEAK_HANDLER(TIM8_UP_TIM13_IRQHandler);
WEAK_HANDLER(TIM8_TRG_COM_TIM14_IRQHandler);
WEAK_HANDLER(TIM8_CC_IRQHandler);
WEAK_HANDLER(DMA1_Stream7_IRQHandler);
WEAK_HANDLER(FMC_IRQHandler);
WEAK_HANDLER(SDMMC1_IRQHandler);
WEAK_HANDLER(TIM5_IRQHandler);
WEAK_HANDLER(SPI3_IRQHandler);
WEAK_HANDLER(UART4_IRQHandler);
WEAK_HANDLER(UART5_IRQHandler);
WEAK_HANDLER(TIM6_DAC_IRQHandler);
WEAK_HANDLER(TIM7_IRQHandler);
WEAK_HANDLER(DMA2_Stream0_IRQHandler);
WEAK_HANDLER(DMA2_Stream1_IRQHandler);
WEAK_HANDLER(DMA2_Stream2_IRQHandler);
WEAK_HANDLER(DMA2_Stream3_IRQHandler);
WEAK_HANDLER(DMA2_Stream4_IRQHandler);
WEAK_HANDLER(ETH_IRQHandler);
WEAK_HANDLER(ETH_WKUP_IRQHandler);
WEAK_HANDLER(FDCAN_CAL_IRQHandler);
WEAK_HANDLER(DMA2_Stream5_IRQHandler);
WEAK_HANDLER(DMA2_Stream6_IRQHandler);
WEAK_HANDLER(DMA2_Stream7_IRQHandler);
WEAK_HANDLER(USART6_IRQHandler);
WEAK_HANDLER(I2C3_EV_IRQHandler);
WEAK_HANDLER(I2C3_ER_IRQHandler);
WEAK_HANDLER(OTG_HS_EP1_OUT_IRQHandler);
WEAK_HANDLER(OTG_HS_EP1_IN_IRQHandler);
WEAK_HANDLER(OTG_HS_WKUP_IRQHandler);
WEAK_HANDLER(OTG_HS_IRQHandler);
WEAK_HANDLER(DCMI_IRQHandler);
WEAK_HANDLER(CRYP_IRQHandler);
WEAK_HANDLER(HASH_RNG_IRQHandler);
WEAK_HANDLER(FPU_IRQHandler);
WEAK_HANDLER(UART7_IRQHandler);
WEAK_HANDLER(UART8_IRQHandler);
WEAK_HANDLER(SPI4_IRQHandler);
WEAK_HANDLER(SPI5_IRQHandler);
WEAK_HANDLER(SPI6_IRQHandler);
WEAK_HANDLER(SAI1_IRQHandler);
WEAK_HANDLER(LTDC_IRQHandler);
WEAK_HANDLER(LTDC_ER_IRQHandler);
WEAK_HANDLER(DMA2D_IRQHandler);
WEAK_HANDLER(SAI2_IRQHandler);
WEAK_HANDLER(QUADSPI_IRQHandler);
WEAK_HANDLER(LPTIM1_IRQHandler);
WEAK_HANDLER(CEC_IRQHandler);
WEAK_HANDLER(I2C4_EV_IRQHandler);
WEAK_HANDLER(I2C4_ER_IRQHandler);
WEAK_HANDLER(SPDIF_RX_IRQHandler);
WEAK_HANDLER(OTG_FS_EP1_OUT_IRQHandler);
WEAK_HANDLER(OTG_FS_EP1_IN_IRQHandler);
WEAK_HANDLER(OTG_FS_WKUP_IRQHandler);
WEAK_HANDLER(OTG_FS_IRQHandler);
WEAK_HANDLER(DMAMUX1_OVR_IRQHandler);
WEAK_HANDLER(HRTIM1_Master_IRQHandler);
WEAK_HANDLER(HRTIM1_TIMA_IRQHandler);
WEAK_HANDLER(HRTIM1_TIMB_IRQHandler);
WEAK_HANDLER(HRTIM1_TIMC_IRQHandler);
WEAK_HANDLER(HRTIM1_TIMD_IRQHandler);
WEAK_HANDLER(HRTIM1_TIME_IRQHandler);
WEAK_HANDLER(HRTIM1_FLT_IRQHandler);
WEAK_HANDLER(DFSDM1_FLT0_IRQHandler);
WEAK_HANDLER(DFSDM1_FLT1_IRQHandler);
WEAK_HANDLER(DFSDM1_FLT2_IRQHandler);
WEAK_HANDLER(DFSDM1_FLT3_IRQHandler);
WEAK_HANDLER(SAI3_IRQHandler);
WEAK_HANDLER(SWPMI1_IRQHandler);
WEAK_HANDLER(TIM15_IRQHandler);
WEAK_HANDLER(TIM16_IRQHandler);
WEAK_HANDLER(TIM17_IRQHandler);
WEAK_HANDLER(MDIOS_WKUP_IRQHandler);
WEAK_HANDLER(MDIOS_IRQHandler);
WEAK_HANDLER(JPEG_IRQHandler);
WEAK_HANDLER(MDMA_IRQHandler);
WEAK_HANDLER(SDMMC2_IRQHandler);
WEAK_HANDLER(HSEM1_IRQHandler);
WEAK_HANDLER(ADC3_IRQHandler);
WEAK_HANDLER(DMAMUX2_OVR_IRQHandler);
WEAK_HANDLER(BDMA_Channel0_IRQHandler);
WEAK_HANDLER(BDMA_Channel1_IRQHandler);
WEAK_HANDLER(BDMA_Channel2_IRQHandler);
WEAK_HANDLER(BDMA_Channel3_IRQHandler);
WEAK_HANDLER(BDMA_Channel4_IRQHandler);
WEAK_HANDLER(BDMA_Channel5_IRQHandler);
WEAK_HANDLER(BDMA_Channel6_IRQHandler);
WEAK_HANDLER(BDMA_Channel7_IRQHandler);
WEAK_HANDLER(COMP1_IRQHandler);
WEAK_HANDLER(LPTIM2_IRQHandler);
WEAK_HANDLER(LPTIM3_IRQHandler);
WEAK_HANDLER(LPTIM4_IRQHandler);
WEAK_HANDLER(LPTIM5_IRQHandler);
WEAK_HANDLER(LPUART1_IRQHandler);
WEAK_HANDLER(WWDG_RST_IRQHandler);
WEAK_HANDLER(CRS_IRQHandler);
WEAK_HANDLER(ECC_IRQHandler);
WEAK_HANDLER(SAI4_IRQHandler);
WEAK_HANDLER(WAKEUP_PIN_IRQHandler);

__attribute__((section(".isr_vector"), used, aligned(1024)))
const uint32_t bf_h743_vectors[166] = {
    [0] = (uint32_t)&_estack, [1] = (uint32_t)Reset_Handler,
    [2] = (uint32_t)NMI_Handler, [3] = (uint32_t)HardFault_Handler,
    [4] = (uint32_t)MemManage_Handler, [5] = (uint32_t)BusFault_Handler,
    [6] = (uint32_t)UsageFault_Handler, [11] = (uint32_t)SVC_Handler,
    [12] = (uint32_t)DebugMon_Handler, [14] = (uint32_t)PendSV_Handler,
    [15] = (uint32_t)SysTick_Handler,
    [16] = (uint32_t)WWDG_IRQHandler,
    [17] = (uint32_t)PVD_AVD_IRQHandler,
    [18] = (uint32_t)TAMP_STAMP_IRQHandler,
    [19] = (uint32_t)RTC_WKUP_IRQHandler,
    [20] = (uint32_t)FLASH_IRQHandler,
    [21] = (uint32_t)RCC_IRQHandler,
    [22] = (uint32_t)EXTI0_IRQHandler,
    [23] = (uint32_t)EXTI1_IRQHandler,
    [24] = (uint32_t)EXTI2_IRQHandler,
    [25] = (uint32_t)EXTI3_IRQHandler,
    [26] = (uint32_t)EXTI4_IRQHandler,
    [27] = (uint32_t)DMA1_Stream0_IRQHandler,
    [28] = (uint32_t)DMA1_Stream1_IRQHandler,
    [29] = (uint32_t)DMA1_Stream2_IRQHandler,
    [30] = (uint32_t)DMA1_Stream3_IRQHandler,
    [31] = (uint32_t)DMA1_Stream4_IRQHandler,
    [32] = (uint32_t)DMA1_Stream5_IRQHandler,
    [33] = (uint32_t)DMA1_Stream6_IRQHandler,
    [34] = (uint32_t)ADC_IRQHandler,
    [35] = (uint32_t)FDCAN1_IT0_IRQHandler,
    [36] = (uint32_t)FDCAN2_IT0_IRQHandler,
    [37] = (uint32_t)FDCAN1_IT1_IRQHandler,
    [38] = (uint32_t)FDCAN2_IT1_IRQHandler,
    [39] = (uint32_t)EXTI9_5_IRQHandler,
    [40] = (uint32_t)TIM1_BRK_IRQHandler,
    [41] = (uint32_t)TIM1_UP_IRQHandler,
    [42] = (uint32_t)TIM1_TRG_COM_IRQHandler,
    [43] = (uint32_t)TIM1_CC_IRQHandler,
    [44] = (uint32_t)TIM2_IRQHandler,
    [45] = (uint32_t)TIM3_IRQHandler,
    [46] = (uint32_t)TIM4_IRQHandler,
    [47] = (uint32_t)I2C1_EV_IRQHandler,
    [48] = (uint32_t)I2C1_ER_IRQHandler,
    [49] = (uint32_t)I2C2_EV_IRQHandler,
    [50] = (uint32_t)I2C2_ER_IRQHandler,
    [51] = (uint32_t)SPI1_IRQHandler,
    [52] = (uint32_t)SPI2_IRQHandler,
    [53] = (uint32_t)USART1_IRQHandler,
    [54] = (uint32_t)USART2_IRQHandler,
    [55] = (uint32_t)USART3_IRQHandler,
    [56] = (uint32_t)EXTI15_10_IRQHandler,
    [57] = (uint32_t)RTC_Alarm_IRQHandler,
    [59] = (uint32_t)TIM8_BRK_TIM12_IRQHandler,
    [60] = (uint32_t)TIM8_UP_TIM13_IRQHandler,
    [61] = (uint32_t)TIM8_TRG_COM_TIM14_IRQHandler,
    [62] = (uint32_t)TIM8_CC_IRQHandler,
    [63] = (uint32_t)DMA1_Stream7_IRQHandler,
    [64] = (uint32_t)FMC_IRQHandler,
    [65] = (uint32_t)SDMMC1_IRQHandler,
    [66] = (uint32_t)TIM5_IRQHandler,
    [67] = (uint32_t)SPI3_IRQHandler,
    [68] = (uint32_t)UART4_IRQHandler,
    [69] = (uint32_t)UART5_IRQHandler,
    [70] = (uint32_t)TIM6_DAC_IRQHandler,
    [71] = (uint32_t)TIM7_IRQHandler,
    [72] = (uint32_t)DMA2_Stream0_IRQHandler,
    [73] = (uint32_t)DMA2_Stream1_IRQHandler,
    [74] = (uint32_t)DMA2_Stream2_IRQHandler,
    [75] = (uint32_t)DMA2_Stream3_IRQHandler,
    [76] = (uint32_t)DMA2_Stream4_IRQHandler,
    [77] = (uint32_t)ETH_IRQHandler,
    [78] = (uint32_t)ETH_WKUP_IRQHandler,
    [79] = (uint32_t)FDCAN_CAL_IRQHandler,
    [84] = (uint32_t)DMA2_Stream5_IRQHandler,
    [85] = (uint32_t)DMA2_Stream6_IRQHandler,
    [86] = (uint32_t)DMA2_Stream7_IRQHandler,
    [87] = (uint32_t)USART6_IRQHandler,
    [88] = (uint32_t)I2C3_EV_IRQHandler,
    [89] = (uint32_t)I2C3_ER_IRQHandler,
    [90] = (uint32_t)OTG_HS_EP1_OUT_IRQHandler,
    [91] = (uint32_t)OTG_HS_EP1_IN_IRQHandler,
    [92] = (uint32_t)OTG_HS_WKUP_IRQHandler,
    [93] = (uint32_t)OTG_HS_IRQHandler,
    [94] = (uint32_t)DCMI_IRQHandler,
    [95] = (uint32_t)CRYP_IRQHandler,
    [96] = (uint32_t)HASH_RNG_IRQHandler,
    [97] = (uint32_t)FPU_IRQHandler,
    [98] = (uint32_t)UART7_IRQHandler,
    [99] = (uint32_t)UART8_IRQHandler,
    [100] = (uint32_t)SPI4_IRQHandler,
    [101] = (uint32_t)SPI5_IRQHandler,
    [102] = (uint32_t)SPI6_IRQHandler,
    [103] = (uint32_t)SAI1_IRQHandler,
    [104] = (uint32_t)LTDC_IRQHandler,
    [105] = (uint32_t)LTDC_ER_IRQHandler,
    [106] = (uint32_t)DMA2D_IRQHandler,
    [107] = (uint32_t)SAI2_IRQHandler,
    [108] = (uint32_t)QUADSPI_IRQHandler,
    [109] = (uint32_t)LPTIM1_IRQHandler,
    [110] = (uint32_t)CEC_IRQHandler,
    [111] = (uint32_t)I2C4_EV_IRQHandler,
    [112] = (uint32_t)I2C4_ER_IRQHandler,
    [113] = (uint32_t)SPDIF_RX_IRQHandler,
    [114] = (uint32_t)OTG_FS_EP1_OUT_IRQHandler,
    [115] = (uint32_t)OTG_FS_EP1_IN_IRQHandler,
    [116] = (uint32_t)OTG_FS_WKUP_IRQHandler,
    [117] = (uint32_t)OTG_FS_IRQHandler,
    [118] = (uint32_t)DMAMUX1_OVR_IRQHandler,
    [119] = (uint32_t)HRTIM1_Master_IRQHandler,
    [120] = (uint32_t)HRTIM1_TIMA_IRQHandler,
    [121] = (uint32_t)HRTIM1_TIMB_IRQHandler,
    [122] = (uint32_t)HRTIM1_TIMC_IRQHandler,
    [123] = (uint32_t)HRTIM1_TIMD_IRQHandler,
    [124] = (uint32_t)HRTIM1_TIME_IRQHandler,
    [125] = (uint32_t)HRTIM1_FLT_IRQHandler,
    [126] = (uint32_t)DFSDM1_FLT0_IRQHandler,
    [127] = (uint32_t)DFSDM1_FLT1_IRQHandler,
    [128] = (uint32_t)DFSDM1_FLT2_IRQHandler,
    [129] = (uint32_t)DFSDM1_FLT3_IRQHandler,
    [130] = (uint32_t)SAI3_IRQHandler,
    [131] = (uint32_t)SWPMI1_IRQHandler,
    [132] = (uint32_t)TIM15_IRQHandler,
    [133] = (uint32_t)TIM16_IRQHandler,
    [134] = (uint32_t)TIM17_IRQHandler,
    [135] = (uint32_t)MDIOS_WKUP_IRQHandler,
    [136] = (uint32_t)MDIOS_IRQHandler,
    [137] = (uint32_t)JPEG_IRQHandler,
    [138] = (uint32_t)MDMA_IRQHandler,
    [140] = (uint32_t)SDMMC2_IRQHandler,
    [141] = (uint32_t)HSEM1_IRQHandler,
    [143] = (uint32_t)ADC3_IRQHandler,
    [144] = (uint32_t)DMAMUX2_OVR_IRQHandler,
    [145] = (uint32_t)BDMA_Channel0_IRQHandler,
    [146] = (uint32_t)BDMA_Channel1_IRQHandler,
    [147] = (uint32_t)BDMA_Channel2_IRQHandler,
    [148] = (uint32_t)BDMA_Channel3_IRQHandler,
    [149] = (uint32_t)BDMA_Channel4_IRQHandler,
    [150] = (uint32_t)BDMA_Channel5_IRQHandler,
    [151] = (uint32_t)BDMA_Channel6_IRQHandler,
    [152] = (uint32_t)BDMA_Channel7_IRQHandler,
    [153] = (uint32_t)COMP1_IRQHandler,
    [154] = (uint32_t)LPTIM2_IRQHandler,
    [155] = (uint32_t)LPTIM3_IRQHandler,
    [156] = (uint32_t)LPTIM4_IRQHandler,
    [157] = (uint32_t)LPTIM5_IRQHandler,
    [158] = (uint32_t)LPUART1_IRQHandler,
    [159] = (uint32_t)WWDG_RST_IRQHandler,
    [160] = (uint32_t)CRS_IRQHandler,
    [161] = (uint32_t)ECC_IRQHandler,
    [162] = (uint32_t)SAI4_IRQHandler,
    [165] = (uint32_t)WAKEUP_PIN_IRQHandler,
}; /* Reserved positions stay 0. */

void Reset_Handler(void)
{
    /* Point VTOR at this image's table (bank 1 sector 0). */
    H743_SCB_VTOR = (uint32_t)bf_h743_vectors;
    const uint32_t *src = &_sidata;
    for (uint32_t *dst = &_sdata; dst < &_edata; ++dst) *dst = *src++;
    for (uint32_t *dst = &_sbss; dst < &_ebss; ++dst) *dst = 0u;
    bf_h743_scaffold_clock_init();
    bf_h743_scaffold_timebase_init();
    for (;;) { __asm volatile("wfi"); }
}
