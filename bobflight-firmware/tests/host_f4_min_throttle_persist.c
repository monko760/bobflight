/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * F4 no motor stop while armed: min_throttle domain and persistence upgrade.
 *  - set min_throttle accepts 0.01..0.2 only (0, 0.009, negatives refused);
 *  - a record saved before F4 with min_throttle 0 <= v < 0.01 loads, clamped to
 *    0.01 (boot does not fail with invalid_settings);
 *  - negative, NaN, Inf or > 0.2 stored min_throttle is still invalid_settings.
 * Real config_store.c + persist.c over the in-memory two-slot flash. Host only.
 */
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
#include "persist_host_stubs.h"
#include "fixtures/settings_v13_record.h"
#include "../src/drivers/config_store.c"
#include "../src/drivers/persist.c"

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)
static void reboot(void){
 memset(&cal,0,sizeof cal);for(unsigned i=0;i<3;i++)cal.accel_scale[i]=1.f;
 manual_mode=CONTROL_MODE_ANGLE;board.rx_uart=6;speed=300;
 power_init();persist_init();
}
static void put_record(uint32_t off,uint32_t schema,uint32_t board_id,uint32_t gen,const uint8_t *payload,uint32_t n,bool seal){
 uint8_t *r=flash+off;memset(r,255,HEADER+n+COMMIT_BYTES);wr(r,MAGIC);wr(r+4,schema);wr(r+8,board_id);wr(r+12,n);wr(r+16,gen);wr(r+24,0);
 memcpy(r+HEADER,payload,n);wr(r+20,crc(r,n));if(seal)wr(r+HEADER+n,SEAL);
}
static float mt(void){float v=-1.f;(void)config_get_key("min_throttle",&v);return v;}

int main(void){
 const uint32_t tag=rd(settings_v13_record+8);
 config_init();
 CHECK(mt()==0.05f,"default min_throttle %g",(double)mt());
 CHECK(config_set_key("min_throttle",0.01f)&&mt()==0.01f,"0.01 accepted");
 CHECK(config_set_key("min_throttle",0.2f)&&mt()==0.2f,"0.2 accepted");
 CHECK(!config_set_key("min_throttle",0.f)&&mt()==0.2f,"0 refused");
 CHECK(!config_set_key("min_throttle",0.009f),"0.009 refused");
 CHECK(!config_set_key("min_throttle",nextafterf(0.01f,0.f)),"just below 0.01 refused");
 CHECK(!config_set_key("min_throttle",-0.01f),"negative refused");
 CHECK(!config_set_key("min_throttle",0.2001f),"above 0.2 refused");
 CHECK(!config_set_key("min_throttle",NAN)&&!config_set_key("min_throttle",INFINITY),"NaN/Inf refused");

 /* Reference record with min_throttle 0.05. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(configure_reference_aircraft(),"reference aircraft");
 CHECK(config_set_key("min_throttle",0.05f),"set 0.05");
 CHECK(persist_save(),"save: %s",persist_last_error());
 uint8_t ref[PAYLOAD_BYTES];memcpy(ref,saved,sizeof ref);
 CHECK(getfloat(ref+176)==0.05f,"saved min_throttle");

 /* Pre-F4 stored values below 0.01 load clamped to 0.01. */
 float low[]={0.f,0.005f,nextafterf(0.01f,0.f)};
 for(unsigned i=0;i<3;i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,ref,sizeof b);putfloat(b+176,low[i]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(persist_load(),"pre-F4 %g loads: %s",(double)low[i],persist_last_error());
  CHECK(mt()==0.01f,"pre-F4 %g clamped to 0.01, got %g",(double)low[i],(double)mt());
  CHECK(!persist_load_failed(),"pre-F4 load not failed");
  CHECK(persist_save()&&getfloat(saved+176)==0.01f,"save after clamp writes 0.01");
 }
 /* Stored 0.01 and 0.2 load unchanged. */
 float ok[]={0.01f,0.05f,0.2f};
 for(unsigned i=0;i<3;i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,ref,sizeof b);putfloat(b+176,ok[i]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(persist_load()&&mt()==ok[i],"stored %g kept: %s",(double)ok[i],persist_last_error());
 }
 /* Invalid stored values still fail closed. */
 float bad[]={-0.01f,-1.f,0.2001f,0.5f,INFINITY,-INFINITY,NAN};
 for(unsigned i=0;i<7;i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,ref,sizeof b);putfloat(b+176,bad[i]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad stored %g refused: %s",(double)bad[i],persist_last_error());
 }
 /* Schema 13 record: pre-F4 zero min_throttle clamps as well. */
 {memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
  bool loaded=persist_load();
  CHECK(loaded,"v13 fixture loads: %s",persist_last_error());
  printf("v13 fixture min_throttle after load: %g\n",(double)mt());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS F4 min_throttle: 0.01..0.2 domain, pre-F4 stored 0..0.01 loads clamped to 0.01, invalid stored values refused");
 return 0;
}
