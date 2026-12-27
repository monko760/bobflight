# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
# STM32F405 flight backend. The bf_f405_* clock and startup components are shared
# with the F405 USB diagnostic image; everything else here is flight-only.
get_filename_component(_BF_FIRMWARE_ROOT "${CMAKE_CURRENT_LIST_DIR}/../.." ABSOLUTE)
if(NOT BOBFLIGHT_TARGET_MCU STREQUAL "STM32F405")
  message(FATAL_ERROR "F4 backend does not implement ${BOBFLIGHT_TARGET_MCU}")
endif()
set(BF_BACKEND_FAMILY "F4")
set(BF_BACKEND_MCU "${BOBFLIGHT_TARGET_MCU}")
set(BF_LINKER_SCRIPT "${_BF_FIRMWARE_ROOT}/cmake/stm32f405.ld")
set(BF_USB_MCU OPT_MCU_STM32F4)
set(BF_HAL_INCLUDE_DIRS "${_BF_FIRMWARE_ROOT}/src/hal/stm32f4")
# The CDC transmit FIFO must hold a whole "dump all" reply, as on F7.
set(BF_BACKEND_DEFINITIONS BF_F4_COMPONENT_F405XG=1 CFG_TUD_CDC_TX_BUFSIZE=8192)
set(BF_HAL_SOURCES
  src/hal/stm32f4/startup_component.c
  src/hal/stm32f4/hal_boot.c
  src/hal/stm32f4/hal_f4_priv.c
  src/hal/stm32f4/clock_plan.c
  src/hal/stm32f4/clock_start.c
  src/hal/stm32f4/clock_mmio.c
  src/hal/stm32f4/hal_clock.c
  src/hal/stm32f4/hal_gpio.c
  src/hal/stm32f4/hal_spi.c
  src/hal/stm32f4/sd_spi_hw.c
  src/hal/stm32f4/hal_adc.c
  src/hal/stm32f4/hal_uart.c
  src/hal/stm32f4/hal_tim_dma.c
  src/hal/stm32f4/hal_tim_ic.c
  src/hal/stm32f4/hal_exti.c
  src/hal/stm32f4/hal_usb_cdc.c
  src/hal/stm32f4/hal_flash.c
  src/hal/stm32f4/hal_bootloader.c
)
set(BF_NOR_HAL_SOURCE src/hal/stm32f4/nor_probe_hw.c)
set(BF_I2C_HAL_SOURCE src/hal/stm32f4/i2c_reg.c)
