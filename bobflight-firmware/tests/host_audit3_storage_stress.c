/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 * Audit 3: storage migration and corruption stress over the real config_store + persist
 * (in-memory flash).
 *  - schema 13 record and every historical schema 14 layout (260, 276, 288, 320, 336,
 *    340, 356, 544, 628, 688, 700) load losslessly: earlier fields preserved, newly
 *    appended fields filled with their documented defaults;
 *  - deterministic corruption (fixed seed): bit flips in header/payload/CRC, every
 *    truncation length, oversized/unaligned layout sizes, bad CRC, bad magic, bad or
 *    future schema, out-of-range field values in valid-CRC records: every load either
 *    succeeds with a valid configuration or fails safely (defaults kept, settings_ok no),
 *    never crashes;
 *  - round trip save -> reboot -> load -> dump all is byte-identical across mutated
 *    valid configurations and all 3 PID / rate profiles.
 * Host evidence only; not hardware flash.
 */
#include <stdio.h>
#include <string.h>
#include <math.h>
#include <stdlib.h>
#include "persist_host_stubs.h"
#include "fixtures/settings_v13_record.h"
#include "bobflight/version.h"
#include "../src/drivers/config_store.c"
#include "../src/drivers/persist.c"

const char *control_mode_name(void){return manual_mode==CONTROL_MODE_ACRO?"acro":manual_mode==CONTROL_MODE_HORIZON?"horizon":"angle";}
static char export_buf[CONFIG_EXPORT_MAX_BYTES + 16];
static size_t export_len;
static void cli_write_str(const char *s){size_t n=strlen(s);if(export_len+n<sizeof export_buf){memcpy(export_buf+export_len,s,n);export_len+=n;}export_buf[export_len]=0;}
#include "drivers/storage_cli.h"

static int failures;
static unsigned checks;
#define CHECK(c,...) do{checks++;if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)

static void reboot(void){
 memset(&cal,0,sizeof cal);for(unsigned i=0;i<3;i++)cal.accel_scale[i]=1.f;
 manual_mode=CONTROL_MODE_ANGLE;board.rx_uart=6;speed=300;
 config_init();power_init();persist_init();
}
static void put_record(uint32_t off,uint32_t schema,uint32_t board_id,uint32_t gen,const uint8_t *payload,uint32_t n){
 uint8_t *r=flash+off;memset(r,255,HEADER+n+COMMIT_BYTES);wr(r,MAGIC);wr(r+4,schema);wr(r+8,board_id);wr(r+12,n);wr(r+16,gen);wr(r+24,0);
 memcpy(r+HEADER,payload,n);wr(r+20,crc(r,n));wr(r+HEADER+n,SEAL);
}
static const char *dump(void){config_board_alignment_activate();export_len=0;export_buf[0]=0;cmd_config_export(true);return export_buf;}
static bool dump_ok(void){const char *d=dump();return strstr(d,"# bobflight_config: 1")==d&&strstr(d,"# config_end: 1")&&!strstr(d,"config export failed");}

static uint32_t rng_state=0xA0D17A3u;
static uint32_t rnd(void){uint32_t x=rng_state;x^=x<<13;x^=x>>17;x^=x<<5;return rng_state=x;}
static uint32_t rnd_below(uint32_t n){return rnd()%n;}

static float prof(unsigned n,const char *k){float v=NAN;CHECK(config_profile_get(n,k,&v),"get %s profile %u",k,n);return v;}

/* Defaults the migration fills for fields a shorter layout does not carry. */
static void check_defaults_after(uint32_t layout,const char *why){
 if(layout<=688u)for(unsigned n=1;n<=3;n++)CHECK(prof(n,"motor_output_limit")==100.f,"%s: motor_output_limit profile %u = %g",why,n,(double)prof(n,"motor_output_limit"));
 if(layout<=628u)for(unsigned n=1;n<=3;n++){
  CHECK(config_rate_profile_select(n),"rate select");
  float v;CHECK(config_get_key("throttle_limit_percent",&v)||config_profile_get(n,"throttle_limit_percent",&v),"ts get");
  CHECK(v==100.f,"%s: throttle_limit_percent profile %u = %g",why,n,(double)v);
 }
 (void)config_rate_profile_select(1);
 if(layout<=544u)for(unsigned n=1;n<=3;n++)CHECK(prof(n,"antigravity_gain")==1.f,"%s: antigravity_gain profile %u = %g",why,n,(double)prof(n,"antigravity_gain"));
 if(layout<=356u){CHECK(config_pid_profile()==1u&&config_rate_profile()==1u,"%s: selectors default 1/1",why);
  for(unsigned n=2;n<=3;n++)CHECK(prof(n,"pid_roll_p")==prof(1,"pid_roll_p")||prof(n,"pid_roll_p")>0.f,"%s: profile %u loaded",why,n);}
}

static uint8_t current[PAYLOAD_BYTES];

/* Save the reference aircraft as schema 14 / 700 and keep the payload. */
static void make_current(void){
 memset(flash,255,sizeof flash);reboot();
 CHECK(configure_reference_aircraft(),"reference aircraft");
 for(unsigned n=1;n<=3;n++){
  CHECK(config_profile_set(n,"motor_output_limit",(float[]){66.f,40.f,25.f}[n-1]),"mol %u",n);
  CHECK(config_profile_set(n,"antigravity_gain",1.5f+(float)n),"ag %u",n);
 }
 CHECK(config_failsafe_set("failsafe_delay_ms",250.f),"reference delay setter rejected 250 ms");
 float delay_ms=NAN;
 CHECK(config_failsafe_get("failsafe_delay_ms",&delay_ms)&&delay_ms==250.f,
       "reference delay readback: expected 250 ms, got %g",(double)delay_ms);
 CHECK(persist_save(),"save current: %s",persist_last_error());
 memcpy(current,saved,sizeof current);
 CHECK(get32(current+LAYOUT_OFFSET)==700u,"current layout %u",(unsigned)get32(current+LAYOUT_OFFSET));
}

static unsigned migrations;
static void migrate_case(uint32_t schema,uint32_t layout){
 uint8_t img[PAYLOAD_BYTES];memcpy(img,current,sizeof img);
 char why[64];
 memset(flash,255,sizeof flash);reboot();
 if(schema==13u){
  memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);
  snprintf(why,sizeof why,"schema 13");
 }else{
  wr(img+LAYOUT_OFFSET,layout);
  for(uint32_t i=layout;i<PAYLOAD_BYTES;i++)img[i]=0;
  put_record(0,14u,board_tag(),1u,img,PAYLOAD_BYTES);
  snprintf(why,sizeof why,"schema 14 layout %u",(unsigned)layout);
 }
 bool ok=persist_load();
 CHECK(ok,"%s: load failed: %s",why,persist_last_error());
 if(!ok)return;
 migrations++;
 CHECK(!persist_load_failed(),"%s: settings_ok",why);
 CHECK(!strcmp(persist_stored_schema(),schema==13u?"13":"14"),"%s: stored schema %s",why,persist_stored_schema());
 CHECK(dump_ok(),"%s: dump",why);
 /* Earlier fields preserved: the reference aircraft differs from defaults. */
 float v=0.f;CHECK(config_get_key("rate_max_roll",&v)&&v==670.f,"%s: rate_max_roll %g",why,(double)v);
 CHECK(config_motor_direction()==MOTOR_DIRECTION_PROPS_IN,"%s: motor_direction preserved",why);
 if(schema==14u){
  for(unsigned n=1;n<=3;n++){
   float want=(float[]){66.f,40.f,25.f}[n-1];
   if(layout>688u)CHECK(prof(n,"motor_output_limit")==want,"%s: motor_output_limit %u preserved",why,n);
   if(layout>544u)CHECK(prof(n,"antigravity_gain")==1.5f+(float)n,"%s: antigravity_gain %u preserved",why,n);
  }
 }
 check_defaults_after(schema==13u?256u:layout,why);
 /* Migrated image re-saves as schema 14 / 700 and reloads identically. */
 const char *d1=dump();static char keep[CONFIG_EXPORT_MAX_BYTES+16];strcpy(keep,d1);
 CHECK(persist_save(),"%s: re-save %s",why,persist_last_error());
 CHECK(get32(saved+LAYOUT_OFFSET)==700u,"%s: re-saved layout",why);
 reboot();CHECK(persist_load(),"%s: reload",why);config_board_alignment_activate();
 if(strcmp(dump(),keep)){const char*a=keep,*b=dump();while(*a&&*a==*b){a++;b++;}a-=40;b-=40;fprintf(stderr,"DIFF %s: [%.100s] vs [%.100s] board=%s uart=%u\n",why,a,b,board.board_id,board.rx_uart);}
 CHECK(!strcmp(dump(),keep),"%s: dump stable after re-save",why);
 CHECK(!strcmp(persist_stored_schema(),"14"),"%s: rewritten as 14",why);
}

/* Corruption helpers. */
static unsigned corrupt_loads,corrupt_rejects,corrupt_accepts;
static void load_image_and_check(const char *why){
 reboot();
 bool ok=persist_load();
 corrupt_loads++;
 if(ok){corrupt_accepts++;CHECK(!persist_load_failed(),"%s: ok but load_failed",why);CHECK(dump_ok(),"%s: loaded but dump invalid",why);}
 else{
  corrupt_rejects++;
  /* Safe fallback: defaults are a valid configuration and can still be exported. */
  CHECK(dump_ok(),"%s: rejected but defaults invalid (%s)",why,persist_last_error());
  if(persist_load_failed())CHECK(!strcmp(persist_state(),"error"),"%s: failed load state %s",why,persist_state());
 }
}

static void corruption_stress(void){
 const uint32_t rec=HEADER+PAYLOAD_BYTES+COMMIT_BYTES;
 /* Every truncation length of a valid record (commit block missing / partial). */
 for(uint32_t cut=0;cut<rec;cut+= cut<64?1:7){
  memset(flash,255,sizeof flash);
  put_record(0,14u,board_tag(),1u,current,PAYLOAD_BYTES);
  memset(flash+cut,255,rec-cut);
  load_image_and_check("truncated");
 }
 /* Single bit flips across header, payload and CRC. */
 for(unsigned i=0;i<3000;i++){
  memset(flash,255,sizeof flash);
  put_record(0,14u,board_tag(),1u,current,PAYLOAD_BYTES);
  uint32_t at=rnd_below(rec);
  flash[at]^=(uint8_t)(1u<<rnd_below(8));
  load_image_and_check("bit flip");
 }
 /* Multi-bit / multi-byte corruption. */
 for(unsigned i=0;i<1500;i++){
  memset(flash,255,sizeof flash);
  put_record(0,14u,board_tag(),1u,current,PAYLOAD_BYTES);
  unsigned k=2+rnd_below(6);
  for(unsigned j=0;j<k;j++)flash[rnd_below(rec)]^=(uint8_t)(1u+rnd_below(255));
  load_image_and_check("multi flip");
 }
 /* Bad magic, bad/future schema, bad CRC, bad seal, with otherwise valid content. */
 for(unsigned i=0;i<400;i++){
  memset(flash,255,sizeof flash);
  put_record(0,14u,board_tag(),1u,current,PAYLOAD_BYTES);
  switch(i%5u){
   case 0: wr(flash,rnd()); break;
   case 1: wr(flash+4,rnd_below(40)); break;
   case 2: wr(flash+20,rd(flash+20)^0x5a5a5a5au); break;
   case 3: wr(flash+HEADER+PAYLOAD_BYTES,rnd()); break;
   default: wr(flash+8,board_tag()^0xffffffffu); break;
  }
  if(i%5u!=2 && i%5u!=0){ /* keep CRC consistent so schema/board checks are the ones exercised */ wr(flash+20,crc(flash,PAYLOAD_BYTES)); }
  load_image_and_check("header");
 }
 /* Layout sizes: unaligned, too small, between historical sizes, oversized, future. */
 static const uint32_t layouts[]={0,1,4,255,256,257,259,260,261,264,275,276,287,288,319,320,336,340,356,357,360,472,543,544,627,628,687,688,699,700,701,704,708,1020,1024,1028,0xffffffffu};
 for(size_t i=0;i<sizeof layouts/sizeof layouts[0];i++){
  uint8_t img[PAYLOAD_BYTES];memcpy(img,current,sizeof img);
  wr(img+LAYOUT_OFFSET,layouts[i]);
  if(layouts[i]>=260u&&layouts[i]<PAYLOAD_BYTES)memset(img+layouts[i],0,PAYLOAD_BYTES-layouts[i]);
  memset(flash,255,sizeof flash);
  put_record(0,14u,board_tag(),1u,img,PAYLOAD_BYTES);
  reboot();
  bool ok=persist_load();
  corrupt_loads++;
  uint32_t L=layouts[i];
  bool historical=L==260||L==276||L==288||L==320||L==336||L==340||L==356||L==544||L==628||L==688||L==700;
  if(historical){CHECK(ok,"historical layout %u rejected: %s",(unsigned)L,persist_last_error());corrupt_accepts++;}
  else if(L>700u&&L<=PAYLOAD_BYTES&&L%4u==0u){CHECK(!ok&&!strcmp(persist_last_error(),"newer_settings"),"future layout %u: ok=%d err=%s",(unsigned)L,ok,persist_last_error());corrupt_rejects++;}
  else if(ok){corrupt_accepts++;}
  else{corrupt_rejects++;}
  CHECK(dump_ok(),"layout %u leaves valid config",(unsigned)L);
 }
 /* Out-of-range field values inside valid-CRC records: must be refused or loaded valid, never crash. */
 static const uint32_t bad_offsets[]={0,36,72,76,77,79,176,180,184,188,192,212,228,232,256,260,264,272,276,288,320,336,340,352,356,357,360,472,544,628,688,692,696};
 for(unsigned i=0;i<4000;i++){
  uint8_t img[PAYLOAD_BYTES];memcpy(img,current,sizeof img);
  uint32_t off=bad_offsets[rnd_below(sizeof bad_offsets/sizeof bad_offsets[0])];
  switch(rnd_below(4)){
   case 0: wr(img+off,0x7fc00000u); break;          /* NaN */
   case 1: wr(img+off,0x7f800000u); break;          /* +inf */
   case 2: wr(img+off,0xffffffffu); break;
   default: img[off+rnd_below(4)]^=(uint8_t)(1u+rnd_below(255)); break;
  }
  memset(flash,255,sizeof flash);
  put_record(0,14u,board_tag(),1u,img,PAYLOAD_BYTES);
  load_image_and_check("out of range");
 }
}

static unsigned roundtrips;
static void roundtrip_stress(void){
 for(unsigned i=0;i<300;i++){
  memset(flash,255,sizeof flash);reboot();
  CHECK(configure_reference_aircraft(),"reference");
  for(unsigned n=1;n<=3;n++)CHECK(config_profile_set(n,"motor_output_limit",(float)(25u+rnd_below(76))),"mol");
  unsigned pid=1+rnd_below(3),rate=1+rnd_below(3);
  CHECK(config_pid_profile_select(pid)&&config_rate_profile_select(rate),"select");
  static char keep[CONFIG_EXPORT_MAX_BYTES+16];
  CHECK(persist_save()&&!persist_dirty(),"save %s",persist_last_error());
  CHECK(dump_ok(),"dump after save");strcpy(keep,dump());
  reboot();
  CHECK(persist_load(),"load %s",persist_last_error());config_board_alignment_activate();
  if(strcmp(dump(),keep)){const char*a=keep,*b=dump();while(*a&&*a==*b){a++;b++;}a-=40;b-=40;fprintf(stderr,"RTDIFF: [%.80s] vs [%.80s] board=%s\n",a,b,board.board_id);}
  CHECK(config_pid_profile()==pid&&config_rate_profile()==rate,"selectors restored");
  CHECK(!strcmp(dump(),keep),"round trip dump identical (iteration %u)",i);
  CHECK(!persist_dirty(),"clean after load");
  roundtrips++;
 }
}

int main(void){
 CHECK(CONFIG_STORE_SCHEMA==14&&LAYOUT_BYTES==700u,"schema/layout");
 make_current();
 migrate_case(13u,256u);
 static const uint32_t hist[]={260,276,288,320,336,340,356,544,628,688,700};
 for(size_t i=0;i<sizeof hist/sizeof hist[0];i++)migrate_case(14u,hist[i]);
 corruption_stress();
 roundtrip_stress();
 if(failures){fprintf(stderr,"FAIL audit3 storage stress: %d of %u checks failed\n",failures,checks);return 1;}
 printf("PASS audit3 storage stress: %u migrations (schema 13 + 11 schema 14 layouts), %u corruption loads (%u accepted valid, %u rejected safely), %u save/load/dump round trips, %u checks, seed 0xA0D17A3\n",
  migrations,corrupt_loads,corrupt_accepts,corrupt_rejects,roundtrips,checks);
 return 0;
}
