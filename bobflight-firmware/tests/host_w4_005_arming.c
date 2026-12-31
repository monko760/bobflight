/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * W4-005 (owner decision 2026-12-31 UTC): bench-only arming blocks removed;
 * every standard safety check still refuses arming on its own.
 * Real scheduler/tasks/RX/arming/failsafe/attitude/PID/mixer/DShot; hardware and
 * gyro are mocked (same harness style as host_n6_modes_runtime). arming.c is
 * compiled with BOBFLIGHT_MCU=1 so the MCU-only checks (no-motor-output,
 * receiver-stale, gravity-not-ready, gyro-not-ready) are exercised.
 * argv[1]: motor (motor-backed main image, FLIGHT_ENABLE=1),
 *          sensor (sensor-only image, FLIGHT_ENABLE unset),
 *          relaxed (motor image built with the host-test relaxed accel policy).
 */
#include "sched/scheduler.h"
#include "sched/tasks.h"
#include "drivers/rx.h"
#include "drivers/rx_internal.h"
#include "drivers/dshot.h"
#include "drivers/gyro.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "flight/attitude.h"
#include "flight/config.h"
#include "flight/mode_range.h"
#include "flight/pid.h"
#include "flight/rates.h"
#include "board/board.h"
#include "hal/hal.h"
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <math.h>
#define REQUIRE(c) do { if(!(c)) { fprintf(stderr,"FAIL line %d: %s\n",__LINE__,#c);exit(1); } } while(0)
static uint64_t now;
static float gyro_vec[3],accel[3]={0,0,1};
static board_t board;
static bool gyro_ok=true, gyro_cal_ok=true, flight_ready=true, rate_ready=true;
struct hal_tim_dma {unsigned index;};
static struct hal_tim_dma slots[4];
static unsigned opens;
uint64_t hal_micros(void){return now;}
uint32_t hal_millis(void){return (uint32_t)(now/1000);}
bool hal_usb_cdc_connected(void){return true;}
const board_t *board_get(void){return &board;}
bool board_pins_live(void){return true;}
bool board_mmio_permitted(void){return true;}
void hal_gpio_init(hal_pin_t p,hal_gpio_mode_t m){(void)p;(void)m;}
void hal_gpio_write(hal_pin_t p,bool v){(void)p;(void)v;}
bool hal_tim_dma_set_bit_rate(uint32_t h){return h==300000 || h==600000;}
bool dshot_bidir_enabled(void){return false;}
void dshot_telem_arm_listen(unsigned motor){(void)motor;}
void dshot_telem_arm_listen_all(void){}
void dshot_telem_poll_all(void){}
hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *c){(void)c;REQUIRE(opens<4);slots[opens].index=opens;return &slots[opens++];}
bool hal_tim_dma_start_burst(hal_tim_dma_t *s,const uint16_t *w,size_t n){(void)s;REQUIRE(n==20);for(unsigned j=0;j<16;j++){REQUIRE(w[j]==3||w[j]==6);}return true;}
hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *c){(void)c;return (hal_uart_t*)&board;}
size_t hal_uart_read(hal_uart_t *u,uint8_t *b,size_t n){(void)u;(void)b;(void)n;return 0;}
void cli_poll(void){}
void pid_diag_update(uint64_t t,const float g[3]){(void)t;(void)g;}
void gyro_calibration_tick(void){}
bool gyro_manual_calibration_active(void){return false;}
bool gyro_calibrated(void){return gyro_cal_ok;}
bool gyro_flight_ready(void){return flight_ready;}
bool gyro_rate_ready(void){return rate_ready;}
bool gyro_is_healthy(void){return gyro_ok;}
bool gyro_sample(float g[3]){memcpy(g,gyro_vec,sizeof(gyro_vec));return true;}
void gyro_filter(const float in[3],float out[3]){memcpy(out,in,sizeof(gyro_vec));}
const float *gyro_accel_g(void){return accel;}

static float chan[16];
static void controls(float throttle,float arm){chan[3]=throttle;chan[4]=arm;rx_stub_set_channels(chan,16,true);}
static void step(void){now+=1000;rx_stub_set_channels(chan,16,true);scheduler_run();bg_failsafe_tick();}
static void steps(unsigned n){for(unsigned i=0;i<n;i++)step();}
static void setup(void){
 if(now<1000000)now=1000000;
 opens=0;memset(chan,0,sizeof chan);
 gyro_ok=gyro_cal_ok=flight_ready=rate_ready=true;accel[0]=0;accel[1]=0;accel[2]=1;
 strcpy(board.board_id,"matek_f722_px");board.motor_count=4;board.rx_uart=2;board.rx_pin=HAL_PIN_PACK(0,1);
 for(unsigned i=0;i<4;i++)board.motors[i]=(board_motor_ch_t){HAL_PIN_PACK(1,i),3,i+1};
 config_init();config_beacon_defaults();mode_range_init();rx_init();failsafe_init();arming_init();arming_set_gyro_healthy(true);arming_set_settings_ok(true);attitude_init();rates_init();pid_init();dshot_init();scheduler_init(1000,1);
 REQUIRE(dshot_is_healthy());
 REQUIRE(control_mode_set(CONTROL_MODE_ANGLE) || control_mode_requested()==CONTROL_MODE_ANGLE);
 steps(50); /* attitude settles level */
 REQUIRE(attitude_ready());
}
static void witness(void){controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);}
static void arm_edge(void){controls(0,-1);step();controls(0,1);step();}
static bool is(const char *a,const char *b){return a&&b&&!strcmp(a,b);}
/* Refused attempt: still disarmed, and with the ARM switch back off the CLI check
 * (same gate as the switch) names the expected token. */
static void expect_refused(const char *token){
 controls(0,-1);step();
 const char *why=arm_cli_refusal();
 if(arming_state()!=ARM_DISARMED || !is(why,token)){fprintf(stderr,"expected refusal %s, got %s (armed=%d)\n",token,why?why:"NULL",arming_state()==ARM_ARMED);exit(1);}
}

static void motor_cases(bool relaxed){
 /* Fully ready motor-backed main board arms on a fresh ARM switch edge. */
 setup();arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 REQUIRE(is(arm_cli_refusal(),"already-armed"));
 controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);

 /* Arm-switch edge: switch held on without a witnessed off->on edge never arms. */
 setup();controls(0,-1);step();controls(0,1);steps(5);REQUIRE(arming_state()==ARM_ARMED);
 setup(); /* boot with the switch already on: no inactive witness (range change clears any earlier witness) */
 REQUIRE(mode_range_set(MODE_ARM,true,1,1751,2100));
 controls(0,1);steps(5);REQUIRE(arming_state()==ARM_DISARMED);
 REQUIRE(arming_state()==ARM_DISARMED);REQUIRE(is(arm_cli_refusal(),"arm-switch-on"));
 /* CLI arm is check-only: ready state reports arm-switch-required and stays disarmed. */
 setup();witness();expect_refused("arm-switch-required");

 /* Throttle not low. */
 setup();witness();controls(0.2f,-1);step();controls(0.2f,1);step();
 REQUIRE(arming_state()==ARM_DISARMED);REQUIRE(is(arming_block_reason(),"throttle-not-low"));

 /* Receiver stale. */
 setup();witness();rx_stub_set_channels(chan,16,false);
 REQUIRE(is(arming_block_reason(),"receiver-stale"));
 now+=1000;scheduler_run();REQUIRE(arming_state()==ARM_DISARMED);

 /* Failsafe active: FAILSAFE switch on a fresh link (receiver stays fresh). */
 setup();REQUIRE(mode_range_set(MODE_FAILSAFE,true,2,1700,2100));chan[5]=1;
 witness();REQUIRE(failsafe_active());
 REQUIRE(is(arming_block_reason(),"failsafe"));
 arm_edge();REQUIRE(arming_state()==ARM_DISARMED);

 /* Gyro unhealthy. */
 setup();witness();gyro_ok=false;arming_set_gyro_healthy(false);
 REQUIRE(is(arming_block_reason(),"gyro-unhealthy"));
 arm_edge();REQUIRE(arming_state()==ARM_DISARMED);

 /* Gyro not calibrated. */
 setup();witness();gyro_cal_ok=false;arm_edge();expect_refused("gyro-not-calibrated");

 /* Settings not loaded. */
 setup();witness();arming_set_settings_ok(false);
 REQUIRE(is(arming_block_reason(),"settings-not-loaded"));
 arm_edge();REQUIRE(arming_state()==ARM_DISARMED);
 arming_set_settings_ok(true);

 /* PREARM configured but off. */
 setup();REQUIRE(mode_range_set(MODE_PREARM,true,3,1700,2100));chan[6]=-1;
 witness();controls(0,1);step();REQUIRE(arming_state()==ARM_DISARMED);
 REQUIRE(is(arming_block_reason(),"prearm"));
 chan[6]=1;arm_edge();REQUIRE(arming_state()==ARM_ARMED);

 /* Angle: gravity not ready. */
 setup();witness();flight_ready=false;
 REQUIRE(is(arming_block_reason(),"gravity-not-ready"));
 arm_edge();REQUIRE(arming_state()==ARM_DISARMED);

 /* Acro: gyro samples not ready. */
 setup();REQUIRE(control_mode_set(CONTROL_MODE_ACRO));witness();rate_ready=false;
 REQUIRE(is(arming_block_reason(),"gyro-not-ready"));
 arm_edge();REQUIRE(arming_state()==ARM_DISARMED);

 /* Angle/Horizon: tilted more than 20 degrees. */
 for(int horizon=0;horizon<2;horizon++){
  setup();REQUIRE(control_mode_set(horizon?CONTROL_MODE_HORIZON:CONTROL_MODE_ANGLE));
  accel[0]=0.5f;accel[2]=0.8660254f;steps(3000);
  const float *a=attitude_degrees();
  REQUIRE(fabsf(a[0])>20.f||fabsf(a[1])>20.f);
  witness();arm_edge();expect_refused("tilted");
 }
 /* Angle: attitude not ready (never settled). */
 setup();accel[0]=NAN; /* invalid gravity keeps the attitude estimate untrusted */
 witness();steps(5);
 REQUIRE(!attitude_ready());
 arm_edge();expect_refused("attitude-not-ready");

 printf("PASS W4-005 %s: ready motor-backed board arms on a fresh ARM edge; refused independently by arm-switch edge/on, throttle, receiver-stale, failsafe, gyro-unhealthy, gyro-not-calibrated, settings-not-loaded, prearm, gravity-not-ready, gyro-not-ready, tilted (Angle/Horizon), attitude-not-ready; CLI arm stays check-only\n",relaxed?"relaxed":"motor");
}

static void sensor_case(void){
 setup();
 REQUIRE(is(arming_block_reason(),"no-motor-output"));
 arm_edge();REQUIRE(arming_state()==ARM_DISARMED);
 REQUIRE(is(arm_cli_refusal(),"no-motor-output"));
 puts("PASS W4-005 sensor-only image: no-motor-output still refuses arming");
}

int main(int argc,char **argv){
 if(argc<2){fprintf(stderr,"usage: %s motor|sensor|relaxed\n",argv[0]);return 2;}
 if(!strcmp(argv[1],"motor"))motor_cases(false);
 else if(!strcmp(argv[1],"relaxed"))motor_cases(true);
 else if(!strcmp(argv[1],"sensor"))sensor_case();
 else return 2;
 return 0;
}
