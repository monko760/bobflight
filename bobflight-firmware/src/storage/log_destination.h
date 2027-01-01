/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_LOG_DESTINATION_H
#define BOBFLIGHT_LOG_DESTINATION_H

#include "storage/log_store.h"

/* Whole opaque records only. No default, probing, automatic fallback or
 * persisted selection. A private region is not evidence of onboard flash. */
typedef enum { LOG_NONE, LOG_SD_FILE, LOG_PRIVATE_REGION } log_target_t;
typedef struct {
    log_target_t target;
    uint32_t number; /* SD create: 0, read: BFLxxxxx.BBL number. Region: ordinal. */
    uint32_t lease;  /* SD: 0. Region: explicitly bound lease. */
} log_ref_t;

typedef struct {
    bool record, retrieve; /* provider can accept a request, not readiness or free space */
} log_capability_t;

/* Optional file-level reader on the same bound SD volume. Given a BFL number,
 * validate the directory, chain and length before returning OK and the exact
 * nonzero byte count. Called once per poll until terminal. Never retain the
 * received pointer between calls. No raw sector export.
 * The FAT writer alone does not supply this capability. */
typedef log_result_t (*log_file_reader_t)(void *ctx, uint32_t number, uint8_t *out,
                                          uint32_t capacity, uint32_t *received);

typedef struct {
    const fatlog_io_t *sd;
    log_file_reader_t read_file;
    const log_region_t *region;
    log_target_t selected, active; /* active = operation in progress, including reads */
    log_result_t result;
    log_ref_t completed; /* only on OK or ALREADY_RECORDED */
    uint32_t received;   /* only on successful retrieval */

    /* Private operation state. */
    log_ref_t request;
    const uint8_t *input;
    uint8_t *output;
    uint32_t size;
    bool sd_failed;
    union {
        struct { fatlog_t fs; uint8_t tail[FATLOG_SECTOR_SIZE]; } file;
        log_store_t store;
    } work;
} log_destination_t;

/* Zero-init with explicit, immutable provider bindings. Caller owns exclusive,
 * disjoint media and pins each volume, lease and buffers for their lifetime.
 * Use separate sessions for replacement media. Select only while idle. Busy
 * reuse returns INVALID without touching the active operation. Poll BUSY to
 * terminal. Same staging/lifetime rules as log_store.h. After FAT writer error
 * retire the session and quiesce outstanding provider I/O before releasing it.
 * No retry guarantee for SD creates. No delivery or durability assertion. */
log_capability_t log_capability(const log_destination_t *, log_target_t);
bool log_select(log_destination_t *, log_target_t);
log_result_t log_record(log_destination_t *, log_ref_t, const uint8_t *, uint32_t, uint64_t now);
log_result_t log_retrieve(log_destination_t *, log_ref_t, uint8_t *, uint32_t);
log_result_t log_destination_poll(log_destination_t *, uint64_t now);
#endif
