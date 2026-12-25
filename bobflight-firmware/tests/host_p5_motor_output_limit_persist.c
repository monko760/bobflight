/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 * P5 motor output limit persistence over real config_store + persist (in-memory flash):
 *  - schema stays 14; P5 raises LAYOUT_BYTES to 700 (688 + 3 PID profiles x float32 at 688/692/696);
 *  - fresh records store the default 100 in all three PID profiles;
 *  - all 3 values survive save + reboot + load, whichever PID profile is active;
 *  - the P4 layout 688, every earlier schema 14 layout and a schema 13 record load 100
 *    in all three PID profiles and keep their bytes;
 *  - out-of-range, non-finite and fractional values are refused;
 *  - a newer layout (704) is refused as newer_settings;
 *  - defaults pid resets the active PID profile's motor_output_limit only; config_defaults resets all.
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
static float sample(unsigned n){return (float[]){66.f,40.f,25.f}[n-1u];}
static void fill(void){for(unsigned n=1;n<=3;n++)CHECK(config_profile_set(n,"motor_output_limit",sample(n)),"fill %u",n);}
static float prof(unsigned n){float v=-1.f;CHECK(config_profile_get(n,"motor_output_limit",&v),"get profile %u",n);return v;}
static void expect_samples(const char *why){for(unsigned n=1;n<=3;n++)CHECK(prof(n)==sample(n),"%s: profile %u = %g want %g",why,n,(double)prof(n),(double)sample(n));}
static void expect_defaults(const char *why){for(unsigned n=1;n<=3;n++)CHECK(prof(n)==100.f,"%s: profile %u = %g",why,n,(double)prof(n));}
static float stored(const uint8_t *p,unsigned n){return getfloat(p+688u+(n-1u)*4u);}

int main(void){
 const uint32_t tag=rd(settings_v13_record+8);
 CHECK(CONFIG_STORE_SCHEMA==14&&LAYOUT_BYTES==700u,"schema %u layout %u",(unsigned)CONFIG_STORE_SCHEMA,(unsigned)LAYOUT_BYTES);
 CHECK(MOL_OFFSET==688u&&MOL_PROFILE_BYTES==4u,"P5 offsets");

 /* Fresh save: 100 in all three PID profiles, rest zero. */
 memset(flash,255,sizeof flash);reboot();
 expect_defaults("boot");
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t fresh[PAYLOAD_BYTES];memcpy(fresh,saved,sizeof fresh);
 CHECK(get32(fresh+256)==700u,"saved layout %u",(unsigned)get32(fresh+256));
 for(unsigned n=1;n<=3;n++)CHECK(stored(fresh,n)==100.f,"fresh profile %u = %g",n,(double)stored(fresh,n));
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(fresh[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip, each active PID profile. */
 uint8_t p5[PAYLOAD_BYTES];memset(p5,0,sizeof p5);
 for(unsigned a=1;a<=3;a++){
  memset(flash,255,sizeof flash);reboot();CHECK(configure_reference_aircraft(),"reference aircraft");fill();
  CHECK(config_pid_profile_select(a)&&config_rate_profile_select(a%3u+1u),"select %u",a);
  expect_samples("after select");
  CHECK(config_motor_output_limit()==(unsigned)sample(a),"live value follows active PID profile");
  CHECK(persist_save()&&!persist_dirty(),"save: %s",persist_last_error());
  for(unsigned n=1;n<=3;n++)CHECK(stored(saved,n)==sample(n),"stored profile %u",n);
  if(a==1)memcpy(p5,saved,sizeof p5);
  reboot();expect_defaults("reboot");
  CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
  CHECK(config_pid_profile()==a&&!persist_dirty(),"loaded selector %u",config_pid_profile());
  expect_samples("round trip");
 }

 /* Rate profile switches do not move motor_output_limit; PID switches do. */
 reboot();fill();
 CHECK(config_rate_profile_select(2)&&config_motor_output_limit()==66u,"rate switch keeps PID profile 1 value");

 /* defaults pid: active PID profile only. defaults rates / filters leave it. */
 reboot();fill();CHECK(config_pid_profile_select(2),"select 2");
 CHECK(config_defaults_group("rates")&&config_defaults_group("filters"),"defaults rates/filters");
 expect_samples("defaults rates/filters leave motor_output_limit");
 CHECK(config_defaults_group("pid"),"defaults pid");
 CHECK(prof(2)==100.f,"defaults pid resets active profile 2");
 CHECK(prof(1)==sample(1)&&prof(3)==sample(3),"defaults pid leaves profiles 1 and 3");
 config_defaults();expect_defaults("config_defaults");

 /* Pre-P5 records: P4 layout 688, earlier schema 14 layouts, schema 13. */
 static const uint32_t layouts[]={688u,628u,544u,356u,340u,336u,320u,288u,276u,260u};
 for(unsigned li=0;li<sizeof layouts/sizeof layouts[0];li++){
  const uint32_t n=layouts[li];uint8_t pre[PAYLOAD_BYTES];memcpy(pre,p5,sizeof pre);wr(pre+256,n);memset(pre+n,0,PAYLOAD_BYTES-n);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024);reboot();
  fill();CHECK(config_pid_profile_select(3),"leave PID profile 1");
  CHECK(persist_load(),"layout %u load: %s",(unsigned)n,persist_last_error());config_board_alignment_activate();
  CHECK(!memcmp(saved,p5,256)&&!memcmp(saved+260,p5+260,n-260u),"layout %u keeps its bytes",(unsigned)n);
  CHECK(get32(saved+256)==700u&&!persist_dirty()&&!persist_load_failed(),"layout %u upgraded layout %u dirty %d failed %d",(unsigned)n,(unsigned)get32(saved+256),persist_dirty(),persist_load_failed());
  expect_defaults("pre-P5 load");
  for(unsigned k=1;k<=3;k++)for(unsigned i=0;i<5;i++){float v=-1.f;CHECK(config_profile_get(k,config_throttle_shaping_key_name(i),&v),"P4 key");}
  CHECK(persist_save()&&get32(saved+256)==700u,"save after layout %u",(unsigned)n);
  reboot();CHECK(persist_load(),"reload after layout %u",(unsigned)n);expect_defaults("reload");
 }
 /* Pre-P5 record keeps its P4 throttle shaping values. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,p5,sizeof pre);
  CHECK(config_profile_set(2,"throttle_limit_percent",45.f),"set P4 value");CHECK(persist_save(),"save P4 value");
  memcpy(pre,saved,sizeof pre);wr(pre+256,688u);memset(pre+688,0,PAYLOAD_BYTES-688u);
  memset(flash,255,sizeof flash);put_record(0,14,tag,9,pre,1024);reboot();
  CHECK(persist_load(),"P4 record load: %s",persist_last_error());
  float v=-1.f;CHECK(config_profile_get(2,"throttle_limit_percent",&v)&&v==45.f,"P4 value kept %g",(double)v);
  expect_defaults("P4 record P5 defaults");}
 {memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
  fill();CHECK(config_pid_profile_select(2),"leave PID profile 1");
  CHECK(persist_load()&&!strcmp(persist_stored_schema(),"13"),"v13 load: %s",persist_last_error());
  CHECK(!memcmp(saved,settings_v13_record+HEADER,256)&&get32(saved+256)==700u,"v13 bytes kept");
  expect_defaults("v13 load");}

 /* Bad stored values. */
 unsigned refused=0;
#define REFUSE(stmt,...) do{uint8_t b[PAYLOAD_BYTES];memcpy(b,p5,sizeof b);stmt; \
 memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot(); \
 CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),__VA_ARGS__);expect_defaults("refused load");refused++;}while(0)
 const float bad[]={NAN,INFINITY,-1.f,1e9f,0.f,24.f,101.f,66.5f,25.5f};
 for(unsigned n=1;n<=3;n++)for(unsigned k=0;k<sizeof bad/sizeof bad[0];k++)REFUSE(putfloat(b+688u+(n-1u)*4u,bad[k]),"profile %u value %g",n,(double)bad[k]);
 REFUSE(b[700]=1,"beyond layout 700");
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p5,sizeof b);wr(b+256,688u);memset(b+688,0,PAYLOAD_BYTES-688);b[692]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved in a 688 record");refused++;}
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p5,sizeof b);wr(b+256,704u);memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 704: %s",persist_last_error());
  CHECK(!persist_save()&&!strcmp(persist_last_error(),"newer_settings"),"save over newer refused: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 printf("PASS P5 motor output limit persistence: schema 14, layout 700, 3 values round trip, layouts 688/628/544/356/340/336/320/288/276/260 + schema 13 load 100, %u bad records refused, newer 704 refused\n",refused);
 return 0;
}
