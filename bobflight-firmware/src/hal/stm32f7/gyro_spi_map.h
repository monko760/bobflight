/* SPDX-License-Identifier: Apache-2.0
 * Public peripheral/register facts: ST RM0385 (F745), RM0431 (F722).
 * Board wiring facts: owned YAML IR and its pinned source references.
 *
 * The gyro SPI peripheral is chosen from the board's generated gyro SPI bus
 * and the generated SCK/MISO/MOSI pins, which must be one of the implemented
 * AF5 signal routes of that bus. CS is a plain GPIO output and may be any
 * valid pin. No board name is consulted.
 */
#ifndef BOBFLIGHT_GYRO_SPI_MAP_H
#define BOBFLIGHT_GYRO_SPI_MAP_H
#include "board/board.h"
#include <string.h>
static inline bool gyro_spi_signal_route(unsigned bus,hal_pin_t sck,hal_pin_t miso,hal_pin_t mosi){
 /* SPI1 AF5: SCK PA5/PB3, MISO PA6/PB4, MOSI PA7/PB5. */
 if(bus==1u)return (sck==HAL_PIN_PACK(0,5)||sck==HAL_PIN_PACK(1,3))&&
                   (miso==HAL_PIN_PACK(0,6)||miso==HAL_PIN_PACK(1,4))&&
                   (mosi==HAL_PIN_PACK(0,7)||mosi==HAL_PIN_PACK(1,5));
 /* SPI4 AF5: SCK PE2/PE12, MISO PE5/PE13, MOSI PE6/PE14. */
 if(bus==4u)return (sck==HAL_PIN_PACK(4,2)||sck==HAL_PIN_PACK(4,12))&&
                   (miso==HAL_PIN_PACK(4,5)||miso==HAL_PIN_PACK(4,13))&&
                   (mosi==HAL_PIN_PACK(4,6)||mosi==HAL_PIN_PACK(4,14));
 return false;
}
static inline bool gyro_spi_map(const board_t *b,unsigned index,uintptr_t *base,uint32_t *enable){
 if(!b||!base||!enable||index!=b->gyro_spi_bus)return false;
 if(!hal_pin_valid(b->gyro_cs_pin))return false;
 if(b->gyro_cs_pin==b->gyro_sck_pin||b->gyro_cs_pin==b->gyro_miso_pin||b->gyro_cs_pin==b->gyro_mosi_pin)return false;
 if(!gyro_spi_signal_route(index,b->gyro_sck_pin,b->gyro_miso_pin,b->gyro_mosi_pin))return false;
 if(index==1u){*base=0x40013000u;*enable=1u<<12;return true;}
 if(index==4u){*base=0x40013400u;*enable=1u<<13;return true;}
 return false;
}
#endif
