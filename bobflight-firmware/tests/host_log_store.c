/* SPDX-License-Identifier: Apache-2.0
 * Host-only asynchronous fake. LL01 model cases repeated at LL02 boundaries. */
#if defined(BOBFLIGHT_MCU) || defined(NDEBUG)
#error Requires native assertions
#endif
#include "storage/log_store.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { S=FATLOG_SECTOR_SIZE, COUNT=6, PRIOR=2*S, NEW=4*S };
typedef struct {
    uint8_t bytes[COUNT*S];
    bool owned, delay, refuse, read_error, revoke_after, corrupt_readback;
    unsigned sector, writes, budget, fail_read_after;
    uint8_t *dest;
    const uint8_t *source;
    uint8_t submitted[S];
} fake_t;

static bool owned(void *ctx, uint32_t lease, uint64_t sectors)
{
    return ((fake_t *)ctx)->owned && lease==7 && sectors==COUNT;
}

static bool read_sector(void *ctx, uint32_t n, uint8_t *out)
{
    fake_t *m=ctx;
    assert(n<COUNT && !m->source && !m->dest);
    if (m->refuse) return false;
    m->sector=n;
    m->dest=out;
    m->delay=true;
    return true;
}

static bool write_sector(void *ctx, uint32_t n, const uint8_t *in)
{
    fake_t *m=ctx;
    assert(n<COUNT && !m->source && !m->dest);
    m->sector=n;
    m->source=in;
    memcpy(m->submitted,in,S);
    m->delay=true;
    return true;
}

static int poll(void *ctx, uint64_t now)
{
    (void)now;
    fake_t *m=ctx;
    assert(m->source || m->dest);
    if (m->delay) { m->delay=false; return 0; }
    uint8_t *p=m->bytes+m->sector*S;
    if (m->dest) {
        uint8_t *out=m->dest;
        m->dest=NULL;
        if (m->read_error || (m->fail_read_after && m->writes==m->fail_read_after)) return -1;
        memcpy(out,p,S);
        if (m->corrupt_readback && m->writes) out[0]^=1;
        return 1;
    }
    const uint8_t *data=m->source;
    m->source=NULL;
    assert(!memcmp(data,m->submitted,S));
    if (!m->owned) return -1;
    for (unsigned i=0;i<S;i++) if (p[i]!=0xff) return -1;
    ++m->writes;
    unsigned amount=m->budget<S ? m->budget : S;
    memcpy(p,data,amount);
    m->budget-=amount;
    if (m->revoke_after) m->owned=false;
    return m->budget ? 1 : -1; /* loss at exact boundary includes lost final acknowledgement */
}

static log_region_t region(fake_t *m)
{
    return (log_region_t){{m,COUNT,read_sector,write_sector,poll},7,owned};
}

static void reopen(fake_t *m,const uint8_t *image)
{
    *m=(fake_t){.owned=true,.budget=UINT32_MAX};
    if (image) memcpy(m->bytes,image,sizeof m->bytes);
    else memset(m->bytes,0xff,sizeof m->bytes);
}

static log_result_t run(log_store_t *s, log_result_t accepted)
{
    assert(accepted==LOG_BUSY);
    unsigned steps=0;
    while (log_poll(s,steps)==LOG_BUSY) { ++steps; assert(steps<100); }
    assert(!s->pending && log_poll(s,steps)==s->result);
    return s->result;
}

static const uint8_t first[]={0,255,'D','O','N','E',0};
static uint8_t second[1025], saved[COUNT*S], complete[COUNT*S];

static void check_prefix(fake_t *m)
{
    log_store_t s={0};
    log_region_t r=region(m);
    r.blocks.write=NULL;
    uint8_t out[sizeof first];
    assert(!memcmp(m->bytes,saved,PRIOR));
    assert(run(&s,log_read(&s,&r,1,out,sizeof out))==LOG_OK);
    assert(s.received==sizeof first && !memcmp(first,out,sizeof out));
}

static void basic(void)
{
    fake_t m,other;
    reopen(&m,NULL);
    reopen(&other,NULL);
    log_region_t r=region(&m), ro=region(&other);
    log_store_t s={0};
    uint8_t out[sizeof second];
    assert(log_append(&s,&r,0,first,sizeof first)==LOG_INVALID);
    assert(log_append(&s,&r,1,first,0)==LOG_INVALID);
    assert(log_read(&s,&r,0,out,sizeof out)==LOG_INVALID);
    assert(log_append(&s,&r,1,first,sizeof first)==LOG_BUSY);
    assert(log_inventory(&s,&ro)==LOG_INVALID); /* cannot redirect active selection */
    r=ro; /* source handle changed; copied selection remains pinned */
    assert(run(&s,s.result)==LOG_OK);
    assert(!other.writes && m.writes==2);
    assert(run(&s,log_read(&s,&ro,1,out,sizeof out))==LOG_NOT_FOUND);
    r=region(&m);
    memcpy(saved,m.bytes,sizeof saved);
    assert(!memcmp(saved+S,"\x82\x3f\xfd\x73",4)); /* independent zlib CRC */
    assert(run(&s,log_inventory(&s,&r))==LOG_OK && s.records==1 && s.max_payload==1524);
    assert(run(&s,log_append(&s,&r,1,first,sizeof first))==LOG_ALREADY_RECORDED);
    assert(run(&s,log_append(&s,&r,1,second,sizeof second))==LOG_CONFLICT);
    assert(run(&s,log_append(&s,&r,3,second,sizeof second))==LOG_CONFLICT);
    uint8_t edge[1525]={0};
    assert(run(&s,log_append(&s,&r,2,edge,sizeof edge))==LOG_TOO_LARGE && m.writes==2);
    assert(run(&s,log_append(&s,&r,2,edge,sizeof edge-1))==LOG_OK);
    assert(run(&s,log_inventory(&s,&r))==LOG_FULL && s.records==2 && !s.max_payload);
    reopen(&m,saved);
    assert(run(&s,log_append(&s,&r,2,second,sizeof second))==LOG_OK);
    memcpy(complete,m.bytes,sizeof complete);
    assert(!memcmp(complete+5*S,"\x51\x5c\x18\x3e",4));
    assert(run(&s,log_append(&s,&r,3,first,sizeof first))==LOG_FULL);
    assert(run(&s,log_read(&s,&r,2,out,sizeof out-1))==LOG_SHORT_BUFFER && !s.received);
    assert(run(&s,log_read(&s,&r,2,out,sizeof out))==LOG_OK && s.received==sizeof out);
    assert(!memcmp(second,out,sizeof out));
    out[sizeof out-1]^=1;
    assert(run(&s,log_append(&s,&r,2,out,sizeof out))==LOG_CONFLICT);
    assert(m.writes==4 && !memcmp(m.bytes,complete,sizeof complete));
    check_prefix(&m);
    puts("PASS selection, capacity, CRC, replay identity, short buffer, exact readback");
}

static void cuts(void)
{
    for (unsigned cut=0;cut<=NEW;cut++) {
        fake_t m,restarted;
        reopen(&m,saved);
        m.budget=cut;
        log_region_t r=region(&m);
        log_store_t s={0}, fresh={0};
        assert(run(&s,log_append(&s,&r,2,second,sizeof second))==LOG_UNCONFIRMED);
        reopen(&restarted,m.bytes);
        check_prefix(&restarted);
        r=region(&restarted);
        uint8_t out[sizeof second];
        log_result_t got=run(&fresh,log_read(&fresh,&r,2,out,sizeof out));
        if (cut==NEW) {
            assert(got==LOG_OK && fresh.received==sizeof out && !memcmp(out,second,sizeof out));
        } else {
            assert(got==(cut ? LOG_HELD : LOG_NOT_FOUND) && !fresh.received);
        }
        log_result_t retry=run(&fresh,log_append(&fresh,&r,2,second,sizeof second));
        assert(retry==(cut==NEW ? LOG_ALREADY_RECORDED : cut ? LOG_HELD : LOG_OK));
        if (cut) assert(!restarted.writes && !memcmp(m.bytes,restarted.bytes,sizeof m.bytes));
    }
    puts("PASS 2049 write cuts including missing final acknowledgement");
}

static void held(fake_t *m, unsigned count)
{
    log_region_t r=region(m);
    log_store_t s={0};
    assert(run(&s,log_inventory(&s,&r))==LOG_HELD && s.records==count && !s.max_payload);
    assert(run(&s,log_append(&s,&r,count+1,first,sizeof first))==LOG_HELD && !m->writes);
}

static void damage(void)
{
    fake_t m;
    for (unsigned i=PRIOR;i<sizeof complete;i++) {
        reopen(&m,complete);
        m.bytes[i]^=1;
        held(&m,1);
        check_prefix(&m);
    }
    reopen(&m,complete);
    memset(m.bytes,0xff,PRIOR);
    held(&m,0);
    reopen(&m,saved);
    m.bytes[sizeof saved-1]=42;
    held(&m,1);
    reopen(&m,NULL);
    memcpy(m.bytes,"LL01",4);
    held(&m,0);
    reopen(&m,complete);
    memset(m.bytes+8,0xff,4);
    held(&m,0);
    puts("PASS 2048 corruptions, gap, foreign suffix, unknown format, excessive length");
}

static void faults(void)
{
    fake_t m;
    log_region_t r=region(&m);
    log_store_t s={0};
    reopen(&m,saved);
    r.lease=8;
    assert(run(&s,log_inventory(&s,&r))==LOG_DENIED);
    r.lease=7;
    m.owned=false;
    assert(run(&s,log_append(&s,&r,2,second,sizeof second))==LOG_DENIED);
    m.owned=true;
    m.refuse=true;
    assert(run(&s,log_inventory(&s,&r))==LOG_IO_ERROR);
    m.refuse=false;
    m.read_error=true;
    assert(run(&s,log_inventory(&s,&r))==LOG_IO_ERROR && !m.writes);
    for (unsigned i=0;i<3;i++) {
        reopen(&m,saved);
        m.revoke_after=i==0;
        m.corrupt_readback=i==1;
        m.fail_read_after=i==2 ? 4 : 0;
        assert(run(&s,log_append(&s,&r,2,second,sizeof second))==LOG_UNCONFIRMED);
        assert(m.writes==(i==2 ? 4u : 1u));
        fake_t recovered;
        reopen(&recovered,m.bytes);
        check_prefix(&recovered);
        log_region_t next=region(&recovered);
        assert(run(&s,log_append(&s,&next,2,second,sizeof second))==
               (i==2 ? LOG_ALREADY_RECORDED : LOG_HELD));
        assert(!recovered.writes);
    }
    reopen(&m,saved);
    assert(log_append(&s,&r,2,second,sizeof second)==LOG_BUSY);
    while (!m.source) assert(log_poll(&s,0)==LOG_BUSY);
    m.bytes[PRIOR]=0x43; /* provider refuses a destination changed after scan */
    assert(run(&s,s.result)==LOG_UNCONFIRMED && !m.writes && m.bytes[PRIOR]==0x43);
    r.blocks.sectors=UINT64_MAX;
    assert(log_inventory(&s,&r)==LOG_INVALID);
    puts("PASS invalid region, refusal, revocation, failed readback and occupied write");
}

int main(void)
{
    for (size_t i=0;i<sizeof second;i++) second[i]=(uint8_t)i;
    basic();
    cuts();
    damage();
    faults();
    return 0;
}
