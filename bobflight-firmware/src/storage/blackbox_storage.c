/* SPDX-License-Identifier: Apache-2.0
 * Encoded Blackbox sector sink. SD delegates directly to the FAT writer.
 * A bound private region uses the same session file status fields but never
 * manufactures a FAT name or writes a previously submitted flash address. */
#include "storage/blackbox_storage.h"
#include <string.h>

enum { BLOCK=FATLOG_SECTOR_SIZE };
_Static_assert(BLOCK==512,"session sectors");

log_capability_t bb_store_capability(const bb_store_t *b, log_target_t target)
{
    if (!b) return (log_capability_t){0};
    log_capability_t c=log_capability(&b->route,target);
    if (target==LOG_PRIVATE_REGION && b->inventory!=LOG_IDLE && b->inventory!=LOG_OK)
        c.record=false;
    return c;
}

bb_store_status_t bb_store_status(const bb_store_t *b)
{
    if (!b) return (bb_store_status_t){0};
    bb_store_status_t status={
        .sd=bb_store_capability(b,LOG_SD_FILE),
        .region=bb_store_capability(b,LOG_PRIVATE_REGION),
        .selected=b->route.selected,.operation=b->op,
        .inventory=b->inventory,.result=b->route.result
    };
    if (b->op==BB_STORE_FILE && b->session->phase!=BBS_ERROR &&
        (b->route.active==LOG_SD_FILE ? status.sd.record : status.region.record))
        status.active_file=b->route.active;
    return status;
}

bool bb_store_select(bb_store_t *b, log_target_t target)
{
    return b && b->op==BB_STORE_IDLE && log_select(&b->route,target);
}

static void clear_result(bb_store_t *b)
{
    b->route.completed=(log_ref_t){0};
    b->route.received=0;
    b->route.result=LOG_IDLE;
}

static log_result_t terminal(bb_store_t *b, log_result_t result)
{
    b->op=BB_STORE_IDLE;
    b->route.active=LOG_NONE;
    b->session=NULL;
    return b->route.result=result;
}

log_result_t bb_store_prepare(bb_store_t *b)
{
    if (!b || b->op!=BB_STORE_IDLE || b->route.selected!=LOG_PRIVATE_REGION)
        return LOG_INVALID;
    clear_result(b);
    if (!log_capability(&b->route,LOG_PRIVATE_REGION).record) return b->route.result=LOG_DENIED;
    if (b->inventory!=LOG_IDLE) return b->route.result=b->inventory;
    b->inventory=log_stream_mount(&b->writer,b->route.region);
    if (b->inventory==LOG_BUSY) {
        b->op=BB_STORE_SCAN;
        b->route.active=LOG_PRIVATE_REGION;
    }
    return b->route.result=b->inventory;
}

static bool failure(bb_store_t *b, log_result_t result, const char *reason)
{
    fatlog_t *f=&b->session->file;
    if (b->route.active==LOG_SD_FILE) b->route.sd_failed=true;
    else b->inventory=result;
    f->phase=FATLOG_ERROR;
    if (!f->error) f->error=reason;
    terminal(b,result);
    return false;
}

bool bb_store_start(bb_store_t *b, bb_session_t *s, uint64_t now)
{
    if (!b || !s || b->op!=BB_STORE_IDLE) return false;
    clear_result(b);
    log_target_t target=b->route.selected;
    if (!bb_store_capability(b,target).record ||
        (target==LOG_PRIVATE_REGION && b->inventory!=LOG_OK)) {
        b->route.result=LOG_DENIED;
        return false;
    }
    b->session=s;
    b->op=BB_STORE_FILE;
    b->route.active=target;
    b->route.result=LOG_BUSY;
    if (target==LOG_SD_FILE)
        return fatlog_start(&s->file,b->route.sd,now) || failure(b,LOG_IO_ERROR,"sd-start");
    s->file=(fatlog_t){0};
    if (s->header_len<BLOCK || s->header_len>sizeof s->header ||
        b->writer.remaining<s->header_len+sizeof b->end)
        return failure(b,LOG_TOO_LARGE,"private-header-or-space");
    log_result_t result=log_stream_begin(&b->writer,b->writer.records+1);
    if (result!=LOG_OK) return failure(b,result,"private-start");
    s->file.phase=FATLOG_READY;
    b->used=b->offset=0;
    memset(b->end,0,sizeof b->end);
    return true;
}

static bool ready(const bb_store_t *b)
{
    return b && b->op==BB_STORE_FILE && b->session->file.phase==FATLOG_READY;
}

bool bb_store_write(bb_store_t *b, const uint8_t p[512], uint16_t used, uint64_t now)
{
    if (!ready(b)) return false;
    fatlog_t *f=&b->session->file;
    if (b->route.active==LOG_SD_FILE)
        return fatlog_write(f,p,used,now) || failure(b,LOG_IO_ERROR,"sd-write");
    if (!p || !used || used>BLOCK || f->is_short_final)
        return failure(b,LOG_INVALID,"private-sector");
    if (used>b->writer.remaining) return failure(b,LOG_FULL,"private-full");
    if (!f->bytes_written) {
        if (used!=BLOCK || memcmp(p,b->session->header,BLOCK))
            return failure(b,LOG_INVALID,"private-header");
        memcpy(f->verify_buf,p,BLOCK); /* original first file sector */
    }
    if (used>=sizeof b->end) memcpy(b->end,p+used-sizeof b->end,sizeof b->end);
    else {
        memmove(b->end,b->end+used,sizeof b->end-used);
        memcpy(b->end+sizeof b->end-used,p,used);
    }
    memcpy(f->write_buf,p,used);
    f->is_short_final=used<BLOCK;
    b->used=used;
    b->offset=0;
    f->phase=FATLOG_WRITING;
    return true;
}

/* The encoder fixes the 128-byte rate block before the LL02 payload split.
 * Refuse any change outside that block, including the 12 already-streamed bytes. */
bool bb_store_rewrite(bb_store_t *b, const uint8_t p[512], uint64_t now)
{
    if (!ready(b)) return false;
    fatlog_t *f=&b->session->file;
    if (b->route.active==LOG_SD_FILE) return fatlog_rewrite_first_sector(f,p,now);
    const uint8_t *old=f->verify_buf;
    static const char key[]="H I interval:";
    unsigned pos=0;
    while (pos+BLACKBOX_RATE_BLOCK_BYTES<=500 && memcmp(old+pos,key,sizeof key-1)) ++pos;
    unsigned end=pos+BLACKBOX_RATE_BLOCK_BYTES;
    if (!p || f->bytes_written<BLOCK || end>500 || memcmp(p,old,pos) ||
        memcmp(p+end,old+end,BLOCK-end) || memcmp(p,b->session->header,BLOCK))
        return failure(b,LOG_INVALID,"private-rate-block");
    log_result_t result=log_stream_prefix(&b->writer,p,end);
    if (result!=LOG_OK) return failure(b,result,"private-rate-update");
    return true;
}

bool bb_store_close(bb_store_t *b, uint64_t now)
{
    if (!ready(b)) return false;
    bb_session_t *s=b->session;
    fatlog_t *f=&s->file;
    if (b->route.active==LOG_SD_FILE)
        return fatlog_close(f,now) || failure(b,LOG_IO_ERROR,"sd-close");
    uint8_t marker[sizeof b->end];
    if (!s->end_created || s->ring_count || s->sample_hz!=s->header_hz ||
        f->bytes_written<s->header_len+sizeof marker ||
        blackbox_end(marker,sizeof marker)!=sizeof marker || memcmp(marker,b->end,sizeof marker))
        return failure(b,LOG_INVALID,"private-incomplete");
    log_result_t result=log_stream_finish(&b->writer);
    if (result!=LOG_BUSY) return failure(b,result,"private-finish");
    f->phase=FATLOG_CLOSING;
    return true;
}

static log_result_t poll_file(bb_store_t *b, uint64_t now)
{
    fatlog_t *f=&b->session->file;
    if (b->session->phase==BBS_ERROR) {
        /* Drain an accepted block only. Never initiate another transfer. */
        if (b->route.active==LOG_PRIVATE_REGION && b->writer.io.pending) {
            log_stream_poll(&b->writer,now);
            if (b->writer.io.pending) return LOG_BUSY;
        }
        failure(b,LOG_UNCONFIRMED,"producer-failed");
    } else if (b->route.active==LOG_SD_FILE) {
        int phase=fatlog_poll(f,now);
        if (phase==FATLOG_ERROR) failure(b,LOG_IO_ERROR,"sd-io");
        else if (phase==FATLOG_DONE) {
            b->route.completed=(log_ref_t){LOG_SD_FILE,f->bfl_number,0};
            return terminal(b,LOG_OK);
        }
    } else {
        log_result_t result=LOG_OK;
        if (b->writer.io.result==LOG_BUSY) result=log_stream_poll(&b->writer,now);
        else if (!log_capability(&b->route,LOG_PRIVATE_REGION).record) result=LOG_DENIED;
        else if (f->phase==FATLOG_WRITING && b->offset<b->used) {
            uint32_t n=0;
            result=log_stream_push(&b->writer,f->write_buf+b->offset,b->used-b->offset,&n);
            b->offset+=(uint16_t)n;
        }
        if (result==LOG_BUSY) return LOG_BUSY;
        if (result!=LOG_OK) failure(b,result,"private-io");
        else if (f->phase==FATLOG_CLOSING) {
            f->phase=FATLOG_DONE;
            b->route.completed=(log_ref_t){LOG_PRIVATE_REGION,b->writer.records,b->route.region->lease};
            if (!b->writer.remaining) b->inventory=LOG_FULL;
            return terminal(b,LOG_OK);
        } else if (f->phase==FATLOG_WRITING && b->offset==b->used) {
            f->bytes_written+=b->used;
            f->phase=FATLOG_READY;
        }
    }
    return b->route.result;
}

log_result_t bb_store_export(bb_store_t *b, log_ref_t ref, uint8_t *sd_out, uint32_t size)
{
    if (!b || b->op!=BB_STORE_IDLE) return LOG_INVALID;
    clear_result(b);
    if (ref.target!=b->route.selected || !ref.number) return b->route.result=LOG_INVALID;
    if (!bb_store_capability(b,ref.target).retrieve) return b->route.result=LOG_DENIED;
    if (ref.target==LOG_SD_FILE) {
        if (log_retrieve(&b->route,ref,sd_out,size)!=LOG_BUSY) return b->route.result;
    } else {
        if (sd_out || size || ref.lease!=b->route.region->lease) return b->route.result=LOG_INVALID;
        if (log_reader_begin(&b->reader,b->route.region,ref.number)!=LOG_BUSY)
            return b->route.result=LOG_INVALID;
        b->route.request=ref;
        b->route.active=ref.target;
    }
    b->op=BB_STORE_EXPORT;
    return b->route.result=LOG_BUSY;
}

log_result_t bb_store_poll(bb_store_t *b, uint64_t now)
{
    if (!b) return LOG_INVALID;
    switch (b->op) {
    case BB_STORE_SCAN:
        b->inventory=log_stream_poll(&b->writer,now);
        return b->inventory==LOG_BUSY ? LOG_BUSY : terminal(b,b->inventory);
    case BB_STORE_FILE:
        return poll_file(b,now);
    case BB_STORE_EXPORT: {
        if (b->route.active==LOG_SD_FILE) {
            log_result_t result=log_destination_poll(&b->route,now);
            if (result!=LOG_BUSY) b->op=BB_STORE_IDLE;
            return result;
        }
        log_result_t result=log_reader_poll(&b->reader,now);
        if (result==LOG_BUSY) return result;
        if (result==LOG_OK) {
            b->route.received=b->reader.received;
            b->route.completed=b->route.request;
        } else if (result!=LOG_NOT_FOUND) b->inventory=result;
        return terminal(b,result);
    }
    default: return b->route.result;
    }
}
