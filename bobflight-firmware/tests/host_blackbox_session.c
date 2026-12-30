/* SPDX-License-Identifier: Apache-2.0
 * Session/capture/encoder integration with a deliberately delayed fake FAT sink.
 * Real FAT32 storage is tested separately against sector fixtures. */
#include "flight/blackbox_session.h"
#include "flight/blackbox_capture.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static uint8_t bytes[400000],expected[400000],pending[512];
static size_t length,expected_len;static unsigned delay,pending_used;static bool sink_fail;
static uint64_t now;
static bb_session_t session;
bool fatlog_start(fatlog_t *f,const fatlog_io_t *io,uint64_t t){(void)t;memset(f,0,sizeof *f);f->io=*io;f->phase=FATLOG_PREPARING;strcpy(f->filename,"BFL00001.BBL");delay=2;length=0;return true;}
int fatlog_poll(fatlog_t *f,uint64_t t){(void)t;
 if(sink_fail){f->phase=FATLOG_ERROR;f->error="injected-card-failure";return f->phase;}
 if(delay){delay--;return f->phase;}
 if(f->phase==FATLOG_WRITING){assert(length+pending_used<=sizeof bytes);memcpy(bytes+length,pending,pending_used);length+=pending_used;f->bytes_written=length;pending_used=0;f->phase=FATLOG_READY;}
 if(f->phase==FATLOG_PREPARING)f->phase=FATLOG_READY;
 if(f->phase==FATLOG_CLOSING)f->phase=FATLOG_DONE;
 return f->phase;
}
bool fatlog_write(fatlog_t *f,const uint8_t s[512],uint16_t used,uint64_t t){(void)t;assert(f->phase==FATLOG_READY&&used&&used<=512);memcpy(pending,s,512);pending_used=used;delay=2;f->phase=FATLOG_WRITING;return true;}
bool fatlog_rewrite_first_sector(fatlog_t *f,const uint8_t s[512],uint64_t t){(void)t;assert(f->phase==FATLOG_READY&&length>=512);memcpy(bytes,s,512);return true;}
bool fatlog_close(fatlog_t *f,uint64_t t){(void)t;assert(f->phase==FATLOG_READY);f->phase=FATLOG_CLOSING;delay=2;return true;}
static void poll_n(unsigned count){for(unsigned i=0;i<count;i++)bb_session_poll(&session,now);}
static void finish(void){for(unsigned i=0;i<10000&&bb_session_busy(&session);i++)bb_session_poll(&session,now);assert(session.phase==BBS_DONE);assert(length==session.file.bytes_written);}
/* The command path permits stop while a previous stop is still finalizing. */
static unsigned lost_reasons;
static void repeat_stop(const char *reason,bb_session_phase_t phase){
 assert(session.phase==phase&&session.stop_requested&&!recorder_active());
 assert(!strcmp(session.reason,reason));
 unsigned frames=session.frames,dropped=recorder_stats()->total_dropped,missed=recorder_stats()->total_missed;
 bb_session_stop(&session);
 printf("stop during %s: %s -> %s\n",bb_session_name(&session),reason,session.reason);
 if(strcmp(session.reason,reason))lost_reasons++;
 assert(session.phase==phase&&session.frames==frames&&!recorder_active());
 assert(recorder_stats()->total_dropped==dropped&&recorder_stats()->total_missed==missed);
}
static void await_close(void){
 for(unsigned i=0;i<10000&&session.phase!=BBS_CLOSING;i++)poll_n(1);
 assert(session.phase==BBS_CLOSING&&session.end_created);
}
int main(int argc,char **argv){
 config_init();pid_init();fatlog_io_t io={0};blackbox_metadata_t m={500,1000,300,"0.2.0-session-test",config_get(),0,NULL,NULL,1000,1};
 assert(bb_session_start(&session,&io,&m,now));assert(!bb_session_start(&session,&io,&m,now));poll_n(200);assert(session.phase==BBS_RECORDING);
 m.delta_frames=true;blackbox_encoder_state_t expected_encoder={0};
 expected_len=blackbox_header((char*)expected,sizeof expected,&m);assert(expected_len);
 float raw[3]={26,-13,4},gyro[3]={25,-12.5f,4},setpoint[3]={35,-10,5},motor[4]={.2f,.4f,.6f,.8f},rc[4]={.1f,-.05f,.02f,.25f};pid_axis_out_t out;
 for(unsigned j=0;j<1200;j++){
  now+=1000;pid_set_dt(.001f);pid_update(gyro,setpoint,&out);
  if(j%2==0){
   pid_trace_t trace;assert(pid_trace_read(&trace));flight_log_sample_t s={.iteration=j,.time_us=(uint32_t)now,.dt_us=j?1000:0,.armed=1,.mode=1,.pid_valid=1,.gyro_valid=1,.rx_fresh=1,.output_healthy=1};
   memcpy(s.gyro_raw,raw,sizeof raw);memcpy(s.gyro,gyro,sizeof gyro);memcpy(s.setpoint,setpoint,sizeof setpoint);memcpy(s.motor,motor,sizeof motor);memcpy(s.rc,rc,sizeof rc);s.setpoint_throttle=rc[3];memcpy(s.p,trace.p,sizeof s.p);memcpy(s.i,trace.i,sizeof s.i);memcpy(s.d,trace.d,sizeof s.d);s.pid_output[0]=out.roll;s.pid_output[1]=out.pitch;s.pid_output[2]=out.yaw;
   size_t n=blackbox_stream_frame(expected+expected_len,sizeof expected-expected_len,&s,&expected_encoder);assert(n);expected_len+=n;
  }
  bb_capture_observe(now,raw,gyro,setpoint,&out,motor,rc,true,1,0,true,true,true);poll_n(40);
 }
 bb_session_stop(&session);finish();expected_len+=blackbox_end(expected+expected_len,sizeof expected-expected_len);
 assert(session.frames==600&&recorder_stats()->total_dropped==0);assert(length==expected_len&&!memcmp(bytes,expected,length));
 if(argc>1){FILE *f=fopen(argv[1],"wb");assert(f);assert(fwrite(bytes,1,length,f)==length);assert(fclose(f)==0);}
 printf("PASS session output byte-for-byte: 600 actual PID captures, %zu bytes, header + complete frames + EOF, delayed writes and exact final length\n",length);
 /* Auto finish after an observed armed-to-disarmed transition, without motor writes. */
 assert(bb_session_start(&session,&io,&m,now));poll_n(200);now+=1000;bb_capture_observe(now,raw,gyro,setpoint,&out,motor,rc,true,1,0,true,true,true);poll_n(40);
 now+=2000;pid_init();out=(pid_axis_out_t){0};bb_capture_observe(now,raw,gyro,setpoint,&out,motor,rc,false,1,0,true,true,true);poll_n(1);
 repeat_stop("disarmed",BBS_DRAINING);finish();
 if(strcmp(session.reason,"disarmed"))lost_reasons++;
 /* Stop while preparing still yields a closed header/end-marker file. */
 assert(bb_session_start(&session,&io,&m,now));bb_session_stop(&session);finish();assert(session.frames==0&&!recorder_active());
 assert(bb_session_start(&session,&io,&m,now));poll_n(200);sink_fail=true;poll_n(1);assert(session.phase==BBS_ERROR&&!recorder_active());assert(!strcmp(session.reason,"injected-card-failure"));sink_fail=false;
 assert(bb_session_start(&session,&io,&m,now));poll_n(200);now+=600000001;await_close();
 repeat_stop("session-limit",BBS_CLOSING);finish();
 if(strcmp(session.reason,"session-limit"))lost_reasons++;
 assert(bb_session_start(&session,&io,&m,now));poll_n(200);bb_capture_end();poll_n(1);
 repeat_stop("capture-stopped",BBS_DRAINING);finish();
 if(strcmp(session.reason,"capture-stopped"))lost_reasons++;
 assert(bb_session_start(&session,&io,&m,now));poll_n(200);bb_session_stop(&session);await_close();
 repeat_stop("user-stop",BBS_CLOSING);
 /* A genuine failure must still supersede the initial reason, even with EOF queued. */
 sink_fail=true;poll_n(1);sink_fail=false;
 assert(session.phase==BBS_ERROR&&!strcmp(session.reason,"injected-card-failure"));
 size_t stopped_length=length;
 bb_session_stop(&session);poll_n(10);
 assert(session.phase==BBS_ERROR&&!strcmp(session.reason,"injected-card-failure")&&length==stopped_length);
 fflush(stdout);assert(!lost_reasons);
 puts("PASS session lifecycle: duplicate start refused; manual/disarm/time-limit stop; prepare cancellation; failure stops capture; no hang");
}
