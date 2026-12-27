/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405xG flight image: 1 MiB flash, 128 KiB SRAM, 64 KiB CCM (RM0090).
 *   0x08000000  sector 0       16 KiB   vector table
 *   0x08004000  sectors 1, 2   2x16 KiB settings slots A and B (never programmed)
 *   0x0800C000  sectors 3..11  976 KiB  firmware
 * The HEX stays sparse across 0x08004000..0x0800BFFF, so a firmware update that
 * erases only the sectors it writes keeps the settings.
 */
MEMORY
{
  VECTORS (rx) : ORIGIN = 0x08000000, LENGTH = 16K
  FLASH (rx)   : ORIGIN = 0x0800C000, LENGTH = 976K
  RAM (rwx)    : ORIGIN = 0x20000000, LENGTH = 128K
  CCM (rw)     : ORIGIN = 0x10000000, LENGTH = 64K
}

ENTRY(Reset_Handler)

_estack = ORIGIN(RAM) + LENGTH(RAM);

SECTIONS
{
  .isr_vector : { KEEP(*(.isr_vector)) } > VECTORS

  .text : {
    *(.text*)
    KEEP(*(.rodata.bobflight_board_id))
    *(.rodata*)
    KEEP(*(.init))
    KEEP(*(.fini))
    _etext = .;
  } > FLASH

  .ARM.exidx : { *(.ARM.exidx* .gnu.warning .ARM.extab*) } > FLASH
  .eh_frame : ALIGN(4) { KEEP(*(.eh_frame .eh_frame.*)) } > FLASH

  .data : {
    . = ALIGN(4);
    _sdata = .;
    *(.data*)
    . = ALIGN(4);
    _edata = .;
  } > RAM AT > FLASH
  _sidata = LOADADDR(.data);

  .bss (NOLOAD) : {
    . = ALIGN(4);
    _sbss = .;
    *(.bss*)
    *(COMMON)
    . = ALIGN(4);
    _ebss = .;
  } > RAM

  /* Boot stage and bootloader request: survive a software reset. */
  .noinit (NOLOAD) : { . = ALIGN(8); *(.noinit*) . = ALIGN(4); } > RAM

  /* CPU-only 64 KiB blackbox ring. CCM is not reachable by any DMA stream, so
   * this pattern names the one file whose buffer is only ever copied by the CPU.
   * It comes before the general .dma rule, which must stay in SRAM. */
  .ccm_noinit (NOLOAD) : { . = ALIGN(4); *blackbox_session*(.dma .dma.*) . = ALIGN(4); } > CCM

  .dma (NOLOAD) : { . = ALIGN(32); _sdma_bss = .; *(.dma .dma.*) . = ALIGN(32); _edma_bss = .; } > RAM

  ._user_heap_stack (NOLOAD) : {
    . = ALIGN(8);
    PROVIDE(end = .);
    . = . + 0x400; /* minimum heap reservation */
    . = ALIGN(8);
    _ram_used_end = .;
  } > RAM
}
ASSERT(bf_f4_component_part == 405, "Startup code is not for STM32F405")
ASSERT(SIZEOF(.isr_vector) == 392, "STM32F405 vector table must be 16 + 82 words")
ASSERT((ADDR(.isr_vector) & 511) == 0, "Vector table must be 512-byte aligned")
ASSERT(ADDR(.text) >= 0x0800C000, "Text overlaps settings")
ASSERT(LOADADDR(.data) + SIZEOF(.data) <= 0x08100000, "F405 image exceeds 1 MiB flash")
ASSERT(_ram_used_end + 8192 <= _estack, "F405 data leaves less than 8 KiB stack headroom")
