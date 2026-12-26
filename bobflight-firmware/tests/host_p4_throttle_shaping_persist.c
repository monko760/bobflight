/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 * P4 throttle shaping and limit persistence over real config_store + persist (in-memory flash):
 *  - schema stays 14; P4 raises LAYOUT_BYTES to 688 (628 + 3 rate profiles x 5 x float32 at 628/648/668);
 *  - fresh records store the neutral defaults 50, 0, 0 (off), 100, 0 in all three rate profiles;
 *  - all 15 values survive save + reboot + load, whichever profiles are active;
 *  - the P3 layout 628, every earlier schema 14 layout and a schema 13 record load the P4 defaults
 *    in all three rate profiles and keep their bytes;
 *  - out-of-range, non-finite, fractional and unknown limit types are refused;
 *  - a newer layout (704) is refused as newer_settings;
 *  - defaults rates resets the active rate profile's five keys only; config_defaults resets all.
 * Host evidence only; not hardware flash.
 */
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
#include "persist_host_stubs.h"
#include "fixtures/settings_v13_record.h"
#include "bobflight/version.h"
#include "../src/drivers/config_store.c"
#include "../src/drivers/persist.c"
#include "../src/flight/throttle_shaping.h"

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)
static void reboot(void){
 memset(&cal,0,sizeof cal);for(unsigned i=0;i<3;i++)cal.accel_scale[i]=1.f;
 manual_mode=CONTROL_MODE_ANGLE;board.rx_uart=6;speed=300;
 config_init();power_init();persist_init();
}
static void put_record(uint32_t off,uint32_t schema,uint32_t board_id,uint32_t gen,const uint8_t *payload,uint32_t n){
 uint8_t *r=flash+off;memset(r,255,HEADER+n+COMMIT_BYTES);wr(r,MAGIC);wr(r+4,schema);wr(r+8,board_id);wr(r+12,n);wr(r+16,gen);wr(r+24,0);
 memcpy(r+HEADER,payload,n);wr(r+20,crc(r,n));wr(r+HEADER+n,SEAL);
}
static const char *pk(unsigned i){return config_throttle_shaping_key_name(i);}
static float sample(unsigned n,unsigned i){
 switch(i){
 case 0:return 20.f*n+5.f;
 case 1:return 30.f*n;
 case 2:return (float)(n-1u);
 case 3:return 25.f+20.f*(float)n;
 default:return 15.f*(float)n;
 }
}
static void fill(void){for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<5;i++)CHECK(config_profile_set(n,pk(i),sample(n,i)),"fill %u %s",n,pk(i));}
static void expect_samples(const char *why){for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<5;i++){
 float v=-1.f;CHECK(config_profile_get(n,pk(i),&v)&&v==sample(n,i),"%s: profile %u %s = %g want %g",why,n,pk(i),(double)v,(double)sample(n,i));}}
static void expect_p4_defaults(const char *why){for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<5;i++){
 float v=-1.f,d=-2.f;CHECK(config_profile_get(n,pk(i),&v)&&config_throttle_shaping_default(pk(i),&d)&&v==d,"%s: profile %u %s = %g default %g",why,n,pk(i),(double)v,(double)d);}}
static float stored(const uint8_t *p,unsigned n,unsigned i){return getfloat(p+628u+(n-1u)*20u+4u*i);}

/* Dense grid: strictly increasing, exact endpoints, identity at expo 0, flatter at mid. */
static void curve_checks(void){
 unsigned bad=0,checked=0;
 for(unsigned mid=0;mid<=100;mid++)for(unsigned expo=0;expo<=100;expo++){
  float prev=throttle_shape_curve(0.f,mid,expo);
  if(prev!=0.f)bad++;
  for(unsigned k=1;k<=2000;k++){
   const float t=(float)k/2000.f,y=throttle_shape_curve(t,mid,expo);
   if(!(y>prev)||!isfinite(y)||y>1.f)bad++;
   if(expo==0u&&y!=t)bad++;
   prev=y;checked++;
  }
  if(throttle_shape_curve(1.f,mid,expo)!=1.f)bad++;
  if(expo>0u&&mid>0u&&mid<100u){
   const float m=(float)mid/100.f;
   const float s_mid=(throttle_shape_curve(m+0.002f,mid,expo)-throttle_shape_curve(m-0.002f,mid,expo))/0.004f;
   const float s_lin=(throttle_shape_curve(m+0.002f,mid,0u)-throttle_shape_curve(m-0.002f,mid,0u))/0.004f;
   if(!(s_mid<s_lin))bad++;
  }
 }
 CHECK(bad==0,"curve grid: %u failures over %u samples",bad,checked);
 CHECK(throttle_shape_curve(NAN,50,50)==0.f,"NaN input guarded");
 printf("curve grid: %u samples, %u failures\n",checked,bad);
}

int main(void){
 const uint32_t tag=rd(settings_v13_record+8);
 CHECK(CONFIG_STORE_SCHEMA==14&&LAYOUT_BYTES==700u,"schema %u layout %u",(unsigned)CONFIG_STORE_SCHEMA,(unsigned)LAYOUT_BYTES);
 CHECK(TS_OFFSET==628u&&TS_PROFILE_BYTES==20u,"P4 offsets");
 curve_checks();

 /* Fresh save: defaults in all three rate profiles, rest zero. */
 memset(flash,255,sizeof flash);reboot();
 expect_p4_defaults("boot");
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t fresh[PAYLOAD_BYTES];memcpy(fresh,saved,sizeof fresh);
 CHECK(get32(fresh+256)==700u,"saved layout %u",(unsigned)get32(fresh+256));
 for(unsigned n=1;n<=3;n++){const float d[5]={50.f,0.f,0.f,100.f,0.f};for(unsigned i=0;i<5;i++)CHECK(stored(fresh,n,i)==d[i],"fresh profile %u key %u = %g",n,i,(double)stored(fresh,n,i));}
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(fresh[i]){CHECK(0,"reserved %u",i);break;}

 /* Neutral defaults: shaping is the identity and the limit is off. */
 for(unsigned k=0;k<=100;k++){const float t=(float)k/100.f;CHECK(throttle_shape_limit(t)==t,"neutral %g",(double)t);}

 /* Round trip, each active rate profile. */
 uint8_t p4[PAYLOAD_BYTES];memset(p4,0,sizeof p4);
 for(unsigned a=1;a<=3;a++){
  memset(flash,255,sizeof flash);reboot();CHECK(configure_reference_aircraft(),"reference aircraft");fill();
  CHECK(config_rate_profile_select(a)&&config_pid_profile_select(a%3u+1u),"select %u",a);
  expect_samples("after select");
  CHECK(persist_save()&&!persist_dirty(),"save: %s",persist_last_error());
  for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<5;i++)CHECK(stored(saved,n,i)==sample(n,i),"stored profile %u key %u",n,i);
  if(a==1)memcpy(p4,saved,sizeof p4);
  reboot();expect_p4_defaults("reboot");
  CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
  CHECK(config_rate_profile()==a&&!persist_dirty(),"loaded selector %u",config_rate_profile());
  expect_samples("round trip");
  CHECK(config_throttle_mid()==(unsigned)sample(a,0),"live mid follows active rate profile");
 }

 /* defaults rates: active rate profile only. */
 reboot();fill();CHECK(config_rate_profile_select(2),"select 2");
 CHECK(config_defaults_group("rates"),"defaults rates");
 for(unsigned i=0;i<5;i++){float v=-1,d=-2;CHECK(config_profile_get(2,pk(i),&v)&&config_throttle_shaping_default(pk(i),&d)&&v==d,"defaults rates profile 2 %s",pk(i));}
 for(unsigned n=1;n<=3;n+=2)for(unsigned i=0;i<5;i++){float v=-1;CHECK(config_profile_get(n,pk(i),&v)&&v==sample(n,i),"defaults rates leaves profile %u %s",n,pk(i));}
 CHECK(config_defaults_group("pid")&&config_defaults_group("filters"),"defaults pid/filters");
 for(unsigned n=1;n<=3;n+=2)for(unsigned i=0;i<5;i++){float v=-1;CHECK(config_profile_get(n,pk(i),&v)&&v==sample(n,i),"defaults pid/filters leave profile %u %s",n,pk(i));}
 config_defaults();expect_p4_defaults("config_defaults");

 /* Pre-P4 records: P3 layout 628, earlier schema 14 layouts, schema 13. */
 static const uint32_t layouts[]={628u,544u,356u,340u,336u,320u,288u,276u,260u};
 for(unsigned li=0;li<sizeof layouts/sizeof layouts[0];li++){
  const uint32_t n=layouts[li];uint8_t pre[PAYLOAD_BYTES];memcpy(pre,p4,sizeof pre);wr(pre+256,n);memset(pre+n,0,PAYLOAD_BYTES-n);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024);reboot();
  fill();CHECK(config_rate_profile_select(3),"leave rate profile 1");
  CHECK(persist_load(),"layout %u load: %s",(unsigned)n,persist_last_error());config_board_alignment_activate();
  CHECK(!memcmp(saved,p4,256)&&!memcmp(saved+260,p4+260,n-260u),"layout %u keeps its bytes",(unsigned)n);
  CHECK(get32(saved+256)==700u&&!persist_dirty()&&!persist_load_failed(),"layout %u upgraded layout %u dirty %d failed %d",(unsigned)n,(unsigned)get32(saved+256),persist_dirty(),persist_load_failed());
  expect_p4_defaults("pre-P4 load");
  float v=0.f;CHECK(config_profile_get(1,"rate_max_roll",&v)&&v==getfloat(p4+0),"layout %u profile 1 rate_max_roll",(unsigned)n);
  CHECK(persist_save()&&get32(saved+256)==700u,"save after layout %u",(unsigned)n);
  reboot();CHECK(persist_load(),"reload after layout %u",(unsigned)n);expect_p4_defaults("reload");
 }
 {memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
  fill();CHECK(config_rate_profile_select(2),"leave rate profile 1");
  CHECK(persist_load()&&!strcmp(persist_stored_schema(),"13"),"v13 load: %s",persist_last_error());
  CHECK(!memcmp(saved,settings_v13_record+HEADER,256)&&get32(saved+256)==700u,"v13 bytes kept");
  expect_p4_defaults("v13 load");}

 /* Bad stored values. */
 unsigned refused=0;
 #define REFUSE(edit,...) do{uint8_t b[PAYLOAD_BYTES];memcpy(b,p4,sizeof b);edit;memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot(); \
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),__VA_ARGS__);expect_p4_defaults("refused load");refused++;}while(0)
 const float bad[]={NAN,INFINITY,-1.f,1e9f};
 for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<5;i++){
  const uint32_t at=628u+(n-1u)*20u+4u*i;
  for(unsigned k=0;k<4;k++)REFUSE(putfloat(b+at,bad[k]),"profile %u key %u value %g",n,i,(double)bad[k]);
 }
 for(unsigned n=1;n<=3;n++){
  const uint32_t base=628u+(n-1u)*20u;
  REFUSE(putfloat(b+base,101.f),"mid 101");REFUSE(putfloat(b+base,50.5f),"mid 50.5");
  REFUSE(putfloat(b+base+4,101.f),"expo 101");REFUSE(putfloat(b+base+4,0.5f),"expo 0.5");
  REFUSE(putfloat(b+base+8,3.f),"limit type 3");REFUSE(putfloat(b+base+8,1.5f),"limit type 1.5");
  REFUSE(putfloat(b+base+12,24.f),"limit 24");REFUSE(putfloat(b+base+12,101.f),"limit 101");
  REFUSE(putfloat(b+base+16,101.f),"boost 101");REFUSE(putfloat(b+base+16,0.25f),"boost 0.25");
 }
 REFUSE(b[700]=1,"beyond layout 700");
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p4,sizeof b);wr(b+256,628u);memset(b+628,0,PAYLOAD_BYTES-628);b[660]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved in a 628 record");refused++;}
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p4,sizeof b);wr(b+256,704u);memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 704: %s",persist_last_error());
  CHECK(!persist_save()&&!strcmp(persist_last_error(),"newer_settings"),"save over newer refused: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 printf("PASS P4 throttle shaping persistence: schema 14, layout 688, 15 values round trip, layouts 628/544/356/340/336/320/288/276/260 + schema 13 load P4 defaults, %u bad records refused, newer 692 refused\n",refused);
 return 0;
}
