/* SPDX-License-Identifier: Apache-2.0 */
#include "storage/log_destination.h"
#include <string.h>

log_capability_t log_capability(const log_destination_t *d, log_target_t target)
{
    log_capability_t cap={0};
    if (!d || d->sd_failed) return cap;
    /* Reject an obvious shared binding. Distinct pointers cannot prove disjointness. */
    if (d->sd && d->region && d->sd->ctx && d->sd->ctx==d->region->blocks.ctx)
        return cap;
    if (target==LOG_SD_FILE) {
        const fatlog_io_t *io=d->sd;
        if (io && io->read && io->poll && io->sectors && io->sectors<=UINT32_MAX) {
            cap.record=io->write!=NULL;
            cap.retrieve=d->read_file!=NULL;
        }
    } else if (target==LOG_PRIVATE_REGION && d->region) {
        const log_region_t *r=d->region;
        const fatlog_io_t *io=&r->blocks;
        if (r->lease && r->reserved && io->ctx && io->read && io->poll &&
            io->sectors && io->sectors<=UINT32_MAX/FATLOG_SECTOR_SIZE &&
            r->reserved(io->ctx,r->lease,io->sectors)) {
            cap.retrieve=true;
            cap.record=io->write && io->sectors>=2;
        }
    }
    return cap;
}

static void clear_result(log_destination_t *d)
{
    d->completed=(log_ref_t){0};
    d->received=0;
    d->result=LOG_IDLE;
}

bool log_select(log_destination_t *d, log_target_t target)
{
    if (!d || d->active!=LOG_NONE) return false;
    clear_result(d);
    log_capability_t cap=log_capability(d,target);
    d->selected=cap.record || cap.retrieve ? target : LOG_NONE;
    return d->selected!=LOG_NONE;
}

static log_result_t finish(log_destination_t *d, log_result_t result)
{
    if (result==LOG_OK || result==LOG_ALREADY_RECORDED) d->completed=d->request;
    d->active=LOG_NONE;
    return d->result=result;
}

static log_result_t file_failure(log_destination_t *d)
{
    /* A FAT timeout can leave the provider holding a pointer into work. */
    d->sd_failed=true;
    return finish(d,LOG_IO_ERROR);
}

static log_result_t start(log_destination_t *d, log_ref_t ref, const uint8_t *in,
                          uint8_t *out, uint32_t size, uint64_t now)
{
    if (!d || d->active!=LOG_NONE) return LOG_INVALID;
    clear_result(d);
    if ((!in && !out) || !size || ref.target!=d->selected ||
        (ref.target==LOG_SD_FILE && (ref.lease || (in ? ref.number!=0 :
            !ref.number || ref.number>99999))) ||
        (ref.target==LOG_PRIVATE_REGION && !ref.number)) return d->result=LOG_INVALID;
    log_capability_t cap=log_capability(d,ref.target);
    if (!(in ? cap.record : cap.retrieve)) return d->result=LOG_DENIED;
    if (ref.target==LOG_PRIVATE_REGION && ref.lease!=d->region->lease)
        return d->result=LOG_DENIED;

    d->request=ref;
    d->input=in;
    d->output=out;
    d->size=size;
    d->active=ref.target;
    d->result=LOG_BUSY;
    if (ref.target==LOG_SD_FILE) {
        if (in && !fatlog_start(&d->work.file.fs,d->sd,now)) return file_failure(d);
    } else {
        log_store_t *s=&d->work.store;
        *s=(log_store_t){0};
        log_result_t result=in ? log_append(s,d->region,ref.number,in,size)
                               : log_read(s,d->region,ref.number,out,size);
        if (result!=LOG_BUSY) return finish(d,result);
    }
    return LOG_BUSY;
}

log_result_t log_record(log_destination_t *d, log_ref_t ref, const uint8_t *in,
                        uint32_t length, uint64_t now)
{
    return start(d,ref,in,NULL,length,now);
}

log_result_t log_retrieve(log_destination_t *d, log_ref_t ref, uint8_t *out, uint32_t capacity)
{
    return start(d,ref,NULL,out,capacity,0);
}

log_result_t log_destination_poll(log_destination_t *d, uint64_t now)
{
    if (!d) return LOG_INVALID;
    if (d->active==LOG_NONE) return d->result;
    if (d->active==LOG_PRIVATE_REGION) {
        log_result_t result=log_poll(&d->work.store,now);
        if (result==LOG_BUSY) return LOG_BUSY;
        if (result==LOG_OK && d->output) d->received=d->work.store.received;
        return finish(d,result);
    }
    if (d->output) {
        uint32_t n=0;
        log_result_t result=d->read_file(d->sd->ctx,d->request.number,d->output,d->size,&n);
        if (result==LOG_BUSY) return LOG_BUSY;
        if (result==LOG_OK && n && n<=d->size) d->received=n;
        else if (result==LOG_OK || result==LOG_ALREADY_RECORDED || result==LOG_IDLE)
            result=LOG_IO_ERROR;
        return finish(d,result);
    }
    fatlog_t *fs=&d->work.file.fs;
    int phase=fatlog_poll(fs,now);
    if (phase==FATLOG_DONE && fs->bytes_written==d->size) {
        d->request.number=fs->bfl_number;
        return finish(d,LOG_OK);
    }
    if (phase==FATLOG_READY && fs->bytes_written<=d->size) {
        uint32_t left=d->size-(uint32_t)fs->bytes_written;
        if (!left) return fatlog_close(fs,now) ? LOG_BUSY : file_failure(d);
        const uint8_t *p=d->input+fs->bytes_written;
        if (left<FATLOG_SECTOR_SIZE) {
            memset(d->work.file.tail,0,FATLOG_SECTOR_SIZE);
            memcpy(d->work.file.tail,p,left);
            p=d->work.file.tail;
        }
        uint16_t n=left<FATLOG_SECTOR_SIZE ? (uint16_t)left : FATLOG_SECTOR_SIZE;
        return fatlog_write(fs,p,n,now) ? LOG_BUSY : file_failure(d);
    }
    if (phase==FATLOG_PREPARING || phase==FATLOG_WRITING || phase==FATLOG_CLOSING)
        return LOG_BUSY;
    return file_failure(d);
}
