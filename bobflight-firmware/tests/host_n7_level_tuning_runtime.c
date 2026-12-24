/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N7 Angle/Horizon tuning runtime:
 *  - defaults 25, 4, 200, 10 give bit-identical attitude_setpoint / horizon_rate_weight
 *    to the pre-N7 constants (reference computed with the old expressions);
 *  - angle_limit_deg scales the commanded tilt; angle_strength scales the correction;
 *  - angle_max_rate_dps clamps roll/pitch only; yaw stays sticks[2]*200 clamped +/-200;
 *  - horizon_transition_pct 0, 10, 50, 90: linear blend, edges, invalid sticks.
 */
#include <stdio.h>
#include <string.h>
#include <math.h>
#include "flight/attitude.h"
#include "flight/horizon.h"
#include "flight/config.h"
#include "flight/rates.h"

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)
static bool setl(const char*k,float v){return config_level_set(k,v);}
static float old_clamp(float x){if(x>200)x=200;if(x< -200)x=-200;return x;}

/* Put the estimator at a known tilt by seeding from the accelerometer. */
static void tilt(float roll_deg,float pitch_deg){
 const float r=0.01745329252f;
 float acc[3]={-sinf(pitch_deg*r), sinf(roll_deg*r)*cosf(pitch_deg*r), cosf(roll_deg*r)*cosf(pitch_deg*r)};
 float gyro[3]={0,0,0};
 attitude_init();
 (void)attitude_update(gyro,acc,0.001f);
}

int main(void){
 config_init();config_level_defaults();
 float v;
 CHECK(config_level_get("angle_limit_deg",&v)&&v==25.f,"default limit");
 CHECK(config_level_get("angle_strength",&v)&&v==4.f,"default strength");
 CHECK(config_level_get("angle_max_rate_dps",&v)&&v==200.f,"default max rate");
 CHECK(config_level_get("horizon_transition_pct",&v)&&v==10.f,"default horizon pct");
 CHECK(!config_is_level_key("pid_roll_p")&&!config_level_set("angle_limit_deg",5.f),"unknown / invalid refused");

 const float tilts[][2]={{0,0},{10,0},{0,-20},{30,15},{-45,40},{80,-70}};
 const float sticks[][4]={{0,0,0,0.5f},{1,0,0,0.5f},{0,-1,0.3f,0.5f},{0.5f,0.5f,-1,0.5f},{-0.3f,0.8f,1,0.5f},{1,1,2,0.5f},{-1,-1,-2,0.5f}};
 /* Defaults bit-identical to the pre-N7 formula. */
 for(unsigned t=0;t<sizeof tilts/sizeof tilts[0];t++){
  tilt(tilts[t][0],tilts[t][1]);
  const float *a=attitude_degrees();
  for(unsigned s=0;s<sizeof sticks/sizeof sticks[0];s++){
   float out[3];attitude_setpoint(sticks[s],out);
   float e0=old_clamp(4.f*(sticks[s][0]*25.f-a[0])),e1=old_clamp(4.f*(sticks[s][1]*25.f-a[1])),e2=old_clamp(sticks[s][2]*200.f);
   CHECK(memcmp(&out[0],&e0,4)==0&&memcmp(&out[1],&e1,4)==0&&memcmp(&out[2],&e2,4)==0,"defaults bit-identical tilt %u sticks %u: %g %g %g vs %g %g %g",t,s,out[0],out[1],out[2],e0,e1,e2);
   float w=horizon_rate_weight(sticks[s]);
   float d=fmaxf(fabsf(sticks[s][0]),fabsf(sticks[s][1]));
   float ew=d<=0.1f?0.f:d>=1.f?1.f:(d-0.1f)/0.9f;
   CHECK(memcmp(&w,&ew,4)==0,"horizon default bit-identical %u",s);
  }
 }

 /* angle_limit_deg: level craft, full roll stick -> strength * limit. */
 tilt(0,0);
 CHECK(setl("angle_limit_deg",50.f),"set limit 50");
 {float s[4]={1,0,0,0.5f},o[3];attitude_setpoint(s,o);CHECK(o[0]==200.f,"limit 50 strength 4 -> clamped 200, got %g",o[0]);}
 CHECK(setl("angle_strength",2.f),"set strength 2");
 {float s[4]={1,-1,0,0.5f},o[3];attitude_setpoint(s,o);CHECK(fabsf(o[0]-100.f)<1e-4f&&fabsf(o[1]+100.f)<1e-4f,"limit 50 strength 2: %g %g",o[0],o[1]);}
 CHECK(setl("angle_limit_deg",10.f),"set limit 10");
 {float s[4]={1,1,0,0.5f},o[3];attitude_setpoint(s,o);CHECK(fabsf(o[0]-20.f)<1e-4f&&fabsf(o[1]-20.f)<1e-4f,"limit 10 strength 2: %g %g",o[0],o[1]);}
 /* Half stick uses half the limit. */
 {float s[4]={0.5f,0,0,0.5f},o[3];attitude_setpoint(s,o);CHECK(fabsf(o[0]-10.f)<1e-4f,"half stick limit 10: %g",o[0]);}

 /* angle_max_rate_dps clamps roll/pitch only. */
 config_level_defaults();
 CHECK(setl("angle_limit_deg",65.f)&&setl("angle_strength",10.f),"big demand");
 CHECK(setl("angle_max_rate_dps",120.f),"set max rate 120");
 {float s[4]={1,-1,1,0.5f},o[3];attitude_setpoint(s,o);CHECK(o[0]==120.f&&o[1]==-120.f,"roll/pitch clamp 120: %g %g",o[0],o[1]);CHECK(o[2]==200.f,"yaw untouched +200: %g",o[2]);}
 {float s[4]={1,-1,-1,0.5f},o[3];attitude_setpoint(s,o);CHECK(o[2]==-200.f,"yaw untouched -200: %g",o[2]);}
 {float s[4]={0,0,3,0.5f},o[3];attitude_setpoint(s,o);CHECK(o[2]==200.f,"yaw clamp stays 200: %g",o[2]);}
 CHECK(setl("angle_max_rate_dps",500.f),"set max rate 500");
 {float s[4]={1,-1,0.5f,0.5f},o[3];attitude_setpoint(s,o);CHECK(fabsf(o[0]-500.f)<1e-3f&&fabsf(o[1]+500.f)<1e-3f,"clamp 500: %g %g",o[0],o[1]);CHECK(o[2]==100.f,"yaw 0.5 -> 100: %g",o[2]);}
 CHECK(setl("angle_max_rate_dps",50.f),"set max rate 50");
 {float s[4]={1,1,0,0.5f},o[3];attitude_setpoint(s,o);CHECK(o[0]==50.f&&o[1]==50.f,"clamp 50: %g %g",o[0],o[1]);}

 /* horizon_transition_pct. */
 config_level_defaults();
 const float pcts[]={0.f,10.f,50.f,90.f};
 for(unsigned i=0;i<4;i++){
  CHECK(setl("horizon_transition_pct",pcts[i]),"set pct %g",pcts[i]);
  const float t=pcts[i]/100.f;
  for(int k=-100;k<=100;k++){
   float s[4]={k/100.f,0,0,0.5f};
   float d=fabsf(s[0]);
   float ew=d<=t?0.f:d>=1.f?1.f:(d-t)/(1.f-t);
   float w=horizon_rate_weight(s);
   CHECK(fabsf(w-ew)<1e-6f,"pct %g d %g: %g vs %g",pcts[i],d,w,ew);
   float s2[4]={0,s[0],0,0.5f};CHECK(horizon_rate_weight(s2)==w,"pitch symmetric");
  }
  float z[4]={0,0,0,0.5f};CHECK(horizon_rate_weight(z)==0.f,"centre stays Angle");
  if(pcts[i]==0.f){float tiny[4]={0.001f,0,0,0.5f};CHECK(horizon_rate_weight(tiny)>0.f,"pct 0: blend starts immediately");}
  if(pcts[i]==50.f){float m[4]={0.75f,0,0,0.5f};CHECK(fabsf(horizon_rate_weight(m)-0.5f)<1e-6f,"pct 50 midpoint 0.75 -> 0.5");float e[4]={0.5f,0,0,0.5f};CHECK(horizon_rate_weight(e)==0.f,"pct 50 at 0.5 -> 0");}
  if(pcts[i]==90.f){float m[4]={0.95f,0,0,0.5f};CHECK(fabsf(horizon_rate_weight(m)-0.5f)<1e-5f,"pct 90 midpoint 0.95 -> 0.5");}
  float full[4]={1,0,0,0.5f};CHECK(horizon_rate_weight(full)==1.f,"full stick -> rate");
 }
 {float bad[4]={NAN,0,0,0.5f};CHECK(horizon_rate_weight(bad)==0.f,"NaN stick -> 0");CHECK(horizon_rate_weight(NULL)==0.f,"NULL -> 0");}
 /* horizon_setpoint: below the transition the blend is pure Angle. */
 CHECK(setl("horizon_transition_pct",50.f),"pct 50");
 tilt(20,0);
 {float s[4]={0.4f,0,0,0.5f},h[3],a[3];horizon_setpoint(s,h);attitude_setpoint(s,a);CHECK(h[0]==a[0]&&h[1]==a[1],"below transition horizon == angle");}
 {float s[4]={1,0,0,0.5f},h[3],r[3];horizon_setpoint(s,h);rates_update(s,r);CHECK(h[0]==r[0],"full stick horizon == rates");}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N7 level tuning runtime: defaults bit-identical, limit/strength scaling, roll/pitch-only clamp with yaw +/-200, horizon transition 0/10/50/90");
 return 0;
}
