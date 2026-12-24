/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N8 DShot beacon runtime: real beacon.c + dshot.c + config.c with stubbed
 * arming / bench / RX / clock.
 *  - beacon packet encoding: command 1..5, telemetry bit set, normal CRC (uni)
 *    and inverted CRC nibble (bidir);
 *  - `beacon test` refusals: invalid tone, armed, motor test, disabled (tone 0),
 *    cooldown (<1000 ms); one beacon frame on the next dshot_write, recorded;
 *  - armed / bench motor test cancels a queued beacon and resumes normal frames;
 *  - RX_LOST: only after an RX link was seen since boot, only while disarmed and
 *    without motor test, ~1200 ms cadence, stops when the link returns.
 */
#include <stdio.h>
#include <string.h>
#include "drivers/beacon.h"
#include "drivers/dshot.h"
#include "drivers/rx.h"
#include "flight/arming.h"
#include "flight/config.h"
#include "board/board.h"
#include "hal/hal.h"

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)

static uint32_t g_now;
static arm_state_t g_arm=ARM_DISARMED;
static bool g_bench,g_fresh,g_bidir;
static uint32_t g_age=UINT32_MAX;

uint32_t hal_millis(void){return g_now;}
arm_state_t arming_state(void){return g_arm;}
void arming_disarm(void){g_arm=ARM_DISARMED;}
bool bench_motor_active(void){return g_bench;}
bool rx_frame_fresh(void){return g_fresh;}
uint32_t rx_frame_age_ms(void){return g_fresh?0u:g_age;}
bool dshot_bidir_enabled(void){return g_bidir;}
void dshot_telem_arm_listen(unsigned motor){(void)motor;}
void dshot_telem_arm_listen_all(void){}
void dshot_telem_poll_all(void){}
bool hal_tim_dma_set_bit_rate(uint32_t hz){(void)hz;return true;}
void hal_gpio_init(hal_pin_t p,hal_gpio_mode_t m){(void)p;(void)m;}
void hal_gpio_write(hal_pin_t p,bool v){(void)p;(void)v;}
const board_t *board_get(void){return NULL;}
bool board_pins_live(void){return false;}
bool board_mmio_permitted(void){return false;}
hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *cfg){(void)cfg;return NULL;}
bool hal_tim_dma_start_burst(hal_tim_dma_t *t,const uint16_t *w,size_t n){(void)t;(void)w;(void)n;return true;}

/* Independent reference encode (public DShot framing). */
static uint16_t ref_packet(unsigned v11,bool telem,bool bidir){
 uint16_t v=(uint16_t)((v11<<1)|(telem?1u:0u));
 uint16_t crc=(uint16_t)((v^(v>>4)^(v>>8))&0xFu);
 if(bidir)crc^=0xFu;
 return (uint16_t)((v<<4)|crc);
}
static void frame(void){const float z[4]={0,0,0,0};beacon_tick(g_now);dshot_write(z);}
static bool all_packets(uint16_t p){for(unsigned i=0;i<4;i++)if(dshot_last_packet(i)!=p)return false;return true;}
static void advance(uint32_t ms){g_now+=ms;}

int main(void){
 config_init();config_beacon_defaults();dshot_init();
 /* Encoding. */
 for(unsigned t=1;t<=5;t++){
  CHECK(dshot_encode_beacon(t,false)==ref_packet(t,true,false),"uni beacon %u: %04x",t,dshot_encode_beacon(t,false));
  CHECK(dshot_encode_beacon(t,true)==ref_packet(t,true,true),"bidir beacon %u: %04x",t,dshot_encode_beacon(t,true));
  CHECK((dshot_encode_beacon(t,false)&0x10u)!=0u,"telem bit set %u",t);
  CHECK(((dshot_encode_beacon(t,false)>>5)&0x7FFu)==t,"command bits %u",t);
 }
 CHECK(dshot_encode_beacon(1,false)==0x0033u,"beacon1 uni packet %04x",dshot_encode_beacon(1,false));
 CHECK(dshot_encode_beacon(1,true)==0x003Cu,"beacon1 bidir packet %04x",dshot_encode_beacon(1,true));
 CHECK(dshot_encode_beacon(0,false)==ref_packet(0,true,false)&&dshot_encode_beacon(6,true)==ref_packet(0,true,true),"out of range -> 0");
 /* Normal disarmed frames unchanged: DShot 0. */
 frame();CHECK(all_packets(ref_packet(0,false,false)),"disarmed idle packet %04x",dshot_last_packet(0));

 /* Manual test refusals. */
 CHECK(beacon_test(6)==BEACON_ERR_INVALID_TONE,"tone 6");
 CHECK(beacon_test(0)==BEACON_ERR_DISABLED,"default tone 0 disabled");
 CHECK(config_beacon_set("dshot_beacon_tone",3.f),"set tone 3");
 g_arm=ARM_ARMED;CHECK(beacon_test(2)==BEACON_ERR_ARMED&&beacon_test(0)==BEACON_ERR_ARMED,"armed refusal");g_arm=ARM_DISARMED;
 g_bench=true;CHECK(beacon_test(2)==BEACON_ERR_MOTOR_TEST,"bench refusal");g_bench=false;
 CHECK(beacon_test(0)==BEACON_OK,"configured tone accepted");
 CHECK(beacon_test(1)==BEACON_ERR_COOLDOWN,"queued request counts as cooldown");
 frame();
 CHECK(all_packets(dshot_encode_beacon(3,false)),"beacon frame tone 3 %04x",dshot_last_packet(0));
 CHECK(beacon_emit_count()==1&&beacon_last_tone()==3&&beacon_last_packet()==dshot_encode_beacon(3,false),"recorded");
 frame();CHECK(all_packets(ref_packet(0,false,false)),"next frame normal again");
 advance(999);CHECK(beacon_test(1)==BEACON_ERR_COOLDOWN,"cooldown 999 ms");
 advance(1);CHECK(beacon_test(1)==BEACON_OK,"after 1000 ms ok");
 g_bidir=true;frame();
 CHECK(all_packets(dshot_encode_beacon(1,true)),"bidir beacon frame %04x",dshot_last_packet(0));
 g_bidir=false;
 frame();CHECK(all_packets(ref_packet(0,false,false)),"normal");

 /* Armed cancels a queued beacon. */
 advance(1000);CHECK(beacon_test(4)==BEACON_OK,"queue 4");
 g_arm=ARM_ARMED;frame();
 CHECK(beacon_emit_count()==2,"armed cancelled queued beacon");
 for(unsigned i=0;i<4;i++)CHECK(dshot_last_packet(i)!=dshot_encode_beacon(4,false),"armed frame not beacon");
 g_arm=ARM_DISARMED;frame();CHECK(all_packets(ref_packet(0,false,false))&&beacon_emit_count()==2,"cancelled beacon not replayed");
 /* Bench motor test cancels a queued beacon. */
 advance(1000);CHECK(beacon_test(4)==BEACON_OK,"queue 4 again");
 g_bench=true;frame();CHECK(beacon_emit_count()==2,"bench cancelled queued beacon");g_bench=false;
 frame();CHECK(beacon_emit_count()==2,"not replayed");

 /* RX_LOST: nothing seen since boot -> never chirps (USB-only bench). */
 CHECK(config_beacon_set("dshot_beacon_rx_lost",1.f),"rx_lost on");
 advance(5000);
 for(unsigned k=0;k<50;k++){advance(100);frame();}
 CHECK(beacon_emit_count()==2&&!beacon_rx_seen_since_boot(),"no RX ever seen: no RX_LOST beacon");
 /* Link seen, still fresh: no beacon. */
 g_fresh=true;for(unsigned k=0;k<20;k++){advance(100);frame();}
 CHECK(beacon_emit_count()==2&&beacon_rx_seen_since_boot(),"fresh link: no beacon");
 /* Link lost while disarmed: periodic ~1200 ms. */
 g_fresh=false;g_age=300;
 uint32_t times[8];unsigned n=0;uint32_t before=beacon_emit_count();
 for(unsigned k=0;k<1000&&n<5;k++){advance(10);uint32_t c=beacon_emit_count();frame();if(beacon_emit_count()!=c){times[n++]=g_now;CHECK(all_packets(dshot_encode_beacon(3,false)),"rx lost beacon tone 3");}}
 CHECK(n==5,"rx lost beacons %u (before %u)",n,(unsigned)before);
 for(unsigned i=1;i<n;i++)CHECK(times[i]-times[i-1]>=1200u&&times[i]-times[i-1]<=1220u,"cadence %u",times[i]-times[i-1]);
 /* Armed: suppressed. */
 g_arm=ARM_ARMED;before=beacon_emit_count();for(unsigned k=0;k<300;k++){advance(10);frame();}
 CHECK(beacon_emit_count()==before,"armed suppresses RX_LOST");g_arm=ARM_DISARMED;
 /* Bench: suppressed. */
 g_bench=true;before=beacon_emit_count();for(unsigned k=0;k<300;k++){advance(10);frame();}
 CHECK(beacon_emit_count()==before,"bench suppresses RX_LOST");g_bench=false;
 /* rx_init (receiver re-init) clears the age, but seen-since-boot stays latched. */
 g_age=UINT32_MAX;before=beacon_emit_count();for(unsigned k=0;k<300;k++){advance(10);frame();}
 CHECK(beacon_emit_count()>before,"latched seen survives rx re-init");
 /* Link returns: stops. */
 g_fresh=true;frame();before=beacon_emit_count();for(unsigned k=0;k<300;k++){advance(10);frame();}
 CHECK(beacon_emit_count()==before,"link back: RX_LOST stops");
 /* rx_lost disabled: no periodic beacon. */
 g_fresh=false;g_age=300;CHECK(config_beacon_set("dshot_beacon_rx_lost",0.f),"rx_lost off");
 before=beacon_emit_count();for(unsigned k=0;k<300;k++){advance(10);frame();}
 CHECK(beacon_emit_count()==before,"rx_lost disabled");
 /* tone 0 disables RX_LOST. */
 CHECK(config_beacon_set("dshot_beacon_rx_lost",1.f)&&config_beacon_set("dshot_beacon_tone",0.f),"tone off");
 before=beacon_emit_count();for(unsigned k=0;k<300;k++){advance(10);frame();}
 CHECK(beacon_emit_count()==before,"tone 0 disables RX_LOST");

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS N8 DShot beacon runtime: encoding uni/bidir, beacon test refusals + cooldown, one beacon frame recorded, armed/bench cancel, RX_LOST only after seen link, disarmed, ~1200 ms cadence");
 return 0;
}
