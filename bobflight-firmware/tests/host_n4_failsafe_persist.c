/* SPDX-License-Identifier: Apache-2.0
 * N4 failsafe settings persistence: real config_store.c + persist.c over the
 * in-memory two-slot flash.
 *  - schema stays 14; this setting group raised LAYOUT_BYTES to 276 (260 + 4 x 4 bytes);
 *  - save/load round trip of all four failsafe settings;
 *  - backward compatible load of a pre-N4 schema 14 record (layout_bytes 260)
 *    and of a schema 13 record: existing settings kept, failsafe defaults;
 *  - stored failsafe values outside their domain are refused (invalid_settings).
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
typedef struct{failsafe_procedure_t p;float d,o,t;}fs_t;
static fs_t fs(void){fs_t f;f.p=config_failsafe_procedure();(void)config_failsafe_get("failsafe_delay_ms",&f.d);(void)config_failsafe_get("failsafe_off_delay_ms",&f.o);(void)config_failsafe_get("failsafe_throttle",&f.t);return f;}
static bool fs_is(fs_t f,failsafe_procedure_t p,float d,float o,float t){return f.p==p&&f.d==d&&f.o==o&&f.t==t;}
static void fs_set(failsafe_procedure_t p,float d,float o,float t){CHECK(config_set_failsafe_procedure(p),"proc");CHECK(config_failsafe_set("failsafe_delay_ms",d),"delay");CHECK(config_failsafe_set("failsafe_off_delay_ms",o),"off");CHECK(config_failsafe_set("failsafe_throttle",t),"thr");}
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

 /* Fresh save writes layout 288 with the failsafe defaults. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t rec[PAYLOAD_BYTES];memcpy(rec,saved,sizeof rec);
 CHECK(get32(rec+256)==700u,"saved layout %u",(unsigned)get32(rec+256));
 CHECK(get32(rec+260)==0u&&get32(rec+264)==0u&&get32(rec+268)==3000u&&getfloat(rec+272)==0.35f,"saved defaults");
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(rec[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip of non-default values. */
 CHECK(configure_reference_aircraft(),"reference aircraft");
 fs_set(FAILSAFE_PROCEDURE_LAND,1250,8000,0.6f);
 CHECK(persist_dirty(),"failsafe change is dirty");
 CHECK(persist_save(),"save: %s",persist_last_error());
 uint8_t n4[PAYLOAD_BYTES];memcpy(n4,saved,sizeof n4);
 CHECK(get32(n4+260)==1u&&get32(n4+264)==1250u&&get32(n4+268)==8000u&&getfloat(n4+272)==0.6f,"encoded fields");
 reboot();memset(&cal,0,sizeof cal);cal.accel_valid=false;CHECK(fs_is(fs(),FAILSAFE_PROCEDURE_DROP,0,3000,0.35f),"reboot starts from defaults");
 CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
 CHECK(fs_is(fs(),FAILSAFE_PROCEDURE_LAND,1250,8000,0.6f),"round trip values");
 CHECK(!persist_dirty()&&!strcmp(persist_stored_schema(),"14"),"round trip clean");
 bf_config_t want_cfg=*config_get();

 /* Pre-N4 schema 14 record: layout_bytes 260, bytes 260..1023 zero. */
 uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n4,sizeof pre);wr(pre+256,260u);memset(pre+260,0,PAYLOAD_BYTES-260);
 memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
 fs_set(FAILSAFE_PROCEDURE_LAND,10,20,0.1f); /* RAM values must be replaced by defaults */
 CHECK(persist_load(),"pre-N4 load: %s",persist_last_error());
 CHECK(fs_is(fs(),FAILSAFE_PROCEDURE_DROP,0,3000,0.35f),"pre-N4 failsafe defaults");
 CHECK(!memcmp(config_get(),&want_cfg,sizeof want_cfg),"pre-N4 keeps existing settings");
 CHECK(!memcmp(saved,n4,256)&&get32(saved+256)==700u,"pre-N4 upgraded image is the N4 layout");
 CHECK(!strcmp(persist_stored_schema(),"14")&&!persist_load_failed(),"pre-N4 stored schema");
 CHECK(persist_save()&&get32(saved+256)==700u,"save after pre-N4 load writes 276");

 /* Schema 13 record: migrates, failsafe defaults. */
 memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
 fs_set(FAILSAFE_PROCEDURE_LAND,10,20,0.1f);
 CHECK(persist_load(),"v13 load: %s",persist_last_error());
 CHECK(fs_is(fs(),FAILSAFE_PROCEDURE_DROP,0,3000,0.35f)&&!strcmp(persist_stored_schema(),"13"),"v13 failsafe defaults");
 CHECK(get32(saved+256)==700u&&get32(saved+268)==3000u,"v13 upgraded layout");

 /* Intermediate layouts (future-proof partial appends) fill only missing fields. */
 uint8_t part[PAYLOAD_BYTES];memcpy(part,n4,sizeof part);wr(part+256,268u);memset(part+268,0,PAYLOAD_BYTES-268);
 memset(flash,255,sizeof flash);put_record(0,14,tag,7,part,1024,true);reboot();
 CHECK(persist_load()&&fs_is(fs(),FAILSAFE_PROCEDURE_LAND,1250,3000,0.35f),"layout 268 keeps procedure+delay: %s",persist_last_error());

 /* Out-of-domain stored failsafe values are refused. */
 struct{unsigned off;uint32_t v;const char*what;}bad[]={{260,2,"procedure hold/unknown"},{260,0xffffffffu,"procedure"},{264,5001,"delay"},{268,10001,"off delay"}};
 for(unsigned i=0;i<sizeof bad/sizeof bad[0];i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n4,sizeof b);wr(b+bad[i].off,bad[i].v);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad %s: %s",bad[i].what,persist_last_error());
 }
 float badt[]={0.81f,-0.1f,1.f/0.f,0.f/0.f};
 for(unsigned i=0;i<4;i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n4,sizeof b);putfloat(b+272,badt[i]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad throttle %g: %s",(double)badt[i],persist_last_error());
 }
 /* Nonzero bytes beyond layout 260 in a pre-N4 record are still corruption. */
 memcpy(pre,n4,sizeof pre);wr(pre+256,260u);memset(pre+260,0,PAYLOAD_BYTES-260);pre[300]=1;
 memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
 CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved");

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N4 failsafe persistence: schema 14, layout 288 round trip, pre-N4 layout 260 and schema 13 load failsafe defaults with settings kept, invalid stored failsafe values refused");
 return 0;
}
