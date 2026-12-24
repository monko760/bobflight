/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N6 radio-switch modes runtime. Real scheduler/tasks/RX/arming/failsafe/PID/
 * mixer/DShot/beacon; hardware, gyro and the diagnostic hook are mocked (same
 * harness style as host_n5_idle_pid).
 *  - defaults: BEEPER, PREARM, AIRMODE, FAILSAFE disabled (0, 1, 1700, 2100);
 *  - PREARM: enabled PREARM blocks the ARM edge with "prearm" until the PREARM
 *    switch is active; releasing PREARM once armed does not disarm; ARM off does;
 *  - AIRMODE: set airmode 0 + AIRMODE switch active => I integrates at idle and
 *    the mixer shifts up; switch off => N5 P+D idle with I held at 0;
 *    set airmode 1 stays permanent AirMode;
 *  - FAILSAFE: switch active blocks arming ("failsafe"); while armed it enters
 *    Stage 2 at once (DROP disarms, LAND runs the landing); a healthy link does
 *    not clear it while the switch is active; re-arm needs the switch inactive
 *    AND a fresh ARM off->on edge;
 *  - BEEPER: RX_SET beeps periodically only while disarmed, rx_set on, tone set,
 *    RX fresh and the BEEPER switch active; never armed or with a motor test.
 * Host evidence only; not flight-qualified.
 */
#include "sched/scheduler.h"
#include "sched/tasks.h"
#include "drivers/rx.h"
#include "drivers/rx_internal.h"
#include "drivers/dshot.h"
#include "drivers/beacon.h"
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

/* ch[4]=AUX1 (ARM), ch[5]=AUX2, ch[6]=AUX3, ch[7]=AUX4. */
static float chan[16];
static void set_aux(unsigned aux,float v){chan[3+aux]=v;rx_stub_set_channels(chan,16,true);}
static void controls(float throttle,float arm){chan[3]=throttle;chan[4]=arm;rx_stub_set_channels(chan,16,true);}
static void stale(void){rx_stub_set_channels(chan,16,false);}
/* Each step delivers a fresh receiver frame (a real CRSF link keeps sending). */
static void step(void){now+=1000;rx_stub_set_channels(chan,16,true);scheduler_run();bg_failsafe_tick();}
static void steps(unsigned n){for(unsigned i=0;i<n;i++)step();}
static pid_trace_t trace(void){pid_trace_t t;REQUIRE(pid_trace_read(&t));return t;}
static void setup(void){
 if(now<1000000)now=1000000; /* never rewind the clock: a backwards PID clock is a time fault */
 opens=0;memset(chan,0,sizeof chan);
 strcpy(board.board_id,"kakute_f7_hdv");board.motor_count=4;board.rx_uart=4;board.rx_pin=HAL_PIN_PACK(0,1);
 for(unsigned i=0;i<4;i++)board.motors[i]=(board_motor_ch_t){HAL_PIN_PACK(1,i),3,i+1};
 config_init();config_beacon_defaults();mode_range_init();rx_init();failsafe_init();arming_init();arming_set_gyro_healthy(true);attitude_init();rates_init();pid_init();dshot_init();scheduler_init(1000,1);
 REQUIRE(dshot_is_healthy());
 pid_trace_enable(true);
 REQUIRE(config_set_key("pid_roll_i",0.01f)&&config_set_key("pid_pitch_i",0.01f)&&config_set_key("pid_yaw_i",0.01f));
 for(unsigned i=0;i<4;i++){const mode_config_t *m=mode_range_get((mode_id_t)(MODE_BEEPER+i));
  REQUIRE(m&&!m->enabled&&m->aux_channel==1&&m->min_us==1700&&m->max_us==2100);}
}
/* ARM low witness with AUX2..4 low. */
static void witness(void){controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);}
static void arm_edge(void){controls(0,-1);step();controls(0,1);step();}

static void case_prearm(void){
 setup();
 /* PREARM disabled: plain arming unchanged. */
 arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);
 /* Enable PREARM on AUX3. */
 REQUIRE(mode_range_set(MODE_PREARM,true,3,1700,2100));
 set_aux(3,-1);
 witness();
 controls(0,1);step();
 REQUIRE(arming_state()==ARM_DISARMED);
 REQUIRE(arming_block_reason()&&!strcmp(arming_block_reason(),"prearm"));
 REQUIRE(!strcmp(arm_cli_refusal(),"prearm")||!strcmp(arm_cli_refusal(),"arm-switch-on"));
 /* PREARM active, fresh ARM edge arms. */
 set_aux(3,1);
 arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 /* Releasing PREARM while armed does not disarm (momentary switch). */
 set_aux(3,-1);steps(20);REQUIRE(arming_state()==ARM_ARMED);
 /* ARM off disarms as usual. */
 controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);
 /* ARM edge with PREARM released is refused again. */
 controls(0,1);step();REQUIRE(arming_state()==ARM_DISARMED);
 REQUIRE(!strcmp(arming_block_reason(),"prearm"));
 puts("PASS N6 PREARM: gate blocks with \"prearm\", release after arming keeps armed, ARM off disarms");
}

static bool motors_differ(void){return accepted[0]!=accepted[1]||accepted[1]!=accepted[2]||accepted[2]!=accepted[3];}
static bool i_integrates_at_idle(void){
 gyro_vec[0]=20.f;
 for(unsigned k=0;k<40;k++)step();
 pid_trace_t t=trace();
 return t.i[0]!=0.f;
}
static void case_airmode(void){
 setup();REQUIRE(config_set_key("airmode",1.f));
 REQUIRE(mode_range_set(MODE_AIRMODE,true,3,1700,2100));
 set_aux(3,-1);arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 REQUIRE(mode_range_airmode_effective());
 REQUIRE(i_integrates_at_idle());
 puts("PASS N6 set airmode 1 stays permanent AirMode regardless of the switch");
 controls(0,-1);steps(3);REQUIRE(arming_state()==ARM_DISARMED);

 setup();REQUIRE(config_set_key("airmode",0.f));
 REQUIRE(mode_range_set(MODE_AIRMODE,true,3,1700,2100));
 /* Switch off: N5 idle (I held at 0). */
 set_aux(3,-1);arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 REQUIRE(!mode_range_airmode_effective());
 REQUIRE(!i_integrates_at_idle());
 /* Switch on while armed: effective AirMode, I integrates at idle, mixer shifts. */
 set_aux(3,1);steps(3);REQUIRE(mode_range_airmode_effective());
 REQUIRE(i_integrates_at_idle());
 controls(0.f,1);steps(3);REQUIRE(motors_differ());
 /* Switch off again: I held at 0. */
 set_aux(3,-1);steps(3);REQUIRE(!mode_range_airmode_effective());
 REQUIRE(!i_integrates_at_idle());
 /* Stale RX with switch high: not active. */
 set_aux(3,1);steps(2);REQUIRE(mode_range_airmode_effective());
 stale();REQUIRE(!mode_range_airmode_effective());
 puts("PASS N6 AIRMODE switch: effective AirMode only while active with fresh RX");

}

static void case_failsafe(void){
 setup();
 REQUIRE(mode_range_set(MODE_FAILSAFE,true,3,1700,2100));
 /* Disarmed, switch active: arming blocked with "failsafe". */
 set_aux(3,1);
 witness();
 REQUIRE(failsafe_active()&&!strcmp(arming_block_reason(),"failsafe"));
 controls(0,1);steps(3);REQUIRE(arming_state()==ARM_DISARMED);
 /* Switch released: fresh ARM edge arms. */
 set_aux(3,-1);steps(2);REQUIRE(!failsafe_active());
 arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 /* Armed, switch active: DROP immediately (default procedure), healthy link. */
 set_aux(3,1);step();
 REQUIRE(arming_state()==ARM_DISARMED);
 REQUIRE(failsafe_stage()==FAILSAFE_STAGE_PROCEDURE);
 for(unsigned i=0;i<4;i++)REQUIRE(accepted[i]==0u);
 /* Healthy link frames must not clear the manual failsafe while active. */
 steps(50);
 REQUIRE(failsafe_active()&&arming_state()==ARM_DISARMED);
 /* ARM stays on; switch released: still cannot arm (no fresh ARM edge). */
 set_aux(3,-1);steps(20);
 REQUIRE(arming_state()==ARM_DISARMED);
 /* Lock stays until the fresh ARM edge below (switch inactive alone is not enough). */
 REQUIRE(failsafe_active()&&!strcmp(arming_block_reason(),"failsafe"));
 /* Fresh ARM edge re-arms. */
 arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 REQUIRE(!failsafe_active());
 puts("PASS N6 FAILSAFE switch (DROP): blocks arming, immediate Stage 2 disarm, healthy link keeps it, re-arm needs fresh ARM edge");

 /* LAND procedure runs while armed. */
 controls(0,-1);steps(3);
 setup();
 REQUIRE(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND));
 REQUIRE(mode_range_set(MODE_FAILSAFE,true,3,1700,2100));
 set_aux(3,-1);
 arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 controls(0.3f,1);steps(5);
 set_aux(3,1);step();
 REQUIRE(arming_state()==ARM_ARMED);
 REQUIRE(failsafe_stage()==FAILSAFE_STAGE_PROCEDURE);
 bool spun=false;for(unsigned i=0;i<4;i++)if(accepted[i]>48u)spun=true;
 REQUIRE(spun);
 steps(3100);
 REQUIRE(arming_state()==ARM_DISARMED);
 puts("PASS N6 FAILSAFE switch (LAND): Stage 2 landing runs, then disarms");

 /* QA PR #124: switch-started LAND on a healthy link. ARM off must disarm at
  * once (next step) and drive DShot 0; it must not wait for the LAND timer. */
 controls(0,-1);steps(3);
 setup();
 REQUIRE(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND));
 REQUIRE(mode_range_set(MODE_FAILSAFE,true,3,1700,2100));
 set_aux(3,-1);
 arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 controls(0.3f,1);steps(5);
 set_aux(3,1);step();
 REQUIRE(arming_state()==ARM_ARMED&&failsafe_stage()==FAILSAFE_STAGE_PROCEDURE);
 bool landing=false;for(unsigned i=0;i<4;i++)if(accepted[i]>48u)landing=true;
 REQUIRE(landing);
 steps(100);REQUIRE(arming_state()==ARM_ARMED);
 /* Release the FAILSAFE switch too: still LAND, ARM still on. */
 set_aux(3,-1);steps(5);REQUIRE(arming_state()==ARM_ARMED);
 controls(0.3f,-1);step(); /* fresh frame, ARM outside its range */
 REQUIRE(arming_state()==ARM_DISARMED);
 for(unsigned i=0;i<4;i++)REQUIRE(accepted[i]==0u);
 /* No auto re-arm while ARM stays off. */
 steps(50);REQUIRE(arming_state()==ARM_DISARMED);
 puts("PASS N6 FAILSAFE switch (LAND, healthy RX): ARM off disarms on the next step with DShot 0");

 /* RX-loss LAND stays owned by the failsafe timers: a stale link makes the ARM
  * input invalid, so the PID loop must not disarm early; LAND still runs. */
 controls(0,-1);steps(3);
 setup();
 REQUIRE(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND));
 set_aux(3,-1);
 arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 controls(0.3f,1);steps(5);
 for(unsigned k=0;k<600;k++){now+=1000;scheduler_run();bg_failsafe_tick();} /* no fresh frames */
 REQUIRE(arming_state()==ARM_ARMED&&failsafe_stage()!=FAILSAFE_STAGE_IDLE);
 bool rxloss_landing=false;for(unsigned i=0;i<4;i++)if(accepted[i]>48u)rxloss_landing=true;
 REQUIRE(rxloss_landing);
 for(unsigned k=0;k<6000&&arming_state()==ARM_ARMED;k++){now+=1000;scheduler_run();bg_failsafe_tick();}
 REQUIRE(arming_state()==ARM_DISARMED);
 for(unsigned i=0;i<4;i++)REQUIRE(accepted[i]==0u);
 puts("PASS RX-loss LAND: stale ARM input does not disarm early; LAND timer disarms with DShot 0");
}

static bool beacon_frame(unsigned tone){for(unsigned i=0;i<4;i++)if(dshot_last_packet(i)!=dshot_encode_beacon(tone,false))return false;return true;}
static void case_beeper(void){
 setup();
 REQUIRE(mode_range_set(MODE_BEEPER,true,3,1700,2100));
 REQUIRE(config_beacon_set("dshot_beacon_tone",2.f));
 set_aux(3,1);controls(0,-1);
 /* rx_set off: no beacon. */
 steps(3000);REQUIRE(beacon_emit_count()==0);
 REQUIRE(config_beacon_set("dshot_beacon_rx_set",1.f));
 uint32_t times[4];unsigned n=0;
 for(unsigned k=0;k<5000&&n<3;k++){uint32_t c=beacon_emit_count();step();if(beacon_emit_count()!=c){times[n++]=hal_millis();REQUIRE(beacon_frame(2));}}
 REQUIRE(n==3);
 REQUIRE(times[1]-times[0]>=1000u&&times[1]-times[0]<=1300u);
 REQUIRE(times[2]-times[1]>=1000u&&times[2]-times[1]<=1300u);
 /* Switch off: stops. */
 set_aux(3,-1);steps(3000);REQUIRE(beacon_emit_count()==3);
 /* Stale RX: no RX_SET beacon. */
 set_aux(3,1);stale();for(unsigned k=0;k<3000;k++){now+=1000;scheduler_run();}
 REQUIRE(beacon_emit_count()==3);
 /* Armed: never. */
 set_aux(3,-1);arm_edge();REQUIRE(arming_state()==ARM_ARMED);
 set_aux(3,1);steps(3000);REQUIRE(beacon_emit_count()==3);
 REQUIRE(arming_state()==ARM_ARMED);
 controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);
 puts("PASS N6 BEEPER (RX_SET): periodic disarmed beacon only with rx_set, tone, fresh RX and BEEPER active");
}

int main(int argc,char **argv){
 REQUIRE(argc==2);
 if(!strcmp(argv[1],"prearm"))case_prearm();
 else if(!strcmp(argv[1],"airmode"))case_airmode();
 else if(!strcmp(argv[1],"failsafe"))case_failsafe();
 else if(!strcmp(argv[1],"beeper"))case_beeper();
 else {fprintf(stderr,"unknown case %s\n",argv[1]);return 2;}
 return 0;
}
