/* SPDX-License-Identifier: Apache-2.0 */
#pragma once
#include "board/board.h"
#include "board/pins_generated.h"
#include <string.h>

/* A generated frame selection and its storage identity travel together.
 * A different runtime board must never inherit the build target's tag. */
static inline uint32_t board_frame3_tag(const board_t *b)
{
#ifdef BOARD_GENERATED_FRAME3_STORAGE_TAG
    return b && !strcmp(b->board_id, BOARD_GENERATED_IDENT_ID)
        ? BOARD_GENERATED_FRAME3_STORAGE_TAG : 0u;
#else
    (void)b;
    return 0u;
#endif
}
