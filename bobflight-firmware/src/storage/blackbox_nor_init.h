/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_BLACKBOX_NOR_INIT_H
#define BOBFLIGHT_BLACKBOX_NOR_INIT_H
#include "board/board.h"
#include "storage/blackbox_nor.h"

/* External, independently provisioned storage allocation. NEVER synthesize
 * this from board_get(), JEDEC, a blank scan, or a CLI preference. No board
 * supplies this allocation yet. The route must match generated board data. */
typedef struct {
    char board_id[BOARD_ID_MAX];
    unsigned spi;
    hal_pin_t cs,sck,miso,mosi;
    log_nor_grant_t grant;
} bb_nor_allocation_t;

/* Foreground owner has already reserved the bus and an exclusive, disjoint
 * Blackbox range. It must exclude all other clients including flash_info,
 * serialize initialization before accepting commands, and maintain lifetime
 * through failure/quiescence. authorize checks an independent allocation and
 * the continuing reservation. NULL io means preflight, otherwise validate the
 * dedicated transport too. acquire must return a NEW storage binding with a
 * distinct non-null context, reliable byte/error/CS semantics and cancel, or return
 * false with nothing held. No existing probe handle is a storage binding. */
typedef struct {
    void *ctx;
    bool (*authorize)(void *,const bb_nor_allocation_t *,const nor_probe_io_t *);
    bool (*acquire)(void *,const bb_nor_allocation_t *,nor_probe_io_t *);
    uint32_t timeout_us;
} bb_nor_platform_t;

typedef enum {
    BB_NOR_NEW, BB_NOR_PROBING, BB_NOR_VERIFYING, BB_NOR_REGISTERED, BB_NOR_REFUSED
} bb_nor_init_state_t;

typedef struct {
    bb_nor_init_state_t state;
    bb_nor_allocation_t allocation;
    bb_nor_platform_t platform;
    nor_probe_io_t discovery;
    bool discovery_selected;
    nor_probe_t probe;
    log_nor_t provider;
    bb_nor_service_t service;
} bb_nor_init_t;

/* One zeroed, pinned object per platform lifetime. On successful begin,
 * poll while PROBING or VERIFYING. REGISTERED means CLI binding only.
 * The explicit inventory, current authority and start guards still apply.
 * No implicit inventory, selection, recording, recovery or erase. */
bool bb_nor_init_begin(bb_nor_init_t *,const bb_nor_allocation_t *,
                       const bb_nor_platform_t *,uint64_t now);
bb_nor_init_state_t bb_nor_init_poll(bb_nor_init_t *,uint64_t now);
#endif
