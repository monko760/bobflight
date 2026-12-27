/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32H743xI foundation scaffold image: 2 MiB flash, two banks of 8 x 128 KiB
 * sectors (RM0433 Rev 9 Table 15). FOUNDATION / SCAFFOLD ONLY: not flight-ready
 * and not hardware-qualified.
 *   0x08000000  bank 1 sector 0   128 KiB   vector table and boot code
 *   0x08020000  bank 1 sector 1   128 KiB   reserved settings gap (never programmed)
 *   0x08040000  bank 1 sector 2 .. bank 2   firmware, including the BFBID01 stamp
 * The HEX stays sparse across 0x08020000..0x0803FFFF.
 */
MEMORY
{
  VECTORS (rx)  : ORIGIN = 0x08000000, LENGTH = 128K
  FLASH (rx)    : ORIGIN = 0x08040000, LENGTH = 1792K
  DTCMRAM (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
  AXISRAM (rwx) : ORIGIN = 0x24000000, LENGTH = 512K
}

ENTRY(Reset_Handler)

_estack = ORIGIN(DTCMRAM) + LENGTH(DTCMRAM);

SECTIONS
{
  .isr_vector : { KEEP(*(.isr_vector)) } > VECTORS
  .boot_text : { *(.boot_text*) } > VECTORS

  .text : {
    *(.text*)
    KEEP(*(.rodata.bobflight_board_id))
    *(.rodata*)
    _etext = .;
  } > FLASH

  .ARM.exidx : { *(.ARM.exidx* .gnu.warning .ARM.extab*) } > FLASH

  .data : {
    . = ALIGN(4);
    _sdata = .;
    *(.data*)
    . = ALIGN(4);
    _edata = .;
  } > DTCMRAM AT > FLASH
  _sidata = LOADADDR(.data);

  .bss (NOLOAD) : {
    . = ALIGN(4);
    _sbss = .;
    *(.bss*)
    *(COMMON)
    . = ALIGN(4);
    _ebss = .;
  } > DTCMRAM

  /* Bulk buffers that DMA1/DMA2 can reach live in AXI SRAM, not DTCM. */
  .axi_noinit (NOLOAD) : { . = ALIGN(32); *(.axi_noinit*) . = ALIGN(32); } > AXISRAM

  ._user_heap_stack (NOLOAD) : {
    . = ALIGN(8);
    PROVIDE(end = .);
    . = . + 0x400;
    . = ALIGN(8);
    _dtcm_used_end = .;
  } > DTCMRAM
}
ASSERT(SIZEOF(.isr_vector) == 664, "STM32H743 vector table must be 16 + 150 words")
ASSERT((ADDR(.isr_vector) & 1023) == 0, "Vector table must be 1024-byte aligned")
ASSERT(ADDR(.text) >= 0x08040000, "Text overlaps the settings gap")
ASSERT(LOADADDR(.data) + SIZEOF(.data) <= 0x08200000, "H743 image exceeds 2 MiB flash")
ASSERT(_dtcm_used_end + 8192 <= _estack, "H743 data leaves less than 8 KiB stack headroom")
