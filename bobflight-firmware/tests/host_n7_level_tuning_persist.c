/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N7 Angle/Horizon tuning persistence: real config_store.c + persist.c over the
 * in-memory two-slot flash.
 *  - schema stays 14; this setting group raised LAYOUT_BYTES to 336 (320 + 4 x float32 at 320..335:
 *    angle_limit_deg, angle_strength, angle_max_rate_dps, horizon_transition_pct);
 *  - fresh records store the defaults 25, 4, 200, 10; bytes 336..1023 stay zero;
 *  - save/load round trip of non-default values (incl. fractional angle_strength);
 *  - pre-N7 schema 14 records (layout 320, 288, 276, 260) and schema 13 records
 *    load with the N7 defaults and keep existing settings;
 *  - invalid stored N7 values (NaN, Inf, out of range, non-integer integer keys)
 *    are refused (invalid_settings);
 *  - nonzero bytes beyond layout 320 in a pre-N7 record are corruption;
 *  - a newer layout (704) is refused as newer_settings.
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
static const char *const LK[4]={"angle_limit_deg","angle_strength","angle_max_rate_dps","horizon_transition_pct"};
static bool level_is(float a,float b,float c,float d){
 float v[4];for(unsigned i=0;i<4;i++)if(!config_level_get(LK[i],&v[i]))return false;
 return v[0]==a&&v[1]==b&&v[2]==c&&v[3]==d;
}
static bool level_default(void){return level_is(25.f,4.f,200.f,10.f);}
static bool set_level(float a,float b,float c,float d){
 const float v[4]={a,b,c,d};for(unsigned i=0;i<4;i++)if(!config_level_set(LK[i],v[i]))return false;return true;
}
static void reboot(void){
 memset(&cal,0,sizeof cal);for(unsigned i=0;i<3;i++)cal.accel_scale[i]=1.f;
 manual_mode=CONTROL_MODE_ANGLE;board.rx_uart=6;speed=300;
 power_init();persist_init();
}
static void put_record(uint32_t off,uint32_t schema,uint32_t board_id,uint32_t gen,const uint8_t *payload,uint32_t n,bool seal){
 uint8_t *r=flash+off;memset(r,255,HEADER+n+COMMIT_BYTES);wr(r,MAGIC);wr(r+4,schema);wr(r+8,board_id);wr(r+12,n);wr(r+16,gen);wr(r+24,0);
 memcpy(r+HEADER,payload,n);wr(r+20,crc(r,n));if(seal)wr(r+HEADER+n,SEAL);
}

int main(void){
 const uint32_t tag=rd(settings_v13_record+8);
 CHECK(CONFIG_STORE_SCHEMA==14,"schema stays 14");
 CHECK(LAYOUT_BYTES==700u,"LAYOUT_BYTES %u",(unsigned)LAYOUT_BYTES);
 CHECK(LEVEL_LIMIT_OFFSET==320u&&LEVEL_STRENGTH_OFFSET==324u&&LEVEL_MAX_RATE_OFFSET==328u&&LEVEL_HORIZON_OFFSET==332u,"N7 offsets");

 /* Fresh save: layout 336, defaults 25, 4, 200, 10, rest zero. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(level_default(),"boot defaults");
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t rec[PAYLOAD_BYTES];memcpy(rec,saved,sizeof rec);
 CHECK(get32(rec+256)==700u,"saved layout %u",(unsigned)get32(rec+256));
 CHECK(getfloat(rec+320)==25.f&&getfloat(rec+324)==4.f&&getfloat(rec+328)==200.f&&getfloat(rec+332)==10.f,"saved defaults");
 CHECK(rec[77]==4u,"p[77] stays 4");
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(rec[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip. */
 CHECK(configure_reference_aircraft(),"reference aircraft");
 CHECK(set_level(45.f,6.5f,350.f,30.f),"set level");
 CHECK(persist_dirty(),"level change is dirty");
 CHECK(persist_save(),"save: %s",persist_last_error());
 CHECK(!persist_dirty(),"clean after save");
 uint8_t n7[PAYLOAD_BYTES];memcpy(n7,saved,sizeof n7);
 CHECK(getfloat(n7+320)==45.f&&getfloat(n7+324)==6.5f&&getfloat(n7+328)==350.f&&getfloat(n7+332)==30.f,"stored values");
 reboot();CHECK(level_default(),"reboot starts from defaults");
 CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
 CHECK(level_is(45.f,6.5f,350.f,30.f),"round trip");
 CHECK(!persist_dirty()&&!strcmp(persist_stored_schema(),"14"),"round trip clean");
 /* Bounds of each key round trip. */
 CHECK(set_level(10.f,1.f,50.f,0.f)&&persist_save(),"low bounds save");
 reboot();CHECK(persist_load()&&level_is(10.f,1.f,50.f,0.f),"low bounds round trip");
 CHECK(set_level(65.f,10.f,500.f,90.f)&&persist_save(),"high bounds save");
 reboot();CHECK(persist_load()&&level_is(65.f,10.f,500.f,90.f),"high bounds round trip");
 CHECK(set_level(45.f,6.5f,350.f,30.f)&&persist_save(),"restore n7 record");
 memcpy(n7,saved,sizeof n7);

 /* Pre-N7 schema 14 records: layouts 320, 288, 276, 260. */
 const uint32_t layouts[]={320u,288u,276u,260u};
 for(unsigned li=0;li<4;li++){
  uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n7,sizeof pre);wr(pre+256,layouts[li]);memset(pre+layouts[li],0,PAYLOAD_BYTES-layouts[li]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(set_level(60.f,9.f,400.f,80.f),"dirty level before load");
  CHECK(persist_load(),"pre-N7 layout %u load: %s",(unsigned)layouts[li],persist_last_error());
  CHECK(level_default(),"pre-N7 layout %u level defaults",(unsigned)layouts[li]);
  CHECK(!memcmp(saved,n7,320),"pre-N7 layout %u keeps bytes 0..319",(unsigned)layouts[li]);
  CHECK(get32(saved+256)==700u&&!persist_load_failed(),"pre-N7 layout %u upgraded",(unsigned)layouts[li]);
  CHECK(persist_save()&&get32(saved+256)==700u&&getfloat(saved+320)==25.f,"save after pre-N7 load writes 336");
 }

 /* Schema 13 record: migrates, level defaults. */
 memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
 CHECK(set_level(60.f,9.f,400.f,80.f),"dirty level before v13 load");
 CHECK(persist_load(),"v13 load: %s",persist_last_error());
 CHECK(level_default()&&!strcmp(persist_stored_schema(),"13"),"v13 level defaults");
 CHECK(get32(saved+256)==700u,"v13 upgraded layout");

 /* Invalid stored values in a 336-byte record are refused. */
 struct{unsigned off;float v;const char*why;}bad[]={
  {320,NAN,"limit NaN"},{320,INFINITY,"limit Inf"},{320,9.f,"limit 9"},{320,66.f,"limit 66"},{320,25.5f,"limit 25.5"},{320,-25.f,"limit -25"},
  {324,NAN,"strength NaN"},{324,-INFINITY,"strength -Inf"},{324,0.5f,"strength 0.5"},{324,10.5f,"strength 10.5"},
  {328,NAN,"rate NaN"},{328,49.f,"rate 49"},{328,501.f,"rate 501"},{328,200.5f,"rate 200.5"},
  {332,NAN,"pct NaN"},{332,INFINITY,"pct Inf"},{332,-1.f,"pct -1"},{332,91.f,"pct 91"},{332,10.5f,"pct 10.5"},
 };
 for(unsigned i=0;i<sizeof bad/sizeof bad[0];i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n7,sizeof b);putfloat(b+bad[i].off,bad[i].v);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(set_level(60.f,9.f,400.f,80.f),"dirty before bad load");
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad %s refused: %s",bad[i].why,persist_last_error());
 }
 /* A valid fractional angle_strength is accepted. */
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,n7,sizeof b);putfloat(b+324,3.25f);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(persist_load()&&level_is(45.f,3.25f,350.f,30.f),"fractional strength loads: %s",persist_last_error());}
 /* Nonzero bytes beyond layout 320 in a pre-N7 record are corruption. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n7,sizeof pre);wr(pre+256,320u);memset(pre+320,0,PAYLOAD_BYTES-320);pre[330]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved");}
 /* Nonzero bytes beyond layout 336 are corruption. */
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,n7,sizeof b);b[337]=1; /* N9 pad byte */
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero beyond 336");}
 /* Newer layout 340 refused. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n7,sizeof pre);wr(pre+256,704u);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 704: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N7 level tuning persistence: schema 14, layout 336 round trip, pre-N7 layouts 320/288/276/260 and schema 13 load defaults 25/4/200/10, invalid stored values refused");
 return 0;
}
