/* SPDX-License-Identifier: Apache-2.0
 * Native, synthetic media only. Reuse the LL02 failure injector unchanged. */
#define main original_store_tests
#include "host_log_store.c"
#undef main
#include "storage/log_stream.h"

static log_result_t wait_for(log_stream_t *w, log_result_t result)
{
    unsigned steps=0;
    while (result==LOG_BUSY) {
        assert(++steps<300000);
        result=log_stream_poll(w,steps);
    }
    return result;
}

static log_result_t append(log_stream_t *w, const uint8_t *p, uint32_t size, uint32_t step)
{
    assert(log_stream_begin(w,w->records+1)==LOG_OK);
    while (size) {
        uint32_t accepted=0;
        log_result_t result=log_stream_push(w,p,size<step ? size : step,&accepted);
        assert(accepted && accepted<=size && accepted<=step && accepted<=S);
        if (result==LOG_BUSY) {
            assert(log_stream_finish(w)==LOG_INVALID);
            result=wait_for(w,result);
        }
        if (result!=LOG_OK) return result;
        p+=accepted;
        size-=accepted;
    }
    return wait_for(w,log_stream_finish(w));
}

static log_result_t extract(log_region_t *r, uint32_t id, const uint8_t *expected, uint32_t size)
{
    log_reader_t reader={0};
    uint32_t staged=0;
    bool equal=true;
    assert(log_reader_begin(&reader,r,id)==LOG_BUSY);
    assert(log_reader_begin(&reader,r,id)==LOG_INVALID);
    for (unsigned i=0;i<100;i++) {
        log_result_t result=log_reader_poll(&reader,i);
        if (result!=LOG_BUSY) {
            assert(!reader.data && !reader.chunk);
            if (result==LOG_OK) assert(equal && staged==size && reader.received==size);
            else assert(!reader.received);
            return result;
        }
        assert(!reader.received);
        if (reader.data) {
            assert(reader.chunk && reader.chunk<=S && reader.chunk<=size-staged);
            /* A torn header can stage bytes that must be discarded on failure. */
            if (memcmp(reader.data,expected+staged,reader.chunk)) equal=false;
            staged+=reader.chunk;
        } else assert(!reader.chunk);
    }
    assert(false);
    return LOG_INVALID;
}

static void lengths(void)
{
    uint8_t payload[5*S-12];
    for (unsigned i=0;i<sizeof payload;i++) payload[i]=(uint8_t)(i*193+17);
    for (uint32_t n=1;n<=sizeof payload;n++) {
        fake_t a,b;
        reopen(&a,NULL);
        reopen(&b,NULL);
        log_region_t ra=region(&a), rb=region(&b);
        log_store_t original={0};
        assert(run(&original,log_append(&original,&ra,1,payload,n))==LOG_OK);
        log_stream_t w={0};
        assert(wait_for(&w,log_stream_mount(&w,&rb))==LOG_OK);
        assert(append(&w,payload,n,1+n%661)==LOG_OK);
        assert(w.records==1 && !memcmp(a.bytes,b.bytes,sizeof b.bytes));
        assert(extract(&rb,1,payload,n)==LOG_OK);
        assert(extract(&ra,1,payload,n)==LOG_OK);
    }
    puts("PASS 2548 lengths: byte-identical to original LL02, incremental read both directions");
}

static void recovery(void)
{
    fake_t old;
    reopen(&old,NULL);
    log_region_t r=region(&old);
    log_store_t s={0};
    assert(run(&s,log_append(&s,&r,1,first,sizeof first))==LOG_OK);
    memcpy(saved,old.bytes,sizeof saved);
    for (unsigned cut=0;cut<=NEW;cut++) {
        fake_t m,fresh;
        reopen(&m,saved);
        m.budget=cut;
        r=region(&m);
        log_stream_t w={0}, next={0};
        assert(wait_for(&w,log_stream_mount(&w,&r))==LOG_OK && w.records==1);
        assert(append(&w,second,sizeof second,89)==LOG_UNCONFIRMED);
        assert(log_stream_begin(&w,2)==LOG_INVALID && w.records==1 && !w.remaining);
        reopen(&fresh,m.bytes);
        check_prefix(&fresh);
        r=region(&fresh);
        assert(extract(&r,1,first,sizeof first)==LOG_OK);
        log_result_t expected=cut==NEW ? LOG_OK : cut ? LOG_HELD : LOG_NOT_FOUND;
        assert(extract(&r,2,second,sizeof second)==expected);
        log_result_t mount=wait_for(&next,log_stream_mount(&next,&r));
        assert(mount==(cut==NEW ? LOG_FULL : cut ? LOG_HELD : LOG_OK));
        if (cut==NEW) assert(next.records==2 && log_stream_begin(&next,2)==LOG_CONFLICT);
        else if (cut) assert(log_stream_begin(&next,2)==LOG_INVALID);
        assert(!fresh.writes && !memcmp(fresh.bytes,m.bytes,sizeof m.bytes));
    }
    puts("PASS 2049 streaming cuts, body-before-header gaps, intact prefix, lost seal acknowledgement");
}

static void guards(void)
{
    fake_t m;
    reopen(&m,NULL);
    log_region_t r=region(&m), ro=r;
    ro.blocks.write=NULL;
    log_stream_t w={0};
    uint32_t taken=7;
    assert(log_stream_mount(&w,&ro)==LOG_INVALID);
    assert(log_stream_mount(&w,&r)==LOG_BUSY);
    assert(log_stream_begin(&w,1)==LOG_INVALID && log_stream_mount(&w,&r)==LOG_INVALID);
    assert(wait_for(&w,LOG_BUSY)==LOG_OK);
    assert(log_stream_begin(&w,2)==LOG_CONFLICT && log_stream_begin(&w,1)==LOG_OK);
    assert(log_stream_finish(&w)==LOG_INVALID);
    assert(log_stream_push(&w,first,UINT32_MAX,&taken)==LOG_TOO_LARGE && !taken);
    assert(log_stream_push(&w,second,500,&taken)==LOG_OK && taken==500 && !m.writes);
    assert(log_stream_push(&w,second,512,&taken)==LOG_BUSY && taken==512);
    assert(log_stream_push(&w,first,1,&taken)==LOG_INVALID && !taken);
    assert(log_stream_poll(&w,0)==LOG_BUSY && m.source);
    m.owned=false;
    assert(wait_for(&w,LOG_BUSY)==LOG_UNCONFIRMED && !m.source && !m.writes);
    for (unsigned i=0;i<4;i++) {
        reopen(&m,saved);
        w=(log_stream_t){0};
        if (i==0) m.bytes[sizeof m.bytes-1]=1;
        if (i==1) m.read_error=true;
        log_result_t status=wait_for(&w,log_stream_mount(&w,&r));
        if (i<2) {
            assert(status==(i ? LOG_IO_ERROR : LOG_HELD) && !m.writes);
            assert(log_stream_begin(&w,2)==LOG_INVALID);
        } else {
            assert(status==LOG_OK);
            if (i==2) m.corrupt_readback=true;
            else m.bytes[PRIOR]=17; /* occupied after inventory */
            assert(append(&w,first,sizeof first,1)==LOG_UNCONFIRMED);
            assert(m.writes==(i==2 ? 1u : 0u) && !memcmp(m.bytes,saved,PRIOR));
        }
    }
    reopen(&m,saved);
    m.bytes[PRIOR-1]^=1; /* even after payload staging, bad DONE cannot release bytes */
    assert(extract(&ro,1,first,sizeof first)==LOG_HELD);
    puts("PASS busy, oversize, read-only, lease loss, corruption, foreign gap, occupied destination");
}

/* Only the fake medium scales with capacity. No file-sized source or sink. */
enum { BLOCKS=65536, CAPACITY=BLOCKS*S };
static uint8_t disk[CAPACITY];
static struct {
    uint8_t *out;
    const uint8_t *in;
    unsigned sector, reads, writes;
} dev;

static bool reserved(void *ctx, uint32_t lease, uint64_t sectors)
{
    return ctx==&dev && lease==1 && sectors==BLOCKS;
}

static bool start_read(void *ctx, uint32_t lba, uint8_t *out)
{
    assert(ctx==&dev && lba<BLOCKS && !dev.out && !dev.in);
    dev.sector=lba;
    dev.out=out;
    ++dev.reads;
    return true;
}

static bool start_write(void *ctx, uint32_t lba, const uint8_t *in)
{
    assert(ctx==&dev && lba<BLOCKS && !dev.out && !dev.in);
    dev.sector=lba;
    dev.in=in;
    ++dev.writes;
    return true;
}

static int finish_block(void *ctx, uint64_t now)
{
    (void)now;
    assert(ctx==&dev && (dev.in || dev.out));
    uint8_t *p=disk+dev.sector*S;
    if (dev.in) {
        for (unsigned i=0;i<S;i++) assert(p[i]==0xff);
        memcpy(p,dev.in,S);
        dev.in=NULL;
    } else {
        memcpy(dev.out,p,S);
        dev.out=NULL;
    }
    return 1;
}

static uint8_t value(uint32_t i)
{
    return (uint8_t)(i*37u+(i>>12)+(i>>24));
}

static void full_size(void)
{
    log_region_t r={{&dev,BLOCKS,start_read,start_write,finish_block},1,reserved};
    log_stream_t w={0};
    memset(disk,0xff,sizeof disk);
    assert(wait_for(&w,log_stream_mount(&w,&r))==LOG_OK);
    assert(dev.reads==BLOCKS && w.remaining==CAPACITY-S-12);
    assert(append(&w,first,sizeof first,3)==LOG_OK);
    assert(dev.writes==2 && dev.reads==BLOCKS+2 && w.records==1);
    assert(log_stream_begin(&w,2)==LOG_OK);
    uint32_t total=w.remaining, offset=0, accepted;
    uint8_t part[317];
    while (w.remaining) {
        unsigned n=w.remaining<sizeof part ? w.remaining : sizeof part;
        for (unsigned i=0;i<n;i++) part[i]=value(offset+i);
        unsigned before=dev.writes;
        log_result_t result=log_stream_push(&w,part,n,&accepted);
        assert(accepted && accepted<=n);
        memset(part,0,sizeof part);
        assert(wait_for(&w,result)==LOG_OK);
        assert(dev.writes-before<=1 && dev.reads==BLOCKS+dev.writes);
        offset+=accepted;
    }
    assert(offset==total && log_stream_push(&w,part,1,&accepted)==LOG_FULL && !accepted);
    unsigned before=dev.writes;
    assert(wait_for(&w,log_stream_finish(&w))==LOG_OK && dev.writes-before==2);
    assert(w.records==2 && log_stream_begin(&w,3)==LOG_FULL);
    assert(dev.writes==BLOCKS && dev.reads==2*BLOCKS);
    printf("PASS 32 MiB exact fill, inventory %u, writes %u, readbacks %u, writer %zu B\n",
           BLOCKS,dev.writes,dev.reads-BLOCKS,sizeof w);
    log_reader_t reader={0};
    r.blocks.write=NULL;
    assert(log_reader_begin(&reader,&r,2)==LOG_BUSY);
    offset=0;
    log_result_t result=LOG_BUSY;
    for (unsigned i=0;i<3*BLOCKS && result==LOG_BUSY;i++) {
        result=log_reader_poll(&reader,i);
        assert(reader.chunk<=S);
        for (unsigned j=0;j<reader.chunk;j++) assert(reader.data[j]==value(offset++));
    }
    assert(result==LOG_OK && reader.received==total && offset==total);
    assert(dev.reads==3*BLOCKS && dev.writes==BLOCKS);
    assert(log_reader_begin(&reader,&r,0)==LOG_INVALID && !reader.received);
    assert(log_reader_poll(&reader,0)==LOG_INVALID && !reader.chunk && !reader.data);
    printf("PASS %u bytes streamed back and checked, reader %zu B\n",offset,sizeof reader);
}

int main(void)
{
    for (unsigned i=0;i<sizeof second;i++) second[i]=(uint8_t)i;
    lengths();
    recovery();
    guards();
    full_size();
    return 0;
}
