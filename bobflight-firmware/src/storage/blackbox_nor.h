/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_BLACKBOX_NOR_H
#define BOBFLIGHT_BLACKBOX_NOR_H
#include "storage/blackbox_storage.h"
#include "storage/log_nor.h"

/* Optional, single-owner registration. No registration exists on stock boards.
 * Platform supplies an already admitted exclusive log_nor session, stable
 * storage for this object and the provider for its lifetime, and ensures
 * the diagnostic probe cannot share the bus. No ownership inferred here. */
typedef struct bb_nor_service bb_nor_service_t;
struct bb_nor_service {
    bb_store_t store;
    log_region_t region;
    bb_session_sink_t sink;
    bb_store_status_t (*status)(const bb_store_t *);
    log_result_t (*prepare)(bb_store_t *);
    log_result_t (*fetch)(bb_store_t *,log_ref_t,uint8_t *,uint32_t);
    log_result_t (*poll)(bb_store_t *,uint64_t);
    void (*cancel_read)(bb_store_t *,uint64_t);
};
bool bb_nor_service_init(bb_nor_service_t *,log_nor_t *);
bool blackbox_cli_bind_nor(bb_nor_service_t *);
#endif
