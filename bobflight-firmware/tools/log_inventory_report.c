/* SPDX-License-Identifier: Apache-2.0 */
#include "log_inventory_report.h"
#include <stdio.h>
#include <string.h>

enum { BLOCK=FATLOG_SECTOR_SIZE, ALIGN=4096, ALIAS_MAX=99999999 };
#define UNREAD UINT32_MAX
#define ERROR_ROW (UINT32_MAX-1u)
#define CONFLICT (UINT32_MAX-2u)

static bool observe(lli_t *s,lli_identity_t *id,lli_receipt_t *receipt)
{
    const log_region_t *r=&s->region;
    return r->reserved(r->blocks.ctx,r->lease,r->blocks.sectors) &&
           s->observe(r->blocks.ctx,id,receipt);
}

static bool same(const lli_identity_t *a,const lli_identity_t *b)
{
    return b->complete && a->session==b->session && a->capture==b->capture &&
        a->unit==b->unit && a->uid==b->uid && a->lease==b->lease &&
        a->offset==b->offset && a->length==b->length && a->jedec==b->jedec &&
        a->capacity==b->capacity && a->status==b->status;
}

static bool current(lli_t *s)
{
    lli_identity_t id={0};
    lli_receipt_t receipt={0};
    return observe(s,&id,&receipt) && same(&s->id,&id) &&
        receipt.serial==s->last.serial && receipt.lba==s->last.lba && receipt.bytes==s->last.bytes;
}

lli_state_t lli_begin(lli_t *s,const log_region_t *r,lli_observe_t observe_fn)
{
    if (!s || s->state!=LLI_NEW) return LLI_INVALID;
    s->state=LLI_INVALID;
    if (!r || !r->reserved || !r->lease || !r->blocks.ctx || !r->blocks.read ||
        !r->blocks.poll || r->blocks.write || !observe_fn) return s->state;
    s->region=*r;
    s->observe=observe_fn;
    lli_identity_t *id=&s->id;
    if (!observe(s,id,&s->last) || !id->complete || id->status ||
        !id->uid || id->uid==UINT64_MAX || id->jedec!=0xef4019u)
        return s->state=LLI_UNKNOWN;
    if (id->capacity!=33554432u || id->lease!=r->lease ||
        !id->session || id->session>ALIAS_MAX || !id->capture || id->capture>ALIAS_MAX ||
        !id->unit || id->unit>ALIAS_MAX || s->last.serial || s->last.lba || s->last.bytes ||
        !id->length || id->offset%ALIGN || id->length%ALIGN || id->offset>=id->capacity ||
        id->length>id->capacity-id->offset || id->length/BLOCK!=r->blocks.sectors)
        return s->state;
    /* At most 62 aligned groups plus an unread prefix and suffix. */
    s->group=((id->length/ALIGN+61)/62)*ALIGN;
    s->groups=(id->length+s->group-1)/s->group;
    for (unsigned i=0;i<s->groups;i++) s->counts[i]=UNREAD;
    return s->state=LLI_BUSY;
}

static lli_state_t finish(lli_t *s)
{
    if (!current(s)) return s->state=LLI_STALE;
    return s->state=s->partial ? LLI_PARTIAL : LLI_MATCHED;
}

static lli_state_t incomplete(lli_t *s,unsigned group)
{
    /* The mock envelope allows one result per group. A seen disagreement
     * takes precedence over a subsequent short read in that group. Neither
     * is counted as coverage. Leave the remaining groups unread. */
    if (s->counts[group]!=CONFLICT) s->counts[group]=ERROR_ROW;
    s->partial=true;
    return finish(s);
}

lli_state_t lli_step(lli_t *s,uint64_t now)
{
    if (!s || s->state!=LLI_BUSY) return LLI_INVALID;
    const fatlog_io_t *io=&s->region.blocks;
    unsigned group=s->lba*BLOCK/s->group;
    if (!s->lost && !current(s)) s->lost=true;
    if (!s->pending) {
        if (s->lost) return s->state=LLI_STALE;
        /* Any untouched second-read byte must disagree, including on
         * all-FF media. Still require honest first-read completion. */
        if (s->second) {
            for (unsigned i=0;i<BLOCK;i++) s->data[1][i]=(uint8_t)~s->data[0][i];
        } else memset(s->data[0],0,BLOCK);
        if (!io->read(io->ctx,s->lba,s->data[s->second])) return incomplete(s,group);
        s->pending=true;
        return LLI_BUSY;
    }
    int done=io->poll(io->ctx,now);
    if (!done) return LLI_BUSY;
    s->pending=false;
    lli_identity_t id={0};
    lli_receipt_t receipt={0};
    if (s->lost || !observe(s,&id,&receipt) || !same(&s->id,&id))
        return s->state=LLI_STALE;
    if (done==-1) return incomplete(s,group);
    if (done!=1 || receipt.serial!=s->last.serial+1 || receipt.lba!=s->lba ||
        receipt.bytes>BLOCK) return s->state=LLI_INVALID;
    s->last=receipt;
    if (receipt.bytes!=BLOCK) return incomplete(s,group);
    if (!s->second) {
        s->second=true;
        return LLI_BUSY;
    }
    s->second=false;
    uint32_t *count=&s->counts[group];
    if (*count==UNREAD) *count=0;
    if (memcmp(s->data[0],s->data[1],BLOCK)) {
        *count=CONFLICT;
        s->partial=true;
    } else if (*count!=CONFLICT) {
        for (unsigned i=0;i<BLOCK;i++) *count+=s->data[0][i]!=0xff;
    }
    return ++s->lba==io->sectors ? finish(s) : LLI_BUSY;
}

/* Same twelve lines as the API 1 complete probe, inside a mandatory mock
 * envelope. The close repeats the opening fields only after an exact match. */
static bool probe(char *out,size_t size,const lli_identity_t *id)
{
    int n=snprintf(out,size,
        "flash_probe_api: 1\nflash_backend: spi-nor\nflash_state: complete\n"
        "flash_reason: identified\nflash_jedec: %02X %02X %02X\nflash_geometry_known: yes\n"
        "flash_capacity_bytes: %u\nflash_status_valid: yes\nflash_status: %02X\n"
        "flash_read_only: yes\nflash_recording_supported: no\nflash_info_end: 1\n",
        id->jedec>>16,(id->jedec>>8)&255u,id->jedec&255u,id->capacity,(unsigned)id->status);
    return n>0 && (size_t)n<size;
}

bool lli_report(const lli_t *s,char *out,size_t size)
{
    if (!out || !size) return false;
    out[0]=0;
    if (!s || (s->state!=LLI_MATCHED && s->state!=LLI_PARTIAL)) return false;
    const lli_identity_t *id=&s->id;
    char stamp[40],frame[512],text[8192];
    if (!probe(frame,sizeof frame,id)) return false;
    snprintf(stamp,sizeof stamp,"s%u-c%u-u%u",id->session,id->capture,id->unit);
    size_t used=0;
#define ADD(...) do { int n=snprintf(text+used,sizeof text-used,__VA_ARGS__); \
    if (n<0 || (size_t)n>=sizeof text-used) return false; \
    used+=(size_t)n; } while (0)
    ADD("mock_nor_inventory_api: 1\nbegin: %s\n%s",stamp,frame);
    uint32_t pos=id->offset,end=pos+id->length;
    if (pos) ADD("extent: %s 0 %u unread\n",stamp,pos);
    for (unsigned i=0;i<s->groups;i++) {
        uint32_t length=end-pos<s->group ? end-pos : s->group;
        uint32_t count=s->counts[i];
        ADD("extent: %s %u %u ",stamp,pos,length);
        if (count==UNREAD) ADD("unread\n");
        else if (count==ERROR_ROW) ADD("error\n");
        else if (count==CONFLICT) ADD("conflict\n");
        else ADD("%u\n",count);
        pos+=length;
    }
    if (pos<id->capacity) ADD("extent: %s %u %u unread\n",stamp,pos,id->capacity-pos);
    ADD("%send: %s\n",frame,stamp);
#undef ADD
    if (used>=size) return false;
    memcpy(out,text,used+1);
    return true;
}
