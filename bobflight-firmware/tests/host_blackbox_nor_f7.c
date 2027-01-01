/* SPDX-License-Identifier: Apache-2.0
 * Exercise the actual F7 NOR binding with emulated registers and a byte
 * fake. Only read opcodes may reach the fake, even with a synthetic grant. */
#define main old_chip_suite
#define select_chip fake_select
#define start_byte fake_start
#include "host_log_nor.c"
#undef start_byte
#undef select_chip
#undef main
#define BOBFLIGHT_NOR_HW_TEST 1
#include "../src/hal/stm32f7/nor_probe_hw.c"
#include "storage/blackbox_nor_f7.h"
#include "flight/arming.h"
#include "sched/tasks.h"
#include "sched/scheduler.h"
#include "drivers/gyro.h"
#include "drivers/dshot.h"
#include "flight/config.h"
#include <stdlib.h>

/* As in the CLI native fixture, select the real handler branch only here. */
static bool bl_pending;
static char reply[2048];
static void cli_write_str(const char *s){
    assert(strlen(reply)+strlen(s)<sizeof reply);
    strcat(reply,s);
}
arm_state_t arming_state(void){return ARM_DISARMED;}
bool bench_motor_active(void){return false;}
bool gyro_manual_calibration_active(void){return false;}
bool hal_usb_cdc_connected(void){return true;}
bool hal_time_high_resolution(void){return true;}
uint64_t hal_micros(void){return ++tick;}
bool persist_dirty(void){return false;}
unsigned dshot_speed_kbps(void){return 300;}
const scheduler_stats_t *scheduler_stats(void){
    static scheduler_stats_t s={.gyro_hz=1000,.pid_process_denom=1};
    return &s;
}
uint32_t scheduler_bg_budget_us(uint64_t t){(void)t;return 50;}
#include "hal/sd_spi_hw.h"
bool sd_spi_hw_bind(sd_spi_io_t *io){(void)io;abort();}
void sd_spi_hw_cancel(void){abort();}
#define BOBFLIGHT_MCU 1
#define BOBFLIGHT_VERSION_STRING "registration-test"
#include "drivers/sd_cli.h"
#if defined(BOBFLIGHT_BLACKBOX_NOR_F7) && BOBFLIGHT_BLACKBOX_NOR_F7
static bool load_failed;
static bool persist_load_failed(void){return load_failed;}
#endif
#include "drivers/blackbox_cli.h"
bool bb_capture_begin(uint32_t rate,uint64_t epoch){(void)rate;(void)epoch;abort();}
void bb_capture_end(void){abort();}

static unsigned configs,uid_reads,discovery_ids;
static bb_f7_owner_t owner,other;
static nor_probe_io_t passive;
static bb_f7_span_t spans[]={
    {0,MID,BB_F7_RESERVED},{MID,UNIT,BB_F7_BLACKBOX},{MID+UNIT,CAP-MID-UNIT,BB_F7_RESERVED}
};
static bb_f7_manifest_t manifest;

/* Externally supplied synthetic approval. No production board has this. */
static void fixture(void)
{
    assert(board_init());
    bind_fake(MID,UNIT,true);
    manifest=(bb_f7_manifest_t){
        .allocation={.board_id="matek_f722_px",.spi=2,.cs=HAL_PIN_PACK(1,12),
            .sck=HAL_PIN_PACK(1,13),.miso=HAL_PIN_PACK(1,14),.mosi=HAL_PIN_PACK(2,3),
            .grant=chip.grant},
        .spans=spans,.count=3
    };
    (void)nor_reset; /* not used by register model */
}

bool hal_gpio_configure(hal_pin_t p,const hal_gpio_cfg_t *cfg)
{
    const board_t *b=board_get();
    assert(p==b->flash_cs_pin || p==b->flash_sck_pin ||
           p==b->flash_miso_pin || p==b->flash_mosi_pin);
    if (p!=b->flash_cs_pin) assert(cfg->mode==HAL_GPIO_AF && cfg->af==5);
    ++configs;
    return true;
}
void hal_gpio_write(hal_pin_t p,bool high)
{
    assert(p==board_get()->flash_cs_pin);
    /* CS preloaded high while still an input is not a transfer. */
    if (hw.ctx && test_regs.CR1) assert(chip.selected!=!high);
    if (chip.selected!=!high) fake_select(!high,&chip);
}

/* DR/SR stand in for the shift register. No replacement for bind, select,
 * byte start/poll, cancellation, authorization, registration or inventory. */
static void exchange(void)
{
    test_regs.SR=2;
    if (!hw.bound || !hw.active || !hw.sent) return;
    uint8_t tx=(uint8_t)test_regs.DR,rx;
    if (!chip.count) {
        assert(tx==0x9f || tx==0x05 || tx==0x35 || tx==0x15 || tx==0x4b || tx==0x13);
        if (tx==0x4b) ++uid_reads;
        if (tx==0x9f) ++discovery_ids;
    }
    fake_start(tx,&chip);
    assert(finish_byte(&rx,&chip)==0);
    assert(finish_byte(&rx,&chip)==1);
    test_regs.DR=rx;
    test_regs.SR=3;
}

static void no_competitor(void)
{
    nor_probe_io_t denied;
    assert(!nor_probe_hw_bind(&denied));
    assert(!bb_f7_begin(&other,&manifest,12000,++tick));
}

static void command(const char *line,const char *expect)
{
    reply[0]=0;
    assert(!blackbox_cli_filter(line) && cmd_blackbox(line));
    assert(strstr(reply,expect) && strstr(reply,"blackbox_end: 1"));
}

static void allocation_refusals(void)
{
    assert(!bb_f7_begin(&owner,NULL,12000,0));
    for (unsigned i=0;i<10;i++) {
        bb_f7_manifest_t m=manifest;
        bb_f7_span_t map[3];
        memcpy(map,spans,sizeof map);
        m.spans=map;
        switch (i) {
        case 0: m.allocation.grant.part=LOG_NOR_UNKNOWN;break;
        case 1: m.allocation.grant.writable=false;break;
        case 2: m.allocation.grant.uid=0;break;
        case 3: map[0].length+=UNIT;break; /* overlap */
        case 4: map[0].length-=UNIT;break; /* gap */
        case 5: map[2].length=UINT32_MAX-UNIT+1u;break;
        case 6: map[0].use=BB_F7_BLACKBOX;break;
        case 7: m.allocation.grant.offset=0;break;
        case 8: --m.count;break;
        case 9: map[1].use=BB_F7_RESERVED;break;
        }
        assert(!bb_f7_begin(&owner,&m,12000,0));
        assert(!configs && !storage_owner && !hw.bound && !chip.commands && !bbn);
    }
    puts("PASS 11 missing or invalid allocations, no bus access");
}

static void start(void)
{
    /* Prior diagnostic retains its handle in this test to exercise stale
     * calls, not to supply storage. An active probe blocks registration. */
    assert(nor_probe_hw_bind(&passive));
    assert(!bb_f7_begin(&owner,&manifest,12000,++tick));
    passive.cancel(passive.ctx);
    assert(bb_f7_begin(&owner,&manifest,12000,++tick));
    assert(hw.bound && chip.selected && !bbn && test_en==(1u<<14));
    no_competitor();
    passive.cancel(passive.ctx);
    assert(hw.bound && chip.selected);
}

static void identify(void)
{
    for (unsigned n=0;n<100 && owner.init.state==BB_NOR_PROBING;n++) {
        exchange();
        bb_f7_poll(&owner,++tick);
    }
    assert(owner.init.state==BB_NOR_VERIFYING && !bbn && discovery_ids==1);
    assert(owner.init.probe.complete && owner.init.probe.known && !owner.init.probe.status);
    assert(owner.init.probe.capacity==CAP && !uid_reads && !chip.reads);
    assert(nor_f7_storage_owns(&owner,&owner.init.provider.io));
    no_competitor();
    nor_probe_io_t *old=&owner.init.discovery;
    old->select(true,old->ctx);
    old->start(0x9f,old->ctx);
    old->cancel(old->ctx);
    passive.cancel(NULL);
    assert(hw.bound && !hw.active && !chip.selected);
}

static void finish_admission(unsigned unexpected)
{
    for (unsigned n=0;n<500 && owner.init.state==BB_NOR_VERIFYING;n++) {
        exchange();
        if (hw.active && !hw.sent) test_regs.SR|=unexpected;
        bb_f7_poll(&owner,++tick);
    }
}

static void inventory(bool foreign)
{
    uint8_t *p=media+MID,before[UNIT];
    memset(p,0xff,UNIT);
    if (foreign) memcpy(p+UNIT-20,"foreign",7); /* unknown tail after apparent blank */
    else {
        memcpy(p,"LL02",4);
        memset(p+4,0,8);p[4]=1;p[8]=3;
        memcpy(p+12,"abc",3);
        uint32_t crc=sd_cli_crc32(p,15);
        for (unsigned j=0;j<4;j++) p[B+j]=(uint8_t)(crc>>(8*j));
        memcpy(p+2*B-4,"DONE",4);
    }
    memcpy(before,p,UNIT);
    assert(owner.init.state==BB_NOR_REGISTERED && bbn==&owner.init.service);
    assert(uid_reads==1 && discovery_ids==2 && !chip.reads);
    command("blackbox destination nor","blackbox_nor_state: unprepared");
    assert(strstr(reply,"blackbox_nor_region_bytes: 4096"));
    command("blackbox start","refused");
    command("blackbox nor prepare","scanning");
    for (unsigned n=0;n<40000 && blackbox_cli_busy();++n) {
        exchange();
        blackbox_cli_poll();
    }
    assert(!blackbox_cli_busy() && chip.reads==UNIT/B && uid_reads==1+UNIT/B);
    command("blackbox destination",foreign?"blackbox_nor_state: held":"blackbox_nor_state: ready");
    assert(strstr(reply,foreign?"blackbox_nor_records: 0":"blackbox_nor_records: 1"));
    if (foreign) command("blackbox start","refused");
    assert(!memcmp(before,p,UNIT));
    no_competitor();
    bb_f7_revoke(&owner);
    command("blackbox destination","blackbox_nor_bound: no");
    command("blackbox start","refused");
    assert(!hw.bound && !chip.selected && !test_regs.CR1);
    no_competitor(); /* no rebound on a retired storage binding */
    printf("PASS F7 transport and CLI inventory, %s data preserved, sticky exclusion after revocation\n",
           foreign?"foreign":"existing");
}

#if defined(BOBFLIGHT_BLACKBOX_NOR_F7) && BOBFLIGHT_BLACKBOX_NOR_F7
#include "host_blackbox_nor_boot.h"
#endif

int main(int argc,char **argv)
{
    assert(argc==2);
    fixture();
#if defined(BOBFLIGHT_BLACKBOX_NOR_F7) && BOBFLIGHT_BLACKBOX_NOR_F7
    if (!strncmp(argv[1],"boot-",5)) return boot_case(argv[1]+5);
#endif
    if (!strcmp(argv[1],"map")) { allocation_refusals();return 0; }
    start();
    if (!strcmp(argv[1],"early")) {
        bb_f7_revoke(&owner);
        assert(bb_f7_poll(&owner,++tick)==BB_NOR_REFUSED && !bbn);
        assert(nor_probe_hw_bind(&passive)); /* no storage binding acquired */
        passive.cancel(NULL);
        puts("PASS pre-handoff revocation releases passive discovery only");
    } else {
        identify();
        bool wrong=!strcmp(argv[1],"uid"),ads=!strcmp(argv[1],"ads");
        unsigned unexpected=!strcmp(argv[1],"stale")?1u:!strcmp(argv[1],"busy")?128u:0u;
        if (wrong) ++chip.uid;
        if (ads) chip.sr3|=1;
        finish_admission(unexpected);
        if (wrong || unexpected || ads) {
            assert(owner.init.state==BB_NOR_REFUSED && !bbn && !chip.reads);
            assert(owner.init.provider.fault==(wrong?LOG_NOR_IDENTITY:ads?LOG_NOR_STATUS:LOG_NOR_SPI_ERROR));
            assert(uid_reads==(wrong?1u:0u));
            assert(!hw.bound && !test_regs.CR1);
            no_competitor();
            printf("PASS %s refusal after handoff, no competing binding\n",argv[1]);
        } else {
            assert(!strcmp(argv[1],"foreign") || !strcmp(argv[1],"existing"));
            inventory(!strcmp(argv[1],"foreign"));
        }
    }
    assert(!chip.pages && !chip.enables && !chip.pending && !chip.selected);
    reply[0]=0;
    sd_cli_poll();
    assert(cmd_sd("sd status") && strstr(reply,"sd_write_enabled: no"));
    return 0;
}
