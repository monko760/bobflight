/* SPDX-License-Identifier: Apache-2.0
 * Actual task routing + rates + PID + attitude with mock RX/clock/arming/motors.
 * Mock arming is test-only. No physical motor or flight qualification.
 * Axis indexes are zero-based: roll=0, pitch=1, yaw=2.
 */
#include "sched/tasks.h"
#include "flight/arming.h"
#include "flight/attitude.h"
#include "flight/config.h"
#include "flight/mode_range.h"
#include "flight/horizon.h"
#include "flight/failsafe.h"
#include "flight/pid.h"
#include "flight/mixer.h"
#include "drivers/gyro.h"
#include "drivers/dshot.h"
#include "drivers/rx.h"
#include "drivers/cli.h"
#include "hal/hal.h"
#include <math.h>
#include <stdio.h>
#include <string.h>

static uint64_t now;
static arm_state_t arm=ARM_DISARMED;
static bool healthy=true, calibrating, override, fresh=true,usb=true,gyro_ok=true;
static float rc[16], gyro[3], accel[3]={0,0.5f,0.8660254f};
static bool gyro_flight=true;
bool gyro_flight_ready(void){return gyro_flight;}
static float motors[4];
static pid_axis_out_t captured;
static unsigned filter_calls;
uint64_t hal_micros(void){return now;}
uint32_t hal_millis(void){return (uint32_t)(now/1000u);}
bool hal_usb_cdc_connected(void){return usb;}
arm_state_t arming_state(void){return arm;}
void arming_disarm(void){arm=ARM_DISARMED;}
bool arming_try_arm(void){return false;}
const char *arming_block_reason(void){return "stub";}
void gyro_calibration_tick(void){}
bool gyro_manual_calibration_active(void){return calibrating;}
bool gyro_sample(float out[3]){memcpy(out,gyro,sizeof(gyro));return gyro_ok;}
void gyro_filter(const float in[3],float out[3]){filter_calls++;memcpy(out,in,sizeof(gyro));}
const float *gyro_accel_g(void){return accel;}
bool gyro_calibrated(void){return gyro_ok;}
const float *rx_channels(void){return rc;}
bool rx_frame_fresh(void){return fresh;}
void rx_poll(void){}
void cli_poll(void){}
void failsafe_tick(uint32_t t){(void)t;}
failsafe_stage_t failsafe_stage(void) { return override ? FAILSAFE_STAGE_HOLD : FAILSAFE_STAGE_IDLE; }
bool failsafe_command_override(float s[4]){
    if(!override)return false;
    s[0]=s[1]=s[2]=0.f;
    return true;
}
bool dshot_is_healthy(void){return healthy;}
void dshot_write(const float m[4]){memcpy(motors,m,sizeof(motors));}
void mixer_update(const pid_axis_out_t *p,float t,float out[4]){
    captured=*p;for(unsigned i=0;i<4;i++)out[i]=t;
}
#define CHECK(c) do{if(!(c)){fprintf(stderr,"control mode FAIL %d: %s\n",__LINE__,#c);return 1;}}while(0)
#define NEAR(a,b) (fabsf((a)-(b))<0.000002f)
static void tick(uint64_t dt){now+=dt;loop_gyro();loop_filter();loop_pid();loop_mixer_dshot();}
static bool prime(control_mode_t mode){
    arm=ARM_DISARMED;override=false;healthy=true;calibrating=false;
    bench_motor_test(0);loop_mixer_dshot();
    attitude_init();rc[4]=0;rc[3]=0.4f;
    if(!control_source_set(false) || !control_mode_set(mode))return false;
    tick(1000);rc[4]=1;arm=ARM_ARMED;tick(1000); /* actual task primes; mock arm only */
    return true;
}
static bool configure(void){
    config_init();
    return config_set_key("rate_center_roll",100) && config_set_key("rate_center_pitch",100) && config_set_key("rate_center_yaw",100) &&
        config_set_key("rate_max_roll",100) && config_set_key("rate_max_pitch",100) && config_set_key("rate_max_yaw",100) &&
        config_set_key("pid_roll_p",0.001f) && config_set_key("pid_pitch_p",0.001f) && config_set_key("pid_yaw_p",0.001f) &&
        config_set_key("pid_roll_i",0) && config_set_key("pid_pitch_i",0) && config_set_key("pid_yaw_i",0) &&
        config_set_key("pid_roll_d",0) && config_set_key("pid_pitch_d",0);
}
int main(void){
    mode_range_init();
    CHECK(control_mode_get()==CONTROL_MODE_ANGLE);
    CHECK(strcmp(control_mode_name(),"angle")==0);
    /* Unified build: manual selection only; all three modes selectable and the
     * mode-aware arming gate enforces sensor requirements at arm time. */
    CHECK(!control_source_set(true));
    CHECK(control_source_set(false));
    CHECK(control_mode_requested()==CONTROL_MODE_ANGLE);
    CHECK(control_mode_set(CONTROL_MODE_ACRO));
    CHECK(control_mode_requested()==CONTROL_MODE_ACRO);
    CHECK(control_mode_get()==CONTROL_MODE_ACRO);
    CHECK(control_mode_set(CONTROL_MODE_HORIZON));
    CHECK(control_mode_requested()==CONTROL_MODE_HORIZON);
    CHECK(control_mode_set(CONTROL_MODE_ANGLE));
    CHECK(arm==ARM_DISARMED);
    /* N1: staged failsafe never levels on unqualified gravity (no fake
     * leveling) and never disarms for it in the air either: it holds zero
     * body rates (rate fallback), and levels again once gravity qualifies. */
    rc[3]=0.4f;rc[4]=1;tick(1000); /* consume the mode_range_init revision while disarmed */
    arm=ARM_ARMED;gyro_flight=false;override=true;tick(1000);
    CHECK(arm==ARM_ARMED);CHECK(control_level_fallback()==LEVEL_FALLBACK_GRAVITY);
    CHECK(strcmp(control_level_fallback_name(),"failsafe-gravity-unqualified")==0);
    CHECK(strcmp(control_effective_name(),"acro")==0);CHECK(control_level_fallback_count()==1);
    gyro_flight=true;tick(1000);
    CHECK(arm==ARM_ARMED);CHECK(control_level_fallback()==LEVEL_FALLBACK_NONE);
    CHECK(strcmp(control_effective_name(),"angle")==0);CHECK(control_level_fallback_count()==1);
    override=false;arm=ARM_DISARMED;
    /* Real mixer/DShot endpoint: no gyro required, flight stays disarmed. */
    gyro_ok=false;rc[3]=0;rc[4]=1;CHECK(!bench_switch_start());
    rc[4]=-1;CHECK(bench_switch_start());CHECK(bench_motor_active());
    CHECK(!bench_motor_pulse(1,8));CHECK(!bench_motor_seq_start());
    CHECK(!mode_range_set(MODE_ARM,true,2,1751,2100));
    tick(1000);for(unsigned i=0;i<4;i++)CHECK(motors[i]==0);
    rc[4]=0;tick(1000);CHECK(motors[0]==0);
    CHECK(strcmp(bench_switch_status(),"waiting-for-high")==0);
    rc[4]=1;tick(1000);CHECK(arm==ARM_DISARMED);
    for(unsigned i=0;i<4;i++)CHECK(NEAR(motors[i],0.08f));
    CHECK(strcmp(bench_switch_status(),"running-8-percent")==0);
    for(unsigned i=0;i<3001;i++)tick(1000);
    for(unsigned i=0;i<4;i++)CHECK(motors[i]==0);
    tick(1000);CHECK(motors[0]==0); /* held-high cannot restart */
    rc[4]=-1;tick(1000);rc[4]=1;tick(1000);CHECK(motors[0]>0);
    rc[4]=-1;tick(1000);CHECK(motors[0]==0);bench_switch_stop();tick(1000);
    for(unsigned failure=0;failure<7;failure++){
      fresh=true;healthy=true;usb=true;calibrating=false;rc[3]=0;rc[4]=-1;
      CHECK(bench_switch_start());tick(1000);rc[4]=1;tick(1000);CHECK(motors[0]>0);
      if(failure==0)fresh=false;
      if(failure==1)usb=false;
      if(failure==2)healthy=false;
      if(failure==3)calibrating=true;
      if(failure==4)rc[3]=0.2f;
      if(failure==5)rc[4]=NAN;
      tick(failure==6?21000:1000);
      for(unsigned i=0;i<4;i++)CHECK(motors[i]==0);
      CHECK(!bench_motor_active());
      const char *reasons[]={"receiver-stale","usb-disconnected","dshot-unhealthy","manual-calibration","throttle-not-low","aux1-invalid","mixer-gap-over-20ms"};
      CHECK(strcmp(bench_switch_status(),reasons[failure])==0);
    }
    fresh=true;healthy=true;usb=true;calibrating=false;rc[3]=0;rc[4]=-1;
    CHECK(bench_switch_start());tick(1000);rc[4]=1;tick(1000);
    CHECK(bench_motor_test(0));CHECK(bench_motor_active());tick(1000);CHECK(!bench_motor_active());
    rc[4]=-1;CHECK(bench_switch_start());
    for(unsigned i=0;i<60001;i++)tick(1000);
    CHECK(!bench_motor_active());
    gyro_ok=true;
    CHECK(configure());
    CHECK(!control_mode_set((control_mode_t)99));
    CHECK(!control_mode_set((control_mode_t)-1));
    CHECK(control_mode_get()==CONTROL_MODE_ANGLE);
    CHECK(control_mode_set(CONTROL_MODE_ACRO));CHECK(arm==ARM_DISARMED);
    arm=ARM_ARMED;CHECK(!control_mode_set(CONTROL_MODE_ANGLE));CHECK(!control_source_set(true));arm=ARM_DISARMED;
    calibrating=true;CHECK(!control_mode_set(CONTROL_MODE_ANGLE));
    CHECK(!control_source_set(true));CHECK(!mode_range_set(MODE_HORIZON,true,2,1301,1700));calibrating=false;
    CHECK(bench_motor_pulse(1,10));CHECK(!control_mode_set(CONTROL_MODE_ANGLE));
    loop_mixer_dshot();CHECK(bench_motor_test(0));
    CHECK(bench_motor_active());CHECK(!control_mode_set(CONTROL_MODE_ANGLE));CHECK(!control_source_set(true));
    loop_mixer_dshot();CHECK(control_mode_set(CONTROL_MODE_ANGLE));

    /* Acro ignores tilt in setpoints; exact expo=0 shaped rates: 100,-50,50 dps. */
    rc[0]=1;rc[1]=-0.51f;rc[2]=0.51f;gyro[0]=10;gyro[1]=-20;gyro[2]=5;
    CHECK(prime(CONTROL_MODE_ACRO));CHECK(NEAR(captured.roll,0));tick(1000);
    CHECK(arm==ARM_ARMED);
    CHECK(NEAR(captured.roll,0.09f));CHECK(NEAR(captured.pitch,-0.03f));CHECK(NEAR(captured.yaw,0.045f));
    /* Actual Angle outer-loop routing remains the default path. */
    CHECK(prime(CONTROL_MODE_ANGLE));tick(1000);
    float desired[3];attitude_setpoint(rc,desired);
    CHECK(NEAR(captured.roll,0.001f*(desired[0]-gyro[0])));
    CHECK(NEAR(captured.pitch,0.001f*(desired[1]-gyro[1])));
    CHECK(NEAR(captured.yaw,0.001f*(desired[2]-gyro[2])));
    /* Failsafe leveling override takes precedence over selected Acro. */
    CHECK(prime(CONTROL_MODE_ACRO));override=true;tick(1000);
    float neutral[4]={0,0,0,0.4f};attitude_setpoint(neutral,desired);
    CHECK(control_mode_get()==CONTROL_MODE_ACRO);
    CHECK(NEAR(captured.roll,0.001f*(desired[0]-gyro[0])));
    CHECK(NEAR(captured.pitch,0.001f*(desired[1]-gyro[1])));
    CHECK(NEAR(captured.yaw,-0.001f*gyro[2]));
    override=false;tick(1000);CHECK(NEAR(captured.roll,0.09f));

    /* Horizon routing uses production blending and preserves rate-feedback units. */
    rc[0]=0.55f;rc[1]=-0.2f;rc[2]=0.51f;
    CHECK(prime(CONTROL_MODE_HORIZON));tick(1000);horizon_setpoint(rc,desired);
    CHECK(NEAR(captured.roll,0.001f*(desired[0]-gyro[0])));
    CHECK(NEAR(captured.pitch,0.001f*(desired[1]-gyro[1])));
    CHECK(NEAR(captured.yaw,0.001f*(desired[2]-gyro[2])));
    CHECK(strcmp(control_effective_name(),"horizon")==0);
    override=true;tick(1000);attitude_setpoint(neutral,desired);
    CHECK(strcmp(control_effective_name(),"angle")==0);
    CHECK(NEAR(captured.roll,0.001f*(desired[0]-gyro[0])));override=false;

    /* Mode ranges are configuration storage only; routing is manual. */
    arm=ARM_DISARMED;loop_mixer_dshot();
    CHECK(mode_range_set(MODE_ANGLE,true,2,900,1300));
    CHECK(mode_range_set(MODE_HORIZON,true,2,1301,1700));
    CHECK(mode_range_set(MODE_ACRO,true,2,1701,2100));
    CHECK(!control_source_set(true)); /* AUX routing stays retired even with ranges configured */
    CHECK(control_mode_set(CONTROL_MODE_ANGLE));
    rc[5]=1;CHECK(control_mode_requested()==CONTROL_MODE_ANGLE); /* manual ignores aux channels */
    CHECK(control_mode_set(CONTROL_MODE_ACRO));
    CHECK(control_mode_requested()==CONTROL_MODE_ACRO);
    CHECK(!control_mode_conflict());
    arm=ARM_DISARMED;loop_mixer_dshot();
    CHECK(mode_range_set(MODE_ARM,true,2,900,2100));
    CHECK(mode_range_is_active(MODE_ARM));tick(1000);CHECK(arm==ARM_DISARMED);
    mode_range_reset();CHECK(!mode_range_get(MODE_ACRO)->enabled);CHECK(!mode_range_get(MODE_HORIZON)->enabled);
    CHECK(control_source_set(false));

    /* Real PID I integration follows measured invocation time at dividers 1/2/4/8. */
    memset(gyro,0,sizeof(gyro));rc[0]=1;rc[1]=rc[2]=0;
    CHECK(config_set_key("pid_roll_p",0));CHECK(config_set_key("pid_roll_i",0.005f));
    for(unsigned div=1;div<=8;div*=2){
        CHECK(prime(CONTROL_MODE_ACRO));
        for(unsigned i=0;i<div;i++){now+=1000;loop_gyro();loop_filter();}
        loop_pid();loop_mixer_dshot();
        CHECK(NEAR(captured.roll,0.0005f*(float)div));
    }
    /* N5: low throttle with airmode off zeroes only I (P is 0 here, so output 0);
     * raising the stick again keeps the timing epoch, so I resumes at once
     * instead of a re-prime cycle with zero output. */
    CHECK(prime(CONTROL_MODE_ACRO));tick(1000);CHECK(NEAR(captured.roll,0.0005f));
    rc[3]=0;tick(1000);CHECK(NEAR(captured.roll,0));
    rc[3]=0.4f;tick(1000);CHECK(NEAR(captured.roll,0.0005f));
    tick(1000);CHECK(NEAR(captured.roll,0.001f));
    /* Existing health and invalid-time disarming stays in place, even in Acro. */
    healthy=false;tick(1000);CHECK(arm==ARM_DISARMED);
    for(unsigned i=0;i<4;i++)CHECK(motors[i]==0);
    CHECK(prime(CONTROL_MODE_ACRO));loop_pid();CHECK(arm==ARM_DISARMED);
    /* Acro is gyro-only even when the estimator cannot initialize. N1: the
     * quaternion estimator seeds at either vertical pose (no singularity), and
     * leveled modes without attitude fly rate fallback instead of disarming. */
    const control_mode_t modes[]={CONTROL_MODE_ACRO,CONTROL_MODE_ANGLE,CONTROL_MODE_HORIZON};
    const char *mode_names[]={"acro","angle","horizon"};
    const float invalid_attitudes[][3]={{1,0,0},{-1,0,0},{0,0,0},{NAN,0,1},{0,INFINITY,1}};
    for(unsigned m=0;m<3;m++)for(unsigned pose=0;pose<5;pose++){
        gyro_ok=true;gyro_flight=true;fresh=true;
        memset(gyro,0,sizeof gyro);accel[0]=accel[1]=0;accel[2]=1;
        CHECK(prime(modes[m]));
        memcpy(accel,invalid_attitudes[pose],sizeof accel);attitude_init();
        if(modes[m]==CONTROL_MODE_ACRO)gyro_flight=false;
        const bool vertical=pose<2,fallback=!vertical && modes[m]!=CONTROL_MODE_ACRO;
        unsigned filtered=filter_calls;tick(1000);
        CHECK(attitude_ready()==vertical);CHECK(filter_calls==filtered+1);
        CHECK(arm==ARM_ARMED);CHECK(motors[0]>0);
        CHECK(control_level_fallback()==(fallback?LEVEL_FALLBACK_ATTITUDE:LEVEL_FALLBACK_NONE));
        CHECK(strcmp(control_effective_name(),fallback?"acro":mode_names[m])==0);
        /* Recovery: gravity returns, the estimate seeds and leveling resumes. */
        accel[0]=accel[1]=0;accel[2]=1;tick(1000);
        CHECK(attitude_ready());CHECK(arm==ARM_ARMED);
        CHECK(control_level_fallback()==LEVEL_FALLBACK_NONE);
        CHECK(strcmp(control_effective_name(),mode_names[m])==0);
    }
    /* Ground: leveled arming is still refused without attitude; disarmed,
     * no fallback is reported or counted and the requested mode is shown. */
    {
        const uint32_t engaged=control_level_fallback_count();
        arm=ARM_DISARMED;tick(1000); /* stop frame clears pending output */
        accel[0]=accel[1]=accel[2]=0;
        CHECK(control_mode_set(CONTROL_MODE_ANGLE));attitude_init();rc[4]=0;tick(1000);rc[4]=1;tick(1000);
        CHECK(arm==ARM_DISARMED);CHECK(!attitude_ready());CHECK(control_level_fallback()==LEVEL_FALLBACK_NONE);
        CHECK(strcmp(control_effective_name(),"angle")==0);CHECK(control_level_fallback_count()==engaged);
        accel[2]=1;
    }
    /* HOLD/LAND without attitude, even when the pilot mode is Acro: no disarm,
     * zero-rate hold at the failsafe throttle, leveled again on recovery. */
    accel[0]=accel[1]=0;accel[2]=1;
    CHECK(prime(CONTROL_MODE_ACRO));override=true;gyro_flight=true;
    accel[2]=0;attitude_init();tick(1000);
    CHECK(arm==ARM_ARMED);CHECK(control_level_fallback()==LEVEL_FALLBACK_ATTITUDE);
    CHECK(strcmp(control_effective_name(),"acro")==0);
    CHECK(NEAR(captured.roll,-0.001f*gyro[0]));CHECK(NEAR(captured.pitch,-0.001f*gyro[1]));
    accel[2]=1;tick(1000);
    CHECK(arm==ARM_ARMED);CHECK(control_level_fallback()==LEVEL_FALLBACK_NONE);
    CHECK(strcmp(control_effective_name(),"angle")==0);
    override=false;
    /* Actual gyro faults are still fatal to every mode, and invalid samples
     * never advance the filter chain or contaminate persistent DSP state. */
    for(unsigned m=0;m<3;m++)for(unsigned fault=0;fault<4;fault++){
        accel[0]=accel[1]=0;accel[2]=1;memset(gyro,0,sizeof gyro);gyro_ok=true;
        CHECK(prime(modes[m]));
        if(fault==0)gyro_ok=false;
        else gyro[fault-1]=(fault==2)?INFINITY:NAN;
        unsigned filtered=filter_calls;tick(1000);
        CHECK(arm==ARM_DISARMED);CHECK(filter_calls==filtered);CHECK(!attitude_ready());
        for(unsigned i=0;i<4;i++)CHECK(motors[i]==0);
    }
    gyro_ok=true;memset(gyro,0,sizeof gyro);
    /* A repeated, backward or over-10ms gyro timestamp is invalid for Acro,
     * even if its separate PID interval would otherwise be acceptable. */
    for(unsigned fault=0;fault<3;fault++){
        CHECK(prime(CONTROL_MODE_ACRO));unsigned filtered=filter_calls;
        if(fault==0)tick(0);
        else if(fault==1){now-=1;tick(0);}
        else tick(10001);
        CHECK(arm==ARM_DISARMED);CHECK(filter_calls==filtered);CHECK(!attitude_ready());
        for(unsigned i=0;i<4;i++)CHECK(motors[i]==0);
    }
    accel[0]=accel[1]=0;accel[2]=1;attitude_init();
    CHECK(prime(CONTROL_MODE_ACRO));tick(1000);CHECK(arm==ARM_ARMED);
    tick(10000);CHECK(arm==ARM_ARMED); /* existing inclusive 10ms sample bound */
    /* Restore a disarmed, finite fixture for the Blackbox integration caller. */
    arm=ARM_DISARMED;tick(1000);
    puts("PASS: unified build - manual Angle/Acro/Horizon routing, bench switch session, failsafe fail-closed, guards, measured dt dividers, reset/prime and health gates");return 0;
}
