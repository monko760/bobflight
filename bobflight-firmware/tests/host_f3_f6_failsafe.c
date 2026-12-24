/* SPDX-License-Identifier: Apache-2.0
 * F3 + F6 host repro: real scheduler/tasks/RX/CRSF/failsafe/arming/PID/mixer/DShot.
 * Hardware, calibrated sensors and independent diagnostic hook are mocked.
 * Native executable only. Each named case runs in a fresh process.
 * DShot observations are decoded submissions to a mock HAL, NOT physical ESC behavior.
 *
 * F3: a stale ARM switch input (frame age > 250 ms) must not disarm an armed
 *     craft before staged failsafe takes over, including when the PID cycle
 *     reads the clock later than the failsafe tick (sub-millisecond phase +
 *     gyro sampling time crossing the millisecond boundary).
 * F6: FAILSAFE_ACTION_HOLD is bounded by FAILSAFE_HOLD_MAX_MS (3000 ms in
 *     PROCEDURE), then disarms.
 */
#include "sched/scheduler.h"
#include "sched/tasks.h"
#include "drivers/rx.h"
#include "drivers/rx_internal.h"
#include "drivers/crsf.h"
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
#include <unistd.h>
#include <sys/wait.h>
#define REQUIRE(c) do { if(!(c)) { fprintf(stderr,"FAIL line %d: %s\n",__LINE__,#c);exit(1); } } while(0)
#define HOLD_CAP_MS 3000u /* must match FAILSAFE_HOLD_MAX_MS in failsafe.c */
static uint64_t now;
static unsigned gyro_cost_us;
static bool gyro_ok=true,usb=true,cal_active=false,cal_ready=true;
static float gyro_vec[3],accel[3]={0,0,1};
static board_t board;
struct hal_tim_dma {unsigned index;};
static struct hal_tim_dma slots[4];
static unsigned opens,submitted[4],accepted[4];
static uint8_t wire[256];static size_t used;
uint64_t hal_micros(void){return now;}
uint32_t hal_millis(void){return (uint32_t)(now/1000);}
bool hal_usb_cdc_connected(void){return usb;}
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
 for(unsigned j=16;j<20;j++)REQUIRE(w[j]==0);
 unsigned v=p>>4;REQUIRE((p&15)==((v^(v>>4)^(v>>8))&15));
 submitted[s->index]=(p>>5)&2047;
 accepted[s->index]=submitted[s->index];return true;
}
hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *c){REQUIRE(c->baud==420000);return (hal_uart_t*)&board;}
size_t hal_uart_read(hal_uart_t *u,uint8_t *b,size_t n){(void)u;if(n>used)n=used;memcpy(b,wire,n);memmove(wire,wire+n,used-n);used-=n;return n;}
void cli_poll(void){}
void pid_diag_update(uint64_t t,const float g[3]){(void)t;(void)g;}
void gyro_calibration_tick(void){}
bool gyro_manual_calibration_active(void){return cal_active;}
bool gyro_calibrated(void){return cal_ready;}
bool gyro_flight_ready(void){return cal_ready;}
bool gyro_is_healthy(void){return gyro_ok;}
bool gyro_sample(float g[3]){memcpy(g,gyro_vec,sizeof(gyro_vec));now+=gyro_cost_us;return gyro_ok;}
void gyro_filter(const float in[3],float out[3]){memcpy(out,in,sizeof(gyro_vec));}
const float *gyro_accel_g(void){return accel;}
static unsigned encode(float x){return x<=0?0:48+(unsigned)(x*1999);}
static bool all(unsigned x){for(unsigned i=0;i<4;i++)if(accepted[i]!=x)return false;return true;}
static bool any_output(void){for(unsigned i=0;i<4;i++)if(accepted[i]!=0)return true;return false;}
static void controls(float throttle,float aux){float c[16]={0};c[3]=throttle;c[4]=aux;rx_stub_set_channels(c,16,true);}
static void step(void){now+=1000;scheduler_run();}
/* Advance to the next whole millisecond plus phase_us, then run the scheduler. */
static unsigned phase_us;
static uint64_t phase_base;
/* Audit 2 timing: every scheduler run starts at a whole millisecond + phase_us,
 * counted from a fixed base, so gyro sampling time that crosses the millisecond
 * boundary never skips a millisecond. Call phase_begin() before the loss. */
static void phase_begin(void){now=(now/1000)*1000+phase_us;phase_base=(now/1000)*1000;}
static void phase_step(void){phase_base+=1000;now=phase_base+phase_us;scheduler_run();}
static void setup(void){
 now=1000000;phase_us=0;gyro_cost_us=0;opens=0;
 strcpy(board.board_id,"kakute_f7_hdv");board.motor_count=4;board.rx_uart=4;board.rx_pin=HAL_PIN_PACK(0,1);
 for(unsigned i=0;i<4;i++)board.motors[i]=(board_motor_ch_t){HAL_PIN_PACK(1,i),3,i+1};
 config_init();mode_range_init();rx_init();failsafe_init();arming_init();arming_set_gyro_healthy(true);attitude_init();rates_init();pid_init();dshot_init();scheduler_init(1000,1);
 REQUIRE(dshot_is_healthy());
}
static void start(void){
 controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);
 controls(0,1);step();REQUIRE(arming_state()==ARM_ARMED);
 controls(.8f,1);step();step();REQUIRE(all(encode(.8f)));
}
static void age_to(unsigned ms){while(rx_frame_age_ms()<ms)step();}

/* Run ms scheduler steps with no RX frames. Returns the first step (1-based)
 * at which the craft disarmed, or 0 if it stayed armed. */
static unsigned disarm_age;
static unsigned run_loss(unsigned ms,bool phase,bool *saw_stale_idle,bool *saw_staged){
 unsigned disarmed_at=0;disarm_age=0;
 for(unsigned i=1;i<=ms;i++){
  if(phase)phase_step();else step();
  if(!rx_frame_fresh()&&failsafe_stage()==FAILSAFE_STAGE_IDLE&&saw_stale_idle)*saw_stale_idle=true;
  if(failsafe_stage()!=FAILSAFE_STAGE_IDLE&&saw_staged)*saw_staged=true;
  if(arming_state()!=ARM_ARMED){
   if(!disarmed_at){disarmed_at=i;disarm_age=rx_frame_age_ms();}
   REQUIRE(all(0));
  }else{
   REQUIRE(!disarmed_at); /* never re-arms without a switch edge */
  }
 }
 return disarmed_at;
}


/* QA F6 regression: on a healthy link (FAILSAFE_STAGE_IDLE) no PROCEDURE
 * action (HOLD cap, LAND timer) may run. Armed by switch, a fresh frame
 * every step, must stay armed and IDLE for every step. */
static void healthy_for(unsigned ms,const char *what){
 for(unsigned i=1;i<=ms;i++){
  controls(.5f,1);step();
  if(arming_state()!=ARM_ARMED||failsafe_stage()!=FAILSAFE_STAGE_IDLE){
   fprintf(stderr,"%s: step %u (t=%u ms): arming=%d stage=%d\n",what,i,hal_millis(),(int)arming_state(),(int)failsafe_stage());
   exit(1);
  }
  REQUIRE(rx_frame_fresh());
 }
}
/* Disarmed, fresh frames, switch OFF, until hal_millis() reaches target. */
static void idle_until(uint32_t target){
 while(hal_millis()<target){controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);}
}
static void healthy_case(failsafe_action_t action,const char *scenario){
 failsafe_set_action(action);
 failsafe_set_hold_ms(2000); /* Stage 1 window long enough for a ~0.8 s loss */
 failsafe_set_land_ms(3000);
 if(!strcmp(scenario,"boot")){
  start();
  healthy_for(6000,"healthy from boot");
  printf("%s healthy from boot: armed through t=%u ms\n",action==FAILSAFE_ACTION_HOLD?"HOLD":"LAND",hal_millis());
 }else if(!strcmp(scenario,"arm-late")){
  idle_until(5000);
  REQUIRE(hal_millis()>=5000);
  start();
  uint32_t armed_at=hal_millis();
  healthy_for(6000,"healthy, armed late");
  printf("%s armed at t=%u ms: still armed at t=%u ms\n",action==FAILSAFE_ACTION_HOLD?"HOLD":"LAND",armed_at,hal_millis());
 }else if(!strcmp(scenario,"recovery")){
  start();
  /* Stage 1 RX loss of ~0.8 s: inside the 2000 ms hold window. */
  for(unsigned i=0;i<800;i++){
   step();
   REQUIRE(arming_state()==ARM_ARMED);
  }
  REQUIRE(failsafe_stage()==FAILSAFE_STAGE_HOLD);
  controls(.5f,1);step();
  REQUIRE(failsafe_stage()==FAILSAFE_STAGE_IDLE&&arming_state()==ARM_ARMED);
  uint32_t recovered_at=hal_millis();
  healthy_for(6000,"healthy after Stage 1 recovery");
  printf("%s recovered at t=%u ms: still armed at t=%u ms\n",action==FAILSAFE_ACTION_HOLD?"HOLD":"LAND",recovered_at,hal_millis());
 }else{REQUIRE(0);}
}

int main(int argc,char **argv){
 REQUIRE(argc==2);const char *name=argv[1];setup();
 if(!strcmp(name,"f3-race-phase")){
  /* Audit 2 repro: HOLD action, 2000 ms hold window, link drops. With the
   * scheduler phase near the end of the millisecond and gyro sampling time,
   * loop_pid saw age 251 while failsafe was still IDLE and disarmed. */
  static const unsigned phases[][2]={{0,0},{500,30},{980,30},{995,10},{999,40}};
  for(unsigned k=0;k<sizeof(phases)/sizeof(phases[0]);k++){
   fflush(NULL);pid_t kid=fork();REQUIRE(kid>=0);
   if(kid>0){int st=0;REQUIRE(waitpid(kid,&st,0)==kid);REQUIRE(WIFEXITED(st)&&WEXITSTATUS(st)==0);continue;}
   setup();start();
   failsafe_set_action(FAILSAFE_ACTION_HOLD);failsafe_set_hold_ms(2000);
   phase_us=phases[k][0];gyro_cost_us=phases[k][1];phase_begin();
   bool stale_idle=false,staged=false;
   unsigned d=run_loss(1500,true,&stale_idle,&staged);
   if(d){fprintf(stderr,"phase=%u cost=%u: disarmed at step %u, age %u, stage %d\n",phase_us,gyro_cost_us,d,rx_frame_age_ms(),(int)failsafe_stage());exit(1);}
   REQUIRE(staged&&failsafe_stage()!=FAILSAFE_STAGE_IDLE&&any_output());
   REQUIRE(phases[k][0]+phases[k][1]<1000||stale_idle); /* race instant was exercised */
   printf("phase=%3u us gyro_cost=%2u us: armed through 1500 ms of link loss, stage=%d, stale-while-IDLE seen=%d\n",
          phase_us,gyro_cost_us,(int)failsafe_stage(),(int)stale_idle);
   fflush(NULL);_exit(0);
  }
 }else if(!strcmp(name,"f3-land-window")){
  /* LAND action, 1000 ms hold window: stays armed and level through the
   * window (including the 251 ms stale point), descends in PROCEDURE, and
   * disarms on the land timer. Phase race included. */
  start();failsafe_set_action(FAILSAFE_ACTION_LAND);failsafe_set_hold_ms(1000);
  failsafe_set_land_ms(3000);failsafe_set_land_throttle(.35f);
  phase_us=995;gyro_cost_us=10;phase_begin();
  bool stale_idle=false;unsigned saw_251_stage=99;
  for(unsigned i=1;i<=6000;i++){
   phase_step();
   if(!rx_frame_fresh()&&failsafe_stage()==FAILSAFE_STAGE_IDLE)stale_idle=true;
   if(rx_frame_age_ms()==251&&saw_251_stage==99){saw_251_stage=failsafe_stage();REQUIRE(arming_state()==ARM_ARMED);}
   if(rx_frame_age_ms()<1251+250)REQUIRE(arming_state()==ARM_ARMED);
   if(arming_state()!=ARM_ARMED){
    printf("LAND: disarmed at frame age %u ms (251 + window 1000 + land 3000)\n",rx_frame_age_ms());
    REQUIRE(rx_frame_age_ms()>=251+1000+3000-3&&rx_frame_age_ms()<=251+1000+3000+3);
    REQUIRE(all(0));break;
   }
   if(failsafe_stage()==FAILSAFE_STAGE_PROCEDURE)REQUIRE(all(encode(.35f)));
   REQUIRE(i<6000);
  }
  REQUIRE(arming_state()==ARM_DISARMED&&stale_idle);
  printf("LAND: stale-while-IDLE seen=%d, stage at age 251=%u\n",(int)stale_idle,saw_251_stage);
  /* Link back with the switch still high never re-arms; OFF then ON does. */
  for(unsigned i=0;i<20;i++){controls(.0f,1);step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));}
  controls(0,-1);step();controls(0,1);step();REQUIRE(arming_state()==ARM_ARMED);
 }else if(!strcmp(name,"f3-default-drop")){
  /* Default DROP (hold 0) still disarms promptly at 251 ms, also with the phase race. */
  static const unsigned phases[][2]={{0,0},{995,10}};
  for(unsigned k=0;k<2;k++){
   fflush(NULL);pid_t kid=fork();REQUIRE(kid>=0);
   if(kid>0){int st=0;REQUIRE(waitpid(kid,&st,0)==kid);REQUIRE(WIFEXITED(st)&&WEXITSTATUS(st)==0);continue;}
   setup();start();phase_us=phases[k][0];gyro_cost_us=phases[k][1];
   bool stale_idle=false;
   if(phases[k][0])phase_begin();
   unsigned d=run_loss(300,phases[k][0]!=0,&stale_idle,NULL);
   if(phases[k][0])REQUIRE(stale_idle);
   REQUIRE(d!=0);
   printf("DROP phase=%u cost=%u: disarmed at loss step %u, frame age %u ms\n",phase_us,gyro_cost_us,d,disarm_age);
   REQUIRE(disarm_age>=251&&disarm_age<=253);
   fflush(NULL);_exit(0);
  }
 }else if(!strcmp(name,"f3-pilot-disarm")){
  /* A fresh frame with the ARM switch OFF disarms immediately while the link is healthy. */
  start();controls(.8f,-1);step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));
  puts("Pilot disarm: fresh ARM OFF disarms on the next PID cycle (link healthy).");
 }else if(!strcmp(name,"f3-pilot-disarm-hold-window")){
  /* ... and during the failsafe HOLD recovery window. */
  start();failsafe_set_action(FAILSAFE_ACTION_HOLD);failsafe_set_hold_ms(2000);
  age_to(251);REQUIRE(failsafe_stage()==FAILSAFE_STAGE_HOLD&&arming_state()==ARM_ARMED);
  age_to(600);REQUIRE(failsafe_stage()==FAILSAFE_STAGE_HOLD&&arming_state()==ARM_ARMED);
  controls(.8f,-1);step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));
  puts("Pilot disarm: fresh ARM OFF disarms on the next PID cycle (failsafe HOLD window).");
 }else if(!strcmp(name,"f3-pilot-disarm-hold-procedure")){
  /* ... and during the failsafe HOLD procedure. */
  start();failsafe_set_action(FAILSAFE_ACTION_HOLD);failsafe_set_hold_ms(0);
  age_to(251);REQUIRE(failsafe_stage()==FAILSAFE_STAGE_PROCEDURE&&arming_state()==ARM_ARMED);
  age_to(1000);REQUIRE(failsafe_stage()==FAILSAFE_STAGE_PROCEDURE&&arming_state()==ARM_ARMED);
  controls(.8f,-1);step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));
  puts("Pilot disarm: fresh ARM OFF disarms on the next PID cycle (failsafe HOLD procedure).");
 }else if(!strcmp(name,"f3-arm-mode-missing")){
  /* ARM mode disabled (only possible while disarmed): stale input never arms,
   * and the disarmed craft stays disarmed with motors stopped. */
  controls(0,-1);step();REQUIRE(mode_range_set(MODE_ARM,false,1,1751,2100));
  REQUIRE(!mode_range_arm_configured());
  for(unsigned i=0;i<400;i++){step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));}
  REQUIRE(mode_range_set(MODE_ARM,true,1,1751,2100));REQUIRE(mode_range_arm_configured());
  /* Revision change (ARM edit) clears the edge witness: a high switch after the
   * edit does not arm until OFF -> ON. */
  controls(0,1);step();REQUIRE(arming_state()==ARM_DISARMED);
  controls(0,-1);step();controls(0,1);step();REQUIRE(arming_state()==ARM_ARMED);
  puts("Missing ARM mode / revision change: no arm without a fresh OFF->ON edge.");
 }else if(!strcmp(name,"f3-stale-no-witness")){
  /* Stale input while disarmed is not an inactive witness: when the link
   * returns with the switch already high, the craft must not arm. */
  controls(0,-1);step();controls(0,1);step();REQUIRE(arming_state()==ARM_ARMED);
  controls(0,-1);step();REQUIRE(arming_state()==ARM_DISARMED);
  age_to(400);REQUIRE(arming_state()==ARM_DISARMED);
  for(unsigned i=0;i<20;i++){controls(0,1);step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));}
  controls(0,-1);step();controls(0,1);step();REQUIRE(arming_state()==ARM_ARMED);
  puts("Disarmed + stale: link returning with switch high does not arm.");
 }else if(!strcmp(name,"f6-hold-cap")){
  /* HOLD action on link loss: held throttle while bounded, disarm at the cap. */
  start();failsafe_set_action(FAILSAFE_ACTION_HOLD);failsafe_set_hold_ms(0);
  phase_us=995;gyro_cost_us=10;phase_begin();
  unsigned proc_age=0,disarm_age=0;
  for(unsigned i=1;i<=6000;i++){
   phase_step();
   if(!proc_age&&failsafe_stage()==FAILSAFE_STAGE_PROCEDURE)proc_age=rx_frame_age_ms();
   if(proc_age&&!disarm_age&&arming_state()==ARM_ARMED)REQUIRE(all(encode(.8f)));
   if(arming_state()!=ARM_ARMED){disarm_age=rx_frame_age_ms();break;}
  }
  REQUIRE(proc_age&&disarm_age);
  printf("HOLD cap: PROCEDURE at age %u ms, disarmed at age %u ms (cap %u ms), motors %s\n",
         proc_age,disarm_age,HOLD_CAP_MS,all(0)?"stopped":"RUNNING");
  REQUIRE(disarm_age>=proc_age+HOLD_CAP_MS&&disarm_age<=proc_age+HOLD_CAP_MS+2);
  REQUIRE(all(0)&&failsafe_active());
  for(unsigned i=0;i<2000;i++){phase_step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));}
  /* Link back with switch high: still disarmed. OFF -> ON re-arms. */
  for(unsigned i=0;i<20;i++){controls(.0f,1);step();REQUIRE(arming_state()==ARM_DISARMED&&all(0));}
  REQUIRE(!failsafe_active());
  controls(0,-1);step();controls(0,1);step();REQUIRE(arming_state()==ARM_ARMED);
 }else if(!strcmp(name,"f6-hold-recovery")){
  /* Link returns before the cap: normal pilot control resumes, still armed. */
  start();failsafe_set_action(FAILSAFE_ACTION_HOLD);failsafe_set_hold_ms(500);
  age_to(251);REQUIRE(failsafe_stage()==FAILSAFE_STAGE_HOLD&&arming_state()==ARM_ARMED);
  for(unsigned i=0;i<1500;i++){step();REQUIRE(arming_state()==ARM_ARMED);}
  REQUIRE(failsafe_stage()==FAILSAFE_STAGE_PROCEDURE&&all(encode(.8f)));
  for(unsigned i=0;i<10;i++){controls(.5f,1);step();REQUIRE(arming_state()==ARM_ARMED);}
  REQUIRE(!failsafe_active()&&all(encode(.5f)));
  puts("HOLD recovery before the cap: pilot throttle .5 flies again, armed.");
 }else if(!strcmp(name,"f6-hold-window-then-cap")){
  /* Non-zero hold window: the cap counts from PROCEDURE entry, not link loss. */
  start();failsafe_set_action(FAILSAFE_ACTION_HOLD);failsafe_set_hold_ms(1000);
  unsigned proc_step=0,disarm_step=0;
  for(unsigned i=1;i<=8000;i++){
   step();
   if(!proc_step&&failsafe_stage()==FAILSAFE_STAGE_PROCEDURE)proc_step=i;
   if(arming_state()!=ARM_ARMED){disarm_step=i;break;}
  }
  REQUIRE(proc_step&&disarm_step&&all(0));
  printf("HOLD window 1000: PROCEDURE at loss step %u, disarmed at step %u\n",proc_step,disarm_step);
  REQUIRE(disarm_step>=proc_step+HOLD_CAP_MS&&disarm_step<=proc_step+HOLD_CAP_MS+2);
  REQUIRE(proc_step>=1248&&proc_step<=1252);
 }else if(!strncmp(name,"f6-healthy-hold-",16)){
  healthy_case(FAILSAFE_ACTION_HOLD,name+16);
 }else if(!strncmp(name,"f6-healthy-land-",16)){
  healthy_case(FAILSAFE_ACTION_LAND,name+16);
 }else{fprintf(stderr,"Unknown case: %s\n",name);return 2;}
 printf("PASS f3/f6 case: %s\n",name);return 0;
}
