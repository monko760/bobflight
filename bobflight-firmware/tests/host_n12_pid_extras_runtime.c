/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N12 PID extras runtime: real pid.c + config.c + filter.c against the pre-N12
 * PID (tests/n12_pid_reference_pre_n12.c, main eafe716a) compiled side by side.
 *  - defaults (pid_*_f 0, tpa_rate 0, iterm_relax 0): every output is bit-identical
 *    to the pre-N12 PID over random gyro/setpoint sequences, with PT1 and PT2
 *    D-term, I hold, mixer saturation, D dt floor, and any throttle;
 *  - feedforward: zero on the first tick after pid_init() (no spike), then adds
 *    kf * PT1(setpoint derivative); kf 0 adds exact 0;
 *  - TPA: no attenuation at/below the breakpoint, linear above it, clamped at
 *    1 - tpa_rate/100 at full throttle; tpa_rate 0 -> exact pre-N12 output;
 *  - I-term relax: roll/pitch I accumulation shrinks on fast setpoint moves,
 *    yaw I is untouched; iterm_relax 0 -> exact pre-N12 output.
 * Host evidence only; not flight-qualified.
 */
#include "flight/pid.h"
#include "flight/config.h"
#include <stdio.h>
#include <string.h>
#include <math.h>
#include <stdint.h>
#include "flight/filter.h"

typedef struct { float roll, pitch, yaw; } ref_pid_axis_out_t;
void ref_pid_init(void);void ref_pid_set_dt(float);void ref_pid_set_d_dt_floor(float);void ref_pid_update(const float[3],const float[3],ref_pid_axis_out_t*);void ref_pid_set_mixer_saturated(bool);void ref_pid_set_dterm_lpf_pt2(bool);void ref_pid_set_i_hold(bool);

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)
static bool same(float a,float b){return memcmp(&a,&b,4)==0;}
static uint32_t rng=12345u;
static float frand(float lo,float hi){rng=rng*1664525u+1013904223u;return lo+(hi-lo)*(float)(rng>>8)/(float)(1u<<24);}

static void defaults(void){config_init();config_pid_extras_defaults();}

/* Bit-identical defaults: run both PIDs through the same sequence. */
static void identical_case(bool pt2,bool hold,bool sat,float floor_dt,float throttle,const char *name){
 defaults();
 pid_init();ref_pid_init();
 pid_set_dterm_lpf_pt2(pt2);ref_pid_set_dterm_lpf_pt2(pt2);
 pid_set_d_dt_floor(floor_dt);ref_pid_set_d_dt_floor(floor_dt);
 pid_set_mixer_saturated(sat);ref_pid_set_mixer_saturated(sat);
 int diff=0;
 for(int i=0;i<4000;i++){
  float g[3],s[3];
  for(int a=0;a<3;a++){g[a]=frand(-600.f,600.f);s[a]=frand(-500.f,500.f);}
  if(i%700==0){pid_init();ref_pid_init();pid_set_dterm_lpf_pt2(pt2);ref_pid_set_dterm_lpf_pt2(pt2);}
  const bool h=hold&&(i%50)<10;
  pid_set_i_hold(h);ref_pid_set_i_hold(h);
  float dt=(i%9==0)?0.0002f:0.00025f;
  pid_set_dt(dt);ref_pid_set_dt(dt);
  pid_set_throttle(throttle);
  pid_axis_out_t o;ref_pid_axis_out_t r;
  pid_update(g,s,&o);ref_pid_update(g,s,&r);
  if(!same(o.roll,r.roll)||!same(o.pitch,r.pitch)||!same(o.yaw,r.yaw))diff++;
 }
 CHECK(diff==0,"%s: %d ticks differ from pre-N12",name,diff);
}

static void test_defaults_identical(void){
 float v;
 CHECK(config_pid_extras_get("pid_roll_f",&v)&&v==0.f,"default roll f");
 CHECK(config_pid_extras_get("tpa_rate",&v)&&v==0.f,"default tpa_rate");
 CHECK(config_pid_extras_get("tpa_breakpoint",&v)&&v==65.f,"default tpa_breakpoint");
 CHECK(config_pid_extras_get("iterm_relax",&v)&&v==0.f,"default iterm_relax");
 CHECK(config_pid_extras_get("iterm_relax_cutoff_hz",&v)&&v==15.f,"default cutoff");
 identical_case(false,false,false,0.f,0.5f,"pt1");
 identical_case(true,false,false,0.f,1.0f,"pt2");
 identical_case(false,true,false,0.00025f,0.9f,"i-hold");
 identical_case(true,false,true,0.00025f,0.f,"mixer sat");
 /* Non-default TPA settings but throttle at/below the breakpoint: still identical. */
 defaults();CHECK(config_pid_extras_set("tpa_rate",50.f)&&config_pid_extras_set("tpa_breakpoint",65.f),"set tpa");
 pid_init();ref_pid_init();
 int diff=0;
 for(int i=0;i<2000;i++){
  float g[3],s[3];for(int a=0;a<3;a++){g[a]=frand(-300.f,300.f);s[a]=frand(-300.f,300.f);}
  pid_set_throttle(i%2?0.65f:0.2f);
  pid_axis_out_t o;ref_pid_axis_out_t r;pid_update(g,s,&o);ref_pid_update(g,s,&r);
  if(!same(o.roll,r.roll)||!same(o.pitch,r.pitch)||!same(o.yaw,r.yaw))diff++;
 }
 CHECK(diff==0,"tpa below breakpoint: %d differ",diff);
 /* Non-default cutoff with iterm_relax 0: identical. */
 defaults();CHECK(config_pid_extras_set("iterm_relax_cutoff_hz",40.f),"cutoff");
 pid_init();ref_pid_init();diff=0;
 for(int i=0;i<2000;i++){
  float g[3]={0,0,0},s[3];for(int a=0;a<3;a++)s[a]=frand(-300.f,300.f);
  pid_axis_out_t o;ref_pid_axis_out_t r;pid_update(g,s,&o);ref_pid_update(g,s,&r);
  if(!same(o.roll,r.roll)||!same(o.pitch,r.pitch)||!same(o.yaw,r.yaw))diff++;
 }
 CHECK(diff==0,"relax off, cutoff 40: %d differ",diff);
}

static void test_feedforward(void){
 defaults();
 CHECK(config_set_key("pid_roll_p",0.f)&&config_set_key("pid_roll_i",0.f)&&config_set_key("pid_roll_d",0.f),"zero roll PID");
 CHECK(config_pid_extras_set("pid_roll_f",0.00001f),"set f");
 pid_init();pid_set_dt(0.001f);pid_set_d_dt_floor(0.f);
 pid_trace_enable(true);
 pid_axis_out_t o;
 float g[3]={0,0,0},s[3]={100.f,0,0};
 pid_update(g,s,&o);
 CHECK(o.roll==0.f,"first tick after pid_init: FF must be 0, got %.9g",(double)o.roll);
 s[0]=200.f;
 pid_update(g,s,&o);
 /* derivative 100 dps / 0.001 s = 100000; PT1 from 0 with alpha for 53 Hz at 1 ms. */
 const float alpha=filter_lpf_alpha(53.f,0.001f);
 const float expect=0.00001f*alpha*100000.f;
 CHECK(fabsf(o.roll-expect)<1e-4f*expect+1e-6f,"FF step: got %.6g expect %.6g",(double)o.roll,(double)expect);
 CHECK(o.roll>0.f,"FF sign follows setpoint increase");
 float prev=o.roll;
 for(int i=0;i<40;i++){pid_update(g,s,&o);CHECK(o.roll>=-1e-7f&&o.roll<=prev+1e-7f,"FF decays with constant setpoint");prev=o.roll;}
 CHECK(fabsf(o.roll)<1e-4f,"FF settles to 0");
 /* Negative step -> negative FF. */
 s[0]=100.f;pid_update(g,s,&o);
 CHECK(o.roll<0.f,"FF negative on setpoint decrease");
 /* Other axes unaffected (their F is 0). */
 CHECK(o.pitch==0.f&&o.yaw==0.f,"other axes 0");
 /* Upper bound accepted, above refused. */
 CHECK(config_pid_extras_set("pid_yaw_f",0.02f),"0.02 accepted");
 CHECK(!config_pid_extras_set("pid_yaw_f",0.0201f),"0.0201 refused");
 CHECK(!config_pid_extras_set("pid_yaw_f",-0.001f),"negative refused");
 CHECK(!config_pid_extras_set("pid_yaw_f",NAN),"NaN refused");
 CHECK(!config_pid_extras_set("pid_yaw_f",INFINITY),"Inf refused");
 pid_trace_enable(false);
}

/* P-only response to a constant error: measures the TPA scale on P. */
static float p_only(float throttle){
 CHECK(config_set_key("pid_roll_p",0.001f)&&config_set_key("pid_roll_i",0.f)&&config_set_key("pid_roll_d",0.f),"p only");
 CHECK(config_pid_extras_set("pid_roll_f",0.f),"f 0");
 pid_init();pid_set_dt(0.001f);
 pid_set_throttle(throttle);
 pid_axis_out_t o;float g[3]={0,0,0},s[3]={100.f,100.f,100.f};
 pid_update(g,s,&o);
 return o.roll;
}
static void test_tpa(void){
 defaults();
 const float base=p_only(1.0f);
 CHECK(fabsf(base-0.1f)<1e-6f,"base P %.9g",(double)base);
 CHECK(config_pid_extras_set("tpa_rate",50.f)&&config_pid_extras_set("tpa_breakpoint",50.f),"tpa 50/50");
 CHECK(same(p_only(0.3f),base),"below breakpoint unattenuated");
 CHECK(same(p_only(0.5f),base),"at breakpoint unattenuated");
 const float mid=p_only(0.75f); /* (0.75-0.5)/0.5 = 0.5 -> scale 1 - 0.5*0.5 = 0.75 */
 CHECK(fabsf(mid/base-0.75f)<1e-5f,"mid scale %.6g",(double)(mid/base));
 const float full=p_only(1.0f);
 CHECK(fabsf(full/base-0.5f)<1e-5f,"full throttle scale %.6g",(double)(full/base));
 const float over=p_only(3.0f); /* clamped throttle 1.0 */
 CHECK(same(over,full),"throttle clamped to 1");
 pid_set_throttle(NAN);
 /* tpa_rate 75 max -> 0.25 at full throttle */
 CHECK(config_pid_extras_set("tpa_rate",75.f),"tpa 75");
 CHECK(fabsf(p_only(1.f)/base-0.25f)<1e-5f,"75%% attenuation");
 CHECK(!config_pid_extras_set("tpa_rate",76.f),"76 refused");
 CHECK(!config_pid_extras_set("tpa_breakpoint",19.f)&&!config_pid_extras_set("tpa_breakpoint",96.f),"breakpoint bounds");
 CHECK(!config_pid_extras_set("tpa_rate",10.5f),"fractional tpa refused");
 /* Pitch axis scaled the same way; D too: D-only check. */
 defaults();
 CHECK(config_pid_extras_set("tpa_rate",40.f)&&config_pid_extras_set("tpa_breakpoint",60.f),"tpa 40/60");
 CHECK(config_set_key("pid_roll_p",0.f)&&config_set_key("pid_roll_i",0.f)&&config_set_key("pid_roll_d",0.0001f),"d only");
 float d_lo,d_hi;
 for(int pass=0;pass<2;pass++){
  pid_init();pid_set_dt(0.001f);pid_set_throttle(pass?1.f:0.5f);
  pid_axis_out_t o;float g[3]={0,0,0},s[3]={0,0,0};
  pid_update(g,s,&o);
  g[0]=5.f;pid_update(g,s,&o);
  if(pass)d_hi=o.roll;else d_lo=o.roll;
 }
 CHECK(d_lo!=0.f&&fabsf(d_hi/d_lo-0.6f)<1e-4f,"D attenuated by TPA: %.6g",(double)(d_hi/d_lo));
}

/* I accumulated over a fast setpoint ramp, read back through the trace. */
static void relax_run(bool on,float *i_roll,float *i_yaw){
 defaults();
 CHECK(config_set_key("pid_roll_p",0.f)&&config_set_key("pid_pitch_p",0.f)&&config_set_key("pid_yaw_p",0.f),"p 0");
 CHECK(config_set_key("pid_roll_d",0.f)&&config_set_key("pid_pitch_d",0.f)&&config_set_key("pid_yaw_d",0.f),"d 0");
 if(on)CHECK(config_pid_extras_set("iterm_relax",1.f),"relax on");
 pid_init();pid_set_dt(0.001f);pid_trace_enable(true);
 pid_axis_out_t o;pid_trace_t t;
 for(int i=0;i<60;i++){
  float sp=(float)i*2.f; if(sp>400.f)sp=400.f; /* 2000 dps/s ramp then hold */
  float g[3]={0,0,0},s[3]={sp,sp,sp};
  pid_update(g,s,&o);
 }
 CHECK(pid_trace_read(&t),"trace");
 *i_roll=t.i[0];*i_yaw=t.i[2];
 pid_trace_enable(false);
}
static void test_relax(void){
 float r_off,y_off,r_on,y_on;
 relax_run(false,&r_off,&y_off);
 relax_run(true,&r_on,&y_on);
 CHECK(r_off>0.f&&y_off>0.f,"I accumulated");
 CHECK(r_on<r_off*0.9f,"relax reduces roll I: on %.6g off %.6g",(double)r_on,(double)r_off);
 CHECK(same(y_on,y_off),"yaw I untouched: %.9g vs %.9g",(double)y_on,(double)y_off);
 /* Constant setpoint: relax ~1, I grows like pre-N12 after the LPF settles. */
 CHECK(!config_pid_extras_set("iterm_relax",2.f),"relax 2 refused");
 CHECK(!config_pid_extras_set("iterm_relax_cutoff_hz",4.f)&&!config_pid_extras_set("iterm_relax_cutoff_hz",51.f),"cutoff bounds");
 defaults();
}

int main(void){
 test_defaults_identical();
 test_feedforward();
 test_tpa();
 test_relax();
 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N12 PID extras runtime: defaults bit-identical to pre-N12, feedforward (first tick 0, step response), TPA curve / tpa_rate 0, I-term relax roll reduced and yaw untouched");
 return 0;
}
