/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 * P3 Anti-Gravity and D-Min persistence over real config_store + persist (in-memory flash):
 *  - schema stays 14; P3 raises LAYOUT_BYTES to 628 (544 + 3 PID profiles x 7 x float32 at 544/572/600);
 *  - fresh records store the defaults 1, 5, 0, 0, 0, 37, 20 in all three PID profiles;
 *  - all 21 values survive save + reboot + load, whichever profiles are active;
 *  - the P2 layout 544, every earlier schema 14 layout (356/340/336/320/288/276/260) and a
 *    schema 13 record load the P3 defaults in all three PID profiles and keep their bytes;
 *  - out-of-range, non-finite and fractional (integer keys) stored values are refused;
 *  - a newer layout (632) is refused as newer_settings.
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
static const char *pk(unsigned i){return config_antigravity_dmin_key_name(i);}
/* Distinct in-range value per profile and key. */
static float sample(unsigned n,unsigned i){
 static const float gain[3]={1.5f,2.25f,10.f},dmin[3]={0.015625f,0.03125f,0.046875f};
 switch(i){
 case 0:return gain[n-1];
 case 1:return 5.f*n+1.f;
 case 2:case 3:case 4:return dmin[n-1]+0.0009765625f*(float)(i-2);
 case 5:return 30.f+3.f*(float)n;
 default:return 20.f*n+7.f;
 }
}
static void fill(void){for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<7;i++)CHECK(config_profile_set(n,pk(i),sample(n,i)),"fill %u %s",n,pk(i));}
static void expect_samples(const char *why){for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<7;i++){
 float v=-1.f;CHECK(config_profile_get(n,pk(i),&v)&&v==sample(n,i),"%s: profile %u %s = %g want %g",why,n,pk(i),(double)v,(double)sample(n,i));}}
static void expect_p3_defaults(const char *why){for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<7;i++){
 float v=-1.f,d=-2.f;CHECK(config_profile_get(n,pk(i),&v)&&config_antigravity_dmin_default(pk(i),&d)&&v==d,"%s: profile %u %s = %g default %g",why,n,pk(i),(double)v,(double)d);}}
static float stored(const uint8_t *p,unsigned n,unsigned i){return getfloat(p+544u+(n-1u)*28u+4u*i);}

int main(void){
 const uint32_t tag=rd(settings_v13_record+8);
 CHECK(CONFIG_STORE_SCHEMA==14&&LAYOUT_BYTES==628u,"schema %u layout %u",(unsigned)CONFIG_STORE_SCHEMA,(unsigned)LAYOUT_BYTES);
 CHECK(AGD_OFFSET==544u&&AGD_PROFILE_BYTES==28u,"P3 offsets");

 /* Fresh save: defaults in all three PID profiles, rest zero. */
 memset(flash,255,sizeof flash);reboot();
 expect_p3_defaults("boot");
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t fresh[PAYLOAD_BYTES];memcpy(fresh,saved,sizeof fresh);
 CHECK(get32(fresh+256)==628u,"saved layout %u",(unsigned)get32(fresh+256));
 for(unsigned n=1;n<=3;n++){const float d[7]={1.f,5.f,0.f,0.f,0.f,37.f,20.f};for(unsigned i=0;i<7;i++)CHECK(stored(fresh,n,i)==d[i],"fresh profile %u key %u = %g",n,i,(double)stored(fresh,n,i));}
 for(unsigned i=628;i<PAYLOAD_BYTES;i++)if(fresh[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip, each active PID profile. */
 uint8_t p3[PAYLOAD_BYTES];memset(p3,0,sizeof p3);
 for(unsigned a=1;a<=3;a++){
  memset(flash,255,sizeof flash);reboot();CHECK(configure_reference_aircraft(),"reference aircraft");fill();
  CHECK(config_pid_profile_select(a)&&config_rate_profile_select(a%3u+1u),"select %u",a);
  expect_samples("after select");
  CHECK(persist_save()&&!persist_dirty(),"save: %s",persist_last_error());
  for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<7;i++)CHECK(stored(saved,n,i)==sample(n,i),"stored profile %u key %u",n,i);
  if(a==1)memcpy(p3,saved,sizeof p3);
  reboot();expect_p3_defaults("reboot");
  CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
  CHECK(config_pid_profile()==a&&!persist_dirty(),"loaded selector %u",config_pid_profile());
  expect_samples("round trip");
  float live=0.f;CHECK(config_antigravity_dmin_get("antigravity_gain",&live)&&live==sample(a,0),"live gain follows active profile");
 }

 /* Pre-P3 records: P2 layout 544, earlier schema 14 layouts, schema 13. */
 static const uint32_t layouts[]={544u,356u,340u,336u,320u,288u,276u,260u};
 for(unsigned li=0;li<sizeof layouts/sizeof layouts[0];li++){
  const uint32_t n=layouts[li];uint8_t pre[PAYLOAD_BYTES];memcpy(pre,p3,sizeof pre);wr(pre+256,n);memset(pre+n,0,PAYLOAD_BYTES-n);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024);reboot();
  fill();CHECK(config_pid_profile_select(3),"leave profile 1");
  CHECK(persist_load(),"layout %u load: %s",(unsigned)n,persist_last_error());config_board_alignment_activate();
  CHECK(!memcmp(saved,p3,256)&&!memcmp(saved+260,p3+260,n-260u),"layout %u keeps its bytes",(unsigned)n);
  CHECK(get32(saved+256)==628u&&!persist_dirty()&&!persist_load_failed(),"layout %u upgraded layout %u dirty %d failed %d",(unsigned)n,(unsigned)get32(saved+256),persist_dirty(),persist_load_failed());
  expect_p3_defaults("pre-P3 load");
  /* Profile 1 PID values of the stored tune survive. */
  float v=0.f;CHECK(config_profile_get(1,"pid_roll_p",&v)&&v==getfloat(p3+36),"layout %u profile 1 pid_roll_p",(unsigned)n);
  CHECK(persist_save()&&get32(saved+256)==628u,"save after layout %u",(unsigned)n);
  reboot();CHECK(persist_load(),"reload after layout %u",(unsigned)n);expect_p3_defaults("reload");
 }
 {memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
  fill();CHECK(config_pid_profile_select(2),"leave profile 1");
  CHECK(persist_load()&&!strcmp(persist_stored_schema(),"13"),"v13 load: %s",persist_last_error());
  CHECK(!memcmp(saved,settings_v13_record+HEADER,256)&&get32(saved+256)==628u,"v13 bytes kept");
  expect_p3_defaults("v13 load");}

 /* Bad stored values. */
 unsigned refused=0;
 #define REFUSE(edit,...) do{uint8_t b[PAYLOAD_BYTES];memcpy(b,p3,sizeof b);edit;memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot(); \
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),__VA_ARGS__);expect_p3_defaults("refused load");refused++;}while(0)
 const float bad[]={NAN,INFINITY,-1.f,1e9f};
 for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<7;i++){
  const uint32_t at=544u+(n-1u)*28u+4u*i;
  for(unsigned k=0;k<4;k++)REFUSE(putfloat(b+at,bad[k]),"profile %u key %u value %g",n,i,(double)bad[k]);
 }
 for(unsigned n=1;n<=3;n++){
  const uint32_t base=544u+(n-1u)*28u;
  REFUSE(putfloat(b+base,0.5f),"gain below 1");REFUSE(putfloat(b+base,10.5f),"gain above 10");
  REFUSE(putfloat(b+base+4,0.f),"cutoff 0");REFUSE(putfloat(b+base+4,51.f),"cutoff 51");REFUSE(putfloat(b+base+4,5.5f),"cutoff 5.5");
  for(unsigned i=2;i<=4;i++){REFUSE(putfloat(b+base+4*i,0.0500001f),"d_min above 0.05");REFUSE(putfloat(b+base+4*i,-0.001f),"d_min negative");}
  REFUSE(putfloat(b+base+20,101.f),"d_min_gain 101");REFUSE(putfloat(b+base+20,37.5f),"d_min_gain 37.5");
  REFUSE(putfloat(b+base+24,201.f),"d_min_advance 201");REFUSE(putfloat(b+base+24,20.5f),"d_min_advance 20.5");
 }
 REFUSE(b[628]=1,"beyond layout 628");
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p3,sizeof b);wr(b+256,544u);memset(b+544,0,PAYLOAD_BYTES-544);b[600]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved in a 544 record");refused++;}
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p3,sizeof b);wr(b+256,632u);memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 632: %s",persist_last_error());
  CHECK(!persist_save()&&!strcmp(persist_last_error(),"newer_settings"),"save over newer refused: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 printf("PASS P3 Anti-Gravity/D-Min persistence: schema 14, layout 628, 21 values round trip, layouts 544/356/340/336/320/288/276/260 + schema 13 load P3 defaults, %u bad records refused, newer 632 refused\n",refused);
 return 0;
}
