/* SPDX-License-Identifier: Apache-2.0
 * LL02: consecutive sectors. First 12 bytes = tag, ordinal and length (LE32).
 * Opaque payload follows, padded with FF. A separate final sector holds
 * CRC32(header + payload), FF padding and trailing DONE. No sector reuse.
 * LL01 was a byte-level host model. Unknown formats are preserved and held.
 * CRC detects accidental corruption, not ownership, authenticity or rollback.
 */
#include "storage/log_store.h"
#include "storage/log_stream.h"
#include <string.h>

enum { SECTOR = FATLOG_SECTOR_SIZE, HEADER = 12 };
enum { HEAD, BODY, SEAL, TAIL, WRITE, VERIFY };
_Static_assert(SECTOR == 512, "LL02 sector size");

static uint32_t word(const uint8_t *p)
{
    return (uint32_t)p[0] | (uint32_t)p[1]<<8 | (uint32_t)p[2]<<16 | (uint32_t)p[3]<<24;
}

static void put(uint8_t *p, uint32_t value)
{
    for (unsigned i=0; i<4; ++i) p[i]=(uint8_t)(value>>(8*i));
}

static uint32_t update(uint32_t crc, const uint8_t *p, size_t n)
{
    while (n--) {
        crc ^= *p++;
        for (unsigned i=0; i<8; ++i) crc=(crc>>1)^((0u-(crc&1u))&0xedb88320u);
    }
    return crc;
}

static bool blank(const uint8_t *p, size_t n)
{
    while (n--) if (*p++ != 0xff) return false;
    return true;
}

static uint32_t capacity(const log_store_t *s)
{
    uint32_t left=(uint32_t)s->region.blocks.sectors-s->free_sector;
    return left<2 ? 0 : (left-1)*SECTOR-HEADER;
}

static log_result_t begin(log_store_t *s, const log_region_t *r, uint32_t id,
                          const uint8_t *in, uint8_t *out, uint32_t n)
{
    if (!s || s->result==LOG_BUSY || !r || !r->reserved || !r->lease ||
        !r->blocks.ctx || !r->blocks.read || !r->blocks.poll ||
        !r->blocks.sectors || r->blocks.sectors>UINT32_MAX/SECTOR ||
        (in && !r->blocks.write)) return LOG_INVALID;
    *s=(log_store_t){.result=LOG_BUSY,.region=*r,.ordinal=id,.input=in,.output=out,.size=n};
    return LOG_BUSY;
}

log_result_t log_inventory(log_store_t *s, const log_region_t *r)
{
    return begin(s,r,0,NULL,NULL,0);
}

log_result_t log_append(log_store_t *s, const log_region_t *r, uint32_t id,
                        const uint8_t *data, uint32_t length)
{
    if (!id || !data || !length) return LOG_INVALID;
    return begin(s,r,id,data,NULL,length);
}

log_result_t log_read(log_store_t *s, const log_region_t *r, uint32_t id,
                      uint8_t *out, uint32_t size)
{
    if (!id || !out || !size) return LOG_INVALID;
    return begin(s,r,id,NULL,out,size);
}

/* One sector at a time. Retain the exact submitted bytes through readback. */
static void prepare(log_store_t *s)
{
    memset(s->block,0xff,SECTOR);
    if (s->offset==s->size) {
        s->sealing=true;
        put(s->block,~s->crc);
        memcpy(s->block+SECTOR-4,"DONE",4);
    } else {
        unsigned h=s->offset ? 0 : HEADER;
        if (h) {
            memcpy(s->block,"LL02",4);
            put(s->block+4,s->ordinal);
            put(s->block+8,s->size);
        }
        uint32_t n=s->size-s->offset;
        if (n>SECTOR-h) n=SECTOR-h;
        memcpy(s->block+h,s->input+s->offset,n);
        s->crc=update(s->crc,s->block,h+n);
        s->offset+=n;
    }
    s->phase=WRITE;
}

static log_result_t end_scan(log_store_t *s)
{
    if (s->output) return LOG_NOT_FOUND;
    uint32_t left=capacity(s);
    if (!s->input) {
        s->max_payload=left;
        return left ? LOG_OK : LOG_FULL;
    }
    if (s->ordinal<=s->records) return s->equal ? LOG_ALREADY_RECORDED : LOG_CONFLICT;
    if (s->ordinal!=s->records+1) return LOG_CONFLICT;
    if (s->size>left) return left ? LOG_TOO_LARGE : LOG_FULL;
    s->sector=s->free_sector;
    s->offset=0;
    s->crc=UINT32_MAX;
    prepare(s);
    return LOG_BUSY;
}

static log_result_t scan(log_store_t *s)
{
    const uint8_t *p=s->block;
    bool wanted=s->ordinal==s->records+1;
    if (s->phase==HEAD && p[0]==0xff) s->phase=TAIL;
    if (s->phase==TAIL) {
        /* Check the entire suffix before selecting free space, including gaps. */
        if (!blank(p,SECTOR)) return LOG_HELD;
    } else if (s->phase==SEAL) {
        if (word(p)!=~s->crc || !blank(p+4,SECTOR-8) || memcmp(p+SECTOR-4,"DONE",4))
            return LOG_HELD;
        ++s->records;
        s->free_sector=s->sector+1;
        if (wanted && s->output) {
            if (s->size<s->length) return LOG_SHORT_BUFFER;
            s->received=s->length;
            return LOG_OK;
        }
        s->phase=HEAD;
    } else {
        unsigned h=s->phase==HEAD ? HEADER : 0;
        if (h) {
            s->length=word(p+8);
            if (memcmp(p,"LL02",4) || word(p+4)!=s->records+1 ||
                !s->length || s->length>capacity(s)) return LOG_HELD;
            s->crc=UINT32_MAX;
            s->offset=0;
            if (wanted) s->equal=s->size==s->length;
        }
        uint32_t n=s->length-s->offset;
        if (n>SECTOR-h) n=SECTOR-h;
        if (!blank(p+h+n,SECTOR-h-n)) return LOG_HELD;
        if (wanted && s->output && s->size>=s->length) memcpy(s->output+s->offset,p+h,n);
        if (wanted && s->input && s->equal && memcmp(s->input+s->offset,p+h,n)) s->equal=false;
        s->crc=update(s->crc,p,h+n);
        s->offset+=n;
        s->phase=s->offset==s->length ? SEAL : BODY;
    }
    return ++s->sector==s->region.blocks.sectors ? end_scan(s) : LOG_BUSY;
}

static log_result_t step(log_store_t *s, uint64_t now, bool single_block)
{
    if (!s) return LOG_INVALID;
    if (s->result!=LOG_BUSY) return s->result;
    const fatlog_io_t *io=&s->region.blocks;
    if (s->pending) {
        int done=io->poll(io->ctx,now);
        if (!done) return LOG_BUSY;
        s->pending=false;
        if (done!=1) goto failed;
    } else {
        if (!s->region.reserved(io->ctx,s->region.lease,io->sectors)) goto denied;
        if (s->phase==WRITE) {
            if (!io->write(io->ctx,s->sector,s->block)) goto failed;
            s->changed=true;
        } else if (!io->read(io->ctx,s->sector,s->phase==VERIFY ? s->verify : s->block))
            goto failed;
        s->pending=true;
        return LOG_BUSY;
    }
    if (!s->region.reserved(io->ctx,s->region.lease,io->sectors)) goto denied;
    if (s->phase==WRITE) s->phase=VERIFY;
    else if (s->phase==VERIFY) {
        if (memcmp(s->verify,s->block,SECTOR)) goto failed;
        if (s->sealing || single_block) return s->result=LOG_OK;
        ++s->sector;
        prepare(s);
    } else s->result=scan(s);
    return s->result;

denied:
    return s->result=s->changed ? LOG_UNCONFIRMED : LOG_DENIED;
failed:
    return s->result=s->changed ? LOG_UNCONFIRMED : LOG_IO_ERROR;
}

log_result_t log_poll(log_store_t *s, uint64_t now)
{
    return step(s,now,false);
}

/* Streaming LL02. Hold the first sector until the length is known. Body
 * sectors are written first, then the header sector, then the original DONE
 * seal. Inventory treats any visible orphan after a gap as HELD. */
enum { UNUSED, INVENTORY, READY, FILL, BODY_WRITE, FINAL_BODY, FIRST_WRITE, COMMIT, LOCKED };

/* Multiply in the reflected CRC32 representation used by update(). Bit 31
 * represents one. Each shift of b multiplies it by x modulo the polynomial. */
static uint32_t product(uint32_t a, uint32_t b)
{
    uint32_t result=0;
    for (uint32_t mask=UINT32_C(1)<<31;mask;mask>>=1) {
        if (a&mask) result^=b;
        b=(b>>1)^((0u-(b&1u))&0xedb88320u);
    }
    return result;
}

/* CRC(header || data) = advance(CRC(header), size zero bytes) XOR
 * CRC(data, seed=0), before complement. At most 32 rounds, no media reread. */
static uint32_t advance_crc(uint32_t prefix, uint32_t bytes)
{
    const uint8_t zero=0;
    uint32_t power=update(UINT32_C(1)<<31,&zero,1);
    for (uint32_t n=bytes;n;n>>=1) {
        if (n&1u) prefix=product(prefix,power);
        power=product(power,power);
    }
    return prefix;
}

static uint32_t combined_crc(const log_stream_t *w)
{
    uint32_t prefix=update(UINT32_MAX,w->first,HEADER);
    return ~(advance_crc(prefix,w->io.size)^w->io.crc);
}

static log_result_t lock_stream(log_stream_t *w, log_result_t failure)
{
    w->stage=LOCKED;
    w->remaining=0;
    return w->io.result=failure;
}

static bool owned(const log_stream_t *w)
{
    const log_region_t *r=&w->io.region;
    return r->reserved(r->blocks.ctx,r->lease,r->blocks.sectors);
}

log_result_t log_stream_mount(log_stream_t *w, const log_region_t *r)
{
    if (!w || w->stage!=UNUSED || !r || !r->blocks.write) return LOG_INVALID;
    log_result_t result=log_inventory(&w->io,r);
    if (result==LOG_BUSY) w->stage=INVENTORY;
    return result;
}

log_result_t log_stream_begin(log_stream_t *w, uint32_t id)
{
    if (!w || w->stage!=READY || !id) return LOG_INVALID;
    if (!owned(w)) return lock_stream(w,LOG_DENIED);
    if (id!=w->records+1) return LOG_CONFLICT;
    if (!w->remaining) return LOG_FULL;
    memset(w->first,0xff,SECTOR);
    memcpy(w->first,"LL02",4);
    put(w->first+4,id);
    w->io.size=0;
    w->io.crc=0;
    w->io.changed=false;
    w->stage=FILL;
    return LOG_OK;
}

static log_result_t queue_block(log_stream_t *w, unsigned stage, uint32_t sector)
{
    w->stage=stage;
    w->io.sector=sector;
    w->io.phase=WRITE;
    return w->io.result=LOG_BUSY;
}

log_result_t log_stream_push(log_stream_t *w, const uint8_t *data, uint32_t size, uint32_t *accepted)
{
    if (!accepted) return LOG_INVALID;
    *accepted=0;
    if (!w || w->stage!=FILL || !data || !size) return LOG_INVALID;
    log_store_t *s=&w->io;
    if (!owned(w)) return lock_stream(w,s->changed ? LOG_UNCONFIRMED : LOG_DENIED);
    if (size>w->remaining) return w->remaining ? LOG_TOO_LARGE : LOG_FULL;
    uint32_t offset=HEADER+s->size, index=offset/SECTOR, pos=offset%SECTOR;
    uint32_t count=size<SECTOR-pos ? size : SECTOR-pos;
    uint8_t *dest=index ? s->block : w->first;
    if (!pos) memset(dest,0xff,SECTOR);
    memcpy(dest+pos,data,count);
    s->crc=update(s->crc,data,count);
    s->size+=count;
    w->remaining-=count;
    *accepted=count;
    if (index && pos+count==SECTOR) return queue_block(w,BODY_WRITE,s->free_sector+index);
    return LOG_OK;
}

/* Only the first sector is deferred. Adjust the data CRC by shifting the
 * difference through the already-accepted suffix, without revisiting it. */
log_result_t log_stream_prefix(log_stream_t *w, const uint8_t *bytes, uint32_t n)
{
    if (!w || w->stage!=FILL || !bytes || !n || n>SECTOR-HEADER || n>w->io.size)
        return LOG_INVALID;
    if (!owned(w)) return lock_stream(w,w->io.changed ? LOG_UNCONFIRMED : LOG_DENIED);
    uint8_t *original=w->first+HEADER;
    uint32_t diff=update(0,original,n)^update(0,bytes,n);
    w->io.crc^=advance_crc(diff,w->io.size-n);
    memcpy(original,bytes,n);
    return LOG_OK;
}

static log_result_t queue_first(log_stream_t *w)
{
    memcpy(w->io.block,w->first,SECTOR);
    return queue_block(w,FIRST_WRITE,w->io.free_sector);
}

log_result_t log_stream_finish(log_stream_t *w)
{
    if (!w || w->stage!=FILL || !w->io.size) return LOG_INVALID;
    log_store_t *s=&w->io;
    if (!owned(w)) return lock_stream(w,s->changed ? LOG_UNCONFIRMED : LOG_DENIED);
    put(w->first+8,s->size);
    uint32_t offset=HEADER+s->size;
    if (offset>SECTOR && offset%SECTOR)
        return queue_block(w,FINAL_BODY,s->free_sector+offset/SECTOR);
    return queue_first(w);
}

log_result_t log_stream_poll(log_stream_t *w, uint64_t now)
{
    if (!w || w->stage==UNUSED) return LOG_INVALID;
    log_store_t *s=&w->io;
    if (s->result!=LOG_BUSY) return s->result;
    log_result_t result=step(s,now,true);
    if (result==LOG_BUSY) return result;
    if (w->stage==INVENTORY && (result==LOG_OK || result==LOG_FULL)) {
        w->records=s->records;
        w->remaining=s->max_payload;
        w->stage=READY;
        return result;
    }
    if (result!=LOG_OK) return lock_stream(w,result);
    switch (w->stage) {
    case BODY_WRITE:
        w->stage=FILL;
        return LOG_OK;
    case FINAL_BODY:
        return queue_first(w);
    case FIRST_WRITE:
        memset(s->block,0xff,SECTOR);
        put(s->block,combined_crc(w));
        memcpy(s->block+SECTOR-4,"DONE",4);
        return queue_block(w,COMMIT,s->free_sector+1+(HEADER+s->size-1)/SECTOR);
    case COMMIT:
        s->free_sector=s->sector+1;
        w->remaining=capacity(s);
        ++w->records;
        w->stage=READY;
        return LOG_OK;
    default:
        return lock_stream(w,LOG_UNCONFIRMED);
    }
}

log_result_t log_reader_begin(log_reader_t *r, const log_region_t *region, uint32_t id)
{
    if (!r || r->io.result==LOG_BUSY) return LOG_INVALID;
    r->data=NULL;
    r->chunk=r->received=0;
    r->io.result=LOG_INVALID;
    if (!id) return LOG_INVALID;
    return begin(&r->io,region,id,NULL,NULL,0);
}

log_result_t log_reader_poll(log_reader_t *r, uint64_t now)
{
    if (!r) return LOG_INVALID;
    log_store_t *s=&r->io;
    r->data=NULL;
    r->chunk=0;
    if (s->result!=LOG_BUSY) return s->result;
    /* The same scanner validates padding, ordinal, CRC and DONE. Expose
     * bytes only when a target data sector has just completed. */
    bool payload=s->pending && s->ordinal==s->records+1 && (s->phase==HEAD || s->phase==BODY);
    uint32_t h=s->phase==HEAD ? HEADER : 0;
    uint32_t before=h ? 0 : s->offset;
    log_result_t result=log_poll(s,now);
    if (result!=LOG_BUSY && result!=LOG_OK && result!=LOG_FULL) return result;
    if (s->records==s->ordinal) {
        r->received=s->length;
        return s->result=LOG_OK;
    }
    if (result!=LOG_BUSY) return s->result=LOG_NOT_FOUND;
    if (payload && !s->pending && s->phase!=TAIL) {
        r->data=s->block+h;
        r->chunk=s->offset-before;
    }
    return LOG_BUSY;
}
