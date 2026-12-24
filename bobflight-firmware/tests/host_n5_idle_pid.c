/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N5 PID at idle with airmode == 0, plus the F4 armed motor floor on the wire.
 * Real scheduler/tasks/RX/arming/PID/mixer/DShot; hardware, gyro and the
 * diagnostic hook are mocked (same harness style as host_failsafe_integration).
 *  1. armed, airmode 0, throttle < 5 %: P and D respond to gyro error, the
 *     I-term stays 0, and the PID timing epoch stays continuous across 5 %;
 *  2. armed, airmode 1, throttle < 5 %: I integrates and the mixer shifts up;
 *  3. disarm: full pid_init(), zero PID output, fresh timing epoch on re-arm;
 *  4. F4: armed motors at zero throttle never get DShot 0 (floor >= 48);
 *     disarmed motors still get DShot 0.
 * Host evidence only; not flight-qualified.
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
struct hal_tim_dma {unsigned index;};
static struct hal_tim_dma slots[4];
static unsigned opens,accepted[4];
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
bool hal_tim_dma_start_burst(hal_tim_dma_t *s,const uint16_t *w,size_t n){
 REQUIRE(n==20);unsigned p=0;for(unsigned j=0;j<16;j++){REQUIRE(w[j]==3||w[j]==6);p=(p<<1)|(w[j]==6);}
 accepted[s->index]=(p>>5)&2047;return true;
}
hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *c){(void)c;return (hal_uart_t*)&board;}
size_t hal_uart_read(hal_uart_t *u,uint8_t *b,size_t n){(void)u;(void)b;(void)n;return 0;}
void cli_poll(void){}
void pid_diag_update(uint64_t t,const float g[3]){(void)t;(void)g;}
void gyro_calibration_tick(void){}
bool gyro_manual_calibration_active(void){return false;}
bool gyro_calibrated(void){return true;}
bool gyro_flight_ready(void){return true;}
bool gyro_is_healthy(void){return true;}
bool gyro_sample(float g[3]){memcpy(g,gyro_vec,sizeof(gyro_vec));return true;}
void gyro_filter(const float in[3],float out[3]){memcpy(out,in,sizeof(gyro_vec));}
const float *gyro_accel_g(void){return accel;}

static void controls(float throttle,float aux){float c[16]={0};c[3]=throttle;c[4]=aux;rx_stub_set_channels(c,16,true);}
static void step(void){now+=1000;scheduler_run();}
static pid_trace_t trace(void){pid_trace_t t;REQUIRE(pid_trace_read(&t));return t;}
static bool no_trace(void){pid_trace_t t;return !pid_trace_read(&t);}
static void setup(void){
 now=1000000;opens=0;
 strcpy(board.board_id,"kakute_f7_hdv");board.motor_count=4;board.rx_uart=4;board.rx_pin=HAL_PIN_PACK(0,1);
 for(unsigned i=0;i<4;i++)board.motors[i]=(board_motor_ch_t){HAL_PIN_PACK(1,i),3,i+1};
 config_init();mode_range_init();rx_init();failsafe_init();arming_init();arming_set_gyro_healthy(true);attitude_init();rates_init();pid_init();dshot_init();scheduler_init(1000,1);
 REQUIRE(dshot_is_healthy());
 pid_trace_enable(true);
 REQUIRE(config_set_key("pid_roll_i",0.01f)&&config_set_key("pid_pitch_i",0.01f)&&config_set_key("pid_yaw_i",0.01f));
}
/* Disarmed witness, then arm at zero throttle. */
static void arm_at_zero(void){
 controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);
 controls(0,1);step();REQUIRE(arming_state()==ARM_ARMED);
}

static void case_airmode_off(void){
 setup();REQUIRE(config_set_key("airmode",0.f));
 arm_at_zero();
 /* Armed at zero throttle: F4 floor on the wire, never DShot 0. */
 for(unsigned i=0;i<4;i++)REQUIRE(accepted[i]>=48u);
 gyro_vec[0]=20.f; /* roll rate error while sticks are centered */
 bool saw_p=false,saw_d=false;
 for(unsigned k=0;k<40;k++){
  gyro_vec[0]=(k&1)?20.f:10.f; /* changing gyro -> nonzero D */
  step();
  REQUIRE(arming_state()==ARM_ARMED);
  pid_trace_t t=trace(); /* PID ran: trace valid (old code reset it at idle) */
  if(fabsf(t.p[0])>1e-6f)saw_p=true;
  if(fabsf(t.d[0])>1e-9f)saw_d=true;
  REQUIRE(t.i[0]==0.f&&t.i[1]==0.f&&t.i[2]==0.f);
  for(unsigned i=0;i<4;i++)REQUIRE(accepted[i]>=48u);
 }
 REQUIRE(saw_p&&saw_d);
 /* Cross 5 % upward: no re-prime, the very next PID cycle updates with dt 1 ms. */
 controls(0.3f,1);step();
 {pid_trace_t t=trace();REQUIRE(fabsf(t.dt-0.001f)<1e-6f);}
 /* Above 5 % I integrates. */
 for(unsigned k=0;k<20;k++)step();
 {pid_trace_t t=trace();REQUIRE(t.i[0]!=0.f);}
 /* Back below 5 %: I is cleared, P keeps responding, timing continuous. */
 controls(0.01f,1);gyro_vec[0]=20.f;step();
 {pid_trace_t t=trace();REQUIRE(t.i[0]==0.f&&fabsf(t.p[0])>1e-6f&&fabsf(t.dt-0.001f)<1e-6f);}
 controls(0.3f,1);step();
 {pid_trace_t t=trace();REQUIRE(fabsf(t.dt-0.001f)<1e-6f);}
 puts("PASS N5 airmode 0 idle: P+D run, I held at 0, timing continuous across 5 %; F4 armed floor >= 48");
}

static void case_airmode_on(void){
 setup();REQUIRE(config_set_key("airmode",1.f));
 arm_at_zero();
 gyro_vec[0]=20.f;
 for(unsigned k=0;k<40;k++)step();
 pid_trace_t t=trace();
 REQUIRE(t.i[0]!=0.f); /* I still integrates at idle with airmode */
 /* Mixer shifts up at thr == mt: motors are not all equal. */
 controls(0.f,1);step();step();
 REQUIRE(accepted[0]!=accepted[1]||accepted[1]!=accepted[2]||accepted[2]!=accepted[3]);
 for(unsigned i=0;i<4;i++)REQUIRE(accepted[i]>=48u);
 puts("PASS N5 airmode 1 idle: I integrates and mixer shifts up at idle");
}

static void case_disarm(void){
 setup();REQUIRE(config_set_key("airmode",0.f));
 arm_at_zero();
 gyro_vec[0]=20.f;
 for(unsigned k=0;k<10;k++)step();
 REQUIRE(!no_trace());
 controls(0.3f,1);for(unsigned k=0;k<10;k++)step();
 controls(0.3f,-1);step();REQUIRE(arming_state()==ARM_DISARMED);
 REQUIRE(no_trace()); /* pid_init() cleared the trace */
 for(unsigned i=0;i<4;i++)REQUIRE(accepted[i]==0u); /* disarmed DShot 0 unchanged */
 /* Re-arm: first PID cycle primes (no update), so the trace stays invalid once,
  * then updates resume. */
 controls(0.f,-1);step();controls(0.f,1);step();REQUIRE(arming_state()==ARM_ARMED);
 REQUIRE(no_trace());
 step();REQUIRE(!no_trace());
 puts("PASS N5 disarm: full reset, zero output, fresh epoch on re-arm; disarmed DShot 0");
}

int main(int argc,char **argv){
 REQUIRE(argc==2);
 if(!strcmp(argv[1],"airmode-off"))case_airmode_off();
 else if(!strcmp(argv[1],"airmode-on"))case_airmode_on();
 else if(!strcmp(argv[1],"disarm"))case_disarm();
 else {fprintf(stderr,"unknown case %s\n",argv[1]);return 2;}
 return 0;
}
