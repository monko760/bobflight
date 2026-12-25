/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 * P2 profiles on the real config.c + pid.c + filter.c + rates.c:
 *  - selecting a profile is live on the next PID / rate update, bit-identical to a
 *    controller that had those values all along (P/I/D, D-term filter, feedforward,
 *    TPA, I-term relax, rate max/center/expo);
 *  - selecting the active profile again, or 0 / 4, changes nothing;
 *  - the two selectors are independent; shared settings do not move;
 *  - config_defaults() and config_defaults_group() scopes.
 * Host evidence only; not flight-qualified.
 */
#include "flight/pid.h"
#include "flight/rates.h"
#include "flight/config.h"
#include <stdio.h>
#include <string.h>
#include <math.h>

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)
static const float PIDV[3][17]={
 {.004f,.02f,.0001f,.005f,.03f,.0002f,.006f,.04f,.0003f,60.f,0.f,0.f,0.f,0.f,65.f,0.f,15.f},
 {.008f,.05f,.0004f,.009f,.06f,.0005f,.01f,.07f,.0001f,150.f,.0001f,.0002f,.0003f,50.f,40.f,1.f,25.f},
 {.002f,.01f,.0006f,.003f,.02f,.0007f,.004f,.03f,.0002f,30.f,.0004f,.0001f,.0002f,75.f,30.f,1.f,5.f}};
static const float RATEV[3][9]={{800,700,600,200,190,180,.3f,.2f,.1f},{500,450,400,100,110,120,.5f,.6f,.7f},{1200,1100,1000,300,310,320,0.f,.9f,1.f}};
static void fill(void){
 for(unsigned n=0;n<3;n++){
  for(unsigned i=0;i<17;i++)CHECK(config_profile_set(n+1u,config_pid_profile_key_name(i),PIDV[n][i]),"pid %u %u",n,i);
  for(unsigned i=0;i<9;i++)CHECK(config_profile_set(n+1u,config_rate_profile_key_name(i),RATEV[n][i]),"rate %u %u",n,i);
 }}
/* The values of profile n written straight into a board that never switches. */
static void only(unsigned n){
 config_init();
 for(unsigned i=0;i<17;i++)CHECK(config_profile_set(1u,config_pid_profile_key_name(i),PIDV[n-1u][i]),"only %u %u",n,i);
 for(unsigned i=0;i<9;i++)CHECK(config_profile_set(1u,config_rate_profile_key_name(i),RATEV[n-1u][i]),"only rate %u %u",n,i);
}
static void ticks(pid_axis_out_t *log,unsigned count,unsigned phase){
 for(unsigned t=0;t<count;t++){
  const float x=(float)(t+phase);
  const float gyro[3]={120.f*sinf(x*.11f),90.f*cosf(x*.07f),60.f*sinf(x*.05f)},sp[3]={200.f*sinf(x*.03f),150.f*cosf(x*.04f),80.f*sinf(x*.02f)};
  pid_set_dt(.001f);pid_set_throttle(.9f);pid_update(gyro,sp,&log[t]);
 }}
#define N 200u
int main(void){
 /* A switch while disarmed is followed by pid_init on arming: identical from the first tick. */
 for(unsigned n=1;n<=3;n++){
  pid_axis_out_t a[N],b[N];const float rc[4]={.6f,-.7f,.35f,0.f};float ra[3],rb[3];
  only(n);pid_init();ticks(a,N,0);rates_update(rc,ra);
  config_init();fill();CHECK(config_pid_profile_select(n%3u+1u)&&config_rate_profile_select(n%3u+1u),"elsewhere first");
  pid_init();ticks(b,N,0);
  CHECK(memcmp(a,b,sizeof a)!=0,"profile %u and %u must differ",n,n%3u+1u);
  CHECK(config_pid_profile_select(n),"select %u",n);
  rates_update(rc,rb);CHECK(memcmp(ra,rb,sizeof ra)!=0,"rate profile is independent of pid_profile");
  CHECK(config_rate_profile_select(n),"select rate %u",n);
  pid_init();ticks(b,N,0);rates_update(rc,rb);
  CHECK(!memcmp(a,b,sizeof a),"profile %u PID output after a switch",n);
  CHECK(!memcmp(ra,rb,sizeof ra),"profile %u rates after a switch",n);
 }
 /* No re-init needed: the first tick after a switch already uses the new gains and D-term filter. */
 {pid_axis_out_t a[N],b[N];
  config_init();fill();pid_init();ticks(a,N,0);CHECK(config_pid_profile_select(2),"live switch");ticks(a,N,N);
  config_init();fill();pid_init();ticks(b,N,0);
  for(unsigned i=0;i<17;i++)CHECK(config_profile_set(1u,config_pid_profile_key_name(i),PIDV[1][i]),"direct edit");
  ticks(b,N,N);CHECK(!memcmp(a,b,sizeof a),"live switch equals writing the same values");
  /* dterm_lpf_hz alone changes the D output. */
  config_init();fill();for(unsigned i=0;i<17;i++)if(i!=9u)CHECK(config_profile_set(2u,config_pid_profile_key_name(i),PIDV[0][i]),"same but filter");
  pid_init();ticks(a,N,0);ticks(a,N,N);config_pid_profile_select(1);pid_init();ticks(b,N,0);config_pid_profile_select(2);ticks(b,N,N);
  CHECK(memcmp(a,b,sizeof a)!=0,"D-term filter follows the profile");}
 /* Bad and repeated selections. */
 {config_init();fill();CHECK(config_pid_profile_select(2)&&config_rate_profile_select(3),"select");
  const bf_config_t before=*config_get();
  const unsigned bad[]={0u,4u,255u,4294967295u};
  for(unsigned i=0;i<4;i++)CHECK(!config_pid_profile_select(bad[i])&&!config_rate_profile_select(bad[i]),"accepted %u",bad[i]);
  CHECK(config_pid_profile_select(2)&&config_rate_profile_select(3),"same profile again");
  CHECK(!memcmp(&before,config_get(),sizeof before)&&config_pid_profile()==2u&&config_rate_profile()==3u,"nothing moved");
  float v;CHECK(!config_profile_get(0,"pid_roll_p",&v)&&!config_profile_get(4,"pid_roll_p",&v)&&!config_profile_get(1,"min_throttle",&v)&&!config_profile_set(1,"airmode",1.f),"non-members");
  CHECK(!config_profile_set(1,"pid_roll_p",NAN)&&!config_profile_set(1,"tpa_rate",76.f)&&!config_profile_set(3,"rate_max_roll",5000.f)&&!config_profile_set(1,"dterm_lpf_hz",5.f),"bounds");
  CHECK(!memcmp(&before,config_get(),sizeof before),"refused writes leave live values");
  for(unsigned n=0;n<3;n++)for(unsigned i=0;i<17;i++)CHECK(config_profile_get(n+1u,config_pid_profile_key_name(i),&v)&&v==PIDV[n][i],"pid %u %u kept",n,i);}
 /* Shared settings do not move with a profile. */
 {config_init();fill();CHECK(config_set_key("min_throttle",.08f)&&config_set_key("gyro_lpf_hz",111.f),"shared");
  for(unsigned n=1;n<=3;n++){config_pid_profile_select(n);config_rate_profile_select(n);CHECK(config_get()->min_throttle==.08f&&config_get()->gyro_lpf_hz==111.f,"shared moved");}}
 /* Whole reset puts every profile back; a group reset only the active one. */
 {float v,d;config_pid_profile_select(3);config_defaults();CHECK(config_pid_profile()==1u&&config_rate_profile()==1u,"selectors reset");
  for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<17;i++){const char *k=config_pid_profile_key_name(i);CHECK(config_profile_get(n,k,&v)&&config_profile_default(k,&d)&&v==d,"reset %u %s",n,k);}
  fill();config_pid_profile_select(2);(void)config_defaults_group("pid");
  CHECK(config_profile_get(1,"pid_roll_p",&v)&&v==PIDV[0][0]&&config_profile_get(3,"pid_roll_p",&v)&&v==PIDV[2][0],"other profiles kept");
  CHECK(config_profile_get(2,"pid_roll_p",&v)&&config_profile_default("pid_roll_p",&d)&&v==d,"active reset");
  CHECK(config_profile_get(2,"tpa_rate",&v)&&v==PIDV[1][13],"extras are not in defaults pid");}
 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS P2 profiles runtime: a switch is live and bit-identical to the same values set directly; bad selections and shared settings unchanged");
 return 0;
}
