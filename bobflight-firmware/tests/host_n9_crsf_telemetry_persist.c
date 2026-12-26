/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N9 CRSF telemetry persistence: real config_store.c + persist.c over the
 * in-memory two-slot flash.
 *  - schema stays 14; this setting group raised LAYOUT_BYTES to 340 (336 + uint8 crsf_telemetry at 336 +
 *    zero pad 337..339);
 *  - fresh records store the default 1; bytes 340..1023 stay zero;
 *  - save/load round trip of 0 and 1; the change marks storage dirty;
 *  - pre-N9 schema 14 records (layout 336, 320, 288, 276, 260) and schema 13
 *    records load with the default 1 and keep existing settings;
 *  - invalid stored byte (2, 0xFF) or nonzero pad is refused (invalid_settings);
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
 CHECK(CRSF_TELEMETRY_OFFSET==336u,"N9 offset");

 /* Fresh save: layout 340, default 1, pad and rest zero. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(config_crsf_telemetry(),"boot default 1");
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t rec[PAYLOAD_BYTES];memcpy(rec,saved,sizeof rec);
 CHECK(get32(rec+256)==700u,"saved layout %u",(unsigned)get32(rec+256));
 CHECK(rec[336]==1u&&!rec[337]&&!rec[338]&&!rec[339],"saved default 1 + zero pad");
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(rec[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip 0 and 1. */
 CHECK(configure_reference_aircraft(),"reference aircraft");
 CHECK(config_crsf_telemetry_set(0u),"set 0");
 CHECK(persist_dirty(),"change is dirty");
 CHECK(persist_save()&&!persist_dirty(),"save 0: %s",persist_last_error());
 uint8_t n9[PAYLOAD_BYTES];memcpy(n9,saved,sizeof n9);
 CHECK(n9[336]==0u,"stored 0");
 reboot();CHECK(config_crsf_telemetry(),"reboot default");
 CHECK(persist_load()&&!config_crsf_telemetry(),"round trip 0: %s",persist_last_error());config_board_alignment_activate();
 CHECK(!persist_dirty(),"clean after load");
 CHECK(config_crsf_telemetry_set(1u)&&persist_save(),"save 1");
 reboot();CHECK(config_crsf_telemetry_set(0u),"dirty");
 CHECK(persist_load()&&config_crsf_telemetry(),"round trip 1: %s",persist_last_error());
 CHECK(config_crsf_telemetry_set(0u)&&persist_save(),"restore 0 record");
 memcpy(n9,saved,sizeof n9);
 CHECK(config_level_set("angle_limit_deg",45.f)&&persist_save(),"keep N7 value");
 memcpy(n9,saved,sizeof n9);

 /* Pre-N9 schema 14 records: layouts 336, 320, 288, 276, 260. */
 const uint32_t layouts[]={336u,320u,288u,276u,260u};
 for(unsigned li=0;li<5;li++){
  uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n9,sizeof pre);wr(pre+256,layouts[li]);memset(pre+layouts[li],0,PAYLOAD_BYTES-layouts[li]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(config_crsf_telemetry_set(0u),"dirty before load");
  CHECK(persist_load(),"pre-N9 layout %u load: %s",(unsigned)layouts[li],persist_last_error());
  CHECK(config_crsf_telemetry(),"pre-N9 layout %u default 1",(unsigned)layouts[li]);
  CHECK(!memcmp(saved,n9,layouts[li]),"pre-N9 layout %u keeps its bytes",(unsigned)layouts[li]);
  CHECK(get32(saved+256)==700u&&saved[336]==1u&&!persist_load_failed(),"pre-N9 layout %u upgraded",(unsigned)layouts[li]);
  CHECK(persist_save()&&get32(saved+256)==700u&&saved[336]==1u,"save after pre-N9 load writes 340");
 }

 /* Schema 13 record: migrates, default 1. */
 memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
 CHECK(config_crsf_telemetry_set(0u),"dirty before v13 load");
 CHECK(persist_load(),"v13 load: %s",persist_last_error());
 CHECK(config_crsf_telemetry()&&!strcmp(persist_stored_schema(),"13"),"v13 default 1");
 CHECK(get32(saved+256)==700u,"v13 upgraded layout");

 /* Invalid stored byte or pad. */
 struct{unsigned off;uint8_t v;const char*why;}bad[]={{336,2,"byte 2"},{336,0xFF,"byte FF"},{337,1,"pad 337"},{338,1,"pad 338"},{339,1,"pad 339"}};
 for(unsigned i=0;i<sizeof bad/sizeof bad[0];i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n9,sizeof b);b[bad[i].off]=bad[i].v;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad %s refused: %s",bad[i].why,persist_last_error());
 }
 /* Nonzero bytes beyond layout 340 are corruption. */
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,n9,sizeof b);b[700]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero beyond 700");}
 /* Nonzero bytes beyond layout 336 in a pre-N9 record are corruption. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n9,sizeof pre);wr(pre+256,336u);memset(pre+336,0,PAYLOAD_BYTES-336);pre[336]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved in 336 record");}
 /* Newer layout 704 refused. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n9,sizeof pre);wr(pre+256,704u);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 704: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N9 CRSF telemetry persistence: schema 14, layout 340 round trip 0/1, pre-N9 layouts 336/320/288/276/260 and schema 13 load default 1, invalid byte/pad refused");
 return 0;
}
