/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * N9 CRSF telemetry runtime: real crsf_telemetry.c + crsf.c (CRC8) + config.c.
 * RX, power, attitude, arming, failsafe, board and UART TX are stubbed so every
 * frame can be observed byte for byte.
 *  - Battery 0x08: valid+present only (invalid/absent skipped), current_valid /
 *    consumption_valid gating, negative/NaN/Inf/overflow clamping, exact CRC8;
 *  - Attitude 0x1E: ATTITUDE_VALID only, pitch/roll/yaw int16 BE 0.0001 rad,
 *    clamping, non-finite -> 0, exact CRC8;
 *  - Flight Mode 0x21: FS, DISARM, ANGLE, ACRO, HORIZON, exact CRC8;
 *  - 100 ms round-robin scheduler and gating (crsf_telemetry 0, unbound UART,
 *    invalid TX pin, stale RX, bench motor test, manual gyro calibration);
 *  - short writes count as telemetry_tx_errors; crsf_telemetry_reset (rx_init on
 *    receiver UART change) clears timer, slot and counters.
 * Host evidence only; not flight-qualified.
 */
#include "drivers/crsf_telemetry.h"
#include "drivers/crsf.h"
#include "drivers/rx.h"
#include "drivers/power.h"
#include "flight/attitude.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "flight/config.h"
#include "board/board.h"
#include "hal/hal.h"
#include "drivers/rx_internal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)

/* ---- stubs ---- */
static uint32_t now_ms;
static board_t board;
static bool bound=true, fresh=true, bench=false, cal=false, short_write=false;
static power_state_t pw;
static power_config_t pc;
static attitude_state_t att=ATTITUDE_VALID;
static float att_deg[3];
static arm_state_t arm=ARM_DISARMED;
static bool fs_active=false;
static failsafe_stage_t fs_stage=FAILSAFE_STAGE_IDLE;
static const char *eff="angle";
static uint8_t tx[64][CRSF_TELEM_MAX_FRAME];
static size_t tx_len[64];
static unsigned tx_n;

uint32_t hal_millis(void){return now_ms;}
const board_t *board_get(void){return &board;}
void failsafe_note_rx_frame(uint32_t t){(void)t;}
bool bench_motor_active(void){return bench;}
bool gyro_manual_calibration_active(void){return cal;}
const power_state_t *power_state(void){return &pw;}
const power_config_t *power_config(void){return &pc;}
attitude_state_t attitude_state(void){return att;}
const float *attitude_degrees(void){return att_deg;}
arm_state_t arming_state(void){return arm;}
bool failsafe_active(void){return fs_active;}
failsafe_stage_t failsafe_stage(void){return fs_stage;}
const char *control_effective_name(void){return eff;}
bool board_pins_live(void){return bound;}
static struct hal_uart { unsigned x; } uart;
hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *c){(void)c;return bound?&uart:NULL;}
size_t hal_uart_read(hal_uart_t *u,uint8_t *b,size_t n){(void)u;(void)b;(void)n;return 0;}
size_t hal_uart_write(hal_uart_t *u,const uint8_t *buf,size_t len){
 if(tx_n<64){memcpy(tx[tx_n],buf,len);tx_len[tx_n]=len;tx_n++;}
 return short_write?(len?len-1:0):len;
}

static void defaults(void){
 bound=true;fresh=true;bench=false;cal=false;short_write=false;
 board.tx_pin=HAL_PIN_PACK(0,1);
 pw=(power_state_t){.valid=true,.present=true,.current_valid=true,.consumption_valid=true,.voltage=16.8f,.amps=12.3f,.consumed_mah=500.f};
 memset(&pc,0,sizeof pc);pc.capacity_mah=2000;
 att=ATTITUDE_VALID;att_deg[0]=att_deg[1]=att_deg[2]=0.f;
 arm=ARM_DISARMED;fs_active=false;fs_stage=FAILSAFE_STAGE_IDLE;eff="angle";
 (void)config_crsf_telemetry_set(1u);
 board.rx_uart=6;board.rx_pin=HAL_PIN_PACK(0,2);
 rx_init(); /* opens the (stub) UART when bound; resets telemetry */
 tx_n=0;
}
/* Advance to the next scheduler tick and poll. */
static void feed(void){ if(fresh){ const float ch[16]={0,0,0,0.5f,0,0,0,0,0,0,0,0,0,0,0,0}; rx_stub_set_channels(ch,16,true);} }
/* Index of the most recent Flight Mode frame, or 999 if none. */
static unsigned last_fm(void){for(unsigned i=tx_n;i>0;i--)if(tx[i-1][2]==0x21)return i-1;return 999;}
static void tick(void){now_ms+=CRSF_TELEM_TICK_MS;feed();crsf_telemetry_poll();}

static uint8_t ref_crc(const uint8_t *d,size_t n){uint8_t c=0;for(size_t i=0;i<n;i++){c^=d[i];for(int b=0;b<8;b++)c=(c&0x80)?(uint8_t)((c<<1)^0xD5):(uint8_t)(c<<1);}return c;}
static bool frame_ok(unsigned i,uint8_t type,size_t total){
 if(i>=tx_n)return false;
 const uint8_t *f=tx[i];
 return tx_len[i]==total&&f[0]==0xC8&&f[1]==total-2&&f[2]==type&&f[total-1]==ref_crc(f+2,total-3)&&f[total-1]==crsf_crc8(f+2,total-3);
}
static uint16_t be16(const uint8_t *p){return (uint16_t)((p[0]<<8)|p[1]);}
static int16_t sbe16(const uint8_t *p){return (int16_t)be16(p);}

int main(void){
 config_init();config_crsf_telemetry_defaults();
 CHECK(config_crsf_telemetry(),"default enabled");

 /* Framing. */
 {uint8_t out[16];const uint8_t pl[3]={'F','S',0};
  CHECK(crsf_telemetry_frame(0x21,pl,3,out,sizeof out)==7&&out[0]==0xC8&&out[1]==5&&out[2]==0x21&&out[6]==ref_crc(out+2,4),"frame FS");
  CHECK(crsf_telemetry_frame(0x21,pl,3,out,6)==0,"frame too small");}

 /* Battery payload. */
 {uint8_t p[8];power_state_t s={.valid=true,.present=true,.current_valid=true,.consumption_valid=true,.voltage=16.8f,.amps=12.34f,.consumed_mah=499.6f};
  CHECK(crsf_telemetry_battery_payload(&s,2000,p),"battery ok");
  CHECK(be16(p)==168&&be16(p+2)==123&&((p[4]<<16)|(p[5]<<8)|p[6])==500&&p[7]==75,"battery values %u %u %u %u",be16(p),be16(p+2),(p[4]<<16)|(p[5]<<8)|p[6],p[7]);
  s.valid=false;CHECK(!crsf_telemetry_battery_payload(&s,2000,p),"invalid skipped");s.valid=true;
  s.present=false;CHECK(!crsf_telemetry_battery_payload(&s,2000,p),"absent skipped");s.present=true;
  s.current_valid=false;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&be16(p+2)==0,"current invalid -> 0");s.current_valid=true;
  s.consumption_valid=false;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&p[4]==0&&p[5]==0&&p[6]==0&&p[7]==0&&be16(p)==168,"consumption invalid -> 0");s.consumption_valid=true;
  CHECK(crsf_telemetry_battery_payload(&s,0,p)&&p[7]==0&&p[6]==244,"capacity 0 -> remaining 0");
  s.voltage=-3.f;s.amps=-1.f;s.consumed_mah=-5.f;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&be16(p)==0&&be16(p+2)==0&&p[6]==0&&p[7]==100,"negative clamped");
  s.voltage=NAN;s.amps=NAN;s.consumed_mah=NAN;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&be16(p)==0&&be16(p+2)==0&&p[6]==0,"NaN -> 0");
  s.voltage=INFINITY;s.amps=INFINITY;s.consumed_mah=INFINITY;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&be16(p)==65535&&be16(p+2)==65535&&p[4]==0xFF&&p[5]==0xFF&&p[6]==0xFF&&p[7]==0,"Inf saturated");
  s.voltage=1e9f;s.amps=7000.f;s.consumed_mah=2e7f;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&be16(p)==65535&&be16(p+2)==65535&&p[4]==0xFF&&p[5]==0xFF&&p[6]==0xFF,"overflow saturated");
  s.voltage=16.8f;s.amps=1.f;s.consumed_mah=2500.f;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&p[7]==0,"over-consumed -> 0 pct");
  s.consumed_mah=0.f;CHECK(crsf_telemetry_battery_payload(&s,2000,p)&&p[7]==100,"full -> 100 pct");
 }

 /* Attitude payload: pitch, roll, yaw. */
 {uint8_t p[6];const float d[3]={90.f,-45.f,180.f};crsf_telemetry_attitude_payload(d,p);
  CHECK(sbe16(p)==-7854&&sbe16(p+2)==15708&&sbe16(p+4)==31416,"attitude order/scale %d %d %d",sbe16(p),sbe16(p+2),sbe16(p+4));
  const float e[3]={300.f,-300.f,0.f};crsf_telemetry_attitude_payload(e,p);
  CHECK(sbe16(p+2)==32767&&sbe16(p)==-32768,"attitude clamped %d %d",sbe16(p+2),sbe16(p));
  const float n[3]={NAN,INFINITY,5.f};crsf_telemetry_attitude_payload(n,p);
  CHECK(sbe16(p+2)==0&&sbe16(p)==0&&sbe16(p+4)==873,"attitude non-finite -> 0");
 }

 /* Scheduler: round robin battery, attitude, flight mode, one per 100 ms. */
 defaults();att_deg[0]=10.f;att_deg[1]=-5.f;att_deg[2]=45.f;
 feed();crsf_telemetry_poll(); /* first poll sends immediately */
 CHECK(tx_n==1&&frame_ok(0,0x08,12),"slot 0 battery frame");
 crsf_telemetry_poll();CHECK(tx_n==1,"no second frame inside 100 ms");
 now_ms+=99;crsf_telemetry_poll();CHECK(tx_n==1,"99 ms: still one");
 now_ms+=1;crsf_telemetry_poll();CHECK(tx_n==2&&frame_ok(1,0x1E,10),"slot 1 attitude frame");
 CHECK(sbe16(tx[1]+3)==-873&&sbe16(tx[1]+5)==1745&&sbe16(tx[1]+7)==7854,"attitude values %d %d %d",sbe16(tx[1]+3),sbe16(tx[1]+5),sbe16(tx[1]+7));
 tick();CHECK(tx_n==3&&frame_ok(2,0x21,11)&&!memcmp(tx[2]+3,"DISARM\0",7),"slot 2 DISARM");
 tick();CHECK(tx_n==4&&frame_ok(3,0x08,12),"round robin back to battery");
 CHECK(crsf_telemetry_tx_frames()==4&&crsf_telemetry_tx_errors()==0,"counters %u %u",(unsigned)crsf_telemetry_tx_frames(),(unsigned)crsf_telemetry_tx_errors());

 /* Flight mode strings. */
 arm=ARM_ARMED;eff="angle";tick();tick();tick();CHECK(frame_ok(last_fm(),0x21,10)&&!memcmp(tx[last_fm()]+3,"ANGLE\0",6),"ANGLE");
 eff="acro";tick();tick();tick();CHECK(frame_ok(last_fm(),0x21,9)&&!memcmp(tx[last_fm()]+3,"ACRO\0",5),"ACRO");
 eff="horizon";tick();tick();tick();CHECK(frame_ok(last_fm(),0x21,12)&&!memcmp(tx[last_fm()]+3,"HORIZON\0",8),"HORIZON");
 fs_active=true;tick();tick();tick();CHECK(frame_ok(last_fm(),0x21,7)&&!memcmp(tx[last_fm()]+3,"FS\0",3),"FS active");
 fs_active=false;fs_stage=FAILSAFE_STAGE_HOLD;tick();tick();tick();CHECK(frame_ok(last_fm(),0x21,7)&&!memcmp(tx[last_fm()]+3,"FS\0",3),"FS staged");
 fs_stage=FAILSAFE_STAGE_IDLE;arm=ARM_DISARMED;

 /* Skipped slots: battery absent, attitude invalid. */
 defaults();pw.present=false;att=ATTITUDE_RECOVERING;
 feed();crsf_telemetry_poll();tick();tick();
 CHECK(tx_n==1&&frame_ok(0,0x21,11),"absent battery + invalid attitude skipped, got %u",tx_n);
 pw.present=true;pw.valid=false;tick();CHECK(tx_n==1,"invalid battery skipped");

 /* Gating. */
 #define GATE(setup_,msg) do{defaults();setup_;feed();crsf_telemetry_poll();tick();tick();tick();CHECK(tx_n==0&&crsf_telemetry_tx_frames()==0,msg " (sent %u)",tx_n);}while(0)
 GATE((void)config_crsf_telemetry_set(0u),"crsf_telemetry 0");
 GATE(bound=false;rx_init();tx_n=0,"unbound UART");
 GATE(board.tx_pin=HAL_PIN_INVALID,"invalid TX pin");
 GATE(fresh=false,"stale RX");
 GATE(bench=true,"bench motor test");
 GATE(cal=true,"manual gyro calibration");

 /* Short writes are errors. */
 defaults();short_write=true;feed();crsf_telemetry_poll();tick();
 CHECK(tx_n==2&&crsf_telemetry_tx_frames()==0&&crsf_telemetry_tx_errors()==2,"short write -> errors %u/%u",(unsigned)crsf_telemetry_tx_frames(),(unsigned)crsf_telemetry_tx_errors());

 /* Reset (rx_init after a receiver UART change): counters, slot and timer. */
 defaults();feed();crsf_telemetry_poll();tick();CHECK(crsf_telemetry_tx_frames()==2,"two frames");
 crsf_telemetry_reset();
 CHECK(crsf_telemetry_tx_frames()==0&&crsf_telemetry_tx_errors()==0,"reset counters");
 tx_n=0;feed();crsf_telemetry_poll();CHECK(tx_n==1&&frame_ok(0,0x08,12),"reset restarts at slot 0 immediately");

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N9 CRSF telemetry runtime: 0x08/0x1E/0x21 framing + CRC8, clamping, 100 ms round robin, gating, error counter, reset");
 return 0;
}
