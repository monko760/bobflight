/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N6 radio-switch modes persistence: real config_store.c + persist.c over the
 * in-memory two-slot flash.
 *  - schema stays 14; this setting group raised LAYOUT_BYTES to 320 (288 + 4 x 8 bytes at 288..319);
 *  - bytes 80..111 (modes 0..3) and p[77] == 4 keep the pre-N6 geometry;
 *  - fresh records store modes 4..7 disabled (0, 1, 1700, 2100);
 *  - save/load round trip of BEEPER, PREARM, AIRMODE, FAILSAFE ranges;
 *  - pre-N6 schema 14 records (layout 288, 276, 260) and schema 13 records load
 *    with modes 4..7 disabled and existing settings / modes 0..3 kept;
 *  - invalid stored rows in a 320-byte record are refused (invalid_settings);
 *  - a newer layout (548) is refused as newer_settings.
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
static bool mode_is(mode_id_t m,bool en,unsigned aux,unsigned lo,unsigned hi){const mode_config_t *c=mode_range_get(m);return c&&c->enabled==en&&c->aux_channel==aux&&c->min_us==lo&&c->max_us==hi;}
static bool aux_modes_default(void){for(unsigned i=4;i<MODE_COUNT;i++)if(!mode_is((mode_id_t)i,false,1,1700,2100))return false;return true;}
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
 CHECK(LAYOUT_BYTES==544u,"LAYOUT_BYTES %u",(unsigned)LAYOUT_BYTES);
 CHECK(AUX_MODES_OFFSET==288u,"aux modes offset");
 CHECK(MODE_COUNT==8&&MODE_BEEPER==4&&MODE_PREARM==5&&MODE_AIRMODE==6&&MODE_FAILSAFE==7,"mode ids");

 /* Fresh save: layout 320, p[77] == 4, modes 4..7 disabled defaults, rest zero. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t rec[PAYLOAD_BYTES];memcpy(rec,saved,sizeof rec);
 CHECK(get32(rec+256)==544u,"saved layout %u",(unsigned)get32(rec+256));
 CHECK(rec[77]==4u,"p[77] stays 4 (%u)",rec[77]);
 for(unsigned i=0;i<4;i++){const uint8_t *r=rec+288+i*8;CHECK(r[0]==0&&r[1]==1&&get16(r+2)==1700&&get16(r+4)==2100&&r[6]==0&&r[7]==0,"default row %u",i);}
 for(unsigned i=544;i<PAYLOAD_BYTES;i++)if(rec[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip. */
 CHECK(configure_reference_aircraft(),"reference aircraft");
 CHECK(mode_range_set(MODE_ARM,true,5,1600,2100),"arm range");
 CHECK(mode_range_set(MODE_BEEPER,true,3,1700,2100),"beeper");
 CHECK(mode_range_set(MODE_PREARM,true,4,1500,1900),"prearm");
 CHECK(mode_range_set(MODE_AIRMODE,true,6,1800,2100),"airmode");
 CHECK(mode_range_set(MODE_FAILSAFE,true,7,1700,2000),"failsafe");
 CHECK(persist_dirty(),"mode change is dirty");
 CHECK(persist_save(),"save: %s",persist_last_error());
 uint8_t n6[PAYLOAD_BYTES];memcpy(n6,saved,sizeof n6);
 CHECK(n6[77]==4u,"base geometry untouched");
 CHECK(n6[80+1]==5&&get16(n6+80+2)==1600,"ARM row stays at 80");
 reboot();CHECK(aux_modes_default(),"reboot starts from defaults");
 CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
 CHECK(mode_is(MODE_ARM,true,5,1600,2100),"ARM round trip");
 CHECK(mode_is(MODE_BEEPER,true,3,1700,2100),"BEEPER round trip");
 CHECK(mode_is(MODE_PREARM,true,4,1500,1900),"PREARM round trip");
 CHECK(mode_is(MODE_AIRMODE,true,6,1800,2100),"AIRMODE round trip");
 CHECK(mode_is(MODE_FAILSAFE,true,7,1700,2000),"FAILSAFE round trip");
 CHECK(!persist_dirty()&&!strcmp(persist_stored_schema(),"14"),"round trip clean");
 uint8_t base_modes[32];memcpy(base_modes,n6+80,32);

 /* Pre-N6 schema 14 records: layouts 288, 276, 260. */
 const uint32_t layouts[]={288u,276u,260u};
 for(unsigned li=0;li<3;li++){
  uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n6,sizeof pre);wr(pre+256,layouts[li]);memset(pre+layouts[li],0,PAYLOAD_BYTES-layouts[li]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(mode_range_set(MODE_BEEPER,true,9,1000,1200),"dirty beeper before load");
  CHECK(persist_load(),"pre-N6 layout %u load: %s",(unsigned)layouts[li],persist_last_error());
  CHECK(aux_modes_default(),"pre-N6 layout %u modes 4..7 default disabled",(unsigned)layouts[li]);
  CHECK(mode_is(MODE_ARM,true,5,1600,2100),"pre-N6 layout %u keeps ARM range",(unsigned)layouts[li]);
  CHECK(!memcmp(saved+80,base_modes,32),"pre-N6 layout %u keeps bytes 80..111",(unsigned)layouts[li]);
  CHECK(get32(saved+256)==544u&&!persist_load_failed(),"pre-N6 layout %u upgraded",(unsigned)layouts[li]);
  CHECK(persist_save()&&get32(saved+256)==544u&&saved[77]==4u,"save after pre-N6 load writes 320");
 }

 /* Schema 13 record: migrates, modes 4..7 disabled. */
 memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
 CHECK(mode_range_set(MODE_FAILSAFE,true,9,1000,1200),"dirty failsafe before v13 load");
 CHECK(persist_load(),"v13 load: %s",persist_last_error());
 CHECK(aux_modes_default()&&!strcmp(persist_stored_schema(),"13"),"v13 modes 4..7 defaults");
 CHECK(get32(saved+256)==544u,"v13 upgraded layout");

 /* Invalid stored rows in a 320-byte record are refused. */
 struct{unsigned off;unsigned idx;uint8_t v;}bad8[]={
  {288,0,2},        /* enabled > 1 */
  {288,1,0},        /* aux 0 */
  {288,1,13},       /* aux 13 */
  {288,6,1},        /* reserved byte */
  {288,7,1},
  {288+8,0,2},
  {288+24,1,0},
 };
 for(unsigned i=0;i<sizeof bad8/sizeof bad8[0];i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n6,sizeof b);b[bad8[i].off+bad8[i].idx]=bad8[i].v;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad row byte %u+%u: %s",bad8[i].off,bad8[i].idx,persist_last_error());
 }
 struct{unsigned off;uint16_t lo,hi;}badr[]={{288,800,2100},{288,1700,2200},{288,1900,1900},{288,2000,1700},{288+16,899,1000}};
 for(unsigned i=0;i<sizeof badr/sizeof badr[0];i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n6,sizeof b);put16(b+badr[i].off+2,badr[i].lo);put16(b+badr[i].off+4,badr[i].hi);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad range %u %u..%u: %s",badr[i].off,badr[i].lo,badr[i].hi,persist_last_error());
 }
 /* p[77] must stay 4 even in N6 records. */
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,n6,sizeof b);b[77]=8;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"p[77]=8 refused: %s",persist_last_error());}
 /* Nonzero bytes beyond layout 288 in a pre-N6 record are still corruption. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n6,sizeof pre);wr(pre+256,288u);memset(pre+288,0,PAYLOAD_BYTES-288);pre[300]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved");}
 /* Newer layout 548 refused. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n6,sizeof pre);wr(pre+256,548u);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 548: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N6 modes persistence: schema 14, layout 320 round trip, p[77]==4 kept, pre-N6 layouts 288/276/260 and schema 13 load modes 4..7 disabled, invalid stored rows refused");
 return 0;
}
