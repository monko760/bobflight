/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_LOG_STORE_H
#define BOBFLIGHT_LOG_STORE_H

#include "drivers/fat32_log.h" /* existing asynchronous sector callbacks only */

/* Caller selects one private, exclusively leased range, mapped from sector zero.
 * Never pass a filesystem or settings volume. No probing, erase or fallback.
 * The provider must bind the lease to a stable range throughout the operation,
 * enforce it and blank-only writes at execution, and complete writes in order
 * before readback. A false submit leaves no pending work. Poll to completion
 * even after revocation. Read-only clients can leave blocks.write NULL. */
typedef struct {
    fatlog_io_t blocks;
    uint32_t lease;
    bool (*reserved)(void *ctx, uint32_t lease, uint64_t sectors);
} log_region_t;

typedef enum {
    LOG_IDLE, LOG_BUSY, LOG_OK, LOG_INVALID, LOG_DENIED, LOG_IO_ERROR,
    LOG_HELD, LOG_FULL, LOG_TOO_LARGE, LOG_NOT_FOUND, LOG_SHORT_BUFFER,
    LOG_CONFLICT, LOG_ALREADY_RECORDED, LOG_UNCONFIRMED
} log_result_t;

typedef struct {
    log_result_t result;
    /* Inventory is valid after a completed scan (OK/FULL/HELD). A held
     * suffix forbids append but the intact prefix remains readable. */
    uint32_t records, max_payload;
    uint32_t received; /* read only, valid on LOG_OK */
    /* Private state. No heap or media-sized index. */
    log_region_t region;
    const uint8_t *input;
    uint8_t *output;
    uint32_t ordinal, size, sector, free_sector, length, offset, crc;
    unsigned phase;
    bool pending, changed, equal, sealing;
    uint8_t block[FATLOG_SECTOR_SIZE], verify[FATLOG_SECTOR_SIZE];
} log_store_t;

/* Zero-initialize the store. One operation per lease at a time. Keep the
 * store and non-overlapping buffers alive and input immutable until terminal.
 * Start returns BUSY if accepted, INVALID on bad arguments or busy reuse
 * (existing operation untouched). Poll while BUSY. Stage output privately:
 * an error can leave partial bytes. Release only on LOG_OK with received.
 * Ordinals are one-based. After UNCONFIRMED, rescan. Retrying the same
 * ordinal and exact payload recognizes a completed record without duplication.
 * No success result constitutes external delivery or physical durability. */
log_result_t log_inventory(log_store_t *, const log_region_t *);
log_result_t log_append(log_store_t *, const log_region_t *, uint32_t ordinal,
                        const uint8_t *data, uint32_t length);
log_result_t log_read(log_store_t *, const log_region_t *, uint32_t ordinal,
                      uint8_t *out, uint32_t capacity);
log_result_t log_poll(log_store_t *, uint64_t now);
#endif
