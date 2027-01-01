/* SPDX-License-Identifier: Apache-2.0
 * Actual Blackbox and SD handlers, session, encoder and media providers.
 * Reuse the byte-level and sparse host fakes. No file-call redirection. */
#define main old_nor_suite
#include "host_log_nor.c"
#undef main
#define main old_fat_suite
#define mock_card_t sparse_card_t
#define reset_mock_card reset_sparse
#define create_mock_io sparse_io
#include "host_fat32_log.c"
#undef create_mock_io
#undef reset_mock_card
#undef mock_card_t
#undef main

/* Extend the SD fake's 16 sectors with the sparse FAT fixture. */
#define main original_sd_transport_tests
#include "host_sd_spi.c"
#undef main
static void sparse_exchange(uint8_t tx,void *ctx)
{
    if (g_mock.cs_asserted && g_mock.rx_cmd_count==5 && (g_mock.rx_cmd_buf[0]&63)==17) {
        uint32_t lba=0;
        for (unsigned i=1;i<=4;i++) lba=(lba<<8)|g_mock.rx_cmd_buf[i];
        memcpy(g_mock.memory[lba<16?lba:0],get_mock_sector(lba,true),512);
    }
    bool writing=g_mock.receiving_write_data;
    mock_start_exchange(tx,ctx);
    if (writing && !g_mock.receiving_write_data) {
        assert(g_mock.type==MOCK_CARD_SDHC_64GB);
        memcpy(get_mock_sector(g_mock.active_write_sector,true),g_mock.write_buf,512);
    }
}
#include "flight/arming.h"
#include "sched/tasks.h"
#include "sched/scheduler.h"
#include "board/board.h"
#include "drivers/gyro.h"
#include "drivers/dshot.h"
#include "flight/config.h"
#include "hal/hal.h"
static bool armed,bench,cal,usb=true,dirty,bl_pending;
static uint64_t now;
static unsigned binds,cancels;
static char output[4096];
static void cli_write_str(const char *s){assert(strlen(output)+strlen(s)<sizeof output);strcat(output,s);}
arm_state_t arming_state(void){return armed?ARM_ARMED:ARM_DISARMED;}
bool bench_motor_active(void){return bench;}
bool gyro_manual_calibration_active(void){return cal;}
bool hal_usb_cdc_connected(void){return usb;}
/* Two synthetic clock-read costs. Both use the same provider deadline.
 * Force the late path separately. Neither is a target measurement. */
static bool late;
uint64_t hal_micros(void){
    static unsigned fraction;
    if (late || (++fraction&1)) ++now;
    return now;
}
bool persist_dirty(void){return dirty;}
unsigned dshot_speed_kbps(void){return 300;}
const scheduler_stats_t *scheduler_stats(void){static scheduler_stats_t s={.gyro_hz=1000,.pid_process_denom=1};return &s;}
const board_t *board_get(void){static board_t b={.board_id="bbtest",.sd_spi_bus=1};return &b;}
uint32_t scheduler_bg_budget_us(uint64_t t){(void)t;return 50u;}
bool sd_spi_hw_bind(sd_spi_io_t *io){binds++;*io=create_mock_io();io->spi_start_exchange=sparse_exchange;return true;}
void sd_spi_hw_cancel(void){cancels++;g_mock.cs_asserted=false;g_mock.io_pending=false;}
#define BOBFLIGHT_MCU 1
#define BOBFLIGHT_VERSION_STRING "0.2.0-cli-test"
#include "drivers/sd_cli.h"
#include "drivers/blackbox_cli.h"

/* Synthetic queue input only. */
bool bb_capture_begin(uint32_t rate,uint64_t epoch){(void)epoch;return recorder_start(rate);}
void bb_capture_end(void){recorder_stop();}
static bb_nor_service_t service;
static uint8_t reference[16384],assembled[16384+12];
static unsigned size;
static void command(const char *line,const char *expect)
{
    output[0]=0;
    assert(!blackbox_cli_filter(line) && cmd_blackbox(line));
    if (!strstr(output,expect)) fprintf(stderr,"%s expected %s, got %s\n",line,expect,output);
    assert(strstr(output,expect) && strstr(output,"blackbox_end: 1\r\n"));
}
static void idle(void)
{
    for (unsigned i=0;i<2000000 && blackbox_cli_busy();++i) blackbox_cli_poll();
    assert(!blackbox_cli_busy());
}

static void record(bool onboard)
{
    command("blackbox start","blackbox_api: 2");
    assert(blackbox_cli_busy());
    command("blackbox destination",onboard?"destination_active: nor":"destination_active: sd");
    command(onboard?"blackbox destination sd":"blackbox destination nor","refused");
    command("blackbox nor open 1","refused");
    assert(blackbox_cli_filter("defaults"));
    for (unsigned i=0;i<200000 && bbl.phase!=BBS_RECORDING;++i) blackbox_cli_poll();
    assert(bbl.phase==BBS_RECORDING);
    size=(unsigned)blackbox_header((char *)reference,sizeof reference,&bbl.meta);
    assert(size);
    blackbox_encoder_state_t enc={0};
    for (unsigned i=0;i<96;i++) {
        flight_log_sample_t item={.iteration=i,.time_us=i*2000};
        assert(recorder_capture(&item));
        blackbox_cli_poll();
        size_t used=blackbox_stream_frame(reference+size,sizeof reference-size,&item,&enc);
        assert(used);
        size+=(unsigned)used;
    }
    size+=(unsigned)blackbox_end(reference+size,sizeof reference-size);
    command("blackbox stop","blackbox_active: 1");
    idle();
    if (onboard && late) {
        command("blackbox status","blackbox_state: error");
        assert(nor.fault==LOG_NOR_TIMEOUT && service.store.inventory==LOG_UNCONFIRMED);
        command("blackbox nor open 1","refused");
        command("blackbox start","refused");
        puts("PASS provider deadline during write leaves unconfirmed record, no retry or fallback");
        return;
    }
    command("blackbox status","blackbox_state: done");
    assert(bbl.frames==96 && bbl.file.bytes_written==size && size<16384);
    assert((bbl.sink!=NULL)==onboard && !recorder_active());
    command("blackbox destination","destination_active: none");
}

static unsigned field(const char *name,int radix)
{
    const char *p=strstr(output,name);
    assert(p);
    char *end;
    unsigned long v=strtoul(p+strlen(name),&end,radix);
    assert(v<=UINT32_MAX && !strncmp(end,"\r\n",2));
    return (unsigned)v;
}

static void bytes(const char *key,const char *crc,uint8_t *p,unsigned n)
{
    const char *hex=strstr(output,key);
    assert(hex);
    hex+=strlen(key);
    assert(strcspn(hex,"\r")==2*n);
    for (unsigned i=0;i<n;i++) {
        unsigned v;
        assert(sscanf(hex+i*2,"%2X",&v)==1);
        p[i]=(uint8_t)v;
    }
    assert(sd_cli_crc32(p,n)==field(crc,16));
}

static void sd_sector(unsigned sector,uint8_t *out)
{
    char line[64];
    snprintf(line,sizeof line,"sd read %u",sector);
    output[0]=0;
    assert(cmd_sd(line));
    for (unsigned i=0;i<10000 && sd_read_busy();i++) sd_cli_poll();
    assert(!sd_read_busy() && strstr(output,"sd_data_end: 1"));
    assert(field("sd_data_sector: ",10)==sector);
    bytes("sd_data_hex: ","sd_data_crc32: ",out,512);
}

static void sd_roundtrip(void)
{
    reset_mock_card(MOCK_CARD_SDHC_64GB);
    reset_sparse(62333952);
    format_mock_fat32_volume(0,62333952,32,2,32,16384,2);
    record(false);
    assert(g_mock.write_commands && !chip.commands);
    output[0]=0;
    assert(cmd_sd("sd probe"));
    for (unsigned i=0;i<100000 && sd_probe_busy(&cli_sd);i++) sd_cli_poll();
    assert(cli_sd.phase==SD_PROBE_DONE);
    uint8_t root[512];
    unsigned data=32+2*16384;
    sd_sector(data,root);
    assert(!memcmp(root,"BFL00001BBL",11) && get32(root+28)==size);
    unsigned cluster=root[26]|root[27]<<8|root[20]<<16;
    assert(cluster>=3 && !root[21]);
    for (unsigned i=0;i<size;i+=512) sd_sector(data+(cluster-2)*32+i/512,assembled+i);
    assert(!memcmp(assembled,reference,size));
    printf("PASS SD recording and guarded sector retrieval, %u bytes\n",size);
}

static unsigned open_record(void)
{
    command("blackbox nor open 1","blackbox_data_state: pending");
    assert(field("blackbox_record: ",10)==1 && !field("blackbox_offset: ",10));
    return field("blackbox_token: ",10);
}
static void pull(unsigned token,unsigned pos,const char *expect)
{
    char line[80];
    snprintf(line,sizeof line,"blackbox nor next %u %u",token,pos);
    command(line,expect);
    if (!strstr(output,"refused")) {
        assert(field("blackbox_token: ",10)==token && field("blackbox_record: ",10)==1);
        assert(field("blackbox_offset: ",10)==pos);
    } else assert(!strstr(output,"data_hex: ") && !strstr(output,"verified"));
}
static void receive(bool damaged)
{
    unsigned token=open_record(),pos=0;
    pull(token,0,"pending");
    pull(token-1,0,"refused");
    pull(token,1,"refused");
    command("blackbox nor next 00 0","refused");
    command("blackbox destination sd","refused");
    command("blackbox start","refused");
    for (unsigned i=0;i<2000000;i++) {
        blackbox_cli_poll();
        if (!bbn_chunk && service.store.op==BB_STORE_EXPORT) continue;
        if (!bbn_chunk) {
            assert(pos==size);
            pull(token,pos,damaged?"refused":"verified");
            if (!damaged) {
                memcpy(assembled,"LL02",4);
                put32(assembled+4,1);
                put32(assembled+8,pos);
                assert(sd_cli_crc32(assembled,pos+12)==field("blackbox_record_crc32: ",16));
                assert(!memcmp(assembled+12,reference,pos));
            }
            pull(token,pos,"refused");
            assert(!blackbox_cli_busy());
            return;
        }
        unsigned reads=chip.reads;
        for (unsigned j=0;j<20;j++) blackbox_cli_poll();
        assert(reads==chip.reads);
        pull(token,pos,"provisional");
        unsigned n=field("blackbox_length: ",10);
        assert(n && n<=512 && n<=size-pos);
        bytes("blackbox_data_hex: ","blackbox_data_crc32: ",assembled+12+pos,n);
        pull(token,pos,"refused");
        pos+=n;
    }
    assert(false);
}

static void attach(bool writable)
{
    bind_fake(MID,8*UNIT,writable);
    assert(open_fake());
    now+=tick+1;
    assert(bb_nor_service_init(&service,&nor));
    assert(blackbox_cli_bind_nor(&service) && !blackbox_cli_bind_nor(&service));
    command("blackbox destination","blackbox_nor_state: unprepared");
    command("blackbox destination nor","blackbox_selected: nor");
    command("blackbox start","refused");
    command("blackbox nor prepare","scanning");
    command("blackbox status","blackbox_active: 0");
    blackbox_cli_poll();
    command("blackbox nor cancel","discarded");
    idle();
    command("blackbox destination","blackbox_nor_records: unknown");
    command("blackbox nor prepare","scanning");
    idle();
}
static void interrupt_reads(void)
{
    unsigned before=chip.pages;
    for (unsigned k=0;k<5;k++) {
        unsigned token=open_record();
        blackbox_cli_poll();
        if (k==0) command("blackbox nor cancel","discarded");
        else {
            for (unsigned i=0;i<20000 && !bbn_chunk;i++) blackbox_cli_poll();
            assert(bbn_chunk);
            usb=k!=1;armed=k==2;dirty=k==3;
            if (k==4) now+=3000001;
        }
        pull(token,0,"refused");
        idle();
        usb=true;armed=dirty=false;
        pull(token,0,"refused");
    }
    assert(chip.pages==before);
    puts("PASS pending cancel, queued USB/guard/dirty/timeout loss, no stale bytes");
}

int main(int argc,char **argv)
{
    config_init();
    command("blackbox destination","blackbox_nor_bound: no");
    command("blackbox destination nor","refused");
    command("blackbox nor prepare","refused");
    assert(!binds && !chip.commands);
    sd_roundtrip();
    unsigned sd_binds=binds,sd_cancels=cancels,sd_writes=g_mock.write_commands;
    memset(media+MID,0xff,8*UNIT);
    if (argc==2 && !strcmp(argv[1],"late")) {
        attach(true);
        late=true;
        record(true);
    } else if (argc==2 && (!strcmp(argv[1],"held") || !strcmp(argv[1],"readonly") ||
                           !strcmp(argv[1],"full") || !strcmp(argv[1],"small"))) {
        /* Sealed record with torn suffix, read-only grant, full or short tail. */
        uint8_t *p=media+MID;
        memcpy(p,"LL02",4);put32(p+4,1);put32(p+8,size);memcpy(p+12,reference,size);
        unsigned seal=((12+size+511)/512)*512;
        put32(p+seal,sd_cli_crc32(p,size+12));
        memcpy(p+seal+508,"DONE",4);
        unsigned next=seal+512;
        bool held=!strcmp(argv[1],"held"),ro=!strcmp(argv[1],"readonly");
        if (held) p[next]=0;
        else if (!ro) {
            unsigned end=8*UNIT-(!strcmp(argv[1],"small") ? 2*B : 0);
            uint8_t *q=p+next;
            unsigned n=end-next-12-B;
            memcpy(q,"LL02",4);put32(q+4,2);put32(q+8,n);
            put32(q+12+n,sd_cli_crc32(q,n+12));memcpy(p+end-4,"DONE",4);
        }
        attach(!ro);
        if (ro) command("blackbox destination","blackbox_nor_write_grant: no");
        command("blackbox start","refused");
        command("blackbox destination",held?"state: held":ro?"state: read-only":"state: full");
        receive(false);
        assert(!chip.enables);
        printf("PASS %s blocks append, verified prefix still retrievable\n",argv[1]);
    } else {
        attach(true);
        command("blackbox destination","blackbox_nor_state: ready");
        for (unsigned k=0;k<6;k++) {
            armed=k==0;bench=k==1;cal=k==2;usb=k!=3;bl_pending=k==4;dirty=k==5;
            command("blackbox start","refused");
            command("blackbox destination sd","refused");
        }
        armed=bench=cal=bl_pending=dirty=false;usb=true;
        assert(!chip.enables);
        record(true);
        command("blackbox destination","blackbox_nor_records: 1");
        assert(chip.pages && !memcmp(reference,assembled,size));
        command("blackbox nor open 2","refused");
        command("blackbox nor open 01","refused");
        interrupt_reads();
        receive(false);
        if (argc==2) {
            FILE *f=fopen(argv[1],"wb");
            assert(f && fwrite(assembled+12,1,size,f)==size && !fclose(f));
        }
        printf("PASS NOR actual CLI, SD parity, contiguous provisional bytes and verified CRC, %u bytes\n",size);
        media[MID+12]^=1;
        receive(true);
        command("blackbox destination","blackbox_nor_records: 0");
        command("blackbox nor open 1","refused");
        command("blackbox start","refused");
        chip.owned=false;
        command("blackbox destination","blackbox_nor_bound: no");
        chip.owned=true;
        command("blackbox start","refused");
        command("blackbox destination","blackbox_selected: nor");
        command("blackbox destination sd","blackbox_selected: sd");
        puts("PASS corrupt record never verified, revoked binding stays unavailable, no SD fallback");
    }
    assert(binds==sd_binds && cancels==sd_cancels && g_mock.write_commands==sd_writes);
    return 0;
}
