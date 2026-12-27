# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
#
# arm-none-eabi toolchain for STM32F405 (Cortex-M4F, single-precision FPU).
#   cmake -S . -B build-<board> -DCMAKE_TOOLCHAIN_FILE=cmake/stm32f405.cmake \
#     -DBOBFLIGHT_BOARD=<board_id> -DBOBFLIGHT_HOST_SMOKE=OFF

set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)

set(CMAKE_C_COMPILER arm-none-eabi-gcc)
set(CMAKE_CXX_COMPILER arm-none-eabi-g++)
set(CMAKE_ASM_COMPILER arm-none-eabi-gcc)
set(CMAKE_OBJCOPY arm-none-eabi-objcopy)
set(CMAKE_SIZE arm-none-eabi-size)

set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)

set(MCU_FLAGS "-mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard")
set(CMAKE_C_FLAGS_INIT "${MCU_FLAGS} -ffunction-sections -fdata-sections")
set(CMAKE_EXE_LINKER_FLAGS_INIT "${MCU_FLAGS} -Wl,--gc-sections")

set(BOBFLIGHT_TARGET_MCU "STM32F405" CACHE STRING "MCU family")
