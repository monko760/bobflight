/* SPDX-License-Identifier: Apache-2.0. Dedicated F7 SPI NOR binding. Discovery remains read-only.
 * Peripheral facts: ST RM0431. Board pins come from owned board IR. */
#include "hal/nor_probe_hw.h"
#include "hal/nor_storage.h"
#include "board/board.h"
#include "hal_f7_priv.h"
#include <string.h>
typedef struct {volatile uint32_t CR1,CR2,SR,DR;} nor_regs_t;
#ifdef BOBFLIGHT_NOR_HW_TEST
static nor_regs_t test_regs;static uint32_t test_en;
/* registers/clock selected by nor_select_bus() */
#define PCLK 42000000u
#else
#define PCLK hal_f7_pclk(false)
#endif
/* Selected SPI instance (from boards/<id>.yaml nor_flash.spi_bus). */
static nor_regs_t *nor_regs;
static volatile uint32_t *nor_clock_en;
static volatile uint32_t *nor_reset;
static uint32_t nor_bit;
static bool nor_apb2;
#define REGS nor_regs
#define CLOCK_EN (*nor_clock_en)
/* Only the serialized foreground owner binds. Passive clients have NULL
 * context. Once storage takes over, stale passive callbacks are inert. */
static void *storage_owner;
static nor_probe_io_t *reserved_probe;
static bool probe_issued;
#if defined(BOBFLIGHT_NOR_RX_EVIDENCE) && BOBFLIGHT_NOR_RX_EVIDENCE
static nor_f7_pair_t pair;
static bool watching,pair_lost;
#endif
static struct {const board_t *b;void *ctx;bool bound,selected,active,sent,received,error;uint8_t tx,rx;uint64_t started;} hw;
#define PIN(port,num) HAL_PIN_PACK(port##u,num##u)
typedef struct {unsigned bus;uint8_t af;bool sck;hal_pin_t pin;} nor_af_t;
/* Implemented SPI signal routes (ST DS11853 F722 / DS10916 F745 alternate function tables).
 * sck=true marks SCK pins; otherwise the pin may be MISO or MOSI as listed. */
static const nor_af_t nor_routes[]={
 {1,5,true,PIN(0,5)},{1,5,true,PIN(1,3)},{1,5,false,PIN(0,6)},{1,5,false,PIN(1,4)},{1,5,false,PIN(0,7)},{1,5,false,PIN(1,5)},
 {2,5,true,PIN(0,9)},{2,5,true,PIN(1,10)},{2,5,true,PIN(1,13)},{2,5,true,PIN(3,3)},{2,5,true,PIN(8,1)},
 {2,5,false,PIN(1,14)},{2,5,false,PIN(2,2)},{2,5,false,PIN(8,2)},{2,5,false,PIN(1,15)},{2,5,false,PIN(2,1)},{2,5,false,PIN(2,3)},{2,5,false,PIN(8,3)},
 {3,6,true,PIN(1,3)},{3,6,true,PIN(2,10)},{3,6,false,PIN(1,4)},{3,6,false,PIN(2,11)},{3,6,false,PIN(1,5)},{3,6,false,PIN(2,12)},{3,5,false,PIN(3,6)} /* PD6 is AF5, not AF6 */,
 {4,5,true,PIN(4,2)},{4,5,true,PIN(4,12)},{4,5,false,PIN(4,5)},{4,5,false,PIN(4,13)},{4,5,false,PIN(4,6)},{4,5,false,PIN(4,14)},
};
#undef PIN
static bool nor_pin_af(unsigned bus,hal_pin_t pin,bool sck,uint8_t *af){
 for(unsigned i=0;i<sizeof nor_routes/sizeof nor_routes[0];i++)
  if(nor_routes[i].bus==bus&&nor_routes[i].pin==pin&&nor_routes[i].sck==sck){*af=nor_routes[i].af;return true;}
 return false;
}
/* SPI1 0x40013000 APB2ENR/RSTR bit 12; SPI2 0x40003800 APB1 bit 14;
 * SPI3 0x40003C00 APB1 bit 15; SPI4 0x40013400 APB2 bit 13. */
static bool nor_select_bus(unsigned bus){
 uintptr_t base;uint32_t bit;bool apb2;
 switch(bus){
  case 1:base=0x40013000u;bit=12;apb2=true;break;
  case 2:base=0x40003800u;bit=14;apb2=false;break;
  case 3:base=0x40003C00u;bit=15;apb2=false;break;
  case 4:base=0x40013400u;bit=13;apb2=true;break;
  default:return false;
 }
#ifdef BOBFLIGHT_NOR_HW_TEST
 (void)base;nor_regs=&test_regs;nor_clock_en=&test_en;
#else
 nor_regs=(nor_regs_t *)base;
 nor_clock_en=apb2?&HAL_F7_RCC->APB2ENR:&HAL_F7_RCC->APB1ENR;
 nor_reset=apb2?&HAL_F7_RCC->APB2RSTR:&HAL_F7_RCC->APB1RSTR;
#endif
 nor_bit=1u<<bit;nor_apb2=apb2;return true;
}
static void select_chip(bool select,void *ctx){
 if(!hw.bound||ctx!=hw.ctx)return;
#if defined(BOBFLIGHT_NOR_RX_EVIDENCE) && BOBFLIGHT_NOR_RX_EVIDENCE
 if(watching && ctx==storage_owner){
  if(hw.selected==select || hw.active)pair_lost=true;
  if(select){if(!++pair.frame)pair_lost=true;pair.position=0;}
  pair.selected=select;
 }
#endif
 hw.selected=select;
 hal_gpio_write(hw.b->flash_cs_pin,!select);
}
static void cancel_io(void *ctx){
 if(!hw.bound||ctx!=hw.ctx)return;
 if(!ctx||hw.selected)select_chip(false,ctx);
 REGS->CR1=0;hw.bound=false;hw.active=false;hw.error=false;
}
static void start_byte(uint8_t tx,void *ctx){
 if(ctx!=hw.ctx)return;
 if(!hw.bound||hw.active){hw.error=true;return;}
 hw.active=true;hw.tx=tx;hw.sent=hw.received=false;hw.started=hal_micros();
}
static int poll_byte(uint8_t *rx,void *ctx){
 if(ctx!=hw.ctx||!rx||!hw.bound||hw.error||!hw.active)return -1;
 uint64_t now=hal_micros();if(now<hw.started||now-hw.started>=2000u){hw.error=true;return -1;}
 uint32_t sr=REGS->SR;if(sr&((1u<<5)|(1u<<6)|(1u<<8))){hw.error=true;return -1;}
 /* A stale RX byte or a busy bus before the next storage byte makes
  * the reply ambiguous. Do not treat it as valid data or blank space. */
 if(ctx&&!hw.sent&&(sr&(1u|128u))){hw.error=true;return -1;}
 if(!hw.sent){if(!(sr&2u))return 0;*(volatile uint8_t *)&REGS->DR=hw.tx;hw.sent=true;return 0;}
 if(!hw.received){if(!(sr&1u))return 0;hw.rx=*(volatile uint8_t *)&REGS->DR;hw.received=true;}
 if(REGS->SR&(1u<<7))return 0;
#if defined(BOBFLIGHT_NOR_RX_EVIDENCE) && BOBFLIGHT_NOR_RX_EVIDENCE
 if(watching && ctx==storage_owner){
  ++pair.completed;
  ++pair.position;
  if(!hw.selected || !pair.completed || !pair.position)pair_lost=true;
  pair.tx=hw.tx;pair.rx=hw.rx;
 }
#endif
 *rx=hw.rx;hw.active=false;return 1;
}
static bool bind_nor(nor_probe_io_t *io,void *ctx){
 if(!io)return false;
 *io=(nor_probe_io_t){0};const board_t *b=board_get();
 unsigned bus=b?b->flash_spi_bus:0u;uint8_t af_sck=0,af_miso=0,af_mosi=0;
 if(hw.bound||!b||!board_mmio_permitted()||!hal_time_high_resolution()||(strcmp(b->mcu_family,"STM32F722")&&strcmp(b->mcu_family,"STM32F745")))return false;
 /* Bus and pins come from the generated board header; the bus must not be shared
  * with the gyro or SD, and every signal pin must be an implemented route. */
 if(!bus||b->gyro_spi_bus==bus||b->sd_spi_bus==bus)return false;
 if(!hal_pin_valid(b->flash_cs_pin)||b->flash_cs_pin==b->flash_sck_pin||b->flash_cs_pin==b->flash_miso_pin||b->flash_cs_pin==b->flash_mosi_pin)return false;
 if(!nor_pin_af(bus,b->flash_sck_pin,true,&af_sck)||!nor_pin_af(bus,b->flash_miso_pin,false,&af_miso)||!nor_pin_af(bus,b->flash_mosi_pin,false,&af_mosi))return false;
 if(b->flash_miso_pin==b->flash_mosi_pin||b->flash_sck_pin==b->flash_miso_pin||b->flash_sck_pin==b->flash_mosi_pin)return false;
 if(!nor_select_bus(bus))return false;
#ifdef BOBFLIGHT_NOR_HW_TEST
 uint32_t hz=PCLK/2u;
#else
 uint32_t hz=hal_f7_pclk(nor_apb2)/2u; /* SPI2/3 on APB1, SPI1/4 on APB2 */
#endif
 unsigned br=0;while(hz>500000u&&br<7u){hz/=2u;br++;}
 if(!hz||hz>500000u)return false;
 memset(&hw,0,sizeof hw);hw.b=b;hw.ctx=ctx;hw.bound=true;
 hal_gpio_cfg_t input={HAL_GPIO_IN,HAL_GPIO_PULL_UP,HAL_GPIO_SPEED_MED,0};
 hal_gpio_cfg_t output={HAL_GPIO_OUT,HAL_GPIO_PULL_UP,HAL_GPIO_SPEED_MED,0};
 hal_gpio_cfg_t af={HAL_GPIO_AF,HAL_GPIO_PULL_NONE,HAL_GPIO_SPEED_MED,5};
 if(!hal_gpio_configure(b->flash_cs_pin,&input)){hw.bound=false;return false;}
 hal_gpio_write(b->flash_cs_pin,true);
 if(!hal_gpio_configure(b->flash_cs_pin,&output)){hw.bound=false;return false;}
 CLOCK_EN|=nor_bit;(void)CLOCK_EN;
#ifndef BOBFLIGHT_NOR_HW_TEST
 *nor_reset|=nor_bit;*nor_reset&=~nor_bit;
#endif
 REGS->CR1=0;
 af.af=af_sck;bool pins_ok=hal_gpio_configure(b->flash_sck_pin,&af);
 af.af=af_miso;pins_ok=hal_gpio_configure(b->flash_miso_pin,&af)&&pins_ok;
 af.af=af_mosi;pins_ok=hal_gpio_configure(b->flash_mosi_pin,&af)&&pins_ok;
 if(!pins_ok){cancel_io(ctx);return false;}
 REGS->CR2=(7u<<8)|(1u<<12); /* 8-bit transfers, quarter FIFO threshold */
 REGS->CR1=(1u<<2)|(br<<3)|(1u<<8)|(1u<<9)|(1u<<6); /* mode0, software NSS */
 *io=(nor_probe_io_t){select_chip,start_byte,poll_byte,cancel_io,ctx};return true;
}

bool nor_f7_storage_reserve(void *owner,nor_probe_io_t *discovery){
 if(!owner||!discovery||owner==discovery||storage_owner||hw.bound)return false;
 storage_owner=owner;
 reserved_probe=discovery;
 probe_issued=false;
 return true;
}

bool nor_probe_hw_bind(nor_probe_io_t *io){
 if(!storage_owner)return bind_nor(io,NULL);
 if(hw.bound)return false;
 if(!reserved_probe||io!=reserved_probe||probe_issued)return false;
 probe_issued=true;
 return bind_nor(io,reserved_probe);
}

/* Only an unsuccessful discovery can release the reservation. Never
 * hand back a storage binding where bus or chip state may be uncertain. */
void nor_f7_storage_abandon_probe(void *owner){
 if(owner&&storage_owner==owner&&reserved_probe&&!hw.bound){
  reserved_probe=NULL;
  storage_owner=NULL;
 }
}

bool nor_f7_storage_claim(void *owner,const nor_probe_io_t *retired,nor_probe_io_t *out){
 if(!owner||owner!=storage_owner||hw.bound||!probe_issued||!retired||
    retired!=reserved_probe||hw.ctx!=reserved_probe||!out||out==retired||retired->ctx!=reserved_probe||
    retired->select!=select_chip||retired->start!=start_byte||
    retired->poll!=poll_byte||retired->cancel!=cancel_io)return false;
 if(!bind_nor(out,owner))return false;
 reserved_probe=NULL;
 return true;
}

bool nor_f7_storage_owns(void *owner,const nor_probe_io_t *io){
 return owner&&owner==storage_owner&&!reserved_probe&&hw.bound&&hw.ctx==owner&&io&&
        io->ctx==owner&&io->select==select_chip&&io->start==start_byte&&
        io->poll==poll_byte&&io->cancel==cancel_io;
}

#if defined(BOBFLIGHT_NOR_RX_EVIDENCE) && BOBFLIGHT_NOR_RX_EVIDENCE
bool nor_f7_storage_watch(void *owner,const nor_probe_io_t *io){
 if(watching||!nor_f7_storage_owns(owner,io)||hw.selected||hw.active||hw.error)return false;
 watching=true;
 return true;
}

bool nor_f7_storage_pair(void *owner,const nor_probe_io_t *io,nor_f7_pair_t *out){
 if(!out)return false;
 *out=(nor_f7_pair_t){0};
 if(!watching||!nor_f7_storage_owns(owner,io)||hw.error||pair_lost)return false;
 *out=pair;
 return true;
}
#endif
