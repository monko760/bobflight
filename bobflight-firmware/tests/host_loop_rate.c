/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * Real scheduler + loop-rate policy + frozen `status` loop lines under a
 * simulated microsecond clock. Proves scheduling arithmetic and policy only;
 * on-hardware cascade execution time is measured by `timing`, not here. */
#include "sched/scheduler.h"
#include "sched/loop_rate.h"
#include "sched/loop_rate_setting.h"
#include "drivers/gyro.h"
#include "flight/arming.h"
#include "board/board.h"
#include "hal/hal.h"
#include <stdio.h>
#include <string.h>

static uint64_t now;
static uint32_t gyro_cost, pid_cost;
static unsigned gyro_calls, pid_calls;
uint64_t hal_micros(void){return now;}
void loop_gyro(void){gyro_calls++;now+=gyro_cost;}
void loop_filter(void){}
void loop_pid(void){pid_calls++;now+=pid_cost;}
void loop_mixer_dshot(void){}
void bg_rx_poll(void){}void bg_failsafe_tick(void){}void bg_cli_poll(void){}

static board_t board;static bool high_res=true,bidir,gyro_ok=true;static arm_state_t arm=ARM_DISARMED;
static gyro_diagnostics_t diag;
const board_t *board_get(void){return &board;}
bool hal_time_high_resolution(void){return high_res;}
bool dshot_bidir_enabled(void){return bidir;}
static unsigned kbps=300;static bool cap_failed;
unsigned dshot_speed_kbps(void){return kbps;}
bool dshot_telem_capture_failed(void){return bidir&&cap_failed;}
bool gyro_is_healthy(void){return gyro_ok;}
const gyro_diagnostics_t *gyro_diagnostics(void){return &diag;}
arm_state_t arming_state(void){return arm;}

static char out[2048];
static void cli_write_str(const char *s){strncat(out,s,sizeof out-strlen(out)-1);}
#include "drivers/loop_status_cli.h"

#define CHECK(x) do{if(!(x)){fprintf(stderr,"loop rate FAIL line %d: %s\n",__LINE__,#x);return 1;}}while(0)
/* Advance simulated time slice by slice (1 us steps between gyro slots). */
static void run_until(uint64_t end){
 while(now<end){scheduler_run();loop_rate_tick();if(now<end)now++;}
}
/* Run until the guard reaches `level`; false if that takes longer than max_us. */
static bool run_until_level(unsigned level,uint64_t max_us){
 const uint64_t end=now+max_us;
 while(loop_rate_guard_level()<level&&now<end){scheduler_run();loop_rate_tick();now++;}
 return loop_rate_guard_level()==level;
}
static const char *status_lines(void){static char b[160];loop_status_lines(b,sizeof b,now);return b;}
static void fast_board(void){
 memset(&board,0,sizeof board);strcpy(board.board_id,"kakute_f7_hdv"); strcpy(board.mcu_family,"STM32F745");board.gyro_spi_bus=4;strcpy(board.gyro_chip,"MPU6000");board.gyro_loop_8k=true;board.loop_default_hz=4000;
 diag=(gyro_diagnostics_t){0};diag.config_ok=true;diag.odr_hz=8000;diag.spi_read_hz=13500000u;
 high_res=true;bidir=false;cap_failed=false;kbps=300;gyro_ok=true;arm=ARM_DISARMED;gyro_cost=pid_cost=0;
 loop_rate_setting_defaults();
}
static int request_roundtrips(void)
{
 const uint32_t rates[]={1000,4000,8000};
 for(unsigned fast=0;fast<2;fast++){
  fast_board();
  if(!fast){
   strcpy(board.board_id,"tmotor_f7_v2");strcpy(board.mcu_family,"STM32F722");board.gyro_spi_bus=1;board.gyro_loop_8k=false;
  }
  for(unsigned i=0;i<3;i++)for(unsigned j=0;j<3;j++){
   loop_rate_request_t pair={rates[i],rates[j]},decoded={11,22};
   uint32_t word=33;
   bool expected=(i==0&&j==0)||(fast&&i==2&&j!=0);
   CHECK(loop_rate_request_encode(pair,&word)==expected);
   if(!expected){CHECK(word==33);continue;}
   CHECK(word==pair.pid_hz&&loop_rate_request_decode(word,&decoded));
   CHECK(decoded.gyro_task_hz==pair.gyro_task_hz&&decoded.pid_hz==pair.pid_hz);
   loop_rate_t ladder[LOOP_RATE_LADDER_MAX];
   CHECK(loop_rate_ladder(word,ladder)>0);
   CHECK(ladder[0].gyro_hz==pair.gyro_task_hz&&ladder[0].pid_denom*pair.pid_hz==pair.gyro_task_hz);
  }
  const uint32_t invalid[]={0,2000,UINT32_MAX,4000,8000};
  for(unsigned i=0;i<(fast?3u:5u);i++){
   loop_rate_request_t out={11,22};
   CHECK(!loop_rate_request_decode(invalid[i],&out)&&out.gyro_task_hz==11&&out.pid_hz==22);
  }
  uint32_t word=33;
  CHECK(!loop_rate_request_encode((loop_rate_request_t){4000,2000},&word)&&word==33);
  CHECK(!loop_rate_request_decode(1000,NULL)&&!loop_rate_request_encode((loop_rate_request_t){1000,1000},NULL));
  CHECK(loop_rate_setting_get()==(fast?4000u:1000u));
 }
 return 0;
}
int main(void){
 CHECK(request_roundtrips()==0);
 const scheduler_stats_t *s=scheduler_stats();
 /* --- Setting parse / board support (loop_rate_hz: exactly 1000|4000|8000). --- */
 {uint32_t v=0;const char *bad[]={"2000","4000.0"," 4000","+4000","04000","4e3","","8000 ","16000","0","1000x"};
  for(unsigned i=0;i<sizeof bad/sizeof bad[0];i++)CHECK(!loop_rate_setting_parse(bad[i],&v));
  CHECK(loop_rate_setting_parse("1000",&v)&&v==1000&&loop_rate_setting_parse("4000",&v)&&v==4000&&loop_rate_setting_parse("8000",&v)&&v==8000);}
 fast_board();CHECK(loop_rate_setting_default_hz()==4000&&loop_rate_setting_get()==4000);
 CHECK(!loop_rate_setting_set(2000)&&loop_rate_setting_get()==4000);
 CHECK(loop_rate_setting_unsupported_reason(8000)==NULL&&!strcmp(loop_rate_setting_unsupported_reason(3),"not-1000-4000-8000"));
 /* --- Default 4000 on Kakute = 8000 / 2: 4000 cascade runs per simulated second, 250 us apart. --- */
 fast_board();now=0;loop_rate_init();CHECK(loop_rate_boot_setting_hz()==4000&&!loop_rate_pending_reboot());
 CHECK(s->gyro_hz==8000&&s->pid_process_denom==2&&s->gyro_period_us==125);
 CHECK(scheduler_loop_target_hz()==4000&&!strcmp(loop_rate_reason(),"setting"));
 CHECK(strstr(status_lines(),"loop_target_hz: 4000\r\nloop_actual_hz: unavailable\r\nloop_overruns: 0\r\n"));
 run_until(999999);
 CHECK(strstr(status_lines(),"loop_actual_hz: unavailable\r\n")); /* window not closed before 1 s */
 run_until(1000001);
 CHECK(pid_calls==4001&&gyro_calls==8001); /* slot at t=1 000 000 opens window 2 */
 CHECK(s->cascade_runs==4001&&s->pid_interval_last_us==250&&s->pid_jitter_max_us==0);
 uint32_t hz=0;CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==4000);
 CHECK(strstr(status_lines(),"loop_target_hz: 4000\r\nloop_actual_hz: 4000\r\nloop_overruns: 0\r\n"));
 run_until(3000001);CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==4000&&s->loop_window_seq==3);
 /* --- Dropped cycles: one 10 ms background stall inside a window. --- */
 now+=10000;run_until(4000001);
 CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==3961&&s->skipped_deadlines==79&&s->loop_window_gyro_runs==7921);
 CHECK(strstr(status_lines(),"loop_actual_hz: 3961\r\n"));
 run_until(5000001);CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==4000); /* rolling, not since boot */
 /* A cascade that stops entirely is not hidden behind the last good window. */
 now+=2500000;CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==0);
 CHECK(strstr(status_lines(),"loop_actual_hz: 0\r\n"));
 run_until(now+2000300);CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==4000); /* recovers once a clean window closes */
 /* --- Overruns: same since-boot counter as timing cycle_overruns. --- */
 fast_board();now=0;loop_rate_init();pid_calls=gyro_calls=0;
 gyro_cost=20;pid_cost=120; /* PID slot 140 us > 125 us gyro period */
 run_until(5000);
 CHECK(s->overruns>0&&s->overruns==pid_calls&&s->cascade_exec_max_us==140);
 char want[64];snprintf(want,sizeof want,"loop_overruns: %llu\r\n",(unsigned long long)s->overruns);
 CHECK(strstr(status_lines(),want));
 /* --- Overrun guard: two breached windows per step, 4k -> 2k -> 1k. --- */
 run_until(1000100);CHECK(s->gyro_hz==8000&&loop_rate_guard_level()==0); /* one breach */
 run_until(2000100);CHECK(loop_rate_guard_level()==1&&s->gyro_hz==4000&&s->pid_process_denom==2);
 CHECK(scheduler_loop_target_hz()==2000&&!strcmp(loop_rate_reason(),"overrun-guard"));
 uint64_t overruns_before=s->overruns;CHECK(overruns_before>0);
 /* 140 us PID slot fits the 250 us slot: no more overruns, no further drop. */
 run_until(now+4000000);CHECK(s->overruns==overruns_before&&loop_rate_guard_level()==1);
 CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==2000);
 CHECK(strstr(status_lines(),"loop_target_hz: 2000\r\nloop_actual_hz: 2000\r\n"));
 pid_cost=300; /* still too slow even at 250 us */
 run_until(now+2000200);run_until(now+1000000);
 CHECK(loop_rate_guard_level()==2&&s->gyro_hz==1000&&s->pid_process_denom==1);
 CHECK(s->overruns>overruns_before); /* since-boot counter survived both rate changes */
 /* Guard never raises the rate again by itself. */
 pid_cost=0;run_until(now+3000000);CHECK(s->gyro_hz==1000&&loop_rate_guard_level()==2);
 /* --- B2: bidir with non-blocking DMA capture keeps 4000 (8000/2). --- */
 fast_board();now=0;loop_rate_init();CHECK(s->gyro_hz==8000);
 bidir=true;loop_rate_tick();
 CHECK(s->gyro_hz==8000&&s->pid_process_denom==2&&scheduler_loop_target_hz()==4000&&!strcmp(loop_rate_reason(),"setting"));
 /* Nominal cascade with the harvest/decode cost included, no listen spin. */
 {uint64_t ov0=s->overruns;uint32_t hz4=0;gyro_cost=15;pid_cost=70;run_until(now+3000000);
  CHECK(s->overruns==ov0&&loop_rate_guard_level()==0&&s->gyro_hz==8000&&s->pid_process_denom==2);
  CHECK(scheduler_loop_actual_hz(now,&hz4)&&hz4==4000);
  CHECK(strstr(status_lines(),"loop_target_hz: 4000\r\n"));}
 gyro_cost=pid_cost=0;
 /* Capture failure latched by dshot_telem: 1000/1 with its reason, applied
  * even while armed (a drop). */
 arm=ARM_ARMED;cap_failed=true;loop_rate_tick();
 CHECK(s->gyro_hz==1000&&s->pid_process_denom==1&&!strcmp(loop_rate_reason(),"dshot-bidir-capture-failed"));
 out[0]=0;cmd_loop_rate();
 CHECK(strstr(out,"loop_rate_active: 1000/1\r\nloop_rate_reason: dshot-bidir-capture-failed\r\n"));
 CHECK(strstr(status_lines(),"loop_target_hz: 1000\r\n"));
 /* 1000/1 fallback is not judged by the guard even if it overruns. */
 gyro_cost=1100;run_until(now+3000000);CHECK(loop_rate_guard_level()==0&&s->gyro_hz==1000);gyro_cost=0;
 /* Latch cleared (bidir off/on): no raise while armed; raise once disarmed. */
 cap_failed=false;loop_rate_tick();CHECK(s->gyro_hz==1000);
 arm=ARM_DISARMED;loop_rate_tick();CHECK(s->gyro_hz==8000&&s->pid_process_denom==2&&!strcmp(loop_rate_reason(),"setting"));
 /* Bidir overruns: guard ladder still steps 8000/2 -> 4000/2 -> 1000/1. */
 gyro_cost=20;pid_cost=200;CHECK(run_until_level(1,4000000));
 CHECK(s->gyro_hz==4000&&s->pid_process_denom==2&&!strcmp(loop_rate_reason(),"overrun-guard"));
 gyro_cost=pid_cost=0;
 /* The guard latches: turning bidir off does not raise the rate by itself. */
 bidir=false;loop_rate_tick();CHECK(s->gyro_hz==4000&&loop_rate_guard_level()==1);
 /* Capture failure with setting 1000: still 1000/1, cause reported. */
 fast_board();loop_rate_setting_set(1000);diag.odr_hz=1000;diag.spi_read_hz=843750u;now=0;bidir=true;loop_rate_init();
 CHECK(s->gyro_hz==1000&&!strcmp(loop_rate_reason(),"setting"));
 cap_failed=true;loop_rate_tick();CHECK(s->gyro_hz==1000&&!strcmp(loop_rate_reason(),"dshot-bidir-capture-failed"));
 cap_failed=false;bidir=false;
 /* --- Other fallbacks and boards. --- */
 fast_board();high_res=false;now=0;loop_rate_init();
 CHECK(s->gyro_hz==1000&&!strcmp(loop_rate_reason(),"no-high-res-timebase"));
 fast_board();diag.odr_hz=1000;loop_rate_init();CHECK(s->gyro_hz==1000&&!strcmp(loop_rate_reason(),"gyro-odr-below-8k"));
 fast_board();diag.spi_read_hz=0;loop_rate_init();CHECK(s->gyro_hz==1000&&!strcmp(loop_rate_reason(),"gyro-spi-clock-slow"));
 fast_board();gyro_ok=false;diag.odr_hz=0;loop_rate_init();CHECK(s->gyro_hz==8000); /* no sensor: nothing to arm on */
 /* Healthy sensor whose output-rate select failed (config_ok=0): never assume 8 kHz. */
 fast_board();diag.config_ok=false;loop_rate_init();CHECK(s->gyro_hz==1000&&!strcmp(loop_rate_reason(),"gyro-odr-below-8k"));
 /* --- Setting 8000 = 8000 / 1: 8000 cascade runs/s at 125 us. --- */
 fast_board();CHECK(loop_rate_setting_set(8000));now=0;pid_calls=gyro_calls=0;loop_rate_init();
 CHECK(s->gyro_hz==8000&&s->pid_process_denom==1&&scheduler_loop_target_hz()==8000&&!strcmp(loop_rate_reason(),"setting"));
 CHECK(loop_rate_requested_profile().gyro_hz==8000&&loop_rate_requested_profile().pid_denom==1);
 run_until(1000001);CHECK(scheduler_loop_actual_hz(now,&hz)&&hz==8000&&pid_calls==8001);
 CHECK(strstr(status_lines(),"loop_target_hz: 8000\r\nloop_actual_hz: 8000\r\n"));
 /* 8k guard ladder: 8000/1 -> 8000/2 -> 4000/2 -> 1000/1, target always the applied rate. */
 gyro_cost=20;pid_cost=120;CHECK(run_until_level(1,4000000));
 CHECK(loop_rate_guard_level()==1&&s->gyro_hz==8000&&s->pid_process_denom==2&&scheduler_loop_target_hz()==4000);
 CHECK(!strcmp(loop_rate_reason(),"overrun-guard")&&strstr(status_lines(),"loop_target_hz: 4000\r\n"));
 pid_cost=400;CHECK(run_until_level(2,4000000));
 CHECK(loop_rate_guard_level()==2&&s->gyro_hz==4000&&scheduler_loop_target_hz()==2000);
 pid_cost=1500;CHECK(run_until_level(3,4000000));
 CHECK(loop_rate_guard_level()==3&&s->gyro_hz==1000&&s->pid_process_denom==1&&scheduler_loop_target_hz()==1000);
 run_until(now+3000000);CHECK(loop_rate_guard_level()==3); /* bottom of the ladder */
 /* 8000 with bidir: the 125 us reply window is not proven at DShot300 or
  * DShot600 (dshot_bidir_budget.h), so 8000/1 is dropped: 8000/2, reported. */
 for(unsigned k=0;k<2;k++){
  fast_board();kbps=k?600:300;loop_rate_setting_set(8000);bidir=true;now=0;loop_rate_init();
  CHECK(s->gyro_hz==8000&&s->pid_process_denom==2&&scheduler_loop_target_hz()==4000);
  CHECK(!strcmp(loop_rate_reason(),"dshot-bidir-reply-window"));
  out[0]=0;cmd_loop_rate();
  CHECK(strstr(out,"loop_rate_profile: 8000/1\r\nloop_rate_active: 8000/2\r\nloop_rate_reason: dshot-bidir-reply-window\r\n"));
 }
 /* ...and its guard continues from 8000/2: next step 4000/2, then 1000/1. */
 gyro_cost=20;pid_cost=200;CHECK(run_until_level(1,4000000));
 CHECK(s->gyro_hz==4000&&s->pid_process_denom==2&&!strcmp(loop_rate_reason(),"overrun-guard"));
 gyro_cost=pid_cost=0;
 /* Bidir off (disarmed) on a fresh boot: back to 8000/1. */
 fast_board();loop_rate_setting_set(8000);bidir=true;now=0;loop_rate_init();CHECK(s->pid_process_denom==2);
 bidir=false;loop_rate_tick();CHECK(s->gyro_hz==8000&&s->pid_process_denom==1&&!strcmp(loop_rate_reason(),"setting"));
 /* Pure ladders. */
 {loop_rate_t l[LOOP_RATE_LADDER_MAX];bool capped=false;
  CHECK(loop_rate_ladder_bidir(8000,true,300,l,&capped)==3&&capped&&l[0].gyro_hz==8000&&l[0].pid_denom==2&&l[2].gyro_hz==1000);
  CHECK(loop_rate_ladder_bidir(8000,true,600,l,&capped)==3&&capped);
  CHECK(loop_rate_ladder_bidir(4000,true,300,l,&capped)==3&&!capped&&l[0].pid_denom==2);
  CHECK(loop_rate_ladder_bidir(8000,false,300,l,&capped)==4&&!capped);
  CHECK(loop_rate_ladder_bidir(1000,true,300,l,&capped)==1&&!capped&&l[0].gyro_hz==1000);
  CHECK(loop_rate_ladder_bidir(4000,true,0,l,&capped)==1&&capped); /* unknown speed: only 1000/1 */}
 /* --- Setting 1000 on Kakute: 1000 / 1, never judged by the guard. --- */
 fast_board();loop_rate_setting_set(1000);diag.odr_hz=1000;diag.spi_read_hz=843750u;now=0;loop_rate_init();
 CHECK(s->gyro_hz==1000&&s->pid_process_denom==1&&!strcmp(loop_rate_reason(),"setting"));
 gyro_cost=1100;run_until(now+3000000);CHECK(s->overruns>0&&loop_rate_guard_level()==0&&s->gyro_hz==1000);
 /* --- Pending reboot: a changed setting never changes the running rate. --- */
 fast_board();now=0;loop_rate_init();CHECK(loop_rate_setting_set(8000)&&loop_rate_pending_reboot());
 loop_rate_tick();CHECK(s->pid_process_denom==2&&scheduler_loop_target_hz()==4000);
 out[0]=0;cmd_loop_rate();
 CHECK(strstr(out,"loop_rate_setting_hz: 8000\r\nloop_rate_boot_setting_hz: 4000\r\nloop_rate_pending_reboot: 1\r\nloop_rate_profile: 8000/2\r\n"));
 CHECK(loop_rate_setting_set(4000)&&!loop_rate_pending_reboot());
 /* Policy input: a 4000/8000 request on a board without the 8 kHz gyro path. */
 {loop_rate_inputs_t in={0};const char *r=0;in.requested_hz=8000;in.high_res_time=true;
  loop_rate_t o=loop_rate_select(&in,&r);CHECK(o.gyro_hz==1000&&o.pid_denom==1&&!strcmp(r,"board-has-no-8k-gyro-path"));
  loop_rate_t l[LOOP_RATE_LADDER_MAX];CHECK(loop_rate_ladder(8000,l)==4&&loop_rate_ladder(4000,l)==3&&loop_rate_ladder(1000,l)==1&&loop_rate_ladder(1234,l)==1);}
 memset(&board,0,sizeof board);strcpy(board.board_id,"dummy");loop_rate_init();
 CHECK(s->gyro_hz==1000&&s->pid_process_denom==1&&scheduler_loop_target_hz()==1000);
 CHECK(strstr(status_lines(),"loop_target_hz: 1000\r\n"));
 strcpy(board.board_id,"tmotor_f7_v2");loop_rate_setting_defaults();loop_rate_init();CHECK(s->gyro_hz==1000&&!strcmp(loop_rate_reason(),"setting"));
 /* Other boards: default 1000; 4000/8000 refused (no 8 kHz gyro path). */
 CHECK(loop_rate_setting_get()==1000&&!loop_rate_setting_set(4000)&&!loop_rate_setting_set(8000)&&loop_rate_setting_get()==1000);
 CHECK(!strcmp(loop_rate_setting_unsupported_reason(4000),"board-has-no-8k-gyro-path")&&loop_rate_setting_set(1000));
 /* --- W4-006 "Turbo Unlock": Matek F722-PX (YAML gyro.loop_8k, loop_default_hz 1000).
  * Default stays 1000; 4000/8000 are opt-in; SPI1 reads at PCLK2 84 MHz / 8 = 10.5 MHz. --- */
 fast_board();strcpy(board.board_id,"matek_f722_px");strcpy(board.mcu_family,"STM32F722");board.gyro_spi_bus=1;
 board.loop_default_hz=1000;loop_rate_setting_defaults();diag.odr_hz=1000;diag.spi_read_hz=843750u;
 CHECK(loop_rate_board_fast(&board)&&!loop_rate_board_default_fast(&board));
 CHECK(loop_rate_setting_default_hz()==1000&&loop_rate_setting_get()==1000);
 now=0;loop_rate_init();CHECK(s->gyro_hz==1000&&s->pid_process_denom==1&&!strcmp(loop_rate_reason(),"setting"));
 CHECK(loop_rate_setting_unsupported_reason(4000)==NULL&&loop_rate_setting_unsupported_reason(8000)==NULL);
 CHECK(loop_rate_setting_set(4000)&&loop_rate_setting_set(8000)&&loop_rate_pending_reboot());
 /* Boot with 8000 saved: 8 kHz ODR, reads re-clocked to 10.5 MHz (>= LOOP_RATE_MIN_GYRO_SPI_HZ). */
 diag.odr_hz=8000;diag.spi_read_hz=10500000u;CHECK(diag.spi_read_hz>=LOOP_RATE_MIN_GYRO_SPI_HZ&&diag.spi_read_hz<=20000000u);
 now=0;loop_rate_init();CHECK(loop_rate_boot_setting_hz()==8000&&s->gyro_hz==8000&&s->pid_process_denom==1);
 CHECK(!strcmp(loop_rate_reason(),"setting"));
 /* Setting 4000 = 8000 / 2 on the PX. */
 CHECK(loop_rate_setting_set(4000));now=0;loop_rate_init();CHECK(s->gyro_hz==8000&&s->pid_process_denom==2);
 /* A slower SPI clock than the minimum still falls back (unchanged policy). */
 diag.spi_read_hz=LOOP_RATE_MIN_GYRO_SPI_HZ-1u;now=0;loop_rate_init();CHECK(s->gyro_hz==1000&&s->pid_process_denom==1);
 /* Overrun guard is the same ladder on the PX: 8000/1 -> 8000/2 -> 4000/2 -> 1000/1. */
 {loop_rate_t l[LOOP_RATE_LADDER_MAX];CHECK(loop_rate_ladder(8000,l)==4&&l[1].gyro_hz==8000&&l[1].pid_denom==2&&l[3].gyro_hz==1000);}
 /* Flag off (YAML without gyro.loop_8k): refused as before. */
 board.gyro_loop_8k=false;loop_rate_setting_defaults();
 CHECK(!loop_rate_setting_set(4000)&&!strcmp(loop_rate_setting_unsupported_reason(8000),"board-has-no-8k-gyro-path"));
 /* --- Guard arithmetic and loop_rate report framing. --- */
 CHECK(!loop_rate_window_breach(80,8000)&&loop_rate_window_breach(81,8000)&&!loop_rate_window_breach(0,0));
 fast_board();loop_rate_init();out[0]=0;cmd_loop_rate();
 CHECK(strstr(out,"loop_rate_api: 1\r\nloop_rate_setting_hz: 4000\r\nloop_rate_boot_setting_hz: 4000\r\nloop_rate_pending_reboot: 0\r\n"));
 CHECK(strstr(out,"loop_rate_profile: 8000/2\r\nloop_rate_active: 8000/2\r\nloop_rate_reason: setting\r\n"));
 CHECK(strstr(out,"loop_rate_gyro_odr_hz: 8000\r\nloop_rate_gyro_spi_hz: 13500000\r\nloop_rate_pairs: 1000:1000,8000:4000,8000:8000\r\nloop_rate_end: 1\r\n"));
 /* uint64 overruns print in full. */
 {scheduler_stats_t *w=(scheduler_stats_t*)s;w->overruns=18446744073709551615ull;}
 CHECK(strstr(status_lines(),"loop_overruns: 18446744073709551615\r\n"));
 puts("PASS loop rate: loop_rate_hz parse/support, default 4000 = 8000/2 at 250 us, 8000 = 8000/1 at 125 us with 4-step guard ladder, 1000 on Kakute, pending reboot, rolling 1 s loop_actual_hz (unavailable, drops, stall), overrun counter, guard 4k->2k->1k, bidir keeps 4000 (8000 capped to 8000/2, capture failure -> 1000/1), timebase/gyro fallbacks, frozen status lines");
 return 0;
}

/* Profiling is off in loop-rate policy tests. */
bool bench_motor_active(void){return false;}
