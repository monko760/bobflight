/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * Load board_t from generated IR header. Pin *values* may be GPLv3-derived
 * facts (see pins_generated.h). This .c is Apache-2.0 and does not include
 * Betaflight config.h.
 */
#include "board/board.h"
#include "board/pins_generated.h"

#include <string.h>

static board_t g_board;
static bool target_mcu_ok=true;

const board_t *board_get(void)
{
    return &g_board;
}

bool board_ir_load_dummy(board_t *out)
{
    if (!out) {
        return false;
    }
    memset(out, 0, sizeof(*out));

    strncpy(out->board_id, BOARD_GENERATED_ID, BOARD_ID_MAX - 1);
    out->is_dummy = (BOARD_GENERATED_IS_DUMMY != 0);
    out->ir_verified = (BOARD_GENERATED_IR_VERIFIED != 0);
    out->ir_bf_derived = (BOARD_GENERATED_IR_BF_DERIVED != 0);

    strncpy(out->mcu_family, BOARD_GENERATED_MCU_FAMILY, sizeof(out->mcu_family) - 1);
    out->hse_mhz = BOARD_GENERATED_HSE_MHZ;

    strncpy(out->gyro_chip, BOARD_GENERATED_GYRO_CHIP, sizeof(out->gyro_chip) - 1);
    out->gyro_spi_bus = BOARD_GENERATED_GYRO_SPI;
    out->gyro_cs_pin = BOARD_GENERATED_GYRO_CS;
    out->gyro_sck_pin = BOARD_GENERATED_GYRO_SCK;
    out->gyro_miso_pin = BOARD_GENERATED_GYRO_MISO;
    out->gyro_mosi_pin = BOARD_GENERATED_GYRO_MOSI;
    out->gyro_exti_pin = BOARD_GENERATED_GYRO_EXTI;
    strncpy(out->gyro_align, BOARD_GENERATED_GYRO_ALIGN, sizeof(out->gyro_align) - 1);
#ifndef BOBFLIGHT_BOARD_GYRO_LOOP_8K
#define BOBFLIGHT_BOARD_GYRO_LOOP_8K 0
#endif
#ifndef BOBFLIGHT_BOARD_LOOP_DEFAULT_HZ
#define BOBFLIGHT_BOARD_LOOP_DEFAULT_HZ 0u /* 0 = 1000 (no gyro.loop_default_hz) */
#endif
    out->gyro_loop_8k = (BOBFLIGHT_BOARD_GYRO_LOOP_8K != 0);
    out->loop_default_hz = BOBFLIGHT_BOARD_LOOP_DEFAULT_HZ;

    out->sd_spi_bus=BOARD_GENERATED_SD_SPI;
    out->sd_cs_pin=BOARD_GENERATED_SD_CS;
    out->sd_sck_pin=BOARD_GENERATED_SD_SCK;
    out->sd_miso_pin=BOARD_GENERATED_SD_MISO;
    out->sd_mosi_pin=BOARD_GENERATED_SD_MOSI;
    out->sd_detect_pin=BOARD_GENERATED_SD_DETECT;

    out->flash_spi_bus=BOARD_GENERATED_FLASH_SPI;
    out->flash_cs_pin=BOARD_GENERATED_FLASH_CS;
    out->flash_sck_pin=BOARD_GENERATED_FLASH_SCK;
    out->flash_miso_pin=BOARD_GENERATED_FLASH_MISO;
    out->flash_mosi_pin=BOARD_GENERATED_FLASH_MOSI;

    out->baro_i2c_bus=BOARD_GENERATED_BARO_I2C;
    out->baro_scl_pin=BOARD_GENERATED_BARO_SCL;
    out->baro_sda_pin=BOARD_GENERATED_BARO_SDA;

    out->motor_count = BOARD_MOTOR_MAX;
    out->motors[0].pin = BOARD_GENERATED_MOTOR1_PIN;
    out->motors[0].timer = (uint8_t)BOARD_GENERATED_MOTOR1_TIM;
    out->motors[0].channel = (uint8_t)BOARD_GENERATED_MOTOR1_CH;
    out->motors[1].pin = BOARD_GENERATED_MOTOR2_PIN;
    out->motors[1].timer = (uint8_t)BOARD_GENERATED_MOTOR2_TIM;
    out->motors[1].channel = (uint8_t)BOARD_GENERATED_MOTOR2_CH;
    out->motors[2].pin = BOARD_GENERATED_MOTOR3_PIN;
    out->motors[2].timer = (uint8_t)BOARD_GENERATED_MOTOR3_TIM;
    out->motors[2].channel = (uint8_t)BOARD_GENERATED_MOTOR3_CH;
    out->motors[3].pin = BOARD_GENERATED_MOTOR4_PIN;
    out->motors[3].timer = (uint8_t)BOARD_GENERATED_MOTOR4_TIM;
    out->motors[3].channel = (uint8_t)BOARD_GENERATED_MOTOR4_CH;

    out->rx_uart = BOARD_GENERATED_RX_UART;
    out->rx_pin = BOARD_GENERATED_RX_PIN;
    out->tx_pin = BOARD_GENERATED_TX_PIN;
    strncpy(out->rx_protocol, BOARD_GENERATED_RX_PROTO, sizeof(out->rx_protocol) - 1);

    out->usb_enable_cdc = true;
    return true;
}

bool board_init(void)
{
    bool loaded=board_ir_load_dummy(&g_board);
#if defined(BOBFLIGHT_MCU) && defined(BOBFLIGHT_TARGET_MCU_STM32F722)
    /* RM0431 F72x/73x device family + ST F722 FLASHSIZE register.
     * Not proof of board identity; reject wrong family/capacity before peripherals. */
#if BOARD_GENERATED_FLASH_KIB == 0u
#error "boards/<id>.yaml must give mcu.flash_kib for a board whose FLASHSIZE is checked at boot"
#endif
    target_mcu_ok=((*(volatile const uint32_t *)(uintptr_t)0xE0042000u & 0xFFFu)==0x452u);
    if(target_mcu_ok)target_mcu_ok=(*(volatile const uint16_t *)(uintptr_t)0x1FF07A22u==BOARD_GENERATED_FLASH_KIB);
#elif defined(BOBFLIGHT_MCU) && defined(BOBFLIGHT_TARGET_MCU_STM32F405)
    /* RM0090: DBGMCU_IDCODE DEV_ID 0x413 (F405/407/415/417), FLASHSIZE 0x1FFF7A22. */
    target_mcu_ok=((*(volatile const uint32_t *)(uintptr_t)0xE0042000u & 0xFFFu)==0x413u);
    if(target_mcu_ok)target_mcu_ok=(*(volatile const uint16_t *)(uintptr_t)0x1FFF7A22u==BOARD_GENERATED_FLASH_KIB);
#endif
    return loaded && target_mcu_ok;
}

bool board_mmio_permitted(void)
{
    if (g_board.is_dummy || !target_mcu_ok) {
        return false;
    }
    return g_board.ir_verified || g_board.ir_bf_derived;
}

bool board_pins_live(void)
{
    return target_mcu_ok && !g_board.is_dummy && (g_board.ir_verified || g_board.ir_bf_derived);
}

/* Selectable serial RX UARTs come only from the board definition
 * (boards/<board_id>.yaml `uarts:` -> BOARD_GENERATED_UART_TABLE). */
typedef struct { uint8_t uart; hal_pin_t tx, rx; } board_uart_row_t;
#if BOARD_GENERATED_UART_COUNT > 0
static const board_uart_row_t k_uarts[BOARD_GENERATED_UART_COUNT] = { BOARD_GENERATED_UART_TABLE };
#endif

bool board_select_rx_uart(unsigned uart){
#if BOARD_GENERATED_UART_COUNT > 0
    for(unsigned i=0;i<BOARD_GENERATED_UART_COUNT;i++){
        if(k_uarts[i].uart==uart){
            g_board.rx_uart=uart;g_board.rx_pin=k_uarts[i].rx;g_board.tx_pin=k_uarts[i].tx;return true;
        }
    }
#else
    (void)uart;
#endif
    return false;
}

unsigned board_rx_uart_count(void){
    return (unsigned)BOARD_GENERATED_UART_COUNT;
}

bool board_rx_uart_listed(unsigned uart){
#if BOARD_GENERATED_UART_COUNT > 0
    for(unsigned i=0;i<BOARD_GENERATED_UART_COUNT;i++){
        if(k_uarts[i].uart==uart)return true;
    }
#else
    (void)uart;
#endif
    return false;
}

bool board_dshot_bidir_capture_layout(const board_t *b){
    static const uint8_t tim[4]={3u,3u,1u,1u}, ch[4]={3u,4u,1u,2u};
    if(!b||b->motor_count<4u)return false;
    for(unsigned i=0;i<4u;i++){
        if(b->motors[i].timer!=tim[i]||b->motors[i].channel!=ch[i])return false;
    }
    return true;
}
