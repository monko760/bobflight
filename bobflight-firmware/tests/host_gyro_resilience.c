/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * F7 gyro transient SPI error recovery: real gyro.c + arming.c against an
 * MPU6000-class register mock (same fixture style as host_gyro_health.c).
 *  - a single / brief SPI read failure (< 8 consecutive) does not latch the
 *    gyro unhealthy, reuses the last good sample, and recovers;
 *  - 8 consecutive failed reads latch unhealthy and disarm;
 *  - stuck detection is unchanged: identical raw output for > 50 ms while
 *    armed latches stuck and disarms; 50 ms or less does not trip.
 */
#include "drivers/gyro.h"
#include "flight/arming.h"
#include "board/board.h"
#include "hal/hal.h"
#include <stdio.h>
#include <string.h>
static uint32_t now;
uint32_t hal_millis(void){return now;}
bool hal_usb_cdc_connected(void){return true;}
static board_t b; static unsigned char regs[128]; static bool broken;
const board_t *board_get(void){return &b;}
bool board_pins_live(void){return true;} bool board_mmio_permitted(void){return false;}
bool failsafe_active(void){return false;}
static const float rc[16];
const float *rx_channels(void){return rc;}
bool arming_rate_only(void){return true;}
static bool spi_fast;
hal_spi_bus_t *hal_spi_open(unsigned n){spi_fast=false;return n==4?(hal_spi_bus_t*)&b:0;}
bool hal_exti_attach(hal_pin_t p,hal_exti_cb_t cb,void *ctx){(void)p;(void)cb;(void)ctx;return false;}
void hal_delay_ms(uint32_t ms){(void)ms;}
uint32_t hal_spi_set_hz(hal_spi_bus_t *bus,uint32_t max_hz){(void)bus;spi_fast=max_hz>1000000u;return spi_fast?13500000u:843750u;}
bool hal_spi_transfer(hal_spi_bus_t *bus,hal_pin_t cs,const uint8_t *tx,uint8_t *rx,size_t n){
 (void)bus;(void)cs; if(broken) return false; memset(rx,0,n);
 if(tx[0]&128){ const unsigned reg=tx[0]&127u; for(size_t i=1;i<n;i++) rx[i]=regs[reg+i-1]; }
 else if(n==2) regs[tx[0]]=tx[1];
 return true;
}
static void raw(int x,int y,int z){unsigned a=0x43;int v[3]={x,y,z};for(unsigned i=0;i<3;i++){regs[a]=(unsigned)v[i]>>8;regs[a+1]=(unsigned char)v[i];a+=2;}}
#define CHECK(x) do{if(!(x)){fprintf(stderr,"failed line %d: %s\n",__LINE__,#x);return 1;}}while(0)
static void fresh(void){
 memset(regs,0,sizeof regs); broken=false; strcpy(b.board_id,"dummy"); strcpy(b.gyro_chip,"MPU6000");
 regs[0x75]=0x68; regs[0x3a]=1; arming_init(); gyro_init(); raw(160,-320,480);
}
static bool arm(void){return arming_try_arm()&&arming_state()==ARM_ARMED;}
static float d[3];
/* One good sample, changing raw so the stuck window never trips. */
static bool good(int k){ now++; raw(160+k,-320,480); return gyro_sample(d); }

int main(void){
 b.gyro_spi_bus=4; b.gyro_cs_pin=HAL_PIN_PACK(4,4);
 CHECK(GYRO_SPI_FAIL_LATCH_READS==8u);

 /* Single SPI error while armed: sample reused, healthy, still armed. */
 fresh(); CHECK(gyro_is_healthy() && good(0) && arm());
 const float last0=d[0], last1=d[1], last2=d[2];
 broken=true; now++; CHECK(gyro_sample(d));
 CHECK(d[0]==last0 && d[1]==last1 && d[2]==last2);
 CHECK(gyro_is_healthy() && gyro_health()==GYRO_HEALTH_OK && arming_state()==ARM_ARMED);
 broken=false; CHECK(good(1) && gyro_is_healthy() && arming_state()==ARM_ARMED);

 /* Brief run of 7 consecutive failures: still healthy and armed; recovers. */
 fresh(); CHECK(good(0) && arm());
 broken=true; for(unsigned i=0;i<GYRO_SPI_FAIL_LATCH_READS-1u;i++){ now++; CHECK(gyro_sample(d)); }
 CHECK(gyro_is_healthy() && arming_state()==ARM_ARMED);
 broken=false; CHECK(good(1) && gyro_is_healthy() && arming_state()==ARM_ARMED);
 /* Intermittent single failures separated by good reads never add up. */
 for(unsigned r=0;r<50;r++){ broken=true; now++; CHECK(gyro_sample(d)); broken=false; CHECK(good((int)r)); }
 CHECK(gyro_is_healthy() && arming_state()==ARM_ARMED);

 /* Sustained: 8 consecutive failed reads latch unhealthy and disarm. */
 fresh(); CHECK(good(0) && arm());
 broken=true;
 for(unsigned i=0;i<GYRO_SPI_FAIL_LATCH_READS-1u;i++){ now++; CHECK(gyro_sample(d) && gyro_is_healthy()); }
 now++; CHECK(!gyro_sample(d));
 CHECK(!gyro_is_healthy() && arming_state()==ARM_DISARMED);
 broken=false; CHECK(!good(2) && !gyro_is_healthy() && !arm());   /* latched until reboot */
 fresh(); CHECK(gyro_is_healthy() && good(0));                    /* re-init clears */

 /* 8 kHz: 8 failed reads in a row is ~1 ms of reused data, still bounded. */
 fresh(); CHECK(good(0) && arm());
 broken=true; for(unsigned i=0;i<GYRO_SPI_FAIL_LATCH_READS;i++){ (void)gyro_sample(d); }
 CHECK(!gyro_is_healthy() && arming_state()==ARM_DISARMED);

 /* Stuck window unchanged (reviewed): 50 ms identical raw while armed is ok,
  * > 50 ms latches stuck and disarms. */
 fresh(); CHECK(arm()); now++; CHECK(gyro_sample(d));
 { const uint32_t t0=now; for(unsigned i=0;i<50;i++){ now++; CHECK(gyro_sample(d)); } CHECK(now-t0==50 && gyro_health()==GYRO_HEALTH_OK); }
 now++; CHECK(!gyro_sample(d) && gyro_health()==GYRO_HEALTH_STUCK && arming_state()==ARM_DISARMED);
 /* Brief identical run (40 ms) broken by a change never trips. */
 fresh(); CHECK(arm());
 for(unsigned r=0;r<5;r++){ raw(7,7,7+(int)(r&1u)); for(unsigned i=0;i<40;i++){ now++; CHECK(gyro_sample(d)); } }
 CHECK(gyro_health()==GYRO_HEALTH_OK && arming_state()==ARM_ARMED);

 puts("PASS F7 gyro resilience: single/brief SPI errors ride through on last good sample, 8 consecutive latch + disarm, stuck window unchanged (>50 ms armed)");
 return 0;
}
