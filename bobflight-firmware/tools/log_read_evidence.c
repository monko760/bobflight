/* SPDX-License-Identifier: Apache-2.0 */
#include "log_read_evidence.h"
#include <string.h>

static bool reject(llr_t *r,llr_fault_t reason)
{
    if (r->fault==LLR_OK) r->fault=reason;
    return false;
}

static bool reserved(void *ctx,uint32_t lease,uint64_t sectors)
{
    llr_t *r=ctx;
    const log_region_t *src=&r->source;
    return r->fault==LLR_OK && (src->reserved(src->blocks.ctx,lease,sectors) ||
                               reject(r,LLR_DISCONTINUITY));
}

/* The underlying producer also compares each snapshot with the initial
 * identity and checks the receipt against its own expected LBA and serial. */
static bool observe(void *ctx,lli_identity_t *id,lli_receipt_t *receipt)
{
    llr_t *r=ctx;
    llr_link_t live={0};
    if (r->fault!=LLR_OK) return false;
    if (!r->snapshot(r->observer,&live)) return reject(r,LLR_UNAVAILABLE);
    const lli_identity_t *a=&r->pin.id,*b=&live.id;
    if (!live.continuous || live.epoch!=r->pin.epoch || !b->complete ||
        b->session!=a->session || b->capture!=a->capture || b->unit!=a->unit ||
        b->lease!=a->lease || b->offset!=a->offset || b->length!=a->length ||
        b->uid!=a->uid || b->jedec!=a->jedec || b->capacity!=a->capacity ||
        b->status!=a->status) return reject(r,LLR_DISCONTINUITY);
    if (live.completed!=r->retired.serial) return reject(r,LLR_CONFLICT);
    *id=live.id;
    *receipt=r->retired;
    return true;
}

static bool submit(void *ctx,uint32_t lba,uint8_t *dst)
{
    llr_t *r=ctx;
    const fatlog_io_t *io=&r->source.blocks;
    if (r->fault!=LLR_OK || r->target || lba>=io->sectors) return reject(r,LLR_CONFLICT);
    r->target=dst;
    r->requested=lba;
    r->bytes=0;
    r->final=false;
    if (!io->read(io->ctx,lba,dst)) {
        r->target=NULL;
        return reject(r,LLR_IO);
    }
    return true;
}

bool llr_note(llr_t *r,const llr_fragment_t *f)
{
    if (!r || r->scan.state!=LLI_BUSY || r->fault!=LLR_OK) return false;
    if (!r->polling || r->final || !r->target) return reject(r,LLR_CONFLICT);
    if (!f || !f->data || !f->count) return reject(r,LLR_UNAVAILABLE);
    if (f->epoch!=r->pin.epoch || f->uid!=r->pin.id.uid) return reject(r,LLR_DISCONTINUITY);
    if (!r->bytes) {
        r->serial=f->serial;
        r->address=f->address;
    }
    /* The pinned range was validated in lli_begin. A first fragment must
     * identify one complete aligned sector within it before any copying. */
    if (r->serial!=r->retired.serial+1 || f->serial!=r->serial ||
        r->address<r->pin.id.offset || r->address%FATLOG_SECTOR_SIZE ||
        r->address-r->pin.id.offset>r->pin.id.length-FATLOG_SECTOR_SIZE ||
        f->address!=r->address+r->bytes || f->count>sizeof r->observed-r->bytes)
        return reject(r,LLR_CONFLICT);
    if ((r->address-r->pin.id.offset)/FATLOG_SECTOR_SIZE!=r->requested)
        return reject(r,LLR_CONFLICT);
    /* Refuse the obvious circular witness. A separate buffer alone still
     * cannot establish the origin or integrity of the transport data. */
    uintptr_t src=(uintptr_t)f->data, dst=(uintptr_t)r->target;
    if (src>=dst ? src-dst<FATLOG_SECTOR_SIZE : dst-src<f->count)
        return reject(r,LLR_CONFLICT);
    memcpy(r->observed+r->bytes,f->data,f->count);
    r->bytes+=(uint32_t)f->count;
    r->final=f->final;
    return true;
}

static int poll_read(void *ctx,uint64_t now)
{
    llr_t *r=ctx;
    const fatlog_io_t *io=&r->source.blocks;
    /* On loss the producer still owns the pending buffer. Drain only. */
    r->polling=true;
    int status=io->poll(io->ctx,now);
    r->polling=false;
    if (!status) {
        if (r->final) reject(r,LLR_CONFLICT);
        return 0;
    }
    if (status!=1) reject(r,LLR_IO);
    else if (!r->final) reject(r,LLR_UNAVAILABLE);
    else if (r->bytes!=sizeof r->observed || memcmp(r->observed,r->target,r->bytes))
        reject(r,LLR_CONFLICT);
    r->target=NULL;
    if (r->fault!=LLR_OK) return -1;
    r->retired=(lli_receipt_t){r->serial,(r->address-r->pin.id.offset)/FATLOG_SECTOR_SIZE,
                               r->bytes};
    return 1;
}

lli_state_t llr_begin(llr_t *r,const log_region_t *source,const llr_link_t *pin,
                      llr_snapshot_fn snapshot,void *observer)
{
    if (!r || r->scan.state!=LLI_NEW) return LLI_INVALID;
    if (!source || !source->reserved || !source->blocks.ctx || !source->blocks.read ||
        !source->blocks.poll || source->blocks.write || !pin || !pin->epoch ||
        !pin->continuous || !pin->id.complete || pin->completed || !snapshot || !observer) {
        reject(r,LLR_UNAVAILABLE);
        return r->scan.state=LLI_UNKNOWN;
    }
    r->source=*source;
    r->pin=*pin;
    r->observer=observer;
    r->snapshot=snapshot;
    const log_region_t view={{r,source->blocks.sectors,submit,NULL,poll_read},source->lease,reserved};
    return lli_begin(&r->scan,&view,observe);
}
