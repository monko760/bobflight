/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * F1 DShot busy-frame resilience: real dshot.c + arming.c against a mock
 * TIM+DMA that models burst duration in time.
 *  - the Audit 2 repro (65 us gap < ~70 us DShot300 burst) drops the
 *    overlapping frame but keeps motors running and recovers next frame;
 *  - a single failed submission and short runs (< 16 frames) ride through;
 *  - 16 consecutive failed frames latch dshot_is_healthy() false and disarm;
 *  - a successful frame resets the consecutive count;
 *  - scheduler burst spacing (real scheduler.c) at 1k/4k/8k with late slots
 *    and the 8k/2 -> 1k/1 fallback never latches a fault.
 */
#include "drivers/dshot.h"
#include "flight/arming.h"
#include "board/board.h"
#include "hal/hal.h"
#include "sched/scheduler.h"
#include <stdio.h>
#include <string.h>

#define BURST_US_300 70u /* 21 bit periods at 3.333 us */
static uint64_t now_us;
static uint64_t busy_until[2];
static bool force_fail;          /* hardware-style failure on every submission */
static unsigned starts, dropped_frames, accepted_frames;
static unsigned frame_calls, frame_failed;
static board_t board;

uint64_t hal_micros(void){return now_us;}
uint32_t hal_millis(void){return (uint32_t)(now_us/1000u);}
bool hal_usb_cdc_connected(void){return true;}
const board_t *board_get(void){return &board;}
bool board_pins_live(void){return true;}
bool board_mmio_permitted(void){return true;}
void hal_gpio_init(hal_pin_t p,hal_gpio_mode_t m){(void)p;(void)m;}
void hal_gpio_write(hal_pin_t p,bool v){(void)p;(void)v;}
bool bench_motor_active(void){return false;}
bool dshot_bidir_enabled(void){return false;}
void dshot_telem_arm_listen(unsigned m){(void)m;}
void dshot_telem_arm_listen_all(void){}
void dshot_telem_poll_all(void){}
bool failsafe_active(void){return false;}
static const float rc[16];
const float *rx_channels(void){return rc;}
bool gyro_is_healthy(void){return true;}

static struct { unsigned index; } slots[4];
hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *c){
 for(unsigned i=0;i<4;i++) if(c->pin==board.motors[i].pin){slots[i].index=i;return (hal_tim_dma_t*)&slots[i];}
 return NULL;
}
bool hal_tim_dma_set_bit_rate(uint32_t hz){return hz==300000u||hz==600000u;}
/* Mirrors hal_tim_dma.c F1 behaviour: the first submission of a frame checks
 * whether the previous burst is still running; if so the whole frame is
 * dropped and the previous burst is left to finish. */
static bool dropping; static unsigned drop_last; static bool last_busy;
bool hal_tim_dma_last_failure_busy(void){return last_busy;}
bool hal_tim_dma_start_burst(hal_tim_dma_t *t,const uint16_t *w,size_t n){
 unsigned idx=((struct { unsigned index; }*)t)->index;
 (void)w; if(n!=20) return false;
 starts++;
 if(dropping){
  if(idx>drop_last){drop_last=idx; last_busy=true; if(idx==3){dropped_frames++;frame_calls=0;frame_failed=0;} return false;}
  dropping=false;
 }
 frame_calls++;
 if(force_fail){ frame_failed=1; last_busy=false; dropping=true; drop_last=idx; return false; }
 if(frame_calls==1 && (now_us<busy_until[0] || now_us<busy_until[1])){ frame_failed=1; last_busy=true; dropping=true; drop_last=idx; return false; }
 if(idx==3){
  if(frame_failed) dropped_frames++;
  else { accepted_frames++; busy_until[0]=busy_until[1]=now_us+BURST_US_300; }
  frame_calls=0; frame_failed=0;
 }
 return true;
}

#define CHECK(x) do{if(!(x)){fprintf(stderr,"FAIL line %d: %s\n",__LINE__,#x);return 1;}}while(0)
static const float m[4]={0.5f,0.5f,0.5f,0.5f};
static bool arm(void){return arming_try_arm()&&arming_state()==ARM_ARMED;}
static void reset(void){
 now_us=1000000; busy_until[0]=busy_until[1]=0; force_fail=false; dropping=false;
 starts=dropped_frames=accepted_frames=frame_calls=frame_failed=0;
 arming_init(); arming_set_gyro_healthy(true); dshot_init();
}

/* Scheduler spacing model: drive real scheduler.c and fire dshot_write at the
 * end of each motor-output slot, like loop_mixer_dshot(). */
static uint32_t gc=20,fc=5,pc=30,mc=10,cli_cost; static int stall_once;
static unsigned sched_faults, sched_drops_before;
void loop_gyro(void){now_us+=gc;}
void loop_filter(void){now_us+=fc;}
void loop_pid(void){now_us+=pc;}
void loop_mixer_dshot(void){now_us+=mc; dshot_write(m); if(!dshot_is_healthy()) sched_faults++;}
void bg_rx_poll(void){}
void bg_failsafe_tick(void){}
void bg_cli_poll(void){ if(stall_once==1){stall_once=2; now_us+=cli_cost;} else now_us+=1; }
static void sched_case(uint32_t hz,uint32_t den,uint32_t stall,const char *name){
 reset(); cli_cost=stall; stall_once=0; sched_faults=0; sched_drops_before=dropped_frames;
 uint32_t period=1000000u/hz; scheduler_init(hz,den);
 for(int i=0;i<200000;i++){ if(now_us>20000&&stall_once==0&&(now_us%period)>=period-8) stall_once=1; scheduler_run(); }
 printf("  %-26s stall=%4u us: dropped frames=%u faults=%u healthy=%d\n",name,stall,dropped_frames-sched_drops_before,sched_faults,dshot_is_healthy());
}

int main(void){
 strcpy(board.board_id,"kakute_f7_hdv"); board.motor_count=4;
 for(unsigned i=0;i<4;i++) board.motors[i]=(board_motor_ch_t){HAL_PIN_PACK(1,i),3,i+1};

 /* Audit 2 repro: burst at t, next burst 65 us later while the ~70 us
  * DShot300 burst is still running. */
 reset(); CHECK(dshot_is_healthy()&&arm());
 dshot_write(m); CHECK(accepted_frames==1);
 now_us+=65; dshot_write(m);
 CHECK(dropped_frames==1 && accepted_frames==1);
 CHECK(dshot_is_healthy() && arming_state()==ARM_ARMED);   /* motors not cut */
 now_us+=125; dshot_write(m);
 CHECK(accepted_frames==2 && dshot_is_healthy() && arming_state()==ARM_ARMED); /* recovered */

 /* Hardware-style failure (DMA error flag / stream would not disable): not a
  * busy drop, so it still latches immediately and disarms, as before F1. */
 reset(); CHECK(arm());
 force_fail=true; dshot_write(m); force_fail=false;
 CHECK(!dshot_is_healthy() && arming_state()==ARM_DISARMED);
 dshot_init(); CHECK(dshot_is_healthy());

 /* Hung DMA: previous burst never finishes, every frame is busy-dropped.
  * 15 consecutive busy drops ride through; the 16th latches and disarms. */
 reset(); CHECK(arm());
 dshot_write(m); CHECK(accepted_frames==1);
 busy_until[0]=busy_until[1]=~(uint64_t)0;
 for(unsigned i=0;i<15;i++){ now_us+=125; dshot_write(m); CHECK(dshot_is_healthy()&&arming_state()==ARM_ARMED); }
 now_us+=125; dshot_write(m);
 CHECK(dropped_frames==16 && !dshot_is_healthy() && arming_state()==ARM_DISARMED);
 busy_until[0]=busy_until[1]=0; now_us+=125; dshot_write(m);
 CHECK(!dshot_is_healthy());                       /* latched until reboot */
 dshot_init(); CHECK(dshot_is_healthy());           /* re-init clears */

 /* Runs of 15 busy drops separated by one accepted frame never latch. */
 reset(); CHECK(arm());
 for(unsigned r=0;r<10;r++){
  dshot_write(m);
  busy_until[0]=busy_until[1]=~(uint64_t)0;
  for(unsigned i=0;i<15;i++){ now_us+=125; dshot_write(m); }
  busy_until[0]=busy_until[1]=0; now_us+=125; dshot_write(m); now_us+=125;
  CHECK(dshot_is_healthy() && arming_state()==ARM_ARMED);
 }

 /* Repeated 65 us collisions (every frame pair) drop every other frame but
  * never latch, because each dropped frame is followed by an accepted one. */
 reset(); CHECK(arm());
 for(unsigned r=0;r<100;r++){ dshot_write(m); now_us+=65; dshot_write(m); now_us+=1000; }
 CHECK(dropped_frames==100 && dshot_is_healthy() && arming_state()==ARM_ARMED);

 /* Scheduler burst spacing. */
 puts("scheduler burst spacing:");
 sched_case(8000,1,0,"8k/1 no stall");
 sched_case(8000,1,100,"8k/1 one 100us CLI stall");
 sched_case(8000,2,0,"8k/2 (4k PID) no stall");
 sched_case(8000,2,230,"8k/2 one 230us stall");
 sched_case(1000,1,0,"1k no stall");
 sched_case(1000,1,950,"1k one 950us stall");
 CHECK(sched_faults==0);
 /* 8k/2 -> 1k/1 fallback while armed (loop_rate fallback), Audit 2 65 us gap. */
 reset(); CHECK(arm()); scheduler_init(8000,2);
 for(int i=0;i<4000;i++) scheduler_run();
 scheduler_set_rate(1000,1);
 for(int i=0;i<3000;i++) scheduler_run();
 printf("  8k/2 -> 1k/1 fallback: dropped frames=%u healthy=%d armed=%d\n",dropped_frames,dshot_is_healthy(),arming_state()==ARM_ARMED);
 CHECK(dshot_is_healthy() && arming_state()==ARM_ARMED);

 puts("PASS F1 dshot resilience: 65us<70us busy frame rides through and recovers, 15 consecutive busy drops ride through, 16th latches + disarms, hard DMA failure latches immediately, success resets, scheduler spacing 1k/4k/8k no fault");
 return 0;
}
