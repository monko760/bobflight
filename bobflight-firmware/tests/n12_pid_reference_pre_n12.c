/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
/* pre-N12 reference PID (main eafe716a), renamed ref_* */
#include <stdbool.h>
typedef struct { float roll, pitch, yaw; } ref_pid_axis_out_t;
typedef struct { bool valid; float dt; float gyro[3], setpoint[3], error[3]; float p[3], i[3], d[3], sum[3], output[3]; } ref_pid_trace_t;
void ref_pid_init(void);void ref_pid_set_dt(float);void ref_pid_set_d_dt_floor(float);void ref_pid_update(const float[3],const float[3],ref_pid_axis_out_t*);void ref_pid_set_mixer_saturated(bool);void ref_pid_set_dterm_lpf_pt2(bool);void ref_pid_set_i_hold(bool);void ref_pid_reset_i(void);
#include "flight/config.h"
#include "flight/filter.h"
#include <math.h>
static float DT=1.f/4000.f;void ref_pid_set_dt(float dt){if(dt>0.f&&dt<0.02f)DT=dt;}
/* D-term time base. The gyro value changes once per sensor sample, so two PID
 * runs that land closer together than the nominal PID period (scheduler
 * catching up after a late slot) still span a full sample of gyro change.
 * Dividing by the short measured interval would scale D up for that cycle
 * (4.7x for 213 us at a 1 ms period). I keeps the measured interval. 0 = off. */
static float D_DT_FLOOR;void ref_pid_set_d_dt_floor(float dt){D_DT_FLOOR=(dt>0.f&&dt<0.02f)?dt:0.f;}static const float I_LIMIT=50.f;static const float OUT_LIMIT=0.4f;static float g_i[3],g_prev_err[3],g_deriv[3],g_deriv2[3];static int g_have_prev;static bool g_trace_enabled;static ref_pid_trace_t g_trace;
/* Safety S1. g_mixer_sat: the mixer had to scale the last PID output down
 * (set by mixer_update after every armed cascade). g_dterm_pt2: second
 * D-term LPF stage, on for 8 kHz / DLPF-0 gyro builds (see pid.h). */
static bool g_mixer_sat,g_dterm_pt2,g_i_hold;
void ref_pid_set_mixer_saturated(bool saturated){g_mixer_sat=saturated;}
void ref_pid_set_dterm_lpf_pt2(bool enabled){g_dterm_pt2=enabled;g_deriv2[0]=g_deriv[0];g_deriv2[1]=g_deriv[1];g_deriv2[2]=g_deriv[2];}
bool ref_pid_dterm_lpf_pt2(void){return g_dterm_pt2;}
void ref_pid_trace_enable(bool enabled){g_trace_enabled=enabled;g_trace=(ref_pid_trace_t){0};}bool ref_pid_trace_read(ref_pid_trace_t *out){if(!out)return false;*out=g_trace;return g_trace_enabled&&g_trace.valid;}
void ref_pid_reset_i(void){g_i[0]=g_i[1]=g_i[2]=0.f;}
void ref_pid_set_i_hold(bool hold){g_i_hold=hold;if(hold)ref_pid_reset_i();}
void ref_pid_init(void){g_i_hold=false;g_trace=(ref_pid_trace_t){0};g_i[0]=g_i[1]=g_i[2]=0.f;g_prev_err[0]=g_prev_err[1]=g_prev_err[2]=0.f;g_have_prev=0;g_deriv[0]=g_deriv[1]=g_deriv[2]=0;g_deriv2[0]=g_deriv2[1]=g_deriv2[2]=0;g_mixer_sat=false;}
void ref_pid_update(const float gyro_dps[3],const float setpoint_dps[3],ref_pid_axis_out_t *out){if(g_trace_enabled)g_trace=(ref_pid_trace_t){0};const bf_config_t *cfg=config_get();float kp[3],ki[3],kd[3];if(!out)return;out->roll=0.f;out->pitch=0.f;out->yaw=0.f;if(!gyro_dps||!setpoint_dps||!cfg)return;kp[0]=cfg->pid_roll_p;ki[0]=cfg->pid_roll_i;kd[0]=cfg->pid_roll_d;kp[1]=cfg->pid_pitch_p;ki[1]=cfg->pid_pitch_i;kd[1]=cfg->pid_pitch_d;kp[2]=cfg->pid_yaw_p;ki[2]=cfg->pid_yaw_i;kd[2]=cfg->pid_yaw_d;
 float axes[3];for(int a=0;a<3;a++){if(!isfinite(gyro_dps[a])||!isfinite(setpoint_dps[a])){ref_pid_init();return;}const float err=setpoint_dps[a]-gyro_dps[a];float d=0.f;if(g_have_prev)d=-(gyro_dps[a]-g_prev_err[a])/(DT>D_DT_FLOOR?DT:D_DT_FLOOR);g_prev_err[a]=gyro_dps[a];float d_f;if(g_dterm_pt2){/* two PT1 stages, -3 dB still at dterm_lpf_hz */const float s_alpha=filter_lpf_alpha(cfg->dterm_lpf_hz*FILTER_PT2_STAGE_SCALE,DT);g_deriv[a]=filter_lpf_step(&g_deriv[a],d,s_alpha);d_f=g_deriv2[a]=filter_lpf_step(&g_deriv2[a],g_deriv[a],s_alpha);}else{const float d_alpha=filter_lpf_alpha(cfg->dterm_lpf_hz,DT);d_f=g_deriv[a]=filter_lpf_step(&g_deriv[a],d,d_alpha);}const float p_term=kp[a]*err;const float d_term=kd[a]*d_f;float i_term=g_i_hold?0.f:ki[a]*g_i[a];float u_pre=p_term+i_term+d_term;if(g_i_hold){g_i[a]=0.f;i_term=0.f;u_pre=p_term+d_term;}else if(!(fabsf(u_pre)>=OUT_LIMIT&&(u_pre*err)>0.f)){float i_cand=g_i[a]+err*DT;if(i_cand>I_LIMIT)i_cand=I_LIMIT;else if(i_cand<-I_LIMIT)i_cand=-I_LIMIT;/* S1 anti-windup: while the mixer is saturated, I may only shrink */if(g_mixer_sat&&fabsf(i_cand)>fabsf(g_i[a]))i_cand=g_i[a];g_i[a]=i_cand;i_term=ki[a]*g_i[a];u_pre=p_term+i_term+d_term;}axes[a]=u_pre;if(g_trace_enabled){g_trace.dt=DT;g_trace.gyro[a]=gyro_dps[a];g_trace.setpoint[a]=setpoint_dps[a];g_trace.error[a]=err;g_trace.p[a]=p_term;g_trace.i[a]=i_term;g_trace.d[a]=d_term;g_trace.sum[a]=u_pre;}if(axes[a]>OUT_LIMIT)axes[a]=OUT_LIMIT;if(axes[a]<-OUT_LIMIT)axes[a]=-OUT_LIMIT;}g_have_prev=1;out->roll=axes[0];out->pitch=axes[1];out->yaw=axes[2];if(g_trace_enabled){for(unsigned a=0;a<3;a++)g_trace.output[a]=axes[a];g_trace.valid=true;}}
