/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BF_BLACKBOX_NOR_BOOT_H
#define BF_BLACKBOX_NOR_BOOT_H
#include "storage/blackbox_nor_f7.h"

/* Required link inputs for an explicitly provisioned, single-unit build.
 * No weak defaults. Never derive these from user preferences, board pins,
 * a probe response or blank media. The trusted allocator must establish
 * the part, UID, exclusive lease and transfer limits independently.
 * The map is immutable for the entire boot, including after revocation.
 * One contiguous allocation, with optional reserved prefix and suffix. */
extern const bb_f7_manifest_t bb_f7_boot_manifest;
extern const uint32_t bb_f7_boot_timeout_us;

/* Serialized foreground only, before authority or identity changes. The
 * owner stays pinned. Keep polling through cancellation. No handoff, retry
 * or inference that the chip is quiescent after a transfer fault. */
void bb_f7_boot_revoke(void);
#endif
