/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 */
#include "flight/pid.h"
#include "flight/config.h"
#include "flight/filter.h"
#include <math.h>
static float DT=1.f/4000.f;void pid_set_dt(float dt){if(dt>0.f&&dt<0.02f)DT=dt;}
/* D-term time base. The gyro value changes once per sensor sample, so two PID
 * runs that land closer together than the nominal PID period (scheduler
 * catching up after a late slot) still span a full sample of gyro change.
 * Dividing by the short measured interval would scale D up for that cycle
 * (4.7x for 213 us at a 1 ms period). I keeps the measured interval. 0 = off. */
static float D_DT_FLOOR;void pid_set_d_dt_floor(float dt){D_DT_FLOOR=(dt>0.f&&dt<0.02f)?dt:0.f;}static const float I_LIMIT=50.f;static const float OUT_LIMIT=0.4f;static float g_i[3],g_prev_err[3],g_deriv[3],g_deriv2[3];static int g_have_prev;static bool g_trace_enabled;static pid_trace_t g_trace;
/* Safety S1. g_mixer_sat: the mixer had to scale the last PID output down
 * (set by mixer_update after every armed cascade). g_dterm_pt2: second
 * D-term LPF stage, on for 8 kHz / DLPF-0 gyro builds (see pid.h). */
static bool g_mixer_sat,g_dterm_pt2,g_i_hold;
/* N12 PID extras state. Defaults (feedforward 0, tpa_rate 0, iterm_relax 0) keep
 * the output bit-identical to pre-N12. */
static float g_prev_setpoint[3],g_ff_filt[3],g_sp_lpf[2],g_throttle;static int g_sp_lpf_init;
/* P3 Anti-Gravity / D-Min state. Defaults (antigravity_gain 1, d_min_* 0) never touch
 * these and keep the output bit-identical to pre-P3. g_ag_profile: the PID profile the
 * state belongs to; a profile switch clears it on the next update. */
static float g_thr_lpf,g_ag_scale,g_dm_sp[3],g_dm_boost[3];static int g_thr_lpf_init;static unsigned g_ag_profile;
static void p3_reset(void){g_thr_lpf=0.f;g_thr_lpf_init=0;g_ag_scale=1.f;for(int a=0;a<3;a++){g_dm_sp[a]=0.f;g_dm_boost[a]=0.f;}g_ag_profile=config_pid_profile();}
/* Throttle lag that counts as a full Anti-Gravity boost (normalized throttle). */
#define AG_FULL_LAG 0.1f
/* Demand (dps/s, gyro D derivative + advance-weighted setpoint derivative) that gives a
 * full D-Min boost at d_min_gain 100. */
#define DMIN_FULL_DEMAND 1000.f
void pid_set_throttle(float throttle_01){g_throttle=isfinite(throttle_01)?(throttle_01<0.f?0.f:throttle_01>1.f?1.f:throttle_01):0.f;}
void pid_set_mixer_saturated(bool saturated){g_mixer_sat=saturated;}
void pid_set_dterm_lpf_pt2(bool enabled){g_dterm_pt2=enabled;g_deriv2[0]=g_deriv[0];g_deriv2[1]=g_deriv[1];g_deriv2[2]=g_deriv[2];}
bool pid_dterm_lpf_pt2(void){return g_dterm_pt2;}
void pid_trace_enable(bool enabled){g_trace_enabled=enabled;g_trace=(pid_trace_t){0};}bool pid_trace_read(pid_trace_t *out){if(!out)return false;*out=g_trace;return g_trace_enabled&&g_trace.valid;}
void pid_reset_i(void){g_i[0]=g_i[1]=g_i[2]=0.f;}
void pid_set_i_hold(bool hold){g_i_hold=hold;if(hold)pid_reset_i();}
void pid_init(void){g_i_hold=false;g_trace=(pid_trace_t){0};g_i[0]=g_i[1]=g_i[2]=0.f;g_prev_err[0]=g_prev_err[1]=g_prev_err[2]=0.f;g_have_prev=0;g_deriv[0]=g_deriv[1]=g_deriv[2]=0;g_deriv2[0]=g_deriv2[1]=g_deriv2[2]=0;g_mixer_sat=false;g_prev_setpoint[0]=g_prev_setpoint[1]=g_prev_setpoint[2]=0.f;g_ff_filt[0]=g_ff_filt[1]=g_ff_filt[2]=0.f;g_sp_lpf[0]=g_sp_lpf[1]=0.f;g_sp_lpf_init=0;g_throttle=0.f;p3_reset();}
void pid_update(const float gyro_dps[3],const float setpoint_dps[3],pid_axis_out_t *out){if(g_trace_enabled)g_trace=(pid_trace_t){0};const bf_config_t *cfg=config_get();float kp[3],ki[3],kd[3];if(!out)return;out->roll=0.f;out->pitch=0.f;out->yaw=0.f;if(!gyro_dps||!setpoint_dps||!cfg)return;kp[0]=cfg->pid_roll_p;ki[0]=cfg->pid_roll_i;kd[0]=cfg->pid_roll_d;kp[1]=cfg->pid_pitch_p;ki[1]=cfg->pid_pitch_i;kd[1]=cfg->pid_pitch_d;kp[2]=cfg->pid_yaw_p;ki[2]=cfg->pid_yaw_i;kd[2]=cfg->pid_yaw_d;
 /* N12 TPA: tpa_rate 0 -> exact 1.0f (no scaling applied). */
 float tpa_scale=1.f;{const unsigned tpa_rate=config_tpa_rate();if(tpa_rate>0u){const float bp=(float)config_tpa_breakpoint()/100.f;if(g_throttle>bp&&bp<1.f){const float lo=1.f-(float)tpa_rate/100.f;tpa_scale=1.f-((float)tpa_rate/100.f)*((g_throttle-bp)/(1.f-bp));if(tpa_scale<lo)tpa_scale=lo;if(tpa_scale>1.f)tpa_scale=1.f;}}}
 const bool relax_on=config_iterm_relax();const float relax_alpha=relax_on?filter_lpf_alpha((float)config_iterm_relax_cutoff_hz(),DT):1.f;
 /* These cutoffs are shared by all three axes for this PID sample. Compute
  * their transcendental coefficients once instead of once per axis. */
 const float dterm_alpha=filter_lpf_alpha(cfg->dterm_lpf_hz,DT);
 const float dterm_pt2_alpha=g_dterm_pt2?
     filter_lpf_alpha(cfg->dterm_lpf_hz*FILTER_PT2_STAGE_SCALE,DT):dterm_alpha;
 float dmin_sp_alpha=0.f;bool dmin_sp_alpha_ready=false;
 /* P3: a PID profile switch starts Anti-Gravity / D-Min from a clean state. */
 if(config_pid_profile()!=g_ag_profile)p3_reset();
 /* P3 Anti-Gravity: PT1 throttle baseline at antigravity_cutoff_hz; the lag between the
  * throttle and its baseline (punch or chop) raises the I gain from 1x toward
  * antigravity_gain x, and decays back to 1x as the baseline catches up. */
 g_ag_scale=1.f;
 {const float ag_gain=config_antigravity_gain();
  if(ag_gain>1.f&&isfinite(ag_gain)){
   if(!g_thr_lpf_init){g_thr_lpf=g_throttle;g_thr_lpf_init=1;}
   else g_thr_lpf=filter_lpf_step(&g_thr_lpf,g_throttle,filter_lpf_alpha((float)config_antigravity_cutoff_hz(),DT));
   float lag=fabsf(g_throttle-g_thr_lpf)/AG_FULL_LAG;if(!isfinite(lag))lag=0.f;if(lag>1.f)lag=1.f;
   g_ag_scale=1.f+(ag_gain-1.f)*lag;
   if(!isfinite(g_ag_scale)||g_ag_scale<1.f)g_ag_scale=1.f;
  }else{g_thr_lpf_init=0;}}
 float axes[3];for(int a=0;a<3;a++){if(!isfinite(gyro_dps[a])||!isfinite(setpoint_dps[a])){pid_init();return;}const float err=setpoint_dps[a]-gyro_dps[a];float d=0.f;if(g_have_prev)d=-(gyro_dps[a]-g_prev_err[a])/(DT>D_DT_FLOOR?DT:D_DT_FLOOR);g_prev_err[a]=gyro_dps[a];float d_f;if(g_dterm_pt2){/* two PT1 stages, -3 dB still at dterm_lpf_hz */g_deriv[a]=filter_lpf_step(&g_deriv[a],d,dterm_pt2_alpha);d_f=g_deriv2[a]=filter_lpf_step(&g_deriv2[a],g_deriv[a],dterm_pt2_alpha);}else{d_f=g_deriv[a]=filter_lpf_step(&g_deriv[a],d,dterm_alpha);}float p_term=kp[a]*err;float d_term=kd[a]*d_f;
 /* N12 feedforward: setpoint derivative (0 on the first tick after pid_init), PT1 at dterm_lpf_hz (one stage, also on PT2 D-term builds). */
 float sp_d=0.f;if(g_have_prev)sp_d=(setpoint_dps[a]-g_prev_setpoint[a])/(DT>D_DT_FLOOR?DT:D_DT_FLOOR);g_prev_setpoint[a]=setpoint_dps[a];
 const float ff_f=g_ff_filt[a]=filter_lpf_step(&g_ff_filt[a],sp_d,dterm_alpha);
 const float kf=config_pid_feedforward((unsigned)a);const float ff_term=kf==0.f?0.f:kf*ff_f;
 /* P3 D-Min: resting D at d_min, boosted toward kd by gyro-derivative and
  * advance-weighted setpoint-derivative demand. Off (D at kd) when d_min == 0 or d_min >= kd. */
 {const float dmin=config_d_min((unsigned)a);
  if(dmin>0.f&&dmin<kd[a]&&isfinite(dmin)){
   if(!dmin_sp_alpha_ready){dmin_sp_alpha=filter_lpf_alpha(25.f,DT);dmin_sp_alpha_ready=true;}
   g_dm_sp[a]=g_have_prev?filter_lpf_step(&g_dm_sp[a],sp_d,dmin_sp_alpha):0.f;
   float demand=fabsf(d_f)+((float)config_d_min_advance()/100.f)*fabsf(g_dm_sp[a]);
   float boost=isfinite(demand)?demand*((float)config_d_min_gain()/100.f)/DMIN_FULL_DEMAND:0.f;
   if(!(boost>0.f)){boost=0.f;} if(boost>1.f){boost=1.f;}
   g_dm_boost[a]=boost;
   d_term=(dmin+(kd[a]-dmin)*boost)*d_f;
   if(!isfinite(d_term))d_term=kd[a]*d_f;
  }else{g_dm_sp[a]=0.f;g_dm_boost[a]=0.f;}}
 if(tpa_scale!=1.f){p_term*=tpa_scale;d_term*=tpa_scale;}
 /* N12 I-term relax (roll/pitch only). */
 float i_step=err*DT;
 if(a<2){if(!g_sp_lpf_init)g_sp_lpf[a]=setpoint_dps[a];else g_sp_lpf[a]=filter_lpf_step(&g_sp_lpf[a],setpoint_dps[a],relax_on?relax_alpha:1.f);
  if(relax_on){const float sp_hp=fabsf(setpoint_dps[a]-g_sp_lpf[a]);float relax=1.f-sp_hp/40.f;if(relax<0.f)relax=0.f;if(relax>1.f)relax=1.f;i_step=err*DT*relax;}}
float i_term=g_i_hold?0.f:ki[a]*g_i[a];if(g_ag_scale!=1.f)i_term*=g_ag_scale;float u_pre=p_term+i_term+d_term;if(kf!=0.f)u_pre+=ff_term;if(g_i_hold){g_i[a]=0.f;i_term=0.f;u_pre=p_term+d_term;if(kf!=0.f)u_pre+=ff_term;}else if(!(fabsf(u_pre)>=OUT_LIMIT&&(u_pre*err)>0.f)){float i_cand=g_i[a]+i_step;if(i_cand>I_LIMIT)i_cand=I_LIMIT;else if(i_cand<-I_LIMIT)i_cand=-I_LIMIT;/* S1 anti-windup: while the mixer is saturated, I may only shrink */if(g_mixer_sat&&fabsf(i_cand)>fabsf(g_i[a]))i_cand=g_i[a];g_i[a]=i_cand;i_term=ki[a]*g_i[a];if(g_ag_scale!=1.f)i_term*=g_ag_scale;u_pre=p_term+i_term+d_term;if(kf!=0.f)u_pre+=ff_term;}axes[a]=u_pre;if(g_trace_enabled){g_trace.dt=DT;g_trace.gyro[a]=gyro_dps[a];g_trace.setpoint[a]=setpoint_dps[a];g_trace.error[a]=err;g_trace.p[a]=p_term;g_trace.i[a]=i_term;g_trace.d[a]=d_term;g_trace.sum[a]=u_pre;}if(axes[a]>OUT_LIMIT)axes[a]=OUT_LIMIT;if(axes[a]<-OUT_LIMIT)axes[a]=-OUT_LIMIT;}g_have_prev=1;g_sp_lpf_init=1;out->roll=axes[0];out->pitch=axes[1];out->yaw=axes[2];if(g_trace_enabled){for(unsigned a=0;a<3;a++)g_trace.output[a]=axes[a];g_trace.valid=true;}}
