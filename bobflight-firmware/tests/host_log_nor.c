/* SPDX-License-Identifier: Apache-2.0
 * Native byte-level SPI fake. No hardware bindings, commands to devices or images. */
#if defined(BOBFLIGHT_MCU) || defined(NDEBUG)
#error Requires native assertions
#endif
#include "storage/log_destination.h"
#include "storage/log_nor.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { CAP=33554432, MID=CAP/2, UNIT=4096, B=512 };
static uint8_t media[CAP];
static const uint64_t serial=UINT64_C(0x1023456789abcdef);
typedef struct {
    log_nor_grant_t grant;
    uint64_t uid;
    uint32_t id, addr;
    unsigned count, busy, pages, enables, reads, commands, cancels, cut, bad_read;
    uint8_t sr1, sr2, sr3, cmd, tx;
    bool selected, pending, wait, owned, wel, deny_enable, stay_busy, damage, disconnected;
} chip_t;
static chip_t chip;
static nor_probe_io_t bus;
static log_nor_t nor;
static log_region_t region;
static uint64_t tick;

static void select_chip(bool on, void *ctx)
{
    chip_t *c=ctx;
    assert(c->selected!=on);
    c->selected=on;
    if (on) {
        c->count=0;
        c->cmd=0;
        c->addr=0;
        ++c->commands;
    } else if (c->cmd==6 && c->count==1) {
        ++c->enables;
        if (!c->deny_enable) c->wel=true;
    } else if (c->cmd==0x12 && c->count>5) {
        assert(c->wel && c->count<=261);
        c->wel=false;
        c->busy=2;
        if (c->damage) media[c->addr]^=1;
        ++c->pages;
    }
}

static void start_byte(uint8_t tx, void *ctx)
{
    chip_t *c=ctx;
    assert(c->selected && !c->pending);
    c->tx=tx;
    c->pending=c->wait=true;
}

static int finish_byte(uint8_t *value, void *ctx)
{
    chip_t *c=ctx;
    assert(c->selected && c->pending);
    if (c->wait) { c->wait=false; return 0; }
    if (c->cmd==0x12 && c->cut && c->count==5+c->cut) return -1;
    c->pending=false;
    uint8_t v=c->tx;
    if (c->disconnected) { *value=0xff; return 1; }
    unsigned i=c->count++;
    *value=0;
    if (!i) {
        assert(!c->busy || v==5);
        assert(v==5 || v==0x35 || v==0x15 || v==0x9f || v==0x4b ||
               v==0x13 || v==6 || v==0x12); /* rejects erase, unprotect, mode change */
        c->cmd=v;
        if (v==0x13) ++c->reads;
        if (v==6 || v==0x12) assert(c->owned && c->grant.writable);
        return 1;
    }
    switch (c->cmd) {
    case 5:
        assert(i==1);
        *value=c->sr1 | (c->wel ? 2 : 0) | (c->busy ? 1 : 0);
        if (c->busy && !c->stay_busy) --c->busy;
        break;
    case 0x35: assert(i==1); *value=c->sr2; break;
    case 0x15: assert(i==1); *value=c->sr3; break;
    case 0x9f: assert(i<=3); *value=(uint8_t)(c->id>>(8*(3-i))); break;
    case 0x4b:
        assert(i<=12);
        if (i>=5) *value=(uint8_t)(c->uid>>(8*(12-i)));
        break;
    case 0x13: case 0x12:
        if (i<=4) { c->addr=(c->addr<<8)|v; break; }
        assert(c->addr>=c->grant.offset && c->addr<CAP && !(c->addr%256));
        assert(i-5<c->grant.offset+c->grant.length-c->addr);
        if (c->cmd==0x13) {
            assert(i-5<B && !(c->addr%B));
            *value=media[c->addr+i-5];
            if (c->bad_read==c->reads) *value=0xff;
        } else {
            assert(i-5<256 && c->wel && c->owned && media[c->addr+i-5]==0xff);
            media[c->addr+i-5]&=v;
        }
        break;
    default: assert(false);
    }
    return 1;
}

static void cancel_bus(void *ctx)
{
    chip_t *c=ctx;
    assert(!c->selected);
    c->pending=false;
    ++c->cancels;
}

static bool approve(void *ctx, const nor_probe_io_t *io, const log_nor_grant_t *g)
{
    chip_t *c=ctx;
    const log_nor_grant_t *a=&c->grant;
    return c->owned && io->ctx==c && g->part==a->part && g->uid==a->uid &&
           g->offset==a->offset && g->length==a->length &&
           g->lease==a->lease && g->writable==a->writable;
}

static void bind_fake(unsigned base, unsigned length, bool writable)
{
    chip=(chip_t){.id=0xef4019,.uid=serial,.owned=true,.sr2=2,.sr3=0x60,
        .grant={LOG_NOR_W25Q256JV_4019,serial,base,length,77,writable}};
    bus=(nor_probe_io_t){select_chip,start_byte,finish_byte,cancel_bus,&chip};
    nor=(log_nor_t){0};
    region=(log_region_t){0};
}

static int finish(void)
{
    for (unsigned i=0;i<20000;i++) {
        int result=log_nor_poll(&nor,++tick);
        if (result) return result;
    }
    assert(false);
    return 0;
}

static bool open_fake(void)
{
    assert(log_nor_open(&nor,&bus,&chip.grant,approve,&chip,12000));
    assert(!log_nor_region(&nor,&region) && !region.blocks.write);
    int result=finish();
    assert((result==1)==log_nor_region(&nor,&region));
    return result==1;
}

static void admission(void)
{
    bind_fake(MID,UNIT,true);
    log_nor_grant_t good=chip.grant;
    log_nor_grant_t bad[]={good,good,good,good,good,good,good,good,good};
    bad[0].part=LOG_NOR_UNKNOWN;
    bad[1].uid=0; bad[2].uid=UINT64_MAX; bad[3].lease=0;
    bad[4].offset++; bad[5].length--; bad[6].length=0;
    bad[7].offset=CAP; bad[8].length=UINT32_MAX-4095u;
    for (unsigned i=0;i<sizeof bad/sizeof bad[0];i++) {
        chip.grant=bad[i]; /* even a permissive authority cannot override validation */
        assert(!log_nor_open(&nor,&bus,&chip.grant,approve,&chip,12000));
    }
    chip.grant=good;
    chip.owned=false;
    assert(!log_nor_open(&nor,&bus,&good,approve,&chip,12000) && !chip.commands);
    chip.owned=true;
    good.offset=0;
    assert(!log_nor_open(&nor,&bus,&good,approve,&chip,12000) && !chip.commands);
    for (unsigned i=0;i<11;i++) {
        bind_fake(MID,UNIT,true);
        switch (i) {
        case 0: chip.id=0xef4018; break;
        case 1: chip.id=0xef7019; break;
        case 2: chip.id=0xffffff; break;
        case 3: chip.uid++; break;
        case 4: chip.sr1=1; break;
        case 5: chip.sr1=2; break;
        case 6: chip.sr1=4; break;
        case 7: chip.sr2=0x40; break;
        case 8: chip.sr2=0x80; break;
        case 9: chip.sr3=4; break;
        case 10: chip.sr3=1; break;
        }
        assert(!open_fake() && !chip.enables && !chip.reads && chip.cancels==1);
        assert(nor.fault==(i<4 ? LOG_NOR_IDENTITY : LOG_NOR_STATUS));
    }
    puts("PASS malformed or unauthorized allocation, identity, density, protection, mode, busy");
}

static void bounds(void)
{
    uint8_t data[B]={7}, out[B];
    data[B-1]=0x2a;
    memset(media,0xff,CAP);
    bind_fake(0,CAP,true);
    assert(open_fake());
    fatlog_io_t *io=&region.blocks;
    assert(io->sectors==65536);
    assert(!io->read(io->ctx,65536,out) && !io->write(io->ctx,UINT32_MAX,data));
    const unsigned sectors[]={0,32767,32768,65535};
    for (unsigned i=0;i<4;i++) {
        data[1]=(uint8_t)i;
        assert(io->write(io->ctx,sectors[i],data));
        assert(!io->read(io->ctx,0,out) && !log_nor_close(&nor));
        assert(finish()==1 && !memcmp(media+sectors[i]*B,data,B));
        assert(io->read(io->ctx,sectors[i],out) && finish()==1 && !memcmp(out,data,B));
    }
    assert(chip.pages==8 && chip.enables==8 && media[1]==0 && media[MID+1]==2);
    assert(log_nor_close(&nor) && !io->write(io->ctx,0,data));
    assert(!region.reserved(io->ctx,77,65536));
    bind_fake(MID,UNIT,true);
    assert(open_fake());
    chip.uid++;
    assert(io->write(io->ctx,1,data) && finish()<0 && !chip.enables);
    puts("PASS 32 MiB endpoints, both sides of 16 MiB, no wrap, busy, close, replaced chip");
}

static void refusals(void)
{
    uint8_t data[B]={0};
    for (unsigned i=0;i<7;i++) {
        memset(media+MID,0xff,UNIT);
        bind_fake(MID,UNIT,true);
        assert(open_fake());
        if (i==0) { media[MID+B-1]=3; chip.bad_read=1; }
        if (i==1) chip.deny_enable=true;
        if (i==2) chip.stay_busy=true;
        if (i==3) chip.damage=true;
        assert(region.blocks.write(&nor,0,data));
        if (i==4) {
            for (unsigned k=0;k<12000 && !chip.enables;k++) assert(log_nor_poll(&nor,++tick)==0);
            assert(chip.enables);
            chip.owned=false;
        }
        if (i==5) {
            for (unsigned k=0;k<12000 && (chip.cmd!=0x12 || chip.count<23);k++)
                assert(log_nor_poll(&nor,++tick)==0);
            assert(chip.cmd==0x12 && chip.count==23);
            chip.owned=false;
        }
        if (i==6) {
            assert(log_nor_poll(&nor,++tick)==0);
            assert(log_nor_poll(&nor,tick-1)<0);
        }
        assert(finish()<0 && !chip.selected && !chip.pending && chip.cancels==1);
        const log_nor_fault_t faults[]={LOG_NOR_OCCUPIED,LOG_NOR_STATUS,LOG_NOR_TIMEOUT,
            LOG_NOR_VERIFY,LOG_NOR_REVOKED,LOG_NOR_REVOKED,LOG_NOR_TIMEOUT};
        assert(nor.fault==faults[i] && !region.reserved(&nor,77,8));
        if (!i) assert(!chip.enables && media[MID+B-1]==3);
        if (i==1 || i==4 || i==6) assert(!chip.pages);
        if (i==2 || i==5) assert(chip.pages==1 && media[MID+256]==0xff);
    }
    puts("PASS false blank, refused WEL, stuck BUSY, readback mismatch, lease loss, time reversal");
}

static log_result_t drain(log_destination_t *d, log_result_t result)
{
    assert(result==LOG_BUSY);
    for (unsigned i=0;i<200000 && result==LOG_BUSY;i++) result=log_destination_poll(d,++tick);
    assert(result!=LOG_BUSY && d->active==LOG_NONE);
    return result;
}

static void media_state(void)
{
    uint8_t data[7]={1,2,0,4,5,6,7}, out[sizeof data];
    const unsigned base=CAP-UNIT;
    memset(media+base,0xff,UNIT);
    bind_fake(base,UNIT,true);
    assert(open_fake());
    log_destination_t d={.region=&region};
    assert(log_select(&d,LOG_PRIVATE_REGION));
    log_ref_t file={LOG_PRIVATE_REGION,1,77};
    media[CAP-1]=0x31; /* pre-existing byte after a gap */
    assert(drain(&d,log_record(&d,file,data,sizeof data,tick))==LOG_HELD);
    assert(!chip.enables && media[CAP-1]==0x31);
    assert(log_nor_close(&nor));

    memset(media+base,0xff,UNIT); /* independent blank fixture */
    bind_fake(base,UNIT,true);
    assert(open_fake());
    d=(log_destination_t){.region=&region};
    assert(log_select(&d,LOG_PRIVATE_REGION));
    for (file.number=1;file.number<=4;file.number++) {
        data[0]=(uint8_t)file.number;
        assert(drain(&d,log_record(&d,file,data,sizeof data,tick))==LOG_OK);
    }
    assert(drain(&d,log_record(&d,file,data,sizeof data,tick))==LOG_FULL);
    assert(chip.pages==16 && chip.enables==16);
    file.number=4;
    assert(drain(&d,log_retrieve(&d,file,out,sizeof out))==LOG_OK);
    assert(d.received==sizeof data && !memcmp(out,data,sizeof out));
    assert(log_retrieve(&d,file,out,sizeof out)==LOG_BUSY);
    for (unsigned i=0;i<500 && chip.cmd!=0x13;i++)
        assert(log_destination_poll(&d,++tick)==LOG_BUSY);
    assert(chip.cmd==0x13);
    chip.disconnected=true;
    assert(drain(&d,d.result)==LOG_IO_ERROR && !d.received && !d.completed.number);
    assert(nor.fault==LOG_NOR_IDENTITY && chip.enables==16);
    puts("PASS foreign tail held, exact fill at last sector, full refusal, floating read rejected");
}

static void persistence(void)
{
    uint8_t data[1025], out[sizeof data], prior[2048];
    for (unsigned i=0;i<sizeof data;i++) data[i]=(uint8_t)(i*37u);
    const log_ref_t one={LOG_PRIVATE_REGION,1,77}, two={LOG_PRIVATE_REGION,2,77};
    memset(media+MID,0xff,UNIT);
    media[MID-1]=27; media[MID+UNIT]=12;
    bind_fake(MID,UNIT,true);
    assert(open_fake());
    log_destination_t d={.region=&region};
    assert(log_select(&d,LOG_PRIVATE_REGION));
    assert(drain(&d,log_record(&d,one,data,sizeof data,tick))==LOG_OK && chip.pages==8);
    memcpy(prior,media+MID,sizeof prior);
    assert(log_nor_close(&nor));
    bind_fake(MID,UNIT,false);
    chip.sr1=4;
    assert(open_fake() && !region.blocks.write);
    d=(log_destination_t){.region=&region};
    assert(log_select(&d,LOG_PRIVATE_REGION) && !log_capability(&d,LOG_PRIVATE_REGION).record);
    assert(log_record(&d,two,data,sizeof data,tick)==LOG_DENIED);
    assert(drain(&d,log_retrieve(&d,one,out,sizeof out))==LOG_OK);
    assert(d.received==sizeof data && !memcmp(data,out,sizeof data) && !chip.enables);
    assert(log_nor_close(&nor));

    bind_fake(MID,UNIT,true);
    assert(open_fake());
    d=(log_destination_t){.region=&region};
    assert(log_select(&d,LOG_PRIVATE_REGION));
    assert(drain(&d,log_record(&d,one,data,sizeof data,tick))==LOG_ALREADY_RECORDED);
    assert(!chip.enables);
    chip.cut=35;
    assert(drain(&d,log_record(&d,two,data,sizeof data,tick))==LOG_UNCONFIRMED);
    assert(nor.fault==LOG_NOR_SPI_ERROR && !d.completed.number && chip.pages==1);
    assert(!log_capability(&d,LOG_PRIVATE_REGION).record);
    bind_fake(MID,UNIT,true); /* fresh synthetic session, same bytes */
    assert(open_fake());
    d=(log_destination_t){.region=&region};
    assert(log_select(&d,LOG_PRIVATE_REGION));
    assert(drain(&d,log_record(&d,two,data,sizeof data,tick))==LOG_HELD);
    assert(drain(&d,log_retrieve(&d,two,out,sizeof out))==LOG_HELD && !d.received);
    assert(drain(&d,log_retrieve(&d,one,out,sizeof out))==LOG_OK);
    assert(!memcmp(out,data,sizeof data) && !memcmp(prior,media+MID,sizeof prior));
    assert(!chip.enables && media[MID-1]==27 && media[MID+UNIT]==12);
    assert(log_nor_close(&nor));
    puts("PASS adapter + LL02 reopen, protected retrieval, retry, interrupted program held, prior intact");
}

/* Restoring identical authority cannot revive a revoked session or stale callbacks. */
static void retired(void)
{
    assert(nor.fault==LOG_NOR_REVOKED && chip.cancels==1);
    assert(!chip.selected && !chip.pending);
    chip.owned=true;
    uint8_t block[B]={0};
    log_region_t stale=region;
    assert(!log_nor_region(&nor,&stale) && !stale.blocks.read && !stale.blocks.write);
    assert(!region.reserved(&nor,77,UNIT/B));
    assert(!region.blocks.read(&nor,0,block));
    assert((region.blocks.write!=NULL)==chip.grant.writable);
    if (region.blocks.write) assert(!region.blocks.write(&nor,0,block));
    assert(log_nor_poll(&nor,++tick)<0 && !log_nor_close(&nor));
    assert(!log_nor_open(&nor,&bus,&chip.grant,approve,&chip,12000));
    assert(nor.fault==LOG_NOR_REVOKED && chip.cancels==1);
}

static void revocation(void)
{
    const uint8_t data[]={1,2,3};
    const log_ref_t file={LOG_PRIVATE_REGION,1,77};
    const log_result_t result[]={LOG_IO_ERROR,LOG_DENIED,LOG_UNCONFIRMED,LOG_IO_ERROR};
    for (unsigned i=0;i<4;i++) {
        memset(media+MID,0xff,UNIT);
        bind_fake(MID,UNIT,true);
        assert(open_fake());
        log_destination_t d={.region=&region};
        assert(log_select(&d,LOG_PRIVATE_REGION));
        assert(log_record(&d,file,data,sizeof data,tick)==LOG_BUSY);
        for (unsigned k=0;;k++) {
            assert(k<100000 && log_destination_poll(&d,++tick)==LOG_BUSY);
            if (i==0 && chip.reads==1) break; /* poll during read */
            if (i==1 && chip.reads==1 && !d.work.store.pending) break;
            if (i==2 && chip.pages==2 && !d.work.store.pending) break; /* before verify */
            if (i==3 && chip.reads==1 && chip.pending) break;
        }
        uint8_t saved[UNIT];
        memcpy(saved,media+MID,UNIT);
        unsigned commands=chip.commands, enables=chip.enables;
        chip.owned=false;
        if (i==3) {
            /* A capability query can observe loss before the pending poll. */
            assert(!log_capability(&d,LOG_PRIVATE_REGION).record);
            chip.owned=true;
        }
        assert(drain(&d,d.result)==result[i] && !d.completed.number && !d.received);
        retired();
        log_capability_t cap=log_capability(&d,LOG_PRIVATE_REGION);
        assert(!cap.record && !cap.retrieve);
        assert(log_record(&d,file,data,sizeof data,tick)==LOG_DENIED);
        assert(!log_select(&d,LOG_PRIVATE_REGION) && chip.cancels==1);
        assert(chip.commands==commands && chip.enables==enables && !memcmp(saved,media+MID,UNIT));
    }
    puts("PASS revocation during read, between reads, before verify and during pending capability check");
}

static void idle_authority(void)
{
    uint8_t block[B]={0};
    for (unsigned i=0;i<5;i++) {
        bind_fake(MID,UNIT,i!=1);
        assert(open_fake());
        /* Bad requests do not revoke a legitimate session. */
        assert(!region.reserved(&nor,76,UNIT/B) && !region.reserved(&nor,77,UNIT/B+1));
        assert(!region.blocks.read(&nor,UNIT/B,block) && !region.blocks.read(&nor,0,NULL));
        assert(region.reserved(&nor,77,UNIT/B) && nor.fault==LOG_NOR_OK && !chip.cancels);
        unsigned commands=chip.commands;
        chip.owned=false;
        log_region_t copy=region;
        switch (i) {
        case 0: assert(!log_nor_region(&nor,&copy) && !copy.blocks.ctx); break;
        case 1: assert(!region.blocks.read(&nor,0,block)); break;
        case 2: assert(!region.blocks.write(&nor,0,block)); break;
        case 3: assert(!region.reserved(&nor,77,UNIT/B)); break;
        case 4: assert(log_nor_poll(&nor,++tick)<0); break;
        }
        retired();
        assert(chip.commands==commands && !chip.enables && !chip.pages);
    }
    puts("PASS idle revocation at region, read, write, reservation and poll, invalid calls nonterminal");
}

int main(void)
{
    admission();
    bounds();
    refusals();
    media_state();
    persistence();
    revocation();
    idle_authority();
    return 0;
}
