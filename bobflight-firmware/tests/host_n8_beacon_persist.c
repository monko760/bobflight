/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N8 DShot beacon settings persistence: real config_store.c + persist.c over the
 * in-memory two-slot flash.
 *  - schema stays 14; this setting group raised LAYOUT_BYTES to 288 (276 + 3 x 4 bytes at 276/280/284);
 *  - save/load round trip of the three beacon settings, failsafe kept;
 *  - backward compatible load of pre-N8 schema 14 records (layout 276 and 260)
 *    and of a schema 13 record: existing settings kept, beacon defaults 0,0,0;
 *  - stored beacon values outside their domain are refused (invalid_settings).
 * Host evidence only; not hardware flash.
 */
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "persist_host_stubs.h"
#include "fixtures/settings_v13_record.h"
#include "bobflight/version.h"
#include "../src/drivers/config_store.c"
#include "../src/drivers/persist.c"

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)
static void beacon_get(uint32_t v[3]){(void)config_beacon_get("dshot_beacon_tone",&v[0]);(void)config_beacon_get("dshot_beacon_rx_lost",&v[1]);(void)config_beacon_get("dshot_beacon_rx_set",&v[2]);}
static bool beacon_is(uint32_t a,uint32_t b,uint32_t c){uint32_t v[3];beacon_get(v);return v[0]==a&&v[1]==b&&v[2]==c;}
static void beacon_set(uint32_t a,uint32_t b,uint32_t c){CHECK(config_beacon_set("dshot_beacon_tone",(float)a),"tone");CHECK(config_beacon_set("dshot_beacon_rx_lost",(float)b),"lost");CHECK(config_beacon_set("dshot_beacon_rx_set",(float)c),"set");}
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
 CHECK(BEACON_TONE_OFFSET==276u&&BEACON_RX_LOST_OFFSET==280u&&BEACON_RX_SET_OFFSET==284u,"beacon offsets");

 /* Fresh save writes layout 288 with beacon defaults. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t rec[PAYLOAD_BYTES];memcpy(rec,saved,sizeof rec);
 CHECK(get32(rec+256)==700u,"saved layout %u",(unsigned)get32(rec+256));
 CHECK(get32(rec+276)==0u&&get32(rec+280)==0u&&get32(rec+284)==0u,"saved beacon defaults");
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(rec[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip. */
 CHECK(configure_reference_aircraft(),"reference aircraft");
 CHECK(config_set_failsafe_procedure(FAILSAFE_PROCEDURE_LAND),"fs");
 beacon_set(5,1,1);
 CHECK(persist_dirty(),"beacon change is dirty");
 CHECK(persist_save(),"save: %s",persist_last_error());
 uint8_t n8[PAYLOAD_BYTES];memcpy(n8,saved,sizeof n8);
 CHECK(get32(n8+276)==5u&&get32(n8+280)==1u&&get32(n8+284)==1u&&get32(n8+260)==1u,"encoded fields");
 reboot();CHECK(beacon_is(0,0,0),"reboot starts from defaults");
 CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
 CHECK(beacon_is(5,1,1)&&config_failsafe_procedure()==FAILSAFE_PROCEDURE_LAND,"round trip values");
 CHECK(!persist_dirty()&&!strcmp(persist_stored_schema(),"14"),"round trip clean");
 bf_config_t want_cfg=*config_get();

 /* Pre-N8 schema 14 record (N4 layout 276) and pre-N4 layout 260. */
 const uint32_t layouts[]={276u,260u};
 for(unsigned li=0;li<2;li++){
  uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n8,sizeof pre);wr(pre+256,layouts[li]);memset(pre+layouts[li],0,PAYLOAD_BYTES-layouts[li]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  beacon_set(2,1,1);
  CHECK(persist_load(),"pre-N8 layout %u load: %s",(unsigned)layouts[li],persist_last_error());
  CHECK(beacon_is(0,0,0),"pre-N8 layout %u beacon defaults",(unsigned)layouts[li]);
  CHECK(!memcmp(config_get(),&want_cfg,sizeof want_cfg),"pre-N8 keeps existing settings");
  CHECK(config_failsafe_procedure()==(layouts[li]==276u?FAILSAFE_PROCEDURE_LAND:FAILSAFE_PROCEDURE_DROP),"pre-N8 failsafe kept/defaulted");
  CHECK(get32(saved+256)==700u&&!persist_load_failed(),"pre-N8 upgraded layout");
  CHECK(persist_save()&&get32(saved+256)==700u,"save after pre-N8 load writes 288");
 }
 /* Partial append: layout 284 carries tone + rx_lost only. */
 {uint8_t part[PAYLOAD_BYTES];memcpy(part,n8,sizeof part);wr(part+256,284u);memset(part+284,0,PAYLOAD_BYTES-284);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,part,1024,true);reboot();
  CHECK(persist_load()&&beacon_is(5,1,0),"layout 284 keeps tone+rx_lost: %s",persist_last_error());}

 /* Schema 13 record: migrates, beacon defaults. */
 memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
 beacon_set(3,1,0);
 CHECK(persist_load(),"v13 load: %s",persist_last_error());
 CHECK(beacon_is(0,0,0)&&!strcmp(persist_stored_schema(),"13"),"v13 beacon defaults");
 CHECK(get32(saved+256)==700u,"v13 upgraded layout");

 /* Out-of-domain stored beacon values are refused. */
 struct{unsigned off;uint32_t v;}bad[]={{276,6},{276,0xffffffffu},{280,2},{284,2},{284,0x100u}};
 for(unsigned i=0;i<sizeof bad/sizeof bad[0];i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n8,sizeof b);wr(b+bad[i].off,bad[i].v);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad beacon at %u=%u: %s",bad[i].off,(unsigned)bad[i].v,persist_last_error());
 }
 /* Nonzero bytes beyond layout 276 in a pre-N8 record are still corruption. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n8,sizeof pre);wr(pre+256,276u);memset(pre+276,0,PAYLOAD_BYTES-276);pre[300]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved");}
 /* Newer layout 704 refused. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n8,sizeof pre);wr(pre+256,704u);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 704: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N8 beacon persistence: schema 14, layout 288 round trip, pre-N8 layout 276/260 and schema 13 load beacon defaults with settings kept, invalid stored beacon values refused");
 return 0;
}
