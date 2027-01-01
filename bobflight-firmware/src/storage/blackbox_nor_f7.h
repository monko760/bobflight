/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BF_BLACKBOX_NOR_F7_H
#define BF_BLACKBOX_NOR_F7_H
#include "storage/blackbox_nor_init.h"

/* Input from the trusted storage owner only. The device-specific manifest
 * must be independently established and immutable for the whole session.
 * No caller preference, diagnostics, or inferred free space is authority.
 * Map the whole medium in order, explicitly reserving all other bytes. */
typedef enum { BB_F7_RESERVED=1, BB_F7_BLACKBOX } bb_f7_use_t;
typedef struct {
    uint32_t offset,length;
    bb_f7_use_t use;
} bb_f7_span_t;
typedef struct {
    bb_nor_allocation_t allocation;
    const bb_f7_span_t *spans;
    size_t count;
} bb_f7_manifest_t;

typedef struct {
    const bb_f7_manifest_t *manifest;
    bb_nor_init_t init;
    bool revoked;
} bb_f7_owner_t;

/* One pinned, zero-initialized owner, serialized foreground calls only.
 * Supply the independent, approved allocation and a qualified transfer
 * timeout. No default for either. Poll until registration or refusal.
 * Revoke permanently BEFORE any change to the grant, route or identity,
 * then drain outstanding work. Never reuse the object or release a claimed
 * storage bus in this boot, even after failure. No board opts in yet. */
bool bb_f7_begin(bb_f7_owner_t *,const bb_f7_manifest_t *,uint32_t timeout_us,uint64_t now);
bb_nor_init_state_t bb_f7_poll(bb_f7_owner_t *,uint64_t now);
void bb_f7_revoke(bb_f7_owner_t *);
#endif
