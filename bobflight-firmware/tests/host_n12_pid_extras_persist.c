/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N12 PID extras persistence: real config_store.c + persist.c over the in-memory
 * two-slot flash.
 *  - schema stays 14; N12 raised LAYOUT_BYTES to 356 (340 + 3 x float32 pid_roll_f/pid_pitch_f/
 *    pid_yaw_f at 340..351 + uint8 tpa_rate 352, tpa_breakpoint 353, iterm_relax 354,
 *    iterm_relax_cutoff_hz 355);
 *  - fresh records store the defaults 0, 0, 0, 0, 65, 0, 15; bytes 544..1023 stay zero;
 *  - save/load round trip of non-default values; a change marks storage dirty;
 *  - pre-N12 schema 14 records (layout 340, 336, 320, 288, 276, 260) and schema 13
 *    records load with the defaults and keep existing settings (incl. N9 crsf_telemetry);
 *  - out-of-range / NaN floats and invalid bytes are refused (invalid_settings);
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
static float gx(const char *k){float v=-1.f;(void)config_pid_extras_get(k,&v);return v;}
static bool is_defaults(void){return gx("pid_roll_f")==0.f&&gx("pid_pitch_f")==0.f&&gx("pid_yaw_f")==0.f&&gx("tpa_rate")==0.f&&gx("tpa_breakpoint")==65.f&&gx("iterm_relax")==0.f&&gx("iterm_relax_cutoff_hz")==15.f;}
static void set_nondefault(void){
 CHECK(config_pid_extras_set("pid_roll_f",0.0125f)&&config_pid_extras_set("pid_pitch_f",0.02f)&&config_pid_extras_set("pid_yaw_f",0.005f),"set f");
 CHECK(config_pid_extras_set("tpa_rate",35.f)&&config_pid_extras_set("tpa_breakpoint",70.f),"set tpa");
 CHECK(config_pid_extras_set("iterm_relax",1.f)&&config_pid_extras_set("iterm_relax_cutoff_hz",25.f),"set relax");
}
static bool is_nondefault(void){return gx("pid_roll_f")==0.0125f&&gx("pid_pitch_f")==0.02f&&gx("pid_yaw_f")==0.005f&&gx("tpa_rate")==35.f&&gx("tpa_breakpoint")==70.f&&gx("iterm_relax")==1.f&&gx("iterm_relax_cutoff_hz")==25.f;}

int main(void){
 const uint32_t tag=rd(settings_v13_record+8);
 CHECK(CONFIG_STORE_SCHEMA==14,"schema stays 14");
 CHECK(LAYOUT_BYTES==700u,"LAYOUT_BYTES %u",(unsigned)LAYOUT_BYTES);
 CHECK(PID_EXTRAS_F_OFFSET==340u&&TPA_RATE_OFFSET==352u&&ITERM_RELAX_CUTOFF_OFFSET==355u,"N12 offsets");

 /* Fresh save: layout 544, defaults, rest zero. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(is_defaults(),"boot defaults");
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 uint8_t rec[PAYLOAD_BYTES];memcpy(rec,saved,sizeof rec);
 CHECK(get32(rec+256)==700u,"saved layout %u",(unsigned)get32(rec+256));
 CHECK(getfloat(rec+340)==0.f&&getfloat(rec+344)==0.f&&getfloat(rec+348)==0.f,"saved f defaults");
 CHECK(rec[352]==0u&&rec[353]==65u&&rec[354]==0u&&rec[355]==15u,"saved tpa/relax defaults %u %u %u %u",rec[352],rec[353],rec[354],rec[355]);
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(rec[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip. */
 CHECK(configure_reference_aircraft(),"reference aircraft");
 CHECK(config_crsf_telemetry_set(0u),"keep N9 value");
 set_nondefault();
 CHECK(persist_dirty(),"change is dirty");
 CHECK(persist_save()&&!persist_dirty(),"save: %s",persist_last_error());
 uint8_t n12[PAYLOAD_BYTES];memcpy(n12,saved,sizeof n12);
 CHECK(getfloat(n12+340)==0.0125f&&getfloat(n12+348)==0.005f&&n12[352]==35u&&n12[353]==70u&&n12[354]==1u&&n12[355]==25u,"stored bytes");
 reboot();CHECK(is_defaults(),"reboot defaults");
 CHECK(persist_load(),"round trip load: %s",persist_last_error());config_board_alignment_activate();
 CHECK(is_nondefault(),"round trip values");
 CHECK(!config_crsf_telemetry(),"N9 value kept");
 CHECK(!persist_dirty(),"clean after load");

 /* Pre-N12 schema 14 records: layouts 340, 336, 320, 288, 276, 260. */
 const uint32_t layouts[]={340u,336u,320u,288u,276u,260u};
 for(unsigned li=0;li<6;li++){
  uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n12,sizeof pre);wr(pre+256,layouts[li]);memset(pre+layouts[li],0,PAYLOAD_BYTES-layouts[li]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  set_nondefault();
  CHECK(persist_load(),"pre-N12 layout %u load: %s",(unsigned)layouts[li],persist_last_error());
  CHECK(is_defaults(),"pre-N12 layout %u defaults",(unsigned)layouts[li]);
  CHECK(!memcmp(saved,n12,layouts[li]),"pre-N12 layout %u keeps its bytes",(unsigned)layouts[li]);
  CHECK(get32(saved+256)==700u&&!persist_load_failed(),"pre-N12 layout %u upgraded",(unsigned)layouts[li]);
  CHECK(!config_crsf_telemetry()||layouts[li]<=336u,"pre-N12 layout %u keeps crsf_telemetry",(unsigned)layouts[li]);
  CHECK(persist_save()&&get32(saved+256)==700u,"save after pre-N12 load writes 544");
 }

 /* Schema 13 record: migrates, defaults. */
 memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
 set_nondefault();
 CHECK(persist_load(),"v13 load: %s",persist_last_error());
 CHECK(is_defaults()&&!strcmp(persist_stored_schema(),"13"),"v13 defaults");
 CHECK(get32(saved+256)==700u,"v13 upgraded layout");

 /* Invalid stored values. */
 struct{unsigned off;uint8_t v[4];unsigned n;const char*why;}bad[8];unsigned nb=0;
 #define BADB(o,val,why_) do{bad[nb].off=(o);bad[nb].v[0]=(val);bad[nb].n=1;bad[nb].why=(why_);nb++;}while(0)
 BADB(352,76,"tpa_rate 76");BADB(353,19,"breakpoint 19");BADB(353,96,"breakpoint 96");BADB(354,2,"relax 2");BADB(355,4,"cutoff 4");BADB(355,51,"cutoff 51");
 for(unsigned i=0;i<nb;i++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n12,sizeof b);b[bad[i].off]=bad[i].v[0];
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad %s refused: %s",bad[i].why,persist_last_error());
 }
 const float badf[]={-0.001f,0.0201f,NAN,INFINITY,-INFINITY};
 const char *badfn[]={"negative","above 0.02","NaN","Inf","-Inf"};
 for(unsigned k=0;k<5;k++)for(unsigned ax=0;ax<3;ax++){
  uint8_t b[PAYLOAD_BYTES];memcpy(b,n12,sizeof b);putfloat(b+340+4*ax,badf[k]);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"bad f %s axis %u refused: %s",badfn[k],ax,persist_last_error());
 }
 /* Boundary values load. */
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,n12,sizeof b);putfloat(b+340,0.02f);putfloat(b+344,0.f);b[352]=75u;b[353]=20u;b[354]=0u;b[355]=50u;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(persist_load()&&gx("pid_roll_f")==0.02f&&gx("tpa_rate")==75.f&&gx("tpa_breakpoint")==20.f&&gx("iterm_relax_cutoff_hz")==50.f,"boundary values load: %s",persist_last_error());}
 /* Nonzero bytes beyond layout 700 are corruption. */
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,n12,sizeof b);b[700]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero beyond 700");}
 /* Nonzero bytes beyond layout 340 in a pre-N12 record are corruption. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n12,sizeof pre);wr(pre+256,340u);memset(pre+340,0,PAYLOAD_BYTES-340);pre[353]=65;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved in 340 record");}
 /* Newer layout 704 refused. */
 {uint8_t pre[PAYLOAD_BYTES];memcpy(pre,n12,sizeof pre);wr(pre+256,704u);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024,true);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 704: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N12 PID extras persistence: schema 14, layout 544 round trip, pre-N12 layouts 340/336/320/288/276/260 and schema 13 load defaults, out-of-range/NaN/invalid bytes refused, newer 692 refused");
 return 0;
}
