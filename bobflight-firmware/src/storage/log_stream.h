/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_LOG_STREAM_H
#define BOBFLIGHT_LOG_STREAM_H
#include "storage/log_store.h"

/* A single exclusive, stable lease with no intervening clients. Zero-init.
 * Never copy the cursor, rebind its region, or reuse it after an error.
 * Mount uses one asynchronous LL02 inventory per writable session, including
 * the entire blank suffix. No subsequent scan per record. After loss of
 * exclusivity or restart, discard the cursor and mount from scratch.
 * Poll BUSY to terminal. Each poll submits OR polls at most one block,
 * with no wait loops. This does not bound physical time. A failed mount,
 * lost lease or media failure retires this cursor. Rejected arguments do
 * not abort an in-progress operation. The log_store.h guarantees apply. */
typedef struct {
    uint32_t records;   /* sealed prefix after successful mount / finish */
    uint32_t remaining; /* bytes available in current or next record */
    log_store_t io;
    uint8_t first[FATLOG_SECTOR_SIZE];
    unsigned stage;
} log_stream_t;

log_result_t log_stream_mount(log_stream_t *, const log_region_t *);
/* Begin the next one-based ordinal. Old ordinals are refused, never replayed. */
log_result_t log_stream_begin(log_stream_t *, uint32_t ordinal);
/* Size must fit remaining. Copies up to one sector boundary, sets accepted.
 * Advance input by accepted bytes. Both OK and BUSY consume those bytes.
 * On BUSY, poll to terminal before supplying more. Neither result commits. */
log_result_t log_stream_push(log_stream_t *, const uint8_t *, uint32_t size, uint32_t *accepted);
/* Replace at most the first 500 buffered payload bytes before finish.
 * No I/O, length change or rewriting of already submitted sectors. */
log_result_t log_stream_prefix(log_stream_t *, const uint8_t *, uint32_t size);
/* Nonempty only. At most three sector writes with readback. Only OK after
 * this operation confirms a record. On an uncertain outcome reopen and
 * inspect the intended ordinal with the reader before considering any retry. */
log_result_t log_stream_finish(log_stream_t *);
log_result_t log_stream_poll(log_stream_t *, uint64_t now);

/* Incremental reader for any LL02 record, including a valid prefix before a
 * damaged suffix. Stage each nonempty chunk privately before the next poll.
 * Release the assembled result only on final OK with received. On any failure
 * discard staged bytes. No data pointer survives the next poll or reuse. */
typedef struct {
    const uint8_t *data;
    uint32_t chunk, received;
    log_store_t io;
} log_reader_t;
log_result_t log_reader_begin(log_reader_t *, const log_region_t *, uint32_t ordinal);
log_result_t log_reader_poll(log_reader_t *, uint64_t now);
#endif
