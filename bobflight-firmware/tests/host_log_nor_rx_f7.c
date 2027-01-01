/* SPDX-License-Identifier: Apache-2.0
 * Native F7 register replay. One scenario per process for the real one-shot
 * owner. No binding to a physical device. Only read opcodes may reach DR. */
#define main prior_chip_suite
#define select_chip fake_select
#define start_byte fake_start
#include "host_log_nor.c"
#undef start_byte
#undef select_chip
#undef main
#define BOBFLIGHT_NOR_HW_TEST 1
#include "../src/hal/stm32f7/nor_probe_hw.c"
#include "storage/log_nor_rx_f7.h"
#include "log_read_evidence.h"

enum { BASE=MID-UNIT, SIZE_BYTES=2*UNIT, READS=2*SIZE_BYTES/B, PAIRS=544 };
static nor_rx_t watch;
static llr_t reader;
static llr_link_t witness;
static const char *scenario;
static unsigned received,transmitted,commands,decoded_address;
static bool injected;

static bool test(const char *name){return !strcmp(scenario,name);}
bool hal_time_high_resolution(void){return true;}
uint64_t hal_micros(void){return ++tick;}
bool hal_gpio_configure(hal_pin_t p,const hal_gpio_cfg_t *cfg)
{
    const board_t *b=board_get();
    assert(p==b->flash_cs_pin || p==b->flash_sck_pin || p==b->flash_miso_pin || p==b->flash_mosi_pin);
    if (p!=b->flash_cs_pin) assert(cfg->mode==HAL_GPIO_AF && cfg->af==5);
    return true;
}
void hal_gpio_write(hal_pin_t p,bool high)
{
    assert(p==board_get()->flash_cs_pin);
    if (chip.selected!=!high) fake_select(!high,&chip);
}

/* The mock shift register supplies bytes and status, never receipts. */
static void shift(void)
{
    test_regs.SR=2;
    if (!hw.bound || !hw.active || !hw.sent || hw.received) return;
    uint8_t tx=(uint8_t)test_regs.DR,rx;
    if (!chip.count) {
        assert(tx==0x05 || tx==0x35 || tx==0x15 || tx==0x9f || tx==0x4b || tx==0x13);
        if (watching) ++commands;
    }
    fake_start(tx,&chip);
    assert(finish_byte(&rx,&chip)==0 && finish_byte(&rx,&chip)==1);
    if (watching) {
        ++transmitted;
        if (chip.cmd==0x13 && chip.count==5) decoded_address=chip.addr;
        if (chip.cmd==0x13 && chip.count>=6) {
            if (test("floating")) rx=0xff;
            if (test("different") && chip.reads==2 && chip.count==6) rx^=1;
            if (test("silent-swap") && chip.count==6) chip.uid++;
            if (chip.count==10) {
                if (test("timeout")) tick+=2000;
                if (test("revoke")) chip.owned=false;
                if (test("epoch")) witness.epoch++;
            }
        }
        if (test("uid") && chip.cmd==0x4b && chip.count==13) rx^=1;
        if (test("closing-id") && chip.reads && chip.cmd==0x9f && chip.count==4) rx^=1;
    }
    test_regs.DR=rx;
    test_regs.SR=3;
    if (watching && chip.cmd==0x13 && chip.count==10) {
        if (test("overrun")) test_regs.SR|=1u<<6;
        if (test("busy")) test_regs.SR|=1u<<7; /* delayed BSY clear */
    }
}

static bool authority(void *ctx,const nor_probe_io_t *io,const log_nor_grant_t *g)
{
    return !g->writable && approve(ctx,io,g) && nor_f7_storage_owns(ctx,io);
}

static void attach(void)
{
    assert(board_init());
    (void)nor_reset;
    memset(media+BASE,0xff,SIZE_BYTES);
    media[BASE]=0x42;
    media[MID+UNIT-1]=0;
    bind_fake(BASE,SIZE_BYTES,false);
    nor_probe_io_t initial={0};
    assert(nor_f7_storage_reserve(&chip,&initial) && nor_probe_hw_bind(&initial));
    nor_probe_t probe={0};
    assert(nor_probe_begin(&probe,&initial,++tick));
    while (probe.active) { shift();nor_probe_poll(&probe,++tick); }
    assert(probe.complete && probe.known && probe.capacity==CAP && !probe.status);
    assert(nor_f7_storage_claim(&chip,&initial,&bus));
    assert(log_nor_open(&nor,&bus,&chip.grant,authority,&chip,12000));
    int ready;
    do { shift();ready=log_nor_poll(&nor,++tick); } while (!ready);
    assert(ready==1 && nor.uid==serial && log_nor_region(&nor,&region));
    assert(!region.blocks.write && !chip.reads && !watching);
    nor_rx_t denied={0};
    assert(!nor_rx_begin(&denied,&denied,&nor) && !watching);
    log_nor_t copy=nor;
    copy.grant.writable=true;
    denied=(nor_rx_t){0};
    assert(!nor_rx_begin(&denied,&chip,&copy) && !watching);
    assert(nor_rx_begin(&watch,&chip,&nor) && watching);
    assert(!nor_rx_begin(&(nor_rx_t){0},&chip,&nor));
}

/* Feed measured software receipts into the existing private reader. Epoch
 * and continuity come only from this synthetic fixture, never from the HAL. */
static bool snapshot(void *ctx,llr_link_t *out)
{
    assert(ctx==&watch);
    if (watch.lost) return false;
    *out=witness;
    out->completed=watch.retired;
    return true;
}

static int observed_poll(void *ctx,uint64_t now)
{
    shift();
    if (test("address") && !injected) { nor.address+=B;injected=true; }
    if (test("skip") && chip.cmd==0x13 && (chip.count==10 || (chip.count==11 && !hw.sent))) {
        injected=true;
        return region.blocks.poll(ctx,now); /* deliberately drop an observation */
    }
    const nor_rx_record_t *r=NULL;
    int status=nor_rx_poll(&watch,now,&r);
    if (r) {
        assert(status==1 && r->serial==++received && r->uid==serial);
        assert(r->before==chip.id && r->after==chip.id && r->bytes==B);
        assert(r->status[0]==chip.sr1 && r->status[1]==2 && r->status[2]==0x60);
        assert(r->address==decoded_address && pair.completed==(uint64_t)received*PAIRS);
        assert(pair.frame==received*7 && commands==pair.frame);
        if (test("address")) assert(r->address==BASE+B);
        if (test("buffer")) reader.scan.data[reader.scan.second][0]^=1; /* fault after transport */
        if (r->status[0]!=witness.id.status) witness.continuous=false;
        llr_fragment_t f={witness.epoch,r->uid,r->serial,r->address,r->data,r->bytes,true};
        bool accepted=llr_note(&reader,&f);
        if (!test("address") && !test("epoch")) assert(accepted);
    } else assert(status!=1 || watch.lost);
    return status; /* never change provider completion or stop draining early */
}

int main(int argc,char **argv)
{
    assert(argc==2);
    scenario=argv[1];
    attach();
    if (test("idle")) {
        const nor_rx_record_t *r=&watch.record;
        assert(nor_rx_poll(&watch,++tick,&r)==1);
        assert(watch.lost && !r && !commands && !watch.retired && log_nor_close(&nor));
        puts("PASS ready without a read returns 1 but cannot retire a receipt");
        return 0;
    }
    if (test("silent-swap")) {
        uint8_t block[B];
        assert(region.blocks.read(&nor,0,block));
        const nor_rx_record_t *r=NULL;
        int done;
        do {
            shift();
            done=nor_rx_poll(&watch,++tick,&r);
            assert(!watch.lost && done>=0);
        } while (!done);
        assert(r && r->uid==serial && chip.uid!=serial && r->after==chip.id);
        assert(!chip.enables && !chip.pages && log_nor_close(&nor));
        puts("PASS demonstrated limitation: same JEDEC after simulated UID change, pre-read UID only");
        return 0;
    }
    if (test("status")) chip.sr1=4; /* read allowed, changed since discovery */
    log_region_t observed=region;
    observed.blocks.poll=observed_poll;
    witness=(llr_link_t){
        .id={.session=5,.capture=test("different")?2:1,.unit=4,.lease=region.lease,
             .offset=BASE,.length=SIZE_BYTES,.uid=serial,.jedec=0xef4019,.capacity=CAP,.complete=true},
        .epoch=91,.continuous=!test("no-witness")
    };
    lli_state_t state=llr_begin(&reader,&observed,&witness,snapshot,&watch);
    for (unsigned n=0;state==LLI_BUSY;n++) {
        assert(n<100000);
        state=lli_step(&reader.scan,++tick);
    }
    assert(!hw.active && !chip.selected && !chip.pending);
    if (nor.fault==LOG_NOR_OK) assert(!nor.pending);
    else assert(!hw.bound && !log_nor_region(&nor,&(log_region_t){0}));
    assert(!chip.enables && !chip.pages && !region.blocks.write);
    char text[8192];
    if (test("match") || test("busy") || test("different") || test("floating")) {
        assert(state==(test("different") ? LLI_PARTIAL : LLI_MATCHED));
        assert(lli_report(&reader.scan,text,sizeof text) && reader.fault==LLR_OK);
        assert(received==READS && transmitted==PAIRS*READS && chip.reads==READS);
        assert(strstr(text,test("different")?" 16773120 4096 conflict\n":
               test("floating")?" 16773120 4096 0\n":" 16773120 4096 1\n"));
        assert(strstr(text,test("floating")?" 16777216 4096 0\n":" 16777216 4096 1\n"));
        assert(media[BASE]==0x42 && media[MID+UNIT-1]==0);
        if (test("match") || test("different")) fputs(text,stdout);
        fprintf(stderr,"PASS %s: %u frames, %u pairs, %u receipts\n",
                scenario,commands,transmitted,received);
    } else {
        assert(!lli_report(&reader.scan,text,sizeof text) && !*text);
        if (test("no-witness")) assert(!commands && !chip.reads);
        else if (test("buffer") || test("address")) assert(reader.fault==LLR_CONFLICT && received==1);
        else if (test("epoch") || test("status")) {
            assert(reader.fault==LLR_DISCONTINUITY);
            if (test("status")) assert(received==1 && watch.record.status[0]==4);
        } else {
            assert(watch.lost && !received && !watch.retired);
            if (test("skip")) assert(injected && nor.fault==LOG_NOR_OK);
            if (test("uid") || test("closing-id")) assert(nor.fault==LOG_NOR_IDENTITY);
            if (test("timeout") || test("overrun")) assert(nor.fault==LOG_NOR_SPI_ERROR);
            if (test("revoke")) assert(nor.fault==LOG_NOR_REVOKED);
        }
        fprintf(stderr,"PASS %s: report withheld\n",scenario);
    }
    if (nor.fault==LOG_NOR_OK) assert(log_nor_close(&nor));
    assert(!hw.bound && !nor_f7_storage_pair(&chip,&bus,&(nor_f7_pair_t){0}));
    return 0;
}
