/* SPDX-License-Identifier: Apache-2.0
 * Settings schema 14 (N3), 1024 bytes, append-only over schema 13.
 * Bytes 0..255 are the schema 13 layout, byte for byte and validated the same way:
 * Rates0..35; PID36..71; UART72; map/mode-count/source/mode76..79;
 * mode rows80..111; accel/calibration112..143; power144..171; DShot172;
 * idle176/180; LPF184/188; loop192; notches196..211; RPM212..227;
 * direction228; mounting232..243; calibration-frame244..255.
 * Extension: 256 = layout_bytes (LE32): how many leading payload bytes the
 * writer's layout defines (N3 writes 260). Later settings (N4..N9) append at the
 * current layout_bytes and raise it; bytes from layout_bytes to 1023 must be zero.
 * Loading a shorter layout fills the missing fields from defaults; a longer one
 * (written by newer firmware) is refused as newer_settings and never overwritten.
 * Migration 13->14: a schema 13 record keeps every byte 0..255; layout_bytes and
 * any new fields come from defaults. The schema 13 record stays in flash until
 * the next save writes schema 14 to the other slot.
 */
#include "drivers/persist.h"
#include "drivers/power.h"
#include "drivers/dshot.h"
#include "drivers/config_store.h"
#include "flight/config.h"
#include "flight/mode_range.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "drivers/gyro.h"
#include "drivers/crsf.h"
#include "drivers/rx.h"
#include "sched/tasks.h"
#include "board/board.h"
#include "board/measurement_frame.h"
#include "sched/loop_rate_setting.h"
#include <string.h>
#include <math.h>
#include <float.h>

#define BASE_BYTES 112u
#define PAYLOAD_BYTES CONFIG_STORE_PAYLOAD_BYTES
#define MOTOR_DIRECTION_OFFSET 228u
#define V13_BYTES CONFIG_STORE_PAYLOAD_BYTES_V13
#define LAYOUT_OFFSET 256u
/* Bytes this firmware's layout defines. Each appended setting raises this. */
#define LAYOUT_BYTES 700u
/* Bytes the pre-N6 base mode rows occupy: modes 0..3 at 80..111, p[77] == 4. */
#define BASE_MODE_COUNT 4u
/* N4 failsafe settings, appended after the N3 layout (260). */
#define FS_PROCEDURE_OFFSET 260u
#define FS_DELAY_OFFSET 264u
#define FS_OFF_DELAY_OFFSET 268u
#define FS_THROTTLE_OFFSET 272u
_Static_assert(FS_PROCEDURE_OFFSET==260u&&FS_THROTTLE_OFFSET+4u==276u,"N4 appends 4 x 4 bytes: 260 -> 276");
/* N8 DShot beacon settings, appended after the N4 layout (276). */
#define BEACON_TONE_OFFSET 276u
#define BEACON_RX_LOST_OFFSET 280u
#define BEACON_RX_SET_OFFSET 284u
_Static_assert(BEACON_TONE_OFFSET==276u&&BEACON_RX_SET_OFFSET+4u==288u,"N8 appends 3 x 4 bytes: 276 -> 288");
/* N6 radio-switch modes 4..7 (BEEPER, PREARM, AIRMODE, FAILSAFE), appended after
 * the N8 layout (288). Bytes 80..111 and p[77] == 4 keep the pre-N6 geometry. */
#define AUX_MODES_OFFSET 288u
#define N8_LAYOUT_BYTES 288u
#define N6_LAYOUT_BYTES 320u
_Static_assert(AUX_MODES_OFFSET==N8_LAYOUT_BYTES&&AUX_MODES_OFFSET+4u*8u==N6_LAYOUT_BYTES,"N6 appends 4 x 8 bytes: 288 -> 320");
/* N7 Angle/Horizon tuning, appended after the N6 layout (320): 4 x float32 LE at 320..335. */
#define LEVEL_LIMIT_OFFSET 320u
#define LEVEL_STRENGTH_OFFSET 324u
#define LEVEL_MAX_RATE_OFFSET 328u
#define LEVEL_HORIZON_OFFSET 332u
#define N7_LAYOUT_BYTES 336u
_Static_assert(LEVEL_LIMIT_OFFSET==N6_LAYOUT_BYTES&&LEVEL_HORIZON_OFFSET+4u==N7_LAYOUT_BYTES,"N7 appends 4 x 4 bytes: 320 -> 336");
/* N9 CRSF telemetry enable, appended after the N7 layout (336): uint8 at 336, zero pad 337..339. */
#define CRSF_TELEMETRY_OFFSET 336u
_Static_assert(CRSF_TELEMETRY_OFFSET==N7_LAYOUT_BYTES&&CRSF_TELEMETRY_OFFSET+4u==340u,"N9 appends 1 byte + 3 pad: 336 -> 340");
/* N12 PID extras, appended after the N9 layout (340): 3 x float32 LE pid_roll_f/pid_pitch_f/pid_yaw_f
 * at 340..351, uint8 tpa_rate (0..75) at 352, tpa_breakpoint (20..95) at 353, iterm_relax (0|1) at 354,
 * iterm_relax_cutoff_hz (5..50) at 355. */
#define PID_EXTRAS_F_OFFSET 340u
#define TPA_RATE_OFFSET 352u
#define TPA_BREAKPOINT_OFFSET 353u
#define ITERM_RELAX_OFFSET 354u
#define ITERM_RELAX_CUTOFF_OFFSET 355u
#define N9_LAYOUT_BYTES 340u
#define N12_LAYOUT_BYTES 356u
_Static_assert(PID_EXTRAS_F_OFFSET==N9_LAYOUT_BYTES&&ITERM_RELAX_CUTOFF_OFFSET+1u==N12_LAYOUT_BYTES,"N12 appends 3 x 4 bytes + 4 bytes: 340 -> 356");
/* P2 PID and rate profiles, appended after the N12 layout (356). The pre-P2 offsets
 * (rates 0..35, PID 36..71, dterm_lpf_hz 188, PID extras 340..355) are PROFILE 1, so a
 * pre-P2 record already is profile 1 and nothing is stored twice.
 *   356 uint8 pid_profile (1..3), 357 uint8 rate_profile (1..3), 358..359 zero
 *   360 PID profile 2, 416 PID profile 3 (56 bytes each): 9 x float32 P/I/D in the
 *       36..71 order, float32 dterm_lpf_hz, then the 16 PID extras bytes as at 340..355
 *   472 rate profile 2, 508 rate profile 3 (36 bytes each): as at 0..35 */
#define PID_PROFILE_OFFSET 356u
#define RATE_PROFILE_OFFSET 357u
#define PID_PROFILES_OFFSET 360u
#define PID_PROFILE_BYTES 56u
#define RATE_PROFILES_OFFSET 472u
#define RATE_PROFILE_BYTES 36u
_Static_assert(PID_PROFILE_OFFSET==N12_LAYOUT_BYTES&&PID_PROFILES_OFFSET==N12_LAYOUT_BYTES+4u,"P2 selectors: 356 -> 360");
_Static_assert(PID_PROFILES_OFFSET+(CONFIG_PROFILE_COUNT-1u)*PID_PROFILE_BYTES==RATE_PROFILES_OFFSET,"P2 PID profiles 2 and 3: 360 -> 472");
#define P2_LAYOUT_BYTES 544u
_Static_assert(RATE_PROFILES_OFFSET+(CONFIG_PROFILE_COUNT-1u)*RATE_PROFILE_BYTES==P2_LAYOUT_BYTES,"P2 rate profiles 2 and 3: 472 -> 544");
/* P3 Anti-Gravity and D-Min, appended after the P2 layout (544): one 28-byte block per PID
 * profile (profile 1 at 544, 2 at 572, 3 at 600), 7 x float32 LE in
 * config_antigravity_dmin_key_name order: antigravity_gain, antigravity_cutoff_hz, d_min_roll,
 * d_min_pitch, d_min_yaw, d_min_gain, d_min_advance (whole numbers stored as float32). */
#define AGD_OFFSET 544u
#define AGD_PROFILE_BYTES 28u
_Static_assert(AGD_OFFSET==P2_LAYOUT_BYTES&&AGD_OFFSET+CONFIG_PROFILE_COUNT*AGD_PROFILE_BYTES==628u,"P3 appends 3 x 7 x 4 bytes: 544 -> 628");
#define P3_LAYOUT_BYTES 628u
/* P4 throttle shaping and limit, appended after the P3 layout (628): one 20-byte block per RATE
 * profile (profile 1 at 628, 2 at 648, 3 at 668), 5 x float32 LE in
 * config_throttle_shaping_key_name order: throttle_mid, throttle_expo, throttle_limit_type
 * (0 off, 1 scale, 2 clip), throttle_limit_percent, throttle_boost. */
#define TS_OFFSET 628u
#define TS_PROFILE_BYTES 20u
_Static_assert(TS_OFFSET==P3_LAYOUT_BYTES&&TS_OFFSET+CONFIG_PROFILE_COUNT*TS_PROFILE_BYTES==688u,"P4 appends 3 x 5 x 4 bytes: 628 -> 688");
#define P4_LAYOUT_BYTES 688u
/* P5 motor output limit, appended after the P4 layout (688): one float32 LE per PID profile
 * (profile 1 at 688, 2 at 692, 3 at 696), whole percent 25..100. */
#define MOL_OFFSET 688u
#define MOL_PROFILE_BYTES 4u
_Static_assert(MOL_OFFSET==P4_LAYOUT_BYTES&&MOL_OFFSET+CONFIG_PROFILE_COUNT*MOL_PROFILE_BYTES==LAYOUT_BYTES,"P5 appends 3 x 4 bytes: 688 -> 700");
_Static_assert(CONFIG_RATE_PROFILE_KEY_COUNT==9u+CONFIG_THROTTLE_SHAPING_COUNT,"P4 rate profile contents");
_Static_assert(CONFIG_PID_PROFILE_KEY_COUNT==17u+CONFIG_ANTIGRAVITY_DMIN_COUNT+1u,"P5 profile contents");

_Static_assert(LAYOUT_OFFSET==V13_BYTES,"schema 14 extension starts right after the schema 13 bytes");
_Static_assert(LAYOUT_BYTES<=PAYLOAD_BYTES&&LAYOUT_BYTES%4u==0u,"layout must fit the schema 14 payload");
_Static_assert(MODE_COUNT == 8, "N6 mode model: 4 base modes at 80..111 plus 4 AUX modes at 288..319");
_Static_assert(sizeof(float)==4 && FLT_RADIX==2 && FLT_MANT_DIG==24, "binary32 config required");
static const char *keys[18]={"rate_max_roll","rate_max_pitch","rate_max_yaw","rate_center_roll","rate_center_pitch","rate_center_yaw","rate_expo_roll","rate_expo_pitch","rate_expo_yaw","pid_roll_p","pid_roll_i","pid_roll_d","pid_pitch_p","pid_pitch_i","pid_pitch_d","pid_yaw_p","pid_yaw_i","pid_yaw_d"};
static uint8_t saved[PAYLOAD_BYTES];
static bool have_saved,load_error,newer_layout;
static bool px_target(void){
 return board_frame3_tag(board_get()) != 0u;
}
static bool px_save_allowed;
static uint32_t stored_schema;
static const char *last_error="none";
static void put32(uint8_t *p,uint32_t v){for(unsigned i=0;i<4;i++)p[i]=(uint8_t)(v>>(i*8));}
static uint32_t get32(const uint8_t *p){uint32_t v=0;for(unsigned i=0;i<4;i++)v|=(uint32_t)p[i]<<(i*8);return v;}
static void put16(uint8_t *p,uint16_t v){p[0]=(uint8_t)v;p[1]=(uint8_t)(v>>8);}
static uint16_t get16(const uint8_t *p){return (uint16_t)(p[0]|((uint16_t)p[1]<<8));}
/* Version the PX storage namespace, including uncalibrated mounts. Old
 * writers check both tags before erase, even if they picked an older slot.
 * Do not change board identity in the CLI or the generated board metadata. */
static uint32_t board_tag(void){
 const board_t *b=board_get();if(!b)return 0;
 const uint32_t tag=board_frame3_tag(b);
 if(tag)return tag;
 const char *name=b->board_id;
 uint32_t h=2166136261u;
 for(const unsigned char *p=(const unsigned char *)name;*p;p++)h=(h^*p)*16777619u;
 return h;
}
static bool valid_uart(uint32_t u){const board_t *b=board_get();if(!b)return false;/* Selectable receiver UARTs are exactly the generated `uarts:` table; a board without a table keeps its fixed receiver UART. */if(board_rx_uart_count()==0u)return u==b->rx_uart;return board_rx_uart_listed(u);}

static bool decode_mode_row(const uint8_t *r,mode_config_t *m){
 if(r[0]>1||r[1]<1||r[1]>12||r[6]||r[7])return false;
 *m=(mode_config_t){r[0]!=0,r[1],get16(r+2),get16(r+4)};
 return m->min_us>=900&&m->max_us<=2100&&m->min_us<m->max_us;
}
static void put_mode_row(uint8_t *r,const mode_config_t *m){r[0]=m->enabled;r[1]=m->aux_channel;put16(r+2,m->min_us);put16(r+4,m->max_us);}
static bool decode(const uint8_t *p,float values[18],mode_config_t modes[MODE_COUNT]){
 for(unsigned i=0;i<18;i++){uint32_t bits=get32(p+i*4);memcpy(&values[i],&bits,4);float v=values[i];
  if(!isfinite(v)||(i<3?(v<10.f||v>2000.f):i<6?(v<0.f||v>2000.f):i<9?(v<0.f||v>1.f):(v<0.f||v>10.f)))return false;
 }
 if(!valid_uart(get32(p+72))||p[76]>1||p[77]!=BASE_MODE_COUNT||p[78]>1||p[79]>(p[77]==4?2:1))return false;
#if !defined(BOBFLIGHT_CONTROL_SOURCE_API)
 if(p[78])return false;
#endif
 if(p[77]==2&&p[78])return false;
 for(unsigned i=80u+p[77]*8u;i<BASE_BYTES;i++)if(p[i])return false;
 for(unsigned i=0;i<BASE_MODE_COUNT;i++){
  if(!decode_mode_row(p+80+i*8,&modes[i]))return false;
 }
 /* N6: modes 4..7 at 288..319 (already defaulted when the stored layout lacked them). */
 for(unsigned i=BASE_MODE_COUNT;i<MODE_COUNT;i++){
  if(!decode_mode_row(p+AUX_MODES_OFFSET+(i-BASE_MODE_COUNT)*8u,&modes[i]))return false;
 }
 return true;
}
static void accel_values(const uint8_t*p,float bias[3],float scale[3]) {
 for(unsigned i=0;i<3;i++){uint32_t b=get32(p+120+i*4),v=get32(p+132+i*4);memcpy(&bias[i],&b,4);memcpy(&scale[i],&v,4);}
}
static bool accel_decode_valid(const uint8_t*p) {
 if(!p[112]){for(unsigned i=113;i<144;i++)if(p[i])return false;return true;}
 if(p[112]!=1||p[113]||p[114]||p[115])return false;
 float b[3],v[3];accel_values(p,b,v);return gyro_accel_restore_valid(b,v,get32(p+116));
}
static float getfloat(const uint8_t *p){uint32_t bits=get32(p);float f;memcpy(&f,&bits,4);return f;}
static void putfloat(uint8_t *p,float f){uint32_t bits;memcpy(&bits,&f,4);put32(p,bits);}
static power_config_t power_decode(const uint8_t *p){return (power_config_t){getfloat(p+144),getfloat(p+148),getfloat(p+152),get32(p+156),getfloat(p+160),getfloat(p+164),get32(p+168)};}
static void power_encode(uint8_t *p,const power_config_t *c,unsigned speed){
 putfloat(p+144,c->voltage_scale);putfloat(p+148,c->current_mv_per_amp);putfloat(p+152,c->current_offset_mv);
 put32(p+156,c->cells);putfloat(p+160,c->warning_cell_v);putfloat(p+164,c->critical_cell_v);put32(p+168,c->capacity_mah);put32(p+172,speed);
}
static bool lpf_hz_valid(float hz){
 if(!isfinite(hz))return false;
 if(hz==0.f)return true;
 return hz>=10.f&&hz<=1000.f;
}
static bool flight_idle_valid(const uint8_t *p){
 /* F4: records saved before F4 may hold min_throttle 0..0.01; they still load
  * (clamped to 0.01 below). Negative, NaN, Inf or > 0.2 stay invalid_settings. */
 float mt=getfloat(p+176);if(!isfinite(mt)||mt<0.f||mt>0.2f)return false;
 if(p[180]>1)return false;
 for(unsigned i=181;i<184;i++)if(p[i])return false;
 if(!lpf_hz_valid(getfloat(p+184))||!lpf_hz_valid(getfloat(p+188)))return false;
 if(loop_rate_setting_unsupported_reason(get32(p+192)))return false;
 if(!config_gyro_notch_pair_valid(getfloat(p+196),getfloat(p+200))||!config_gyro_notch_pair_valid(getfloat(p+204),getfloat(p+208)))return false;
 return true;
}
static bool rpm_valid(const uint8_t *p){
 static const char *const rk[4]={"rpm_filter_harmonics","rpm_filter_min_hz","rpm_filter_q_x100","motor_poles"};
 for(unsigned i=0;i<4;i++)if(!config_rpm_value_valid(rk[i],getfloat(p+212+i*4)))return false;
 return true;
}
static bool motor_direction_valid(const uint8_t *p){
 const uint32_t d=get32(p+MOTOR_DIRECTION_OFFSET);
 if(d!=MOTOR_DIRECTION_PROPS_OUT&&d!=MOTOR_DIRECTION_PROPS_IN)return false;
 for(unsigned axis=0;axis<3;axis++){
  const float mount=getfloat(p+232+4*axis),cal_mount=getfloat(p+244+4*axis);
  if(!config_board_alignment_value_valid(mount)||!config_board_alignment_value_valid(cal_mount))return false;
  /* Extra calibration binding: only this aircraft frame may restore these coefficients. */
  if(p[112]?(cal_mount!=mount):(cal_mount!=0.f))return false;
 }
 return true;
}
static bool extras_valid(const uint8_t *p){power_config_t c=power_decode(p);return power_config_valid(&c)&&(get32(p+172)==300||get32(p+172)==600)&&flight_idle_valid(p)&&rpm_valid(p)&&motor_direction_valid(p);}
/* Schema 14 extension check. Returns NULL when valid, else the last_error token. */
static const char *extension_error(const uint8_t *p){
 uint32_t n=get32(p+LAYOUT_OFFSET);
 if(n<LAYOUT_OFFSET+4u||n>PAYLOAD_BYTES||n%4u)return "invalid_settings";
 for(uint32_t i=n;i<PAYLOAD_BYTES;i++)if(p[i])return "invalid_settings";
 if(n>LAYOUT_BYTES)return "newer_settings";
 return NULL;
}
/* P2: byte offset of PID / rate profile n (2 or 3) and its value i in config_*_profile_key_name order.
 * PID values 0..12 are float32 (P/I/D, dterm_lpf_hz, feedforward), 13..16 uint8. */
static uint32_t pid_profile_at(unsigned n){return PID_PROFILES_OFFSET+(n-2u)*PID_PROFILE_BYTES;}
static uint32_t rate_profile_at(unsigned n){return RATE_PROFILES_OFFSET+(n-2u)*RATE_PROFILE_BYTES;}
static void put_pid_profile_value(uint8_t *p,unsigned n,unsigned i,float v){
 uint8_t *at=p+pid_profile_at(n);
 if(i<13u)putfloat(at+4u*i,v);else at[52u+(i-13u)]=(uint8_t)v;
}
static float pid_profile_value(const uint8_t *p,unsigned n,unsigned i){
 const uint8_t *at=p+pid_profile_at(n);
 return i<13u?getfloat(at+4u*i):(float)at[52u+(i-13u)];
}
/* Fill every field the stored layout lacks from defaults, then claim this layout.
 * Schema 13 (stored layout 256) and every shorter schema 14 layout go through here. */
static void extension_upgrade(uint8_t *p,uint32_t stored_layout){
 /* N4: a layout that ends at or before a field's offset does not carry it. */
 if(stored_layout<=FS_PROCEDURE_OFFSET)put32(p+FS_PROCEDURE_OFFSET,(uint32_t)FAILSAFE_PROCEDURE_DROP);
 if(stored_layout<=FS_DELAY_OFFSET)put32(p+FS_DELAY_OFFSET,0u);
 if(stored_layout<=FS_OFF_DELAY_OFFSET)put32(p+FS_OFF_DELAY_OFFSET,3000u);
 if(stored_layout<=FS_THROTTLE_OFFSET)putfloat(p+FS_THROTTLE_OFFSET,0.35f);
 /* N8: pre-N8 layouts (260, 276) load the beacon defaults 0, 0, 0. */
 if(stored_layout<=BEACON_TONE_OFFSET)put32(p+BEACON_TONE_OFFSET,0u);
 if(stored_layout<=BEACON_RX_LOST_OFFSET)put32(p+BEACON_RX_LOST_OFFSET,0u);
 if(stored_layout<=BEACON_RX_SET_OFFSET)put32(p+BEACON_RX_SET_OFFSET,0u);
 /* N6: pre-N6 layouts (260, 276, 288) and schema 13 load modes 4..7 disabled
  * (0, 1, 1700, 2100). */
 if(stored_layout<=AUX_MODES_OFFSET){
  for(unsigned i=BASE_MODE_COUNT;i<MODE_COUNT;i++){const mode_config_t *d=mode_range_default((mode_id_t)i);if(d)put_mode_row(p+AUX_MODES_OFFSET+(i-BASE_MODE_COUNT)*8u,d);}
 }
 /* N7: pre-N7 layouts (260, 276, 288, 320) and schema 13 load the defaults 25, 4, 200, 10. */
 if(stored_layout<=LEVEL_LIMIT_OFFSET)putfloat(p+LEVEL_LIMIT_OFFSET,CONFIG_ANGLE_LIMIT_DEFAULT_DEG);
 if(stored_layout<=LEVEL_STRENGTH_OFFSET)putfloat(p+LEVEL_STRENGTH_OFFSET,CONFIG_ANGLE_STRENGTH_DEFAULT);
 if(stored_layout<=LEVEL_MAX_RATE_OFFSET)putfloat(p+LEVEL_MAX_RATE_OFFSET,CONFIG_ANGLE_MAX_RATE_DEFAULT_DPS);
 if(stored_layout<=LEVEL_HORIZON_OFFSET)putfloat(p+LEVEL_HORIZON_OFFSET,CONFIG_HORIZON_TRANSITION_DEFAULT_PCT);
 /* N9: pre-N9 layouts (260, 276, 288, 320, 336) and schema 13 load the default 1. */
 if(stored_layout<=CRSF_TELEMETRY_OFFSET){p[CRSF_TELEMETRY_OFFSET]=1u;p[CRSF_TELEMETRY_OFFSET+1u]=0u;p[CRSF_TELEMETRY_OFFSET+2u]=0u;p[CRSF_TELEMETRY_OFFSET+3u]=0u;}
 /* N12: pre-N12 layouts (260, 276, 288, 320, 336, 340) and schema 13 load the defaults 0.0, 0.0, 0.0, 0, 65, 0, 15. */
 if(stored_layout<=PID_EXTRAS_F_OFFSET){
  for(unsigned i=0;i<3;i++){float d=0.f;(void)config_pid_extras_default(config_pid_extras_key_name(i),&d);putfloat(p+PID_EXTRAS_F_OFFSET+4u*i,d);}
  for(unsigned i=3;i<CONFIG_PID_EXTRAS_COUNT;i++){float d=0.f;(void)config_pid_extras_default(config_pid_extras_key_name(i),&d);p[PID_EXTRAS_F_OFFSET+12u+(i-3u)]=(uint8_t)d;}
 }
 /* P2: pre-P2 layouts (260, 276, 288, 320, 336, 340, 356) and schema 13 keep their tune as
  * profile 1, select profiles 1 / 1 and load profiles 2 and 3 with the defaults. */
 if(stored_layout<=PID_PROFILE_OFFSET){
  p[PID_PROFILE_OFFSET]=1u;p[RATE_PROFILE_OFFSET]=1u;p[PID_PROFILE_OFFSET+2u]=0u;p[PID_PROFILE_OFFSET+3u]=0u;
  for(unsigned n=2;n<=CONFIG_PROFILE_COUNT;n++){
   for(unsigned i=0;i<17u;i++){float d=0.f;(void)config_profile_default(config_pid_profile_key_name(i),&d);put_pid_profile_value(p,n,i,d);}
   for(unsigned i=0;i<9u;i++){float d=0.f;(void)config_profile_default(config_rate_profile_key_name(i),&d);putfloat(p+rate_profile_at(n)+4u*i,d);}
  }
 }
 /* P3: pre-P3 layouts (544 and every shorter one) and schema 13 load the P3 defaults
  * 1.0, 5, 0.0, 0.0, 0.0, 37, 20 in all three PID profiles. */
 if(stored_layout<=AGD_OFFSET){
  for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
   for(unsigned i=0;i<CONFIG_ANTIGRAVITY_DMIN_COUNT;i++){float d=0.f;(void)config_antigravity_dmin_default(config_antigravity_dmin_key_name(i),&d);putfloat(p+AGD_OFFSET+(n-1u)*AGD_PROFILE_BYTES+4u*i,d);}
 }
 /* P4: pre-P4 layouts (628 and every shorter one) and schema 13 load the neutral P4 defaults
  * 50, 0, off, 100, 0 in all three rate profiles. */
 if(stored_layout<=TS_OFFSET){
  for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
   for(unsigned i=0;i<CONFIG_THROTTLE_SHAPING_COUNT;i++){float d=0.f;(void)config_throttle_shaping_default(config_throttle_shaping_key_name(i),&d);putfloat(p+TS_OFFSET+(n-1u)*TS_PROFILE_BYTES+4u*i,d);}
 }
 /* P5: pre-P5 layouts (688 and every shorter one) and schema 13 load motor_output_limit 100
  * (no limit) in all three PID profiles. */
 if(stored_layout<=MOL_OFFSET){
  for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++){float d=0.f;(void)config_motor_output_limit_default(&d);putfloat(p+MOL_OFFSET+(n-1u)*MOL_PROFILE_BYTES,d);}
 }
 put32(p+LAYOUT_OFFSET,LAYOUT_BYTES);
}
static void encode_extension(uint8_t *p){
 put32(p+LAYOUT_OFFSET,LAYOUT_BYTES);
 put32(p+FS_PROCEDURE_OFFSET,(uint32_t)config_failsafe_procedure());
 float v=0.f;
 (void)config_failsafe_get("failsafe_delay_ms",&v);put32(p+FS_DELAY_OFFSET,(uint32_t)v);
 (void)config_failsafe_get("failsafe_off_delay_ms",&v);put32(p+FS_OFF_DELAY_OFFSET,(uint32_t)v);
 (void)config_failsafe_get("failsafe_throttle",&v);putfloat(p+FS_THROTTLE_OFFSET,v);
 {static const char *const bk[3]={"dshot_beacon_tone","dshot_beacon_rx_lost","dshot_beacon_rx_set"};
  for(unsigned i=0;i<3;i++){uint32_t b=0u;(void)config_beacon_get(bk[i],&b);put32(p+BEACON_TONE_OFFSET+4u*i,b);}}
 {for(unsigned i=BASE_MODE_COUNT;i<MODE_COUNT;i++){const mode_config_t *m=mode_range_get((mode_id_t)i);if(m)put_mode_row(p+AUX_MODES_OFFSET+(i-BASE_MODE_COUNT)*8u,m);}
}
 {static const char *const lk[4]={"angle_limit_deg","angle_strength","angle_max_rate_dps","horizon_transition_pct"};
  for(unsigned i=0;i<4;i++){float l=0.f;(void)config_level_get(lk[i],&l);putfloat(p+LEVEL_LIMIT_OFFSET+4u*i,l);}}
 p[CRSF_TELEMETRY_OFFSET]=(uint8_t)(config_crsf_telemetry()?1u:0u); /* pad 337..339 stay zero from memset */
 /* Profile 1 whichever profile is active (P2). */
 for(unsigned i=0;i<3;i++){float f=0.f;(void)config_profile_get(1u,config_pid_extras_key_name(i),&f);putfloat(p+PID_EXTRAS_F_OFFSET+4u*i,f);}
 for(unsigned i=3;i<CONFIG_PID_EXTRAS_COUNT;i++){float f=0.f;(void)config_profile_get(1u,config_pid_extras_key_name(i),&f);p[PID_EXTRAS_F_OFFSET+12u+(i-3u)]=(uint8_t)f;}
 p[PID_PROFILE_OFFSET]=(uint8_t)config_pid_profile();p[RATE_PROFILE_OFFSET]=(uint8_t)config_rate_profile(); /* pad 358..359 stay zero from memset */
 for(unsigned n=2;n<=CONFIG_PROFILE_COUNT;n++){
  for(unsigned i=0;i<17u;i++){float f=0.f;(void)config_profile_get(n,config_pid_profile_key_name(i),&f);put_pid_profile_value(p,n,i,f);}
  for(unsigned i=0;i<9u;i++){float f=0.f;(void)config_profile_get(n,config_rate_profile_key_name(i),&f);putfloat(p+rate_profile_at(n)+4u*i,f);}
 }
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
  for(unsigned i=0;i<CONFIG_ANTIGRAVITY_DMIN_COUNT;i++){float f=0.f;(void)config_profile_get(n,config_antigravity_dmin_key_name(i),&f);putfloat(p+AGD_OFFSET+(n-1u)*AGD_PROFILE_BYTES+4u*i,f);}
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
  for(unsigned i=0;i<CONFIG_THROTTLE_SHAPING_COUNT;i++){float f=0.f;(void)config_profile_get(n,config_throttle_shaping_key_name(i),&f);putfloat(p+TS_OFFSET+(n-1u)*TS_PROFILE_BYTES+4u*i,f);}
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++){float f=0.f;(void)config_profile_get(n,"motor_output_limit",&f);putfloat(p+MOL_OFFSET+(n-1u)*MOL_PROFILE_BYTES,f);}
}
/* N4 fields: validated on the upgraded image (missing fields already defaulted). */
static bool failsafe_fields_valid(const uint8_t *p){
 uint32_t proc=get32(p+FS_PROCEDURE_OFFSET);
 if(proc!=(uint32_t)FAILSAFE_PROCEDURE_DROP&&proc!=(uint32_t)FAILSAFE_PROCEDURE_LAND)return false;
 if(get32(p+FS_DELAY_OFFSET)>CONFIG_FAILSAFE_DELAY_MAX_MS||get32(p+FS_OFF_DELAY_OFFSET)>CONFIG_FAILSAFE_OFF_DELAY_MAX_MS)return false;
 return config_failsafe_value_valid("failsafe_throttle",getfloat(p+FS_THROTTLE_OFFSET));
}
/* N8 fields: validated on the upgraded image (missing fields already defaulted). */
static bool beacon_fields_valid(const uint8_t *p){
 return get32(p+BEACON_TONE_OFFSET)<=5u&&get32(p+BEACON_RX_LOST_OFFSET)<=1u&&get32(p+BEACON_RX_SET_OFFSET)<=1u;
}
/* N7 fields: validated on the upgraded image (missing fields already defaulted). */
static bool level_fields_valid(const uint8_t *p){
 static const char *const lk[4]={"angle_limit_deg","angle_strength","angle_max_rate_dps","horizon_transition_pct"};
 for(unsigned i=0;i<4;i++)if(!config_level_value_valid(lk[i],getfloat(p+LEVEL_LIMIT_OFFSET+4u*i)))return false;
 return true;
}
/* N9 field: validated on the upgraded image (missing field already defaulted). */
static bool crsf_telemetry_field_valid(const uint8_t *p){
 return p[CRSF_TELEMETRY_OFFSET]<=1u&&!p[CRSF_TELEMETRY_OFFSET+1u]&&!p[CRSF_TELEMETRY_OFFSET+2u]&&!p[CRSF_TELEMETRY_OFFSET+3u];
}
/* N12 fields: validated on the upgraded image (missing fields already defaulted). */
static bool pid_extras_fields_valid(const uint8_t *p){
 for(unsigned i=0;i<3;i++)if(!config_pid_extras_value_valid(config_pid_extras_key_name(i),getfloat(p+PID_EXTRAS_F_OFFSET+4u*i)))return false;
 for(unsigned i=3;i<CONFIG_PID_EXTRAS_COUNT;i++)if(!config_pid_extras_value_valid(config_pid_extras_key_name(i),(float)p[PID_EXTRAS_F_OFFSET+12u+(i-3u)]))return false;
 return true;
}
/* P2 fields: validated on the upgraded image (missing fields already defaulted). Same domains as profile 1. */
static bool profile_fields_valid(const uint8_t *p){
 if(p[PID_PROFILE_OFFSET]<1u||p[PID_PROFILE_OFFSET]>CONFIG_PROFILE_COUNT||p[RATE_PROFILE_OFFSET]<1u||p[RATE_PROFILE_OFFSET]>CONFIG_PROFILE_COUNT)return false;
 if(p[PID_PROFILE_OFFSET+2u]||p[PID_PROFILE_OFFSET+3u])return false;
 for(unsigned n=2;n<=CONFIG_PROFILE_COUNT;n++){
  for(unsigned i=0;i<9u;i++){const float v=pid_profile_value(p,n,i);if(!isfinite(v)||v<0.f||v>10.f)return false;}
  if(!lpf_hz_valid(pid_profile_value(p,n,9u)))return false;
  for(unsigned i=10u;i<10u+CONFIG_PID_EXTRAS_COUNT;i++)if(!config_pid_extras_value_valid(config_pid_profile_key_name(i),pid_profile_value(p,n,i)))return false;
  for(unsigned i=0;i<9u;i++){
   const float v=getfloat(p+rate_profile_at(n)+4u*i);
   if(!isfinite(v)||(i<3u?(v<10.f||v>2000.f):i<6u?(v<0.f||v>2000.f):(v<0.f||v>1.f)))return false;
  }
 }
 return true;
}
static void restore_pid_extras(const uint8_t *p){
 for(unsigned i=0;i<3;i++)(void)config_profile_set(1u,config_pid_extras_key_name(i),getfloat(p+PID_EXTRAS_F_OFFSET+4u*i));
 for(unsigned i=3;i<CONFIG_PID_EXTRAS_COUNT;i++)(void)config_profile_set(1u,config_pid_extras_key_name(i),(float)p[PID_EXTRAS_F_OFFSET+12u+(i-3u)]);
}
/* P2: profiles 2 and 3, then the stored selectors (profile 1 is already restored). */
static void restore_profiles(const uint8_t *p){
 for(unsigned n=2;n<=CONFIG_PROFILE_COUNT;n++){
  for(unsigned i=0;i<17u;i++)(void)config_profile_set(n,config_pid_profile_key_name(i),pid_profile_value(p,n,i));
  for(unsigned i=0;i<9u;i++)(void)config_profile_set(n,config_rate_profile_key_name(i),getfloat(p+rate_profile_at(n)+4u*i));
 }
 (void)config_pid_profile_select(p[PID_PROFILE_OFFSET]);
 (void)config_rate_profile_select(p[RATE_PROFILE_OFFSET]);
}
/* P3: Anti-Gravity / D-Min of all three PID profiles. */
static void restore_antigravity_dmin(const uint8_t *p){
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
  for(unsigned i=0;i<CONFIG_ANTIGRAVITY_DMIN_COUNT;i++)(void)config_profile_set(n,config_antigravity_dmin_key_name(i),getfloat(p+AGD_OFFSET+(n-1u)*AGD_PROFILE_BYTES+4u*i));
}
static bool antigravity_dmin_fields_valid(const uint8_t *p){
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
  for(unsigned i=0;i<CONFIG_ANTIGRAVITY_DMIN_COUNT;i++)if(!config_antigravity_dmin_value_valid(config_antigravity_dmin_key_name(i),getfloat(p+AGD_OFFSET+(n-1u)*AGD_PROFILE_BYTES+4u*i)))return false;
 return true;
}
/* P4: throttle shaping of all three rate profiles. */
static void restore_throttle_shaping(const uint8_t *p){
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
  for(unsigned i=0;i<CONFIG_THROTTLE_SHAPING_COUNT;i++)(void)config_profile_set(n,config_throttle_shaping_key_name(i),getfloat(p+TS_OFFSET+(n-1u)*TS_PROFILE_BYTES+4u*i));
}
static bool throttle_shaping_fields_valid(const uint8_t *p){
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)
  for(unsigned i=0;i<CONFIG_THROTTLE_SHAPING_COUNT;i++)if(!config_throttle_shaping_value_valid(config_throttle_shaping_key_name(i),getfloat(p+TS_OFFSET+(n-1u)*TS_PROFILE_BYTES+4u*i)))return false;
 return true;
}
/* P5: motor_output_limit of all three PID profiles. */
static void restore_motor_output_limit(const uint8_t *p){
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)(void)config_profile_set(n,"motor_output_limit",getfloat(p+MOL_OFFSET+(n-1u)*MOL_PROFILE_BYTES));
}
static bool motor_output_limit_fields_valid(const uint8_t *p){
 for(unsigned n=1;n<=CONFIG_PROFILE_COUNT;n++)if(!config_motor_output_limit_value_valid(getfloat(p+MOL_OFFSET+(n-1u)*MOL_PROFILE_BYTES)))return false;
 return true;
}
static void restore_crsf_telemetry(const uint8_t *p){(void)config_crsf_telemetry_set(p[CRSF_TELEMETRY_OFFSET]);}
static void restore_level(const uint8_t *p){
 static const char *const lk[4]={"angle_limit_deg","angle_strength","angle_max_rate_dps","horizon_transition_pct"};
 for(unsigned i=0;i<4;i++)(void)config_level_set(lk[i],getfloat(p+LEVEL_LIMIT_OFFSET+4u*i));
}
static void restore_beacon(const uint8_t *p){
 (void)config_beacon_set("dshot_beacon_tone",(float)get32(p+BEACON_TONE_OFFSET));
 (void)config_beacon_set("dshot_beacon_rx_lost",(float)get32(p+BEACON_RX_LOST_OFFSET));
 (void)config_beacon_set("dshot_beacon_rx_set",(float)get32(p+BEACON_RX_SET_OFFSET));
}
/* Weak default for host tests that link persist without failsafe.c. */
__attribute__((weak)) void failsafe_apply_config(void){}
static void restore_failsafe(const uint8_t *p){
 (void)config_set_failsafe_procedure((failsafe_procedure_t)get32(p+FS_PROCEDURE_OFFSET));
 (void)config_failsafe_set("failsafe_delay_ms",(float)get32(p+FS_DELAY_OFFSET));
 (void)config_failsafe_set("failsafe_off_delay_ms",(float)get32(p+FS_OFF_DELAY_OFFSET));
 (void)config_failsafe_set("failsafe_throttle",getfloat(p+FS_THROTTLE_OFFSET));
 failsafe_apply_config();
}
static const char *px_check(uint32_t schema,const uint8_t *p){
 if(schema!=CONFIG_STORE_SCHEMA)return "frame_mismatch";
 const char *e=extension_error(p);
 if(e)return e;
 if(get32(p+LAYOUT_OFFSET)!=LAYOUT_BYTES)return "frame_mismatch";
 float values[18];mode_config_t modes[MODE_COUNT];
 if(!decode(p,values,modes)||!extras_valid(p)||!accel_decode_valid(p)||
    !failsafe_fields_valid(p)||!beacon_fields_valid(p)||!level_fields_valid(p)||
    !crsf_telemetry_field_valid(p)||!pid_extras_fields_valid(p)||!profile_fields_valid(p)||
    !antigravity_dmin_fields_valid(p)||!throttle_shaping_fields_valid(p)||
    !motor_output_limit_fields_valid(p))return "invalid_settings";
 return NULL;
}
static bool encode(uint8_t p[PAYLOAD_BYTES]){
 const board_t *b=board_get();if(!b)return false;memset(p,0,PAYLOAD_BYTES);
 for(unsigned i=0;i<18;i++){float v;uint32_t bits;if(!config_profile_get(1u,keys[i],&v))return false;memcpy(&bits,&v,4);put32(p+i*4,bits);}
 put32(p+72,b->rx_uart);const char *map=crsf_map();if(strcmp(map,"AETR")&&strcmp(map,"TAER"))return false;p[76]=(uint8_t)!strcmp(map,"TAER");p[77]=BASE_MODE_COUNT;p[79]=(uint8_t)control_mode_get();
#if defined(BOBFLIGHT_CONTROL_SOURCE_API)
 p[78]=(uint8_t)!strcmp(control_source_name(),"aux");
#endif
 for(unsigned i=0;i<BASE_MODE_COUNT;i++){const mode_config_t *m=mode_range_get((mode_id_t)i);if(!m)return false;put_mode_row(p+80+i*8,m);}
 gyro_calibration_info_t cal;gyro_calibration_info(&cal);
 if(cal.accel_valid&&!config_board_alignment_pending()){
  uint32_t binding=gyro_accel_calibration_binding();
  if(!gyro_accel_restore_valid(cal.accel_bias,cal.accel_scale,binding))return false;
  p[112]=1;put32(p+116,binding);
  for(unsigned i=0;i<3;i++){uint32_t b,v;memcpy(&b,&cal.accel_bias[i],4);memcpy(&v,&cal.accel_scale[i],4);put32(p+120+i*4,b);put32(p+132+i*4,v);}
 }
 const bf_config_t *cfg=config_get();const float mount[3]={cfg->align_board_roll,cfg->align_board_pitch,cfg->align_board_yaw};
 for(unsigned axis=0;axis<3;axis++){
  putfloat(p+232+4*axis,mount[axis]);
  putfloat(p+244+4*axis,p[112]?config_board_alignment_active()[axis]:0.f);
 }
 power_encode(p,power_config(),dshot_speed_kbps());
 {float mt;if(!config_get_key("min_throttle",&mt))return false;putfloat(p+176,mt);}
 {float am;if(!config_get_key("airmode",&am))return false;p[180]=(uint8_t)am;}
 {float g;if(!config_get_key("gyro_lpf_hz",&g))return false;putfloat(p+184,g);}
 {float d;if(!config_profile_get(1u,"dterm_lpf_hz",&d))return false;putfloat(p+188,d);}
 put32(p+192,loop_rate_setting_get());
 {static const char *const nk[4]={"gyro_notch1_hz","gyro_notch1_cutoff_hz","gyro_notch2_hz","gyro_notch2_cutoff_hz"};
  for(unsigned i=0;i<4;i++){float n;if(!config_get_key(nk[i],&n))return false;putfloat(p+196+i*4,n);}}
 {static const char *const rk[4]={"rpm_filter_harmonics","rpm_filter_min_hz","rpm_filter_q_x100","motor_poles"};
  for(unsigned i=0;i<4;i++){float r;if(!config_get_key(rk[i],&r))return false;putfloat(p+212+i*4,r);}}
 put32(p+MOTOR_DIRECTION_OFFSET,(uint32_t)config_motor_direction());
 encode_extension(p);
 float values[18];mode_config_t modes[MODE_COUNT];return decode(p,values,modes)&&accel_decode_valid(p)&&extras_valid(p)&&!extension_error(p)&&failsafe_fields_valid(p)&&beacon_fields_valid(p)&&level_fields_valid(p)&&crsf_telemetry_field_valid(p)&&pid_extras_fields_valid(p)&&profile_fields_valid(p)&&antigravity_dmin_fields_valid(p)&&throttle_shaping_fields_valid(p)&&motor_output_limit_fields_valid(p);
}
static const char *store_error(config_store_result_t r){switch(r){case CONFIG_STORE_EMPTY:return "empty";case CONFIG_STORE_UNSUPPORTED:return "unsupported";case CONFIG_STORE_INVALID:return "invalid_record";case CONFIG_STORE_INCOMPATIBLE:return "fresh_install_required";case CONFIG_STORE_IO_ERROR:return "storage_io";default:return "none";}}
static bool safe_to_change(void){
 if(arming_state()==ARM_ARMED){last_error="armed";return false;}
 if(bench_motor_active()){last_error="bench_active";return false;}
 if(gyro_manual_calibration_active()){last_error="calibration_active";return false;}
 return true;
}
/* F2: mirror the load state into arming (settings-not-loaded). */
static void sync_settings_ok(void){arming_set_settings_ok(!load_error);}
bool persist_load_failed(void){return load_error;}
void persist_init(void){config_init();config_failsafe_defaults();config_beacon_defaults();config_level_defaults();config_crsf_telemetry_defaults();config_pid_extras_defaults();config_antigravity_dmin_defaults();config_throttle_shaping_defaults();config_motor_output_limit_defaults();loop_rate_setting_defaults();mode_range_init();(void)crsf_set_map("AETR");have_saved=false;load_error=false;newer_layout=false;stored_schema=0;last_error="none";memset(saved,0,sizeof(saved));
 px_save_allowed=false;
 if(px_target()){load_error=true;last_error="load_required";}
 sync_settings_ok();
}
static bool persist_load_record(void);
bool persist_load(void){
 px_save_allowed=false;
 if(!safe_to_change())return false;
 bool ok=persist_load_record();
 if(px_target()){
  px_save_allowed=ok||!strcmp(last_error,"empty");
  if(!px_save_allowed)load_error=true;
 }
 sync_settings_ok();
 return ok;
}
static bool persist_load_record(void){
 newer_layout=false;stored_schema=0;
 uint8_t p[PAYLOAD_BYTES];const char *why=NULL;
 config_store_result_t r=config_store_load_checked(board_tag(),p,sizeof(p),px_target()?px_check:NULL,&why);
 if(why){
  last_error=why;load_error=true;
  if(!strcmp(why,"newer_settings")){newer_layout=true;stored_schema=CONFIG_STORE_SCHEMA;}
  return false;
 }
 if(r!=CONFIG_STORE_OK){last_error=store_error(r);load_error=r!=CONFIG_STORE_EMPTY&&r!=CONFIG_STORE_UNSUPPORTED;return false;}
 const uint32_t schema=config_store_loaded_schema();
 if(schema==CONFIG_STORE_SCHEMA_V13){
  if(px_target()){last_error="frame_mismatch";load_error=true;return false;}
  /* Store zero-fills beyond 256; anything else is not a schema 13 image. */
  for(unsigned i=V13_BYTES;i<PAYLOAD_BYTES;i++)if(p[i]){last_error="invalid_settings";load_error=true;return false;}
  extension_upgrade(p,LAYOUT_OFFSET);
 }else if(schema==CONFIG_STORE_SCHEMA){
  const char *e=extension_error(p);
  if(e){last_error=e;load_error=true;newer_layout=!strcmp(e,"newer_settings");stored_schema=schema;return false;}
  extension_upgrade(p,get32(p+LAYOUT_OFFSET));
 }else{last_error="invalid_record";load_error=true;return false;}
 float values[18];mode_config_t modes[MODE_COUNT];
 if(!decode(p,values,modes)||!extras_valid(p)||!failsafe_fields_valid(p)||!beacon_fields_valid(p)||!level_fields_valid(p)||!crsf_telemetry_field_valid(p)||!pid_extras_fields_valid(p)||!profile_fields_valid(p)||!antigravity_dmin_fields_valid(p)||!throttle_shaping_fields_valid(p)||!motor_output_limit_fields_valid(p)){last_error="invalid_settings";load_error=true;return false;}
 if(!accel_decode_valid(p)){last_error="invalid_settings";load_error=true;return false;}
 /* Reject unsupported control selection before mutating other settings */
 if(p[79]!=CONTROL_MODE_ANGLE&&p[79]!=CONTROL_MODE_ACRO&&p[79]!=CONTROL_MODE_HORIZON){last_error="invalid_settings";load_error=true;return false;}
 if(get32(p+172)!=dshot_speed_kbps()&&!dshot_set_speed_kbps(get32(p+172))){last_error="dshot_restore_failed";load_error=true;return false;}
 power_config_t restored_power=power_decode(p);
 (void)power_configure(&restored_power);
 const board_t *b=board_get();uint32_t uart=get32(p+72);
 if(uart!=b->rx_uart&&!board_select_rx_uart(uart)){last_error="invalid_uart";load_error=true;return false;}
 for(unsigned i=0;i<18;i++)(void)config_profile_set(1u,keys[i],values[i]);
 {float mt=getfloat(p+176);if(mt<0.01f)mt=0.01f;(void)config_set_key("min_throttle",mt);} /* F4 upgrade clamp */
 (void)config_set_key("airmode",(float)p[180]);
 (void)config_set_key("gyro_lpf_hz",getfloat(p+184));
 (void)config_profile_set(1u,"dterm_lpf_hz",getfloat(p+188));
 (void)loop_rate_setting_set(get32(p+192));
 (void)config_set_gyro_notch(1,getfloat(p+196),getfloat(p+200));
 (void)config_set_gyro_notch(2,getfloat(p+204),getfloat(p+208));
 (void)config_set_key("rpm_filter_harmonics",getfloat(p+212));
 (void)config_set_key("rpm_filter_min_hz",getfloat(p+216));
 (void)config_set_key("rpm_filter_q_x100",getfloat(p+220));
 (void)config_set_key("motor_poles",getfloat(p+224));
 (void)config_set_motor_direction((motor_direction_t)get32(p+MOTOR_DIRECTION_OFFSET));
 (void)config_set_key("align_board_roll",getfloat(p+232));
 (void)config_set_key("align_board_pitch",getfloat(p+236));
 (void)config_set_key("align_board_yaw",getfloat(p+240));
 (void)crsf_set_map(p[76]?"TAER":"AETR");
 for(unsigned i=0;i<MODE_COUNT;i++)(void)mode_range_set((mode_id_t)i,modes[i].enabled,modes[i].aux_channel,modes[i].min_us,modes[i].max_us);
 if(!control_mode_set((control_mode_t)p[79])){last_error="control_mode_failed";load_error=true;return false;}
#if defined(BOBFLIGHT_CONTROL_SOURCE_API)
 if(!control_source_set(p[78]!=0)){last_error="control_source_failed";load_error=true;return false;}
#endif
 {float bias[3]={0},scale[3]={1,1,1};if(p[112])accel_values(p,bias,scale);gyro_restore_accel_calibration(bias,scale,p[112]!=0);}
 restore_failsafe(p);
 restore_beacon(p);
 restore_level(p);
 restore_crsf_telemetry(p);
 restore_pid_extras(p);
 restore_antigravity_dmin(p);
 restore_throttle_shaping(p);
 restore_motor_output_limit(p);
 restore_profiles(p);
 failsafe_reset_rx_link();rx_init();memcpy(saved,p,sizeof(saved));have_saved=true;load_error=false;stored_schema=schema;last_error="none";
 return true;
}
bool persist_save(void){
 if(!safe_to_change())return false;
 if(px_target()&&!px_save_allowed){
  if(!load_error){last_error="load_required";load_error=true;sync_settings_ok();}
  return false;
 }
 /* Never overwrite settings written by newer firmware (fields this build cannot keep). */
 if(newer_layout){last_error="newer_settings";return false;}
 uint8_t p[PAYLOAD_BYTES];if(!encode(p)){last_error="invalid_settings";return false;}
 const char *why=NULL;
 config_store_result_t r=config_store_save_checked(board_tag(),p,sizeof(p),px_target()?px_check:NULL,&why);
 if(why){last_error=why;px_save_allowed=false;load_error=true;sync_settings_ok();return false;}
 if(r!=CONFIG_STORE_OK){
  last_error=store_error(r);
  if(px_target()){px_save_allowed=false;load_error=true;sync_settings_ok();}
  return false;
 }
 uint8_t check[PAYLOAD_BYTES];
 r=config_store_load_checked(board_tag(),check,sizeof(check),px_target()?px_check:NULL,&why);
 if(r!=CONFIG_STORE_OK||memcmp(p,check,sizeof(p))){
  last_error=why?why:"verify_failed";
  if(px_target()){px_save_allowed=false;load_error=true;sync_settings_ok();}
  return false;
 }
 memcpy(saved,p,sizeof(saved));have_saved=true;load_error=false;stored_schema=config_store_loaded_schema();last_error="none";sync_settings_ok();return true;
}
const char *persist_stored_schema(void){return stored_schema==CONFIG_STORE_SCHEMA?"14":stored_schema==CONFIG_STORE_SCHEMA_V13?"13":"none";}
bool persist_dirty(void){uint8_t now[PAYLOAD_BYTES];return !have_saved||!encode(now)||memcmp(now,saved,sizeof(saved))!=0;}
const char *persist_last_error(void){return last_error;}
const char *persist_backend(void){return config_store_backend();}
uint32_t persist_generation(void){return config_store_generation();}
const char *persist_state(void){
 if(!config_store_supported())return "unsupported";
 if(load_error||(strcmp(last_error,"none")&&strcmp(last_error,"empty")))return "error";
 if(!have_saved)return "defaults";
 return persist_dirty()?"dirty":"saved";
}

bool persist_accel_calibration_saved(void){return have_saved&&saved[112]!=0;}

const char *persist_accel_storage(void){
 if(!config_store_supported())return "ram-only";
 if(load_error)return "error";
 gyro_calibration_info_t c;gyro_calibration_info(&c);if(!c.accel_valid)return "not-calibrated";
 uint8_t now[PAYLOAD_BYTES];
 if(config_board_alignment_pending())return "ram-only"; /* old-frame correction is deliberately not saved */
 if(!have_saved||!encode(now)||memcmp(now+112,saved+112,32)||memcmp(now+244,saved+244,12))return "unsaved";
 return !strcmp(config_store_backend(),"flash")?"flash-verified":"host-sim";
}
