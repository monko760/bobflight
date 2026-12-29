/* SPDX-License-Identifier: Apache-2.0
 * F2 (Audit 2): a failed persisted-settings load at boot must block arming.
 * Real persist.c over a mocked config_store, real arming.c and real tasks.c
 * (arm_cli_refusal, the CLI arm gate shared with the radio ARM switch):
 *  - corrupt/invalid record, fresh_install_required, storage_io, newer_settings
 *    -> persist_load_failed(), arming blocked with settings-not-loaded;
 *  - empty store (fresh flash, defaults), unsupported store, clean load -> not blocked;
 *  - a verified save after a recoverable error clears the block; newer_settings
 *    refuses save and stays blocked.
 * The status line itself (settings_ok) is pinned by report_bytes_contract and
 * checked here through persist_load_failed(), which cli.c prints.
 */
#include <stdio.h>
#include <string.h>
#include <math.h>
#include "drivers/config_store.h"
#include "drivers/gyro.h"
#include "drivers/sensor_calibration.h"
#include "board/board.h"
#include "flight/arming.h"
#include "sched/tasks.h"
#include "flight/mode_range.h"
#include "sched/loop_rate_setting.h"
#include "flight/config.h"
#include "drivers/persist.h"

static int failures;
#define CHECK(c,...) do{if(!(c)){fprintf(stderr,"FAIL %s:%d: ",__FILE__,__LINE__);fprintf(stderr,__VA_ARGS__);fputc('\n',stderr);failures++;}}while(0)

static board_t board={.board_id="kakute_f7_hdv",.rx_uart=6};
static bool calibrating,supported=true,exists,write_failure,read_failure;
static unsigned saves,generation;
static uint8_t image[CONFIG_STORE_PAYLOAD_BYTES];static size_t image_len;static uint32_t image_board;static uint32_t image_schema=CONFIG_STORE_SCHEMA;
const board_t *board_get(void){return &board;}
bool board_select_rx_uart(unsigned u){if(!(u==1||u==2||u==3||u==4||u==6||u==7))return false;board.rx_uart=u;return true;}
/* Mirrors board_select_rx_uart above: this stub models the Kakute selectable UARTs. */
unsigned board_rx_uart_count(void){return 6u;}
bool board_rx_uart_listed(unsigned u){return u==1||u==2||u==3||u==4||u==6||u==7;}
bool gyro_manual_calibration_active(void){return calibrating;}
static gyro_calibration_info_t cal;
void gyro_calibration_info(gyro_calibration_info_t *out){*out=cal;}
uint32_t gyro_accel_calibration_binding(void){return 0x01006810u;}
bool gyro_accel_restore_valid(const float b[3],const float v[3],uint32_t binding){(void)b;(void)v;return binding==gyro_accel_calibration_binding();}
void gyro_restore_accel_calibration(const float b[3],const float v[3],bool valid){memcpy(cal.accel_bias,b,12);memcpy(cal.accel_scale,v,12);cal.accel_valid=valid;}
bool config_store_supported(void){return supported;}
const char *config_store_backend(void){return supported?"host_sim":"unsupported";}
uint32_t config_store_generation(void){return generation;}
uint32_t config_store_loaded_schema(void){return image_schema;}
config_store_result_t config_store_load(uint32_t id,void *p,size_t n){if(!supported)return CONFIG_STORE_UNSUPPORTED;if(read_failure)return CONFIG_STORE_IO_ERROR;if(!exists)return CONFIG_STORE_EMPTY;if(image_schema!=CONFIG_STORE_SCHEMA&&image_schema!=CONFIG_STORE_SCHEMA_V13)return CONFIG_STORE_INCOMPATIBLE;if(n!=CONFIG_STORE_PAYLOAD_BYTES||id!=image_board||image_len!=(image_schema==CONFIG_STORE_SCHEMA?CONFIG_STORE_PAYLOAD_BYTES:CONFIG_STORE_PAYLOAD_BYTES_V13))return CONFIG_STORE_INVALID;memset(p,0,n);memcpy(p,image,image_len);return CONFIG_STORE_OK;}
config_store_result_t config_store_save(uint32_t id,const void *p,size_t n){saves++;if(!supported)return CONFIG_STORE_UNSUPPORTED;if(write_failure)return CONFIG_STORE_IO_ERROR;if(exists&&image_schema!=CONFIG_STORE_SCHEMA&&image_schema!=CONFIG_STORE_SCHEMA_V13)return CONFIG_STORE_INCOMPATIBLE;if(!exists||image_schema!=CONFIG_STORE_SCHEMA||n!=image_len||memcmp(p,image,n))generation++;memcpy(image,p,n);image_len=n;image_board=id;image_schema=CONFIG_STORE_SCHEMA;exists=true;return CONFIG_STORE_OK;}
#include "drivers/power.h"
#include "hal/hal.h"
#include "host_single_store.h"
#include "../src/drivers/persist.c"
void hal_power_adc_init(hal_pin_t a,hal_pin_t b){(void)a;(void)b;}
bool hal_power_adc_poll(uint16_t*a,uint16_t*b){(void)a;(void)b;return false;}

/* Hardware/driver stubs for the linked tasks.c, scheduler.c, rx.c, crsf.c, dshot.c (as host_failsafe_integration.c). */
struct hal_tim_dma {unsigned index;};
static struct hal_tim_dma slots[4];static unsigned opens;
uint64_t hal_micros(void){return 0;}
uint32_t hal_millis(void){return 0;}
bool hal_usb_cdc_connected(void){return true;}
bool board_pins_live(void){return true;}
bool board_mmio_permitted(void){return true;}
void hal_gpio_init(hal_pin_t p,hal_gpio_mode_t m){(void)p;(void)m;}
void hal_gpio_write(hal_pin_t p,bool v){(void)p;(void)v;}
bool hal_tim_dma_set_bit_rate(uint32_t h){return h==300000 || h==600000;}
bool dshot_bidir_enabled(void){return false;}
void dshot_telem_arm_listen(unsigned motor){(void)motor;}
void dshot_telem_arm_listen_all(void){}
void dshot_telem_poll_all(void){}
hal_tim_dma_t *hal_tim_dma_open_cfg(const hal_tim_dma_cfg_t *c){(void)c;if(opens>=4)return NULL;slots[opens].index=opens;return &slots[opens++];}
bool hal_tim_dma_start_burst(hal_tim_dma_t *s,const uint16_t *w,size_t n){(void)s;(void)w;(void)n;return true;}
hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *c){(void)c;return (hal_uart_t*)&board;}
size_t hal_uart_read(hal_uart_t *u,uint8_t *b,size_t n){(void)u;(void)b;(void)n;return 0;}
void cli_poll(void){}
void pid_diag_update(uint64_t t,const float g[3]){(void)t;(void)g;}
void gyro_calibration_tick(void){}
bool gyro_calibrated(void){return true;}
bool gyro_flight_ready(void){return true;}
bool gyro_rate_ready(void){return true;}
bool gyro_is_healthy(void){return true;}
bool gyro_sample(float g[3]){g[0]=g[1]=g[2]=0.f;return true;}
void gyro_filter(const float in[3],float out[3]){memcpy(out,in,3*sizeof(float));}
static const float accel_stub[3]={0,0,1};
const float *gyro_accel_g(void){return accel_stub;}
static uint8_t good[CONFIG_STORE_PAYLOAD_BYTES];

/* What cli.c prints for status settings_ok. */
static const char *settings_ok_status(void){return persist_load_failed()?"no":"yes";}
static bool is(const char *a,const char *b){return a&&!strcmp(a,b);}

static void boot(void){board.rx_uart=6;persist_init();arming_init();arming_set_gyro_healthy(true);(void)persist_load();arming_set_settings_ok(!persist_load_failed());}

static void expect_blocked(const char *what){
 const char *why=arming_block_reason();
 CHECK(persist_load_failed(),"%s: persist_load_failed",what);
 CHECK(is(why,"settings-not-loaded"),"%s: arming_block_reason=%s",what,why?why:"NULL");
 CHECK(!arming_try_arm()&&arming_state()==ARM_DISARMED,"%s: arming_try_arm must refuse",what);
 const char *cli=arm_cli_refusal();
 CHECK(is(cli,"settings-not-loaded"),"%s: arm_cli_refusal=%s",what,cli?cli:"NULL");
 CHECK(!strcmp(settings_ok_status(),"no"),"%s: settings_ok",what);
}
static void expect_not_settings_blocked(const char *what){
 const char *why=arming_block_reason(),*cli=arm_cli_refusal();
 CHECK(!persist_load_failed(),"%s: persist_load_failed must be false (%s)",what,persist_last_error());
 CHECK(!is(why,"settings-not-loaded"),"%s: arming_block_reason",what);
 CHECK(!is(cli,"settings-not-loaded"),"%s: arm_cli_refusal",what);
 CHECK(!strcmp(settings_ok_status(),"yes"),"%s: settings_ok",what);
}

int main(void){
 power_init();
 /* Fresh flash: empty store -> defaults, not a failure. */
 exists=false;boot();
 CHECK(!strcmp(persist_state(),"defaults"),"empty store state %s",persist_state());
 expect_not_settings_blocked("empty store");
 /* Save a good record, reload cleanly. */
 config_board_alignment_activate();
 CHECK(persist_save(),"initial save: %s",persist_last_error());
 memcpy(good,image,sizeof good);
 boot();CHECK(!strcmp(persist_last_error(),"none"),"clean load %s",persist_last_error());
 expect_not_settings_blocked("clean load");
 /* Host boot has failsafe active (no receiver), so arming itself is checked via the token. */
 CHECK(!is(arming_block_reason(),"settings-not-loaded"),"clean load not blocked by settings");

 /* Unsupported storage is not a load failure. */
 supported=false;boot();expect_not_settings_blocked("unsupported store");supported=true;

 /* Corrupt / invalid record. */
 memcpy(image,good,sizeof good);image[77]=3;boot();
 CHECK(!strcmp(persist_last_error(),"invalid_settings"),"invalid record error %s",persist_last_error());
 expect_blocked("invalid record");
 /* Recoverable: flash readable again -> verified save of the running defaults clears it. */
 memcpy(image,good,sizeof good);
 CHECK(persist_save(),"save after invalid record: %s",persist_last_error());
 CHECK(!persist_load_failed(),"save clears load_error");
 expect_not_settings_blocked("after verified save");

 /* Store-level invalid record (bad length). */
 memcpy(image,good,sizeof good);image_len=512;boot();
 CHECK(!strcmp(persist_last_error(),"invalid_record"),"bad length error %s",persist_last_error());
 expect_blocked("invalid_record");
 image_len=CONFIG_STORE_PAYLOAD_BYTES;

 /* fresh_install_required (incompatible schema). */
 image_schema=12;boot();
 CHECK(!strcmp(persist_last_error(),"fresh_install_required"),"schema 12 error %s",persist_last_error());
 expect_blocked("fresh_install_required");
 CHECK(!persist_save()&&persist_load_failed(),"save over incompatible schema refused, still failed");
 expect_blocked("fresh_install_required after refused save");
 image_schema=CONFIG_STORE_SCHEMA;

 /* storage_io on read. */
 memcpy(image,good,sizeof good);read_failure=true;boot();
 CHECK(!strcmp(persist_last_error(),"storage_io"),"read failure error %s",persist_last_error());
 expect_blocked("storage_io");
 read_failure=false;
 CHECK(persist_save(),"save after transient storage_io: %s",persist_last_error());
 expect_not_settings_blocked("storage_io recovered by save");

 /* newer_settings: refused load, refused save, stays blocked. */
 memcpy(image,good,sizeof good);
 {uint32_t n=704u; /* newer than the P2 layout (544) */for(unsigned i=0;i<4;i++)image[256+i]=(uint8_t)(n>>(8*i));}
 boot();
 CHECK(!strcmp(persist_last_error(),"newer_settings"),"newer layout error %s",persist_last_error());
 expect_blocked("newer_settings");
 CHECK(!persist_save()&&!strcmp(persist_last_error(),"newer_settings"),"save over newer_settings refused");
 expect_blocked("newer_settings after refused save");
 /* A runtime load (CLI load) that fails also blocks. */
 memcpy(image,good,sizeof good);boot();expect_not_settings_blocked("clean again");
 image[77]=3;CHECK(!persist_load(),"runtime load of invalid record");expect_blocked("runtime load failure");

 if(failures){fprintf(stderr,"%d failure(s)\n",failures);return 1;}
 puts("PASS F2 settings-not-loaded: invalid/corrupt record, fresh_install_required, storage_io, newer_settings block arming (arming_block_reason, arming_try_arm, arm_cli_refusal) with settings_ok no; empty/unsupported/clean loads do not; verified save clears recoverable errors; newer_settings stays blocked");
 return 0;
}
void gyro_filter_set_dt(float dt){(void)dt;}
