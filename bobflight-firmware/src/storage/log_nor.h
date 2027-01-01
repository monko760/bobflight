/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_LOG_NOR_H
#define BOBFLIGHT_LOG_NOR_H
#include "drivers/nor_probe.h" /* byte SPI callbacks only, never bind the diagnostic path */
#include "storage/log_store.h"

/* Explicit provisioned part family. The JEDEC density byte alone is insufficient. */
typedef enum { LOG_NOR_UNKNOWN, LOG_NOR_W25Q256JV_4019 } log_nor_part_t;
typedef struct {
    log_nor_part_t part;
    uint64_t uid; /* 4Bh response in wire order, most significant byte first */
    uint32_t offset, length; /* exclusive allocation in bytes, 4 KiB aligned */
    uint32_t lease; /* unique nonzero grant, never recycle across media */
    bool writable;
} log_nor_grant_t;

/* The authority must independently verify the exact part, device/bus binding,
 * exclusive non-overlapping Blackbox range and rights, including on each poll.
 * Blank bytes, a matching ID or a caller-provided range never confer ownership.
 * Once open, any observed denial by this callback retires the session, even
 * during a reservation query. Poll outstanding client work to terminal.
 * The transport must honor CS timing, exact byte transfers and exclusive access.
 * A successful identity check cannot detect silent data substitution such as
 * a false blank read elsewhere in the range. Report uncertain transfers as errors.
 * Revoke before handoff, keep the bus/chip reserved through teardown. */
typedef bool (*log_nor_authority_t)(void *, const nor_probe_io_t *, const log_nor_grant_t *);

typedef enum {
    LOG_NOR_OK, LOG_NOR_REVOKED, LOG_NOR_TIMEOUT, LOG_NOR_SPI_ERROR,
    LOG_NOR_IDENTITY, LOG_NOR_STATUS, LOG_NOR_OCCUPIED, LOG_NOR_VERIFY
} log_nor_fault_t;

typedef struct {
    log_nor_fault_t fault;
    /* Private session state. Zero-initialize once. Do not copy or rebind. */
    nor_probe_io_t io;
    log_nor_grant_t grant;
    log_nor_authority_t authorized;
    void *owner;
    uint64_t last, started, uid;
    uint32_t address, timeout_us;
    const uint8_t *in;
    uint8_t *out;
    unsigned phase, pos, page;
    bool pending, timed;
} log_nor_t;

/* No board registration or allocation. Open queues identification. Poll with
 * monotonic microseconds until 1 ready, 0 pending or -1 terminal error. Timeout
 * covers one operation from its first poll. Export a region only after success.
 * Then use log_store / log_destination exclusively, one client, one operation.
 * Close when idle, after retiring all region references. Any bus failure retires
 * this session. A failed/interrupted program can leave WEL set, a busy chip or
 * partial data. Cancelling SPI does not roll back a write. The owner must hold
 * the device until independently quiescent and revalidated before any reuse. */
bool log_nor_open(log_nor_t *, const nor_probe_io_t *, const log_nor_grant_t *,
                  log_nor_authority_t, void *owner, uint32_t timeout_us);
int log_nor_poll(log_nor_t *, uint64_t now);
bool log_nor_region(log_nor_t *, log_region_t *);
bool log_nor_close(log_nor_t *);
#endif
