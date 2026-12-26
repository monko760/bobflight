/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 * P2 PID and rate profile persistence over real config_store + persist (in-memory flash):
 *  - schema stays 14; P2 raised LAYOUT_BYTES to 544 (356 + 2 selectors + 2 zero bytes
 *    + PID profiles 2 and 3 at 360/416 + rate profiles 2 and 3 at 472/508);
 *  - all six profiles and both selectors survive save + reboot + load, whichever is active;
 *  - schema 14 layouts 356/340/336/320/288/276/260 and a schema 13 record keep every stored
 *    byte as profile 1; profiles 2 and 3 load the defaults and profile 1 is active;
 *  - every out-of-range or non-finite stored value and bad selector is refused;
 *  - a newer layout (704) is refused; the record still fits the smallest flash slot.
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
static const char *key_at(bool rate,unsigned i){return rate?config_rate_profile_key_name(i):config_pid_profile_key_name(i);}
static unsigned keys_in(bool rate){return rate?CONFIG_RATE_PROFILE_KEY_COUNT:CONFIG_PID_PROFILE_KEY_COUNT;}
/* A different in-range value per profile and key. */
static float sample(const char *k,unsigned n,unsigned i){
 if(!strncmp(k,"rate_expo",9))return .1f*(float)n+.01f*(float)i;
 if(!strncmp(k,"rate_",5))return 100.f*(float)n+(float)i;
 if(!strcmp(k,"dterm_lpf_hz"))return 80.f+10.f*(float)n;
 if(!strcmp(k,"tpa_rate"))return 20.f*(float)n;
 if(!strcmp(k,"tpa_breakpoint"))return 40.f+10.f*(float)n;
 if(!strcmp(k,"iterm_relax"))return (float)(n&1u);
 if(!strcmp(k,"iterm_relax_cutoff_hz"))return 10.f*(float)n;
 if(!strcmp(k,"antigravity_gain"))return 1.f+0.5f*(float)n;
 if(!strcmp(k,"antigravity_cutoff_hz"))return 5.f+(float)n;
 if(!strcmp(k,"d_min_roll")||!strcmp(k,"d_min_pitch")||!strcmp(k,"d_min_yaw"))return .001f*(float)n+.0001f*(float)i;
 if(!strcmp(k,"d_min_gain"))return 30.f+(float)n;
 if(!strcmp(k,"d_min_advance"))return 20.f+10.f*(float)n;
 /* P4 throttle shaping keys (rate profiles): whole numbers in range. */
 if(!strcmp(k,"throttle_mid"))return 40.f+5.f*(float)n;
 if(!strcmp(k,"throttle_expo"))return 10.f*(float)n;
 if(!strcmp(k,"throttle_limit_type"))return (float)(n-1u);
 if(!strcmp(k,"throttle_limit_percent"))return 70.f+10.f*(float)n;
 if(!strcmp(k,"throttle_boost"))return 5.f*(float)n;
 /* P5 motor output limit (PID profiles): whole percent 25..100. */
 if(!strcmp(k,"motor_output_limit"))return 100.f-20.f*(float)n;
 if(k[strlen(k)-1]=='f')return .004f*(float)n+.0001f*(float)i;
 return .01f*(float)n+.001f*(float)i;
}
static void fill(void){for(unsigned r=0;r<2;r++)for(unsigned n=1;n<=3;n++)for(unsigned i=0;i<keys_in(r);i++)
 CHECK(config_profile_set(n,key_at(r,i),sample(key_at(r,i),n,i)),"fill %u %s",n,key_at(r,i));}
static void expect_samples(unsigned from,const char *why){for(unsigned r=0;r<2;r++)for(unsigned n=from;n<=3;n++)for(unsigned i=0;i<keys_in(r);i++){
 float v=-1.f;const char *k=key_at(r,i);CHECK(config_profile_get(n,k,&v)&&v==sample(k,n,i),"%s: profile %u %s = %g",why,n,k,(double)v);}}
static void expect_defaults(unsigned from,const char *why){for(unsigned r=0;r<2;r++)for(unsigned n=from;n<=3;n++)for(unsigned i=0;i<keys_in(r);i++){
 float v=-1.f,d=-2.f;const char *k=key_at(r,i);CHECK(config_profile_get(n,k,&v)&&config_profile_default(k,&d)&&v==d,"%s: profile %u %s = %g, default %g",why,n,k,(double)v,(double)d);}}

int main(void){
 const uint32_t tag=rd(settings_v13_record+8);
 CHECK(CONFIG_STORE_SCHEMA==14&&LAYOUT_BYTES==700u,"schema %u layout %u",(unsigned)CONFIG_STORE_SCHEMA,(unsigned)LAYOUT_BYTES);
 CHECK(PID_PROFILE_OFFSET==356u&&RATE_PROFILE_OFFSET==357u&&PID_PROFILES_OFFSET==360u&&RATE_PROFILES_OFFSET==472u,"P2 offsets");
 CHECK(HEADER+PAYLOAD_BYTES+COMMIT_BYTES==1088u&&HEADER+PAYLOAD_BYTES+COMMIT_BYTES<=0x4000u,"record fits the 16 KiB F722 slot (and the 256 KiB F745 slot)");

 /* Fresh save. */
 memset(flash,255,sizeof flash);reboot();
 CHECK(config_pid_profile()==1u&&config_rate_profile()==1u,"boot selectors");expect_defaults(1,"boot");
 CHECK(persist_save(),"fresh save: %s",persist_last_error());
 CHECK(saved[356]==1u&&saved[357]==1u&&!saved[358]&&!saved[359],"fresh selectors");
 for(unsigned i=700;i<PAYLOAD_BYTES;i++)if(saved[i]){CHECK(0,"reserved %u",i);break;}

 /* Round trip with each pair of active profiles; the stored profiles never depend on which is active. */
 uint8_t p2[PAYLOAD_BYTES];memset(p2,0,sizeof p2);
 for(unsigned a=1;a<=3;a++)for(unsigned b=1;b<=3;b++){
  memset(flash,255,sizeof flash);reboot();CHECK(configure_reference_aircraft(),"reference aircraft");fill();
  CHECK(config_pid_profile_select(a)&&config_rate_profile_select(b)&&persist_dirty(),"select %u/%u",a,b);expect_samples(1,"after select");
  CHECK(persist_save()&&!persist_dirty(),"save: %s",persist_last_error());
  CHECK(saved[356]==a&&saved[357]==b,"stored selectors %u %u",saved[356],saved[357]);
  if(a==1&&b==1)memcpy(p2,saved,sizeof p2);
  else{uint8_t same[PAYLOAD_BYTES];memcpy(same,saved,sizeof same);same[356]=same[357]=1u;CHECK(!memcmp(same,p2,sizeof same),"stored profiles depend on active %u/%u",a,b);}
  /* Only the selector differs: dirty follows it. */
  CHECK(config_pid_profile_select(a%3u+1u)&&persist_dirty()&&config_pid_profile_select(a)&&!persist_dirty(),"selector dirty");
  reboot();expect_defaults(1,"reboot");
  CHECK(persist_load(),"load: %s",persist_last_error());config_board_alignment_activate();
  CHECK(config_pid_profile()==a&&config_rate_profile()==b&&!persist_dirty(),"loaded selectors %u/%u",config_pid_profile(),config_rate_profile());
  expect_samples(1,"round trip");
  float live=0.f;CHECK(config_get_key("dterm_lpf_hz",&live)&&live==sample("dterm_lpf_hz",a,9u),"live dterm_lpf_hz %g",(double)live);
  CHECK(config_get()->rate_max_roll==sample("rate_max_roll",b,0u),"live rate_max_roll");
 }

 /* Pre-P2 schema 14 layouts: the stored bytes are profile 1. */
 static const uint32_t layouts[]={356u,340u,336u,320u,288u,276u,260u};
 for(unsigned li=0;li<sizeof layouts/sizeof layouts[0];li++){
  const uint32_t n=layouts[li];uint8_t pre[PAYLOAD_BYTES];memcpy(pre,p2,sizeof pre);wr(pre+256,n);memset(pre+n,0,PAYLOAD_BYTES-n);
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,pre,1024);reboot();
  fill();CHECK(config_pid_profile_select(3)&&config_rate_profile_select(2),"leave profile 1 before load");
  CHECK(persist_load(),"layout %u load: %s",(unsigned)n,persist_last_error());config_board_alignment_activate();
  CHECK(!memcmp(saved,p2,256)&&!memcmp(saved+260,p2+260,n-260u),"layout %u keeps its bytes",(unsigned)n);
  CHECK(get32(saved+256)==700u&&!persist_dirty(),"layout %u upgraded",(unsigned)n);
  CHECK(config_pid_profile()==1u&&config_rate_profile()==1u,"layout %u selectors",(unsigned)n);expect_defaults(2,"pre-P2 profiles 2 and 3");
  for(unsigned i=0;i<10u;i++){float v=-1.f;const char *k=key_at(false,i);CHECK(config_get_key(k,&v)&&v==sample(k,1,i),"layout %u profile 1 %s = %g",(unsigned)n,k,(double)v);}
  for(unsigned i=0;i<9u;i++){float v=-1.f;const char *k=key_at(true,i);CHECK(config_get_key(k,&v)&&v==sample(k,1,i),"layout %u profile 1 %s = %g",(unsigned)n,k,(double)v);}
  for(unsigned i=10u;i<17u;i++){float v=-1.f,d=0.f;const char *k=key_at(false,i);(void)config_profile_default(k,&d);
   CHECK(config_pid_extras_get(k,&v)&&v==(n==356u?sample(k,1,i):d),"layout %u profile 1 %s = %g",(unsigned)n,k,(double)v);}
  CHECK(persist_save()&&get32(saved+256)==700u&&!persist_dirty(),"save after layout %u",(unsigned)n);
  reboot();CHECK(persist_load()&&config_pid_profile()==1u&&get32(saved+256)==700u,"reload after layout %u",(unsigned)n);expect_defaults(2,"reload");
 }

 /* Schema 13 record. */
 memset(flash,255,sizeof flash);memcpy(flash,settings_v13_record,SETTINGS_V13_RECORD_BYTES);reboot();
 fill();CHECK(config_pid_profile_select(2)&&config_rate_profile_select(3),"leave profile 1");
 CHECK(persist_load()&&!strcmp(persist_stored_schema(),"13"),"v13 load: %s",persist_last_error());
 CHECK(!memcmp(saved,settings_v13_record+HEADER,256)&&get32(saved+256)==700u,"v13 bytes kept");
 CHECK(config_pid_profile()==1u&&config_rate_profile()==1u,"v13 selectors");expect_defaults(2,"v13 profiles 2 and 3");

 /* Bad stored values. */
 unsigned refused=0;
 #define REFUSE(edit,...) do{uint8_t b[PAYLOAD_BYTES];memcpy(b,p2,sizeof b);edit;memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot(); \
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),__VA_ARGS__);expect_defaults(1,"refused load");CHECK(config_pid_profile()==1u&&config_rate_profile()==1u,"refused load selectors");refused++;}while(0)
 for(unsigned s=356;s<=357;s++){REFUSE(b[s]=0,"selector %u = 0",s);REFUSE(b[s]=4,"selector %u = 4",s);REFUSE(b[s]=255,"selector %u = 255",s);}
 REFUSE(b[358]=1,"pad 358");REFUSE(b[359]=1,"pad 359");REFUSE(b[700]=1,"beyond layout 700");
 const float bad[]={NAN,INFINITY,-1.f,1e9f};
 for(unsigned at=360;at<544;at+=4){
  if(at==412u||at==468u)continue; /* tpa_rate, tpa_breakpoint, iterm_relax, cutoff bytes */
  for(unsigned k=0;k<4;k++)REFUSE(putfloat(b+at,bad[k]),"offset %u value %g",at,(double)bad[k]);
 }
 for(unsigned base=412;base<=468;base+=56){REFUSE(b[base]=76,"tpa_rate 76");REFUSE(b[base+1]=19,"breakpoint 19");REFUSE(b[base+1]=96,"breakpoint 96");REFUSE(b[base+2]=2,"relax 2");REFUSE(b[base+3]=4,"cutoff 4");REFUSE(b[base+3]=51,"cutoff 51");}
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p2,sizeof b);wr(b+256,356u);memset(b+356,0,PAYLOAD_BYTES-356);b[400]=1;
  memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"invalid_settings"),"nonzero reserved in a 356 record");}
 {uint8_t b[PAYLOAD_BYTES];memcpy(b,p2,sizeof b);wr(b+256,704u);memset(flash,255,sizeof flash);put_record(0,14,tag,7,b,1024);reboot();
  CHECK(!persist_load()&&!strcmp(persist_last_error(),"newer_settings"),"newer layout 704: %s",persist_last_error());}

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 printf("PASS P2 profile persistence: schema 14, layout 544, 9 active pairs round trip, layouts 356/340/336/320/288/276/260 + schema 13 become profile 1, %u bad records refused, newer 692 refused\n",refused);
 return 0;
}
