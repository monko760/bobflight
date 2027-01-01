/* SPDX-License-Identifier: Apache-2.0
 * Real board IR loader, discovery, storage admission and CLI registration.
 * No physical HAL. Only the synthetic external owner knows the allocation. */
#define main prior_fake_suite
#include "host_log_nor.c"
#undef main
#include "storage/blackbox_nor_init.h"
#include "hal/nor_probe_hw.h"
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
#include "drivers/blackbox_cli.h"
bool bb_capture_begin(uint32_t rate,uint64_t epoch){(void)rate;(void)epoch;abort();}
void bb_capture_end(void){abort();}

/* Two independent bindings, with the same synthetic identity unless a
 * substitution is injected. The passive handle is retired before acquire. */
static chip_t discovery;
static unsigned probes,acquisitions;
static bool overlap,reuse,wrapped,deny_handle;
static bb_nor_init_t reg;
static bb_nor_allocation_t allocation;
static bb_nor_platform_t platform;

bool nor_probe_hw_bind(nor_probe_io_t *io)
{
    ++probes;
    *io=bus;
    io->ctx=&discovery;
    return true;
}

static bool authorize(void *owner,const bb_nor_allocation_t *a,const nor_probe_io_t *io)
{
    if (owner!=&chip || overlap || !approve(owner,&bus,&a->grant)) return false;
    if (!io) return true;
    return !deny_handle && io->ctx==&chip && io->select==bus.select &&
           io->start==bus.start && io->poll==bus.poll && io->cancel==bus.cancel;
}

static bool acquire(void *owner,const bb_nor_allocation_t *a,nor_probe_io_t *io)
{
    assert(authorize(owner,a,NULL) && discovery.cancels==1 && !discovery.selected);
    ++acquisitions;
    *io=bus;
    if (wrapped) *io=reg.probe.io;
    else if (reuse) io->ctx=&discovery;
    return true;
}

static void fixture(void)
{
    assert(!bbn);
    bind_fake(MID,UNIT,true);
    discovery=chip;
    probes=acquisitions=0;
    overlap=reuse=wrapped=deny_handle=false;
    reg=(bb_nor_init_t){0};
    /* Test-only grant. The board IR itself contains no UID or allocation. */
    allocation=(bb_nor_allocation_t){
        .board_id="matek_f722_px",.spi=2,.cs=HAL_PIN_PACK(1,12),
        .sck=HAL_PIN_PACK(1,13),.miso=HAL_PIN_PACK(1,14),.mosi=HAL_PIN_PACK(2,3),
        .grant=chip.grant
    };
    platform=(bb_nor_platform_t){&chip,authorize,acquire,12000};
}

static void check(const char *line,const char *expected)
{
    reply[0]=0;
    assert(!blackbox_cli_filter(line) && cmd_blackbox(line));
    assert(strstr(reply,expected) && strstr(reply,"blackbox_end: 1"));
}

static void refused(unsigned probe_count,unsigned acquisition_count)
{
    for (unsigned i=0;i<500 && (reg.state==BB_NOR_PROBING || reg.state==BB_NOR_VERIFYING);i++)
        bb_nor_init_poll(&reg,++tick);
    assert(reg.state==BB_NOR_REFUSED && !bbn);
    assert(!bb_nor_init_begin(&reg,&allocation,&platform,++tick));
    assert(probes==probe_count && acquisitions==acquisition_count);
    assert(!chip.selected && !chip.pending && !chip.enables && !chip.pages);
    assert(!discovery.pending && !discovery.selected && !discovery.enables);
    assert(bb_nor_init_poll(&reg,++tick)==BB_NOR_REFUSED);
    if (discovery.cancels!=probe_count)
        fprintf(stderr,"reuse=%u discovery cancels=%u expected=%u\n",(unsigned)reuse,discovery.cancels,probe_count);
    assert(discovery.cancels==probe_count);
    assert(chip.cancels==(reuse?0u:acquisition_count));
    if (!acquisitions) assert(!chip.commands);
    check("blackbox destination","blackbox_nor_state: unbound");
}

static void prerequisites(void)
{
    for (unsigned i=0;i<12;i++) {
        fixture();
        switch(i) {
        case 0: break; /* no allocation */
        case 1: allocation.board_id[0]='X';break;
        case 2: allocation.spi=1;break;
        case 3: allocation.mosi=HAL_PIN_PACK(1,15);break;
        case 4: chip.grant.writable=allocation.grant.writable=false;break;
        case 5: allocation.grant.part=LOG_NOR_UNKNOWN;break;
        case 6: allocation.grant.uid=0;break;
        case 7: allocation.grant.offset=CAP;break;
        case 8: overlap=true;break;
        case 9: platform.authorize=NULL;break;
        case 10: allocation.grant.offset+=UNIT;break;
        case 11: platform.acquire=NULL;break;
        }
        assert(!bb_nor_init_begin(&reg,i?&allocation:NULL,&platform,++tick));
        refused(0,0);
    }
    puts("PASS 12 refusal cases before discovery including missing, overlapping, read-only and mismatched allocation");
}

static void identity(void)
{
    for (unsigned i=0;i<12;i++) {
        fixture();
        switch(i) {
        case 0: discovery.id=0xc22019;break;
        case 1: discovery.id=0xef4018;break;
        case 2: discovery.sr1=1;break;
        case 3: discovery.sr1=4;break;
        case 4: break; /* timeout */
        case 5: break; /* revoked during discovery */
        case 6: chip.id=0xef4018;break;
        case 7: ++chip.uid;break;
        case 8: chip.sr2=0x80;break;
        case 9: reuse=true;break;
        case 10: deny_handle=true;break;
        case 11: break; /* revoked after acquisition */
        }
        assert(bb_nor_init_begin(&reg,&allocation,&platform,++tick));
        if (i==4) tick+=100000;
        if (i==5) chip.owned=false;
        if (i==11) {
            for (unsigned j=0;j<50 && reg.state==BB_NOR_PROBING;j++)
                bb_nor_init_poll(&reg,++tick);
            assert(reg.state==BB_NOR_VERIFYING && !bbn);
            chip.owned=false;
        }
        refused(1,i<6?0:1);
    }
    puts("PASS 12 discovery and handoff refusals including swapped identity, status, UID, stale handle and revocation");
}

/* JEDEC complete, CS already high, no status transaction started. */
static void gap(const char *scenario)
{
    assert(bb_nor_init_begin(&reg,&allocation,&platform,++tick));
    for (unsigned i=0;i<32 && discovery.selected;i++)
        assert(bb_nor_init_poll(&reg,++tick)==BB_NOR_PROBING);
    assert(reg.probe.active && !discovery.selected && !discovery.pending);
    assert(discovery.commands==1 && !discovery.cancels);
    bool revoke=!strcmp(scenario,"gap-revoke");
    if (revoke) chip.owned=false;
    else if (!strcmp(scenario,"gap-timeout")) tick=reg.probe.started+100000u;
    else {
        assert(!strcmp(scenario,"gap-regress"));
        tick=reg.probe.started-1;
    }
    assert(bb_nor_init_poll(&reg,tick)==BB_NOR_REFUSED);
    assert(!reg.probe.active && !reg.probe.complete && discovery.commands==1);
    assert(!strcmp(reg.probe.reason,revoke?"reservation-lost":"timeout"));
    refused(1,0);
    printf("PASS %s one discovery release, no status or storage acquisition\n",scenario);
}

static void put_le(uint8_t *p,uint32_t n)
{
    for (unsigned i=0;i<4;i++) p[i]=(uint8_t)(n>>(8*i));
}

int main(int argc,char **argv)
{
    assert(argc==2 && board_init());
    fixture();
    if (!strcmp(argv[1],"wrapped")) {
        reuse=wrapped=true;
        assert(bb_nor_init_begin(&reg,&allocation,&platform,++tick));
        refused(1,1);
        puts("PASS stale probe adapter refused without a second release");
        return 0;
    }
    if (!strncmp(argv[1],"gap-",4)) {
        gap(argv[1]);
        return 0;
    }
    if (!strcmp(argv[1],"negative")) {
        prerequisites();
        identity();
        return 0;
    }
    bool foreign=!strcmp(argv[1],"foreign");
    assert(foreign || !strcmp(argv[1],"existing"));
    uint8_t *p=media+MID;
    memset(p,0xff,UNIT);
    if (foreign) memcpy(p,"other filesystem",16);
    else {
        memcpy(p,"LL02",4);put_le(p+4,1);put_le(p+8,3);
        memcpy(p+12,"abc",3);put_le(p+B,sd_cli_crc32(p,15));
        memcpy(p+2*B-4,"DONE",4);
    }
    uint8_t before[UNIT];
    memcpy(before,p,UNIT);
    assert(bb_nor_init_begin(&reg,&allocation,&platform,++tick));
    for (unsigned i=0;i<500 && !bbn;i++) {
        assert(!bbn && !chip.enables);
        bb_nor_init_poll(&reg,++tick);
    }
    assert(reg.state==BB_NOR_REGISTERED && bbn==&reg.service && !chip.reads);
    assert(discovery.commands==2 && discovery.cancels==1 && acquisitions==1);
    assert(!bb_nor_init_begin(&reg,&allocation,&platform,++tick));
    check("blackbox destination","blackbox_nor_state: unprepared");
    assert(strstr(reply,"blackbox_nor_region_bytes: 4096") && strstr(reply,"blackbox_sd_declared: no"));
    check("blackbox destination nor","blackbox_selected: nor");
    check("blackbox start","refused");
    check("blackbox nor prepare","scanning");
    for (unsigned i=0;i<30000 && blackbox_cli_busy();++i) blackbox_cli_poll();
    assert(!blackbox_cli_busy());
    check("blackbox destination",foreign?"blackbox_nor_state: held":"blackbox_nor_state: ready");
    assert(strstr(reply,foreign?"blackbox_nor_records: 0":"blackbox_nor_records: 1"));
    if (foreign) check("blackbox start","refused");
    else assert(chip.reads==UNIT/B);
    chip.owned=false;
    check("blackbox destination","blackbox_nor_bound: no");
    chip.owned=true;
    check("blackbox start","refused");
    sd_cli_poll();
    reply[0]=0;
    assert(cmd_sd("sd status") && strstr(reply,"sd_write_enabled: no") && !sd_read_busy());
    assert(discovery.cancels==1 && chip.cancels==1);
    assert(!chip.enables && !chip.pages && !memcmp(before,p,UNIT));
    printf("PASS generated PX descriptor, real registration and explicit inventory, %s bytes preserved, sticky revocation\n",argv[1]);
    return 0;
}
