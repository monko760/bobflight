/* SPDX-License-Identifier: Apache-2.0 */
#include "storage/blackbox_nor.h"

static bool start(void *ctx,bb_session_t *s,uint64_t now)
{
    return bb_store_start(ctx,s,now);
}

static void poll_file(void *ctx,uint64_t now)
{
    bb_store_poll(ctx,now);
}

static bool write_sector(void *ctx,const uint8_t *p,uint16_t used,uint64_t now)
{
    return bb_store_write(ctx,p,used,now);
}

static bool rewrite(void *ctx,const uint8_t *p,uint64_t now)
{
    return bb_store_rewrite(ctx,p,now);
}

static bool close_file(void *ctx,uint64_t now)
{
    return bb_store_close(ctx,now);
}

/* Scan read-only bindings as well, without ever granting write capability. */
static log_result_t prepare(bb_store_t *b)
{
    if (b->route.region->blocks.write) return bb_store_prepare(b);
    if (b->op!=BB_STORE_IDLE) return LOG_INVALID;
    if (b->inventory!=LOG_IDLE) return b->inventory;
    b->inventory=log_inventory(&b->writer.io,b->route.region);
    if (b->inventory==LOG_BUSY) {
        b->op=BB_STORE_SCAN;
        b->route.active=LOG_PRIVATE_REGION;
    }
    return b->route.result=b->inventory;
}

static log_result_t poll_service(bb_store_t *b,uint64_t now)
{
    if (b->op!=BB_STORE_SCAN || b->route.region->blocks.write) return bb_store_poll(b,now);
    b->inventory=log_poll(&b->writer.io,now);
    if (b->inventory!=LOG_BUSY) {
        b->writer.records=b->writer.io.records;
        b->route.active=LOG_NONE;
        b->op=BB_STORE_IDLE;
    }
    return b->route.result=b->inventory;
}

/* No new submissions after guard loss. Retire just the outstanding read,
 * invalidate provisional bytes and make cancellation sticky to the caller. */
static void cancel_read(bb_store_t *b,uint64_t now)
{
    if (b->op!=BB_STORE_EXPORT && b->op!=BB_STORE_SCAN) return;
    log_store_t *io=b->op==BB_STORE_EXPORT ? &b->reader.io : &b->writer.io;
    if (io->pending && !io->region.blocks.poll(io->region.blocks.ctx,now)) return;
    if (b->op==BB_STORE_SCAN) {
        b->writer=(log_stream_t){0};
        b->inventory=LOG_IDLE;
    }
    b->reader=(log_reader_t){0};
    b->op=BB_STORE_IDLE;
    b->route.active=LOG_NONE;
    b->route.completed=(log_ref_t){0};
    b->route.received=0;
    b->route.result=LOG_DENIED;
}

bool bb_nor_service_init(bb_nor_service_t *n,log_nor_t *provider)
{
    if (!n || n->sink.ctx || !log_nor_region(provider,&n->region)) return false;
    n->store.route.region=&n->region;
    if (!bb_store_select(&n->store,LOG_PRIVATE_REGION)) return false;
    n->sink=(bb_session_sink_t){&n->store,start,poll_file,write_sector,rewrite,close_file};
    n->status=bb_store_status;
    n->prepare=prepare;
    n->poll=poll_service;
    n->fetch=bb_store_export;
    n->cancel_read=cancel_read;
    return true;
}
