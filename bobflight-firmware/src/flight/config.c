/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#include "flight/config.h"
#include <string.h>
#include <math.h>
#define DEF_RATE_MAX 800.f
#define DEF_KP 0.002f
#define DEF_KI 0.001f
#define DEF_KD 0.00005f
/* Yaw has no D by default: yaw authority comes from prop torque (slow), so D
 * there mostly passes gyro noise to all four motors. Still settable. */
#define DEF_KD_YAW 0.f
#define DEF_MIN_THR 0.05f
#define DEF_AIRMODE 0
#define DEF_GYRO_LPF 320.f
#define DEF_DTERM_LPF 53.f
#define DEF_GYRO_NOTCH 0.f
#define DEF_GYRO_NOTCH_CUTOFF 0.f
#define DEF_RPM_HARMONICS 0.f
#define DEF_RPM_MIN_HZ 100.f
#define DEF_RPM_Q_X100 500.f
#define DEF_MOTOR_POLES 14.f
#define DEF_RATE_CENTER 200.f
#define DEF_RATE_EXPO_AXIS 0.30f

/* Schema 10 motor_direction: props-out (default) keeps the mixer yaw signs. */
static motor_direction_t g_motor_direction=MOTOR_DIRECTION_PROPS_OUT;
/* N3: the ONE defaults source. Fresh boot (static init), config_defaults(),
 * config_get_default_key(), D1 `defaults <group>` and the export diff all read
 * this initializer; nothing else spells a default value. */
#define CONFIG_DEFAULTS_INIT {\
 .rate_max_roll=DEF_RATE_MAX,.rate_max_pitch=DEF_RATE_MAX,.rate_max_yaw=DEF_RATE_MAX,\
 .pid_roll_p=DEF_KP,.pid_roll_i=DEF_KI,.pid_roll_d=DEF_KD,\
 .pid_pitch_p=DEF_KP,.pid_pitch_i=DEF_KI,.pid_pitch_d=DEF_KD,\
 .pid_yaw_p=DEF_KP,.pid_yaw_i=DEF_KI,.pid_yaw_d=DEF_KD_YAW,\
 .min_throttle=DEF_MIN_THR,.airmode=DEF_AIRMODE,.gyro_lpf_hz=DEF_GYRO_LPF,.dterm_lpf_hz=DEF_DTERM_LPF,\
 .gyro_notch1_hz=DEF_GYRO_NOTCH,.gyro_notch1_cutoff_hz=DEF_GYRO_NOTCH_CUTOFF,\
 .gyro_notch2_hz=DEF_GYRO_NOTCH,.gyro_notch2_cutoff_hz=DEF_GYRO_NOTCH_CUTOFF,\
 .rpm_filter_harmonics=DEF_RPM_HARMONICS,.rpm_filter_min_hz=DEF_RPM_MIN_HZ,.rpm_filter_q_x100=DEF_RPM_Q_X100,.motor_poles=DEF_MOTOR_POLES,\
 .align_board_roll=0.f,.align_board_pitch=0.f,.align_board_yaw=0.f,\
 .rate_center_roll=DEF_RATE_CENTER,.rate_center_pitch=DEF_RATE_CENTER,.rate_center_yaw=DEF_RATE_CENTER,\
 .rate_expo_roll=DEF_RATE_EXPO_AXIS,.rate_expo_pitch=DEF_RATE_EXPO_AXIS,.rate_expo_yaw=DEF_RATE_EXPO_AXIS\
}
static const bf_config_t g_defaults=CONFIG_DEFAULTS_INIT;
static bf_config_t g_cfg=CONFIG_DEFAULTS_INIT;

static const char *const g_config_keys[] = {
 "rate_max_roll","rate_max_pitch","rate_max_yaw",
 "pid_roll_p","pid_roll_i","pid_roll_d",
 "pid_pitch_p","pid_pitch_i","pid_pitch_d",
 "pid_yaw_p","pid_yaw_i","pid_yaw_d",
 "min_throttle","airmode","gyro_lpf_hz","dterm_lpf_hz",
 "gyro_notch1_hz","gyro_notch1_cutoff_hz","gyro_notch2_hz","gyro_notch2_cutoff_hz",
 "rpm_filter_harmonics","rpm_filter_min_hz","rpm_filter_q_x100","motor_poles",
 "align_board_roll","align_board_pitch","align_board_yaw",
 "rate_center_roll","rate_center_pitch","rate_center_yaw",
 "rate_expo_roll","rate_expo_pitch","rate_expo_yaw"
};

size_t config_key_count(void){return sizeof(g_config_keys)/sizeof(g_config_keys[0]);}
const char *config_key_name(size_t idx){if(idx<config_key_count())return g_config_keys[idx];return NULL;}

static void profiles_reset(void);
void config_throttle_shaping_defaults(void);
bool config_is_throttle_shaping_key(const char *key);
void config_motor_output_limit_defaults(void);
bool config_is_motor_output_limit_key(const char *key);
void config_defaults(void){
 g_cfg=g_defaults;
 g_motor_direction=MOTOR_DIRECTION_PROPS_OUT;
 profiles_reset();
}

static float *slot_in(bf_config_t *c,const char *key);
bool config_get_default_key(const char *key,float *out){
 if(!key||!out)return false;
 if(!strcmp(key,"airmode")){*out=(float)g_defaults.airmode;return true;}
 bf_config_t d=g_defaults;const float *slot=slot_in(&d,key);
 if(!slot)return false;
 *out=*slot;
 return true;
}

bool config_get_default(const char *key,float *out){return config_get_default_key(key,out);}

/* D1: per-tab groups. Exactly the PID, Rates and Filters tab keys; the reply
 * lists them in this order. */
static const char *const g_group_pid[]={
 "pid_roll_p","pid_roll_i","pid_roll_d","pid_pitch_p","pid_pitch_i","pid_pitch_d",
 "pid_yaw_p","pid_yaw_i","pid_yaw_d","min_throttle","airmode"};
static const char *const g_group_rates[]={
 "rate_center_roll","rate_center_pitch","rate_center_yaw","rate_max_roll","rate_max_pitch","rate_max_yaw",
 "rate_expo_roll","rate_expo_pitch","rate_expo_yaw"};
static const char *const g_group_filters[]={
 "gyro_lpf_hz","dterm_lpf_hz","gyro_notch1_hz","gyro_notch1_cutoff_hz","gyro_notch2_hz","gyro_notch2_cutoff_hz",
 "rpm_filter_harmonics","rpm_filter_min_hz","rpm_filter_q_x100"};
const char *const *config_defaults_group_keys(const char *group,size_t *count){
 size_t n=0;const char *const *k=NULL;
 if(group&&!strcmp(group,"pid")){k=g_group_pid;n=sizeof g_group_pid/sizeof g_group_pid[0];}
 else if(group&&!strcmp(group,"rates")){k=g_group_rates;n=sizeof g_group_rates/sizeof g_group_rates[0];}
 else if(group&&!strcmp(group,"filters")){k=g_group_filters;n=sizeof g_group_filters/sizeof g_group_filters[0];}
 if(count)*count=n;
 return k;
}
static float *slot_for(const char *key);
bool config_defaults_group(const char *group){
 size_t n;const char *const *k=config_defaults_group_keys(group,&n);
 if(!k)return false;
 /* Validate the whole group first so a bad table can never half-apply. */
 for(size_t i=0;i<n;i++){float v;if(!config_get_default_key(k[i],&v)||(strcmp(k[i],"airmode")&&!slot_for(k[i])))return false;}
 /* Direct writes: each default is valid as a set (notch pairs reset together). */
 for(size_t i=0;i<n;i++){float v;(void)config_get_default_key(k[i],&v);
  if(!strcmp(k[i],"airmode"))g_cfg.airmode=(uint8_t)v;else *slot_for(k[i])=v;}
 /* P4: the throttle shaping keys belong to the active rate profile and reset with it. */
 if(!strcmp(group,"rates"))config_throttle_shaping_defaults();
 /* P5: motor_output_limit belongs to the active PID profile and resets with it. */
 if(!strcmp(group,"pid"))config_motor_output_limit_defaults();
 return true;
}

motor_direction_t config_motor_direction(void){return g_motor_direction;}
bool config_set_motor_direction(motor_direction_t d){if(d!=MOTOR_DIRECTION_PROPS_OUT&&d!=MOTOR_DIRECTION_PROPS_IN)return false;g_motor_direction=d;return true;}
const char *config_motor_direction_name(motor_direction_t d){return d==MOTOR_DIRECTION_PROPS_OUT?"props-out":d==MOTOR_DIRECTION_PROPS_IN?"props-in":NULL;}
bool config_motor_direction_parse(const char *t,motor_direction_t *out){
 if(!t||!out)return false;
 if(!strcmp(t,"props-out")){*out=MOTOR_DIRECTION_PROPS_OUT;return true;}
 if(!strcmp(t,"props-in")){*out=MOTOR_DIRECTION_PROPS_IN;return true;}
 return false;
}
static float g_alignment_active[3];
static float g_alignment_matrix[9]={1,0,0,0,1,0,0,0,1};
static bool g_alignment_enabled;
bool config_board_alignment_value_valid(float v){return isfinite(v)&&v>=-180.f&&v<=180.f&&v==floorf(v);}
const float *config_board_alignment_active(void){return g_alignment_active;}
bool config_board_alignment_pending(void){return g_alignment_active[0]!=g_cfg.align_board_roll||g_alignment_active[1]!=g_cfg.align_board_pitch||g_alignment_active[2]!=g_cfg.align_board_yaw;}
void config_board_alignment_activate(void){
 const float k=0.01745329251994329577f;
 const float r=g_cfg.align_board_roll*k,p=g_cfg.align_board_pitch*k,y=g_cfg.align_board_yaw*k;
 const float cr=cosf(r),sr=sinf(r),cp=cosf(p),sp=sinf(p),cy=cosf(y),sy=sinf(y);
 const float m[9]={cy*cp,cy*sp*sr-sy*cr,cy*sp*cr+sy*sr,
                  sy*cp,sy*sp*sr+cy*cr,sy*sp*cr-cy*sr,-sp,cp*sr,cp*cr};
 for(unsigned i=0;i<9;i++)g_alignment_matrix[i]=fabsf(m[i])<0.000001f?0.f:m[i];
 g_alignment_active[0]=g_cfg.align_board_roll;g_alignment_active[1]=g_cfg.align_board_pitch;g_alignment_active[2]=g_cfg.align_board_yaw;
 g_alignment_enabled=g_alignment_active[0]!=0.f||g_alignment_active[1]!=0.f||g_alignment_active[2]!=0.f;
}
void config_board_alignment_apply(float v[3]){
 if(!g_alignment_enabled)return;
 const float x=v[0],y=v[1],z=v[2];
 for(unsigned i=0;i<3;i++)v[i]=g_alignment_matrix[3*i]*x+g_alignment_matrix[3*i+1]*y+g_alignment_matrix[3*i+2]*z;
}
void config_init(void){config_defaults();config_board_alignment_activate();}
const bf_config_t *config_get(void){return &g_cfg;}
const bf_config_t *config_blob(void){return &g_cfg;}
void config_load_blob(const bf_config_t *src){if(src)g_cfg=*src;}

static float *slot_in(bf_config_t *c,const char *key){
 if(!key)return NULL;
 if(!strcmp(key,"rate_max_roll"))return &c->rate_max_roll;
 if(!strcmp(key,"rate_max_pitch"))return &c->rate_max_pitch;
 if(!strcmp(key,"rate_max_yaw"))return &c->rate_max_yaw;
 if(!strcmp(key,"pid_roll_p"))return &c->pid_roll_p;
 if(!strcmp(key,"pid_roll_i"))return &c->pid_roll_i;
 if(!strcmp(key,"pid_roll_d"))return &c->pid_roll_d;
 if(!strcmp(key,"pid_pitch_p"))return &c->pid_pitch_p;
 if(!strcmp(key,"pid_pitch_i"))return &c->pid_pitch_i;
 if(!strcmp(key,"pid_pitch_d"))return &c->pid_pitch_d;
 if(!strcmp(key,"pid_yaw_p"))return &c->pid_yaw_p;
 if(!strcmp(key,"pid_yaw_i"))return &c->pid_yaw_i;
 if(!strcmp(key,"pid_yaw_d"))return &c->pid_yaw_d;
 if(!strcmp(key,"min_throttle"))return &c->min_throttle;
 if(!strcmp(key,"gyro_lpf_hz"))return &c->gyro_lpf_hz;
 if(!strcmp(key,"dterm_lpf_hz"))return &c->dterm_lpf_hz;
 if(!strcmp(key,"gyro_notch1_hz"))return &c->gyro_notch1_hz;
 if(!strcmp(key,"gyro_notch1_cutoff_hz"))return &c->gyro_notch1_cutoff_hz;
 if(!strcmp(key,"gyro_notch2_hz"))return &c->gyro_notch2_hz;
 if(!strcmp(key,"gyro_notch2_cutoff_hz"))return &c->gyro_notch2_cutoff_hz;
 if(!strcmp(key,"rpm_filter_harmonics"))return &c->rpm_filter_harmonics;
 if(!strcmp(key,"rpm_filter_min_hz"))return &c->rpm_filter_min_hz;
 if(!strcmp(key,"rpm_filter_q_x100"))return &c->rpm_filter_q_x100;
 if(!strcmp(key,"motor_poles"))return &c->motor_poles;
 if(!strcmp(key,"align_board_roll"))return &c->align_board_roll;
 if(!strcmp(key,"align_board_pitch"))return &c->align_board_pitch;
 if(!strcmp(key,"align_board_yaw"))return &c->align_board_yaw;
 if(!strcmp(key,"rate_center_roll"))return &c->rate_center_roll;
 if(!strcmp(key,"rate_center_pitch"))return &c->rate_center_pitch;
 if(!strcmp(key,"rate_center_yaw"))return &c->rate_center_yaw;
 if(!strcmp(key,"rate_expo_roll"))return &c->rate_expo_roll;
 if(!strcmp(key,"rate_expo_pitch"))return &c->rate_expo_pitch;
 if(!strcmp(key,"rate_expo_yaw"))return &c->rate_expo_yaw;
 return NULL;
}
static float *slot_for(const char *key){return slot_in(&g_cfg,key);}

bool config_get_key(const char *key,float *out){
 if(!key||!out)return false;
 if(!strcmp(key,"airmode")){*out=(float)g_cfg.airmode;return true;}
 float *slot=slot_for(key);
 if(!slot)return false;
 *out=*slot;
 return true;
}

#define NOTCH_CENTER_MIN 20.f
#define NOTCH_CENTER_MAX 1000.f
bool config_gyro_notch_pair_valid(float c,float f){
 if(!isfinite(c)||!isfinite(f))return false;
 if(c==0.f)return f>=0.f&&f<NOTCH_CENTER_MAX;
 return c>=NOTCH_CENTER_MIN&&c<=NOTCH_CENTER_MAX&&f>0.f&&f<c;
}
static float *notch_center(unsigned idx){return idx==1?&g_cfg.gyro_notch1_hz:idx==2?&g_cfg.gyro_notch2_hz:NULL;}
static float *notch_cutoff(unsigned idx){return idx==1?&g_cfg.gyro_notch1_cutoff_hz:idx==2?&g_cfg.gyro_notch2_cutoff_hz:NULL;}
static bool notch_key_ok(const char *key,float value){
 unsigned idx=key[10]=='1'?1u:key[10]=='2'?2u:0u;
 if(!idx)return false;
 if(!strcmp(key+11,"_hz"))return config_gyro_notch_pair_valid(value,*notch_cutoff(idx));
 if(!strcmp(key+11,"_cutoff_hz"))return config_gyro_notch_pair_valid(*notch_center(idx),value);
 return false;
}
bool config_set_gyro_notch(unsigned idx,float c,float f){
 float *pc=notch_center(idx),*pf=notch_cutoff(idx);
 if(!pc||!pf||!config_gyro_notch_pair_valid(c,f))return false;
 *pc=c;*pf=f;return true;
}
bool config_is_rpm_key(const char *key){return key&&(!strcmp(key,"rpm_filter_harmonics")||!strcmp(key,"rpm_filter_min_hz")||!strcmp(key,"rpm_filter_q_x100")||!strcmp(key,"motor_poles"));}
bool config_rpm_value_valid(const char *key,float v){
 if(!config_is_rpm_key(key)||!isfinite(v)||v!=floorf(v))return false;
 if(!strcmp(key,"rpm_filter_harmonics"))return v>=0.f&&v<=3.f;
 if(!strcmp(key,"rpm_filter_min_hz"))return v>=50.f&&v<=200.f;
 if(!strcmp(key,"rpm_filter_q_x100"))return v>=100.f&&v<=1000.f;
 return v>=4.f&&v<=36.f&&fmodf(v,2.f)==0.f;
}

bool config_set_key(const char *key,float value){
 if(!key||!isfinite(value))return false;
 if(!strcmp(key,"airmode")){
  if(value!=0.f&&value!=1.f)return false;
  g_cfg.airmode=(uint8_t)value;
  return true;
 }
 float *slot=slot_for(key);
 if(!slot)return false;

 if(!strncmp(key,"rate_center_",12)){
  if(value<0.f||value>2000.f)return false;
 }else if(!strncmp(key,"rate_expo_",10)){
  if(value<0.f||value>1.f)return false;
 }else if(!strncmp(key,"rate_max_",9)){
  if(value<10.f||value>2000.f)return false;

 }else if(!strcmp(key,"min_throttle")){
  /* F4: armed motors never stop, so the idle floor is at least 0.01. */
  if(value<0.01f||value>0.2f)return false;
 }else if(!strcmp(key,"gyro_lpf_hz")||!strcmp(key,"dterm_lpf_hz")){
  if(value!=0.f&&(value<10.f||value>1000.f))return false;
 }else if(!strncmp(key,"gyro_notch",10)){
  if(!notch_key_ok(key,value))return false;
 }else if(!strncmp(key,"align_board_",12)){
  if(!config_board_alignment_value_valid(value))return false;
 }else if(config_is_rpm_key(key)){
  if(!config_rpm_value_valid(key,value))return false;
 }else if(value<0.f||value>10.f)return false;

 *slot=value;
 return true;
}

/* N4 failsafe settings (see config.h). */
static failsafe_procedure_t g_fs_procedure=FAILSAFE_PROCEDURE_DROP;
static uint32_t g_fs_delay_ms=0u;
static uint32_t g_fs_off_delay_ms=3000u;
static float g_fs_throttle=0.35f;
static uint32_t g_fs_revision;
void config_failsafe_defaults(void){g_fs_procedure=FAILSAFE_PROCEDURE_DROP;g_fs_delay_ms=0u;g_fs_off_delay_ms=3000u;g_fs_throttle=0.35f;g_fs_revision++;}
uint32_t config_failsafe_revision(void){return g_fs_revision;}
failsafe_procedure_t config_failsafe_procedure(void){return g_fs_procedure;}
bool config_set_failsafe_procedure(failsafe_procedure_t p){
 if(p!=FAILSAFE_PROCEDURE_DROP&&p!=FAILSAFE_PROCEDURE_LAND)return false;
 g_fs_procedure=p;g_fs_revision++;return true;
}
const char *config_failsafe_procedure_name(failsafe_procedure_t p){return p==FAILSAFE_PROCEDURE_DROP?"drop":p==FAILSAFE_PROCEDURE_LAND?"land":NULL;}
bool config_failsafe_procedure_parse(const char *t,failsafe_procedure_t *out){
 if(!t||!out)return false;
 if(!strcmp(t,"drop")){*out=FAILSAFE_PROCEDURE_DROP;return true;}
 if(!strcmp(t,"land")){*out=FAILSAFE_PROCEDURE_LAND;return true;}
 return false;
}
bool config_is_failsafe_numeric_key(const char *key){return key&&(!strcmp(key,"failsafe_delay_ms")||!strcmp(key,"failsafe_off_delay_ms")||!strcmp(key,"failsafe_throttle"));}
bool config_failsafe_get(const char *key,float *out){
 if(!key||!out)return false;
 if(!strcmp(key,"failsafe_delay_ms")){*out=(float)g_fs_delay_ms;return true;}
 if(!strcmp(key,"failsafe_off_delay_ms")){*out=(float)g_fs_off_delay_ms;return true;}
 if(!strcmp(key,"failsafe_throttle")){*out=g_fs_throttle;return true;}
 return false;
}
bool config_failsafe_default(const char *key,float *out){
 if(!key||!out)return false;
 if(!strcmp(key,"failsafe_procedure")){*out=0.f;return true;}
 if(!strcmp(key,"failsafe_delay_ms")){*out=0.f;return true;}
 if(!strcmp(key,"failsafe_off_delay_ms")){*out=3000.f;return true;}
 if(!strcmp(key,"failsafe_throttle")){*out=0.35f;return true;}
 return false;
}
bool config_failsafe_value_valid(const char *key,float v){
 if(!config_is_failsafe_numeric_key(key)||!isfinite(v))return false;
 if(!strcmp(key,"failsafe_throttle"))return v>=0.f&&v<=CONFIG_FAILSAFE_THROTTLE_MAX;
 if(v<0.f||v!=floorf(v))return false;
 return v<=(float)(!strcmp(key,"failsafe_delay_ms")?CONFIG_FAILSAFE_DELAY_MAX_MS:CONFIG_FAILSAFE_OFF_DELAY_MAX_MS);
}
bool config_failsafe_set(const char *key,float v){
 if(!config_failsafe_value_valid(key,v))return false;
 if(!strcmp(key,"failsafe_delay_ms"))g_fs_delay_ms=(uint32_t)v;
 else if(!strcmp(key,"failsafe_off_delay_ms"))g_fs_off_delay_ms=(uint32_t)v;
 else g_fs_throttle=v;
 g_fs_revision++;return true;
}

/* N8 DShot beacon settings (see config.h). */
static uint32_t g_beacon[3]={0u,0u,0u};
static int beacon_index(const char *key){
 if(!key)return -1;
 if(!strcmp(key,"dshot_beacon_tone"))return 0;
 if(!strcmp(key,"dshot_beacon_rx_lost"))return 1;
 if(!strcmp(key,"dshot_beacon_rx_set"))return 2;
 return -1;
}
bool config_is_beacon_key(const char *key){return beacon_index(key)>=0;}
bool config_beacon_get(const char *key,uint32_t *out){int i=beacon_index(key);if(i<0||!out)return false;*out=g_beacon[i];return true;}
bool config_beacon_default(const char *key,uint32_t *out){if(beacon_index(key)<0||!out)return false;*out=0u;return true;}
bool config_beacon_value_valid(const char *key,float v){
 int i=beacon_index(key);
 if(i<0||!isfinite(v)||v<0.f||v!=floorf(v))return false;
 return v<=(i==0?5.f:1.f);
}
bool config_beacon_set(const char *key,float v){int i=beacon_index(key);if(i<0||!config_beacon_value_valid(key,v))return false;g_beacon[i]=(uint32_t)v;return true;}
unsigned config_beacon_tone(void){return (unsigned)g_beacon[0];}
bool config_beacon_rx_lost(void){return g_beacon[1]!=0u;}
bool config_beacon_rx_set(void){return g_beacon[2]!=0u;}
void config_beacon_defaults(void){g_beacon[0]=g_beacon[1]=g_beacon[2]=0u;}

/* N7 Angle/Horizon tuning (see config.h). Order: limit, strength, max rate, horizon pct. */
static float g_level[4]={CONFIG_ANGLE_LIMIT_DEFAULT_DEG,CONFIG_ANGLE_STRENGTH_DEFAULT,CONFIG_ANGLE_MAX_RATE_DEFAULT_DPS,CONFIG_HORIZON_TRANSITION_DEFAULT_PCT};
static int level_index(const char *key){
 if(!key)return -1;
 if(!strcmp(key,"angle_limit_deg"))return 0;
 if(!strcmp(key,"angle_strength"))return 1;
 if(!strcmp(key,"angle_max_rate_dps"))return 2;
 if(!strcmp(key,"horizon_transition_pct"))return 3;
 return -1;
}
bool config_is_level_key(const char *key){return level_index(key)>=0;}
bool config_level_key_is_integer(const char *key){int i=level_index(key);return i>=0&&i!=1;}
bool config_level_get(const char *key,float *out){int i=level_index(key);if(i<0||!out)return false;*out=g_level[i];return true;}
bool config_level_default(const char *key,float *out){
 int i=level_index(key);if(i<0||!out)return false;
 static const float d[4]={CONFIG_ANGLE_LIMIT_DEFAULT_DEG,CONFIG_ANGLE_STRENGTH_DEFAULT,CONFIG_ANGLE_MAX_RATE_DEFAULT_DPS,CONFIG_HORIZON_TRANSITION_DEFAULT_PCT};
 *out=d[i];return true;
}
bool config_level_value_valid(const char *key,float v){
 int i=level_index(key);
 if(i<0||!isfinite(v))return false;
 if(i!=1&&v!=floorf(v))return false;
 switch(i){
 case 0:return v>=10.f&&v<=65.f;
 case 1:return v>=1.f&&v<=10.f;
 case 2:return v>=50.f&&v<=500.f;
 default:return v>=0.f&&v<=90.f;
 }
}
bool config_level_set(const char *key,float v){int i=level_index(key);if(i<0||!config_level_value_valid(key,v))return false;g_level[i]=v;return true;}
void config_level_defaults(void){for(int i=0;i<4;i++)(void)config_level_default(i==0?"angle_limit_deg":i==1?"angle_strength":i==2?"angle_max_rate_dps":"horizon_transition_pct",&g_level[i]);}
float config_angle_limit_deg(void){return g_level[0];}
float config_angle_strength(void){return g_level[1];}
float config_angle_max_rate_dps(void){return g_level[2];}
float config_horizon_transition_pct(void){return g_level[3];}

/* N9 CRSF telemetry TX enable (schema 14, append-only; LAYOUT_BYTES 336 -> 340).
 * Overrides the weak default in crsf_telemetry.c. */
static uint8_t g_crsf_telemetry=1u;
bool config_crsf_telemetry(void){return g_crsf_telemetry!=0u;}
bool config_crsf_telemetry_set(unsigned v){if(v>1u)return false;g_crsf_telemetry=(uint8_t)v;return true;}
void config_crsf_telemetry_defaults(void){g_crsf_telemetry=1u;}

/* N12 PID extras (schema 14, append-only; LAYOUT_BYTES 340 -> 356). */
static const char *const g_pid_extras_keys[CONFIG_PID_EXTRAS_COUNT]={
 "pid_roll_f","pid_pitch_f","pid_yaw_f","tpa_rate","tpa_breakpoint","iterm_relax","iterm_relax_cutoff_hz"};
static const float g_pid_extras_defaults[CONFIG_PID_EXTRAS_COUNT]={0.f,0.f,0.f,0.f,65.f,0.f,15.f};
static float g_pid_extras[CONFIG_PID_EXTRAS_COUNT]={0.f,0.f,0.f,0.f,65.f,0.f,15.f};
static int pid_extras_index(const char *key){
 if(!key)return -1;
 for(int i=0;i<(int)CONFIG_PID_EXTRAS_COUNT;i++)if(!strcmp(key,g_pid_extras_keys[i]))return i;
 return -1;
}
bool config_is_pid_extras_key(const char *key){return pid_extras_index(key)>=0;}
bool config_pid_extras_key_is_float(const char *key){int i=pid_extras_index(key);return i>=0&&i<3;}
bool config_pid_extras_key_is_bool(const char *key){return pid_extras_index(key)==5;}
const char *config_pid_extras_key_name(unsigned index){return index<CONFIG_PID_EXTRAS_COUNT?g_pid_extras_keys[index]:NULL;}
bool config_pid_extras_get(const char *key,float *out){int i=pid_extras_index(key);if(i<0||!out)return false;*out=g_pid_extras[i];return true;}
bool config_pid_extras_default(const char *key,float *out){int i=pid_extras_index(key);if(i<0||!out)return false;*out=g_pid_extras_defaults[i];return true;}
bool config_pid_extras_value_valid(const char *key,float v){
 int i=pid_extras_index(key);
 if(i<0||!isfinite(v))return false;
 if(i<3)return v>=0.f&&v<=0.02f;
 if(v!=floorf(v))return false;
 switch(i){
 case 3:return v>=0.f&&v<=75.f;
 case 4:return v>=20.f&&v<=95.f;
 case 5:return v==0.f||v==1.f;
 default:return v>=5.f&&v<=50.f;
 }
}
bool config_pid_extras_set(const char *key,float v){int i=pid_extras_index(key);if(i<0||!config_pid_extras_value_valid(key,v))return false;g_pid_extras[i]=i<3?v:(float)(int)v;return true;}
void config_pid_extras_defaults(void){for(int i=0;i<(int)CONFIG_PID_EXTRAS_COUNT;i++)g_pid_extras[i]=g_pid_extras_defaults[i];}
float config_pid_feedforward(unsigned axis){return axis<3u?g_pid_extras[axis]:0.f;}
unsigned config_tpa_rate(void){return (unsigned)g_pid_extras[3];}
unsigned config_tpa_breakpoint(void){return (unsigned)g_pid_extras[4];}
bool config_iterm_relax(void){return g_pid_extras[5]!=0.f;}
unsigned config_iterm_relax_cutoff_hz(void){return (unsigned)g_pid_extras[6];}

/* P2 PID and rate profiles (see config.h). g_cfg and g_pid_extras hold the ACTIVE
 * profiles; g_pid_slots / g_rate_slots hold the others. The slot of an active
 * profile is stale until that profile is left, so it is never read directly. */
static const char *const g_pid_profile_keys[CONFIG_PID_PROFILE_KEY_COUNT]={
 "pid_roll_p","pid_roll_i","pid_roll_d","pid_pitch_p","pid_pitch_i","pid_pitch_d","pid_yaw_p","pid_yaw_i","pid_yaw_d",
 "dterm_lpf_hz","pid_roll_f","pid_pitch_f","pid_yaw_f","tpa_rate","tpa_breakpoint","iterm_relax","iterm_relax_cutoff_hz",
 "antigravity_gain","antigravity_cutoff_hz","d_min_roll","d_min_pitch","d_min_yaw","d_min_gain","d_min_advance",
 "motor_output_limit"};
static const char *const g_rate_profile_keys[CONFIG_RATE_PROFILE_KEY_COUNT]={
 "rate_max_roll","rate_max_pitch","rate_max_yaw","rate_center_roll","rate_center_pitch","rate_center_yaw",
 "rate_expo_roll","rate_expo_pitch","rate_expo_yaw",
 "throttle_mid","throttle_expo","throttle_limit_type","throttle_limit_percent","throttle_boost"};
/* Zero-initialised at boot; config_init() -> config_defaults() fills them before any use. */
static float g_pid_slots[CONFIG_PROFILE_COUNT][CONFIG_PID_PROFILE_KEY_COUNT];
static float g_rate_slots[CONFIG_PROFILE_COUNT][CONFIG_RATE_PROFILE_KEY_COUNT];
static unsigned g_pid_active,g_rate_active; /* 0-based */
static int key_in(const char *const *keys,unsigned count,const char *key){
 if(!key)return -1;
 for(unsigned i=0;i<count;i++)if(!strcmp(key,keys[i]))return (int)i;
 return -1;
}
static bool live_get(const char *key,float *out){return config_is_motor_output_limit_key(key)?config_motor_output_limit_get(out):config_is_throttle_shaping_key(key)?config_throttle_shaping_get(key,out):config_is_antigravity_dmin_key(key)?config_antigravity_dmin_get(key,out):config_is_pid_extras_key(key)?config_pid_extras_get(key,out):config_get_key(key,out);}
static bool live_set(const char *key,float v){return config_is_motor_output_limit_key(key)?config_motor_output_limit_set(v):config_is_throttle_shaping_key(key)?config_throttle_shaping_set(key,v):config_is_antigravity_dmin_key(key)?config_antigravity_dmin_set(key,v):config_is_pid_extras_key(key)?config_pid_extras_set(key,v):config_set_key(key,v);}
bool config_profile_default(const char *key,float *out){
 if(key_in(g_pid_profile_keys,CONFIG_PID_PROFILE_KEY_COUNT,key)<0&&key_in(g_rate_profile_keys,CONFIG_RATE_PROFILE_KEY_COUNT,key)<0)return false;
 if(config_is_motor_output_limit_key(key))return config_motor_output_limit_default(out);
 if(config_is_throttle_shaping_key(key))return config_throttle_shaping_default(key,out);
 return config_is_antigravity_dmin_key(key)?config_antigravity_dmin_default(key,out):config_is_pid_extras_key(key)?config_pid_extras_default(key,out):config_get_default_key(key,out);
}
static void profiles_reset(void){
 g_pid_active=g_rate_active=0u;
 for(unsigned p=0;p<CONFIG_PROFILE_COUNT;p++){
  for(unsigned i=0;i<CONFIG_PID_PROFILE_KEY_COUNT;i++)(void)config_profile_default(g_pid_profile_keys[i],&g_pid_slots[p][i]);
  for(unsigned i=0;i<CONFIG_RATE_PROFILE_KEY_COUNT;i++)(void)config_profile_default(g_rate_profile_keys[i],&g_rate_slots[p][i]);
 }
 config_pid_extras_defaults();
 config_antigravity_dmin_defaults();
 config_throttle_shaping_defaults();
 config_motor_output_limit_defaults();
}
unsigned config_pid_profile(void){return g_pid_active+1u;}
unsigned config_rate_profile(void){return g_rate_active+1u;}
const char *config_pid_profile_key_name(unsigned i){return i<CONFIG_PID_PROFILE_KEY_COUNT?g_pid_profile_keys[i]:NULL;}
const char *config_rate_profile_key_name(unsigned i){return i<CONFIG_RATE_PROFILE_KEY_COUNT?g_rate_profile_keys[i]:NULL;}
bool config_pid_profile_select(unsigned profile){
 if(profile<1u||profile>CONFIG_PROFILE_COUNT)return false;
 if(profile-1u==g_pid_active)return true;
 for(unsigned i=0;i<CONFIG_PID_PROFILE_KEY_COUNT;i++)(void)live_get(g_pid_profile_keys[i],&g_pid_slots[g_pid_active][i]);
 g_pid_active=profile-1u;
 for(unsigned i=0;i<CONFIG_PID_PROFILE_KEY_COUNT;i++)(void)live_set(g_pid_profile_keys[i],g_pid_slots[g_pid_active][i]);
 return true;
}
bool config_rate_profile_select(unsigned profile){
 if(profile<1u||profile>CONFIG_PROFILE_COUNT)return false;
 if(profile-1u==g_rate_active)return true;
 for(unsigned i=0;i<CONFIG_RATE_PROFILE_KEY_COUNT;i++)(void)live_get(g_rate_profile_keys[i],&g_rate_slots[g_rate_active][i]);
 g_rate_active=profile-1u;
 for(unsigned i=0;i<CONFIG_RATE_PROFILE_KEY_COUNT;i++)(void)live_set(g_rate_profile_keys[i],g_rate_slots[g_rate_active][i]);
 return true;
}
/* Slot of a member key, or NULL for a bad profile / non-member key. *active: the live value is the current one. */
static float *profile_slot(unsigned profile,const char *key,bool *active){
 if(profile<1u||profile>CONFIG_PROFILE_COUNT)return NULL;
 int i=key_in(g_pid_profile_keys,CONFIG_PID_PROFILE_KEY_COUNT,key);
 if(i>=0){*active=profile-1u==g_pid_active;return &g_pid_slots[profile-1u][i];}
 i=key_in(g_rate_profile_keys,CONFIG_RATE_PROFILE_KEY_COUNT,key);
 if(i>=0){*active=profile-1u==g_rate_active;return &g_rate_slots[profile-1u][i];}
 return NULL;
}
bool config_profile_get(unsigned profile,const char *key,float *out){
 bool active=false;const float *slot=profile_slot(profile,key,&active);
 if(!slot||!out)return false;
 if(active)return live_get(key,out);
 *out=*slot;return true;
}
bool config_profile_set(unsigned profile,const char *key,float value){
 bool active=false;float *slot=profile_slot(profile,key,&active);
 if(!slot)return false;
 if(active)return live_set(key,value);
 /* Reuse the live domain check, then put the live value back: one set of bounds. */
 float keep=0.f;
 if(!live_get(key,&keep)||!live_set(key,value))return false;
 (void)live_get(key,slot);(void)live_set(key,keep);
 return true;
}

/* P3 Anti-Gravity and D-Min (see config.h). Order: gain, cutoff, d_min roll/pitch/yaw, d_min_gain, d_min_advance. */
static const char *const g_agd_keys[CONFIG_ANTIGRAVITY_DMIN_COUNT]={
 "antigravity_gain","antigravity_cutoff_hz","d_min_roll","d_min_pitch","d_min_yaw","d_min_gain","d_min_advance"};
static const float g_agd_defaults[CONFIG_ANTIGRAVITY_DMIN_COUNT]={1.f,5.f,0.f,0.f,0.f,37.f,20.f};
static float g_agd[CONFIG_ANTIGRAVITY_DMIN_COUNT]={1.f,5.f,0.f,0.f,0.f,37.f,20.f};
static int agd_index(const char *key){
 if(!key)return -1;
 for(int i=0;i<(int)CONFIG_ANTIGRAVITY_DMIN_COUNT;i++)if(!strcmp(key,g_agd_keys[i]))return i;
 return -1;
}
bool config_is_antigravity_dmin_key(const char *key){return agd_index(key)>=0;}
bool config_antigravity_dmin_key_is_float(const char *key){int i=agd_index(key);return i==0||(i>=2&&i<=4);}
const char *config_antigravity_dmin_key_name(unsigned index){return index<CONFIG_ANTIGRAVITY_DMIN_COUNT?g_agd_keys[index]:NULL;}
bool config_antigravity_dmin_get(const char *key,float *out){int i=agd_index(key);if(i<0||!out)return false;*out=g_agd[i];return true;}
bool config_antigravity_dmin_default(const char *key,float *out){int i=agd_index(key);if(i<0||!out)return false;*out=g_agd_defaults[i];return true;}
bool config_antigravity_dmin_value_valid(const char *key,float v){
 int i=agd_index(key);
 if(i<0||!isfinite(v))return false;
 if(i==0)return v>=1.f&&v<=10.f;
 if(i>=2&&i<=4)return v>=0.f&&v<=0.05f;
 if(v!=floorf(v))return false;
 if(i==1)return v>=1.f&&v<=50.f;
 if(i==5)return v>=0.f&&v<=100.f;
 return v>=0.f&&v<=200.f;
}
bool config_antigravity_dmin_set(const char *key,float v){int i=agd_index(key);if(i<0||!config_antigravity_dmin_value_valid(key,v))return false;g_agd[i]=config_antigravity_dmin_key_is_float(key)?v:(float)(int)v;return true;}
void config_antigravity_dmin_defaults(void){for(int i=0;i<(int)CONFIG_ANTIGRAVITY_DMIN_COUNT;i++)g_agd[i]=g_agd_defaults[i];}
float config_antigravity_gain(void){return g_agd[0];}
unsigned config_antigravity_cutoff_hz(void){return (unsigned)g_agd[1];}
float config_d_min(unsigned axis){return axis<3u?g_agd[2u+axis]:0.f;}
unsigned config_d_min_gain(void){return (unsigned)g_agd[5];}
unsigned config_d_min_advance(void){return (unsigned)g_agd[6];}

/* P4 throttle shaping and limit (see config.h). Order: mid, expo, limit type, limit percent, boost. */
static const char *const g_ts_keys[CONFIG_THROTTLE_SHAPING_COUNT]={
 "throttle_mid","throttle_expo","throttle_limit_type","throttle_limit_percent","throttle_boost"};
static const float g_ts_defaults[CONFIG_THROTTLE_SHAPING_COUNT]={50.f,0.f,0.f,100.f,0.f};
static float g_ts[CONFIG_THROTTLE_SHAPING_COUNT]={50.f,0.f,0.f,100.f,0.f};
static int ts_index(const char *key){
 if(!key)return -1;
 for(int i=0;i<(int)CONFIG_THROTTLE_SHAPING_COUNT;i++)if(!strcmp(key,g_ts_keys[i]))return i;
 return -1;
}
bool config_is_throttle_shaping_key(const char *key){return ts_index(key)>=0;}
bool config_throttle_shaping_key_is_enum(const char *key){return ts_index(key)==2;}
const char *config_throttle_shaping_key_name(unsigned index){return index<CONFIG_THROTTLE_SHAPING_COUNT?g_ts_keys[index]:NULL;}
bool config_throttle_shaping_get(const char *key,float *out){int i=ts_index(key);if(i<0||!out)return false;*out=g_ts[i];return true;}
bool config_throttle_shaping_default(const char *key,float *out){int i=ts_index(key);if(i<0||!out)return false;*out=g_ts_defaults[i];return true;}
bool config_throttle_shaping_value_valid(const char *key,float v){
 int i=ts_index(key);
 if(i<0||!isfinite(v)||v!=floorf(v))return false;
 if(i==2)return v>=0.f&&v<=2.f;
 if(i==3)return v>=25.f&&v<=100.f;
 return v>=0.f&&v<=100.f;
}
bool config_throttle_shaping_set(const char *key,float v){int i=ts_index(key);if(i<0||!config_throttle_shaping_value_valid(key,v))return false;g_ts[i]=(float)(int)v;return true;}
void config_throttle_shaping_defaults(void){for(int i=0;i<(int)CONFIG_THROTTLE_SHAPING_COUNT;i++)g_ts[i]=g_ts_defaults[i];}
const char *config_throttle_limit_type_name(unsigned type){return type==0u?"off":type==1u?"scale":type==2u?"clip":NULL;}
bool config_throttle_limit_type_parse(const char *token,unsigned *out){
 if(!token||!out)return false;
 if(!strcmp(token,"off")){*out=0u;return true;}
 if(!strcmp(token,"scale")){*out=1u;return true;}
 if(!strcmp(token,"clip")){*out=2u;return true;}
 return false;
}
unsigned config_throttle_mid(void){return (unsigned)g_ts[0];}
unsigned config_throttle_expo(void){return (unsigned)g_ts[1];}
unsigned config_throttle_limit_type(void){return (unsigned)g_ts[2];}
unsigned config_throttle_limit_percent(void){return (unsigned)g_ts[3];}
unsigned config_throttle_boost(void){return (unsigned)g_ts[4];}

/* P5 motor output limit (see config.h). Live value = active PID profile. */
static float g_motor_output_limit=100.f;
bool config_is_motor_output_limit_key(const char *key){return key&&!strcmp(key,"motor_output_limit");}
bool config_motor_output_limit_get(float *out){if(!out)return false;*out=g_motor_output_limit;return true;}
bool config_motor_output_limit_default(float *out){if(!out)return false;*out=100.f;return true;}
bool config_motor_output_limit_value_valid(float v){return isfinite(v)&&v==floorf(v)&&v>=25.f&&v<=100.f;}
bool config_motor_output_limit_set(float v){if(!config_motor_output_limit_value_valid(v))return false;g_motor_output_limit=(float)(int)v;return true;}
void config_motor_output_limit_defaults(void){g_motor_output_limit=100.f;}
unsigned config_motor_output_limit(void){return (unsigned)g_motor_output_limit;}
