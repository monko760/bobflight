<!-- SPDX-License-Identifier: Apache-2.0 -->
# STM32F405 flight HAL (Wave 3 Step 4)

`src/hal/stm32f4/` implements the whole of `include/hal/hal.h` for the STM32F405xG (1 MiB flash).
The source is ST RM0090 and the STM32F405 datasheet; F7 code was reused only where the peripheral
is the same. **Nothing here has run on a physical STM32F405.** No board in `boards/` uses it for a
main image yet. Treat a first board as bring-up: props off, USB only, then gyro, receiver, motors.

| File | What differs from F7 |
| --- | --- |
| `hal_clock.c` | 168 MHz, PLLQ 7 gives 48 MHz USB; no OverDrive, DCKCFGR or CLK48 mux. ACR has 5 wait states with ICEN, DCEN and prefetch (prefetch off on revision A, an ST erratum). Falls back from crystal to HSI PLL, then to plain HSI without USB |
| `hal_flash.c` | Sectors 1 and 2 hold settings, x8 programming. Caches are off during the operation and reset after an erase |
| `hal_uart.c` | SR/DR instead of ISR/RDR/TDR/ICR; reading SR then DR clears the error flags. RX and TX are interrupt driven with software rings |
| `hal_spi.c`, `nor_probe_hw.c`, `sd_spi_hw.c` | DFF frame size, no DS or FRXTH, no FIFO. SPI1 on PCLK2, SPI2 and SPI3 on PCLK1 |
| `i2c_reg.c` | The older I2C block: SB, ADDR, BTF and POS sequences for reads of 1, 2 and 3 or more bytes |
| `hal_gpio.c`, `hal_exti.c` | EXTI port selection through SYSCFG |
| `hal_tim_dma.c`, `hal_tim_ic.c` | TIMx_UP DMA bursts with 32-bit transfers for TIM2 and TIM5; telemetry capture on TIM3 and TIM1 |
| `hal_adc.c` | PCLK2 / 4 = 21 MHz, one conversion at a time, no waiting |
| `hal_usb_cdc.c` | `NOVBUSSENS` and `PWRDWN` in GCCFG; this core has no B-valid override |
| `hal_bootloader.c` | ROM at `0x1FFF0000`, entered after a software reset by a one-shot RAM cookie |
| `startup_component.c` | 98-word vector table (82 interrupts), shared with the USB diagnostic |

The gyro loop runs at 1 kHz on this part. The CPU has no data cache for SRAM, so DMA needs no
cache maintenance; core-coupled memory (CCM) has no DMA path and holds only the blackbox ring.

## Evidence

`tests/test_new_f405_board_zero_c_edits.py` runs the linked flight ELF of three synthetic boards in
an ARM emulator (`tests/f405_model.py`): reset to scheduler, clock setup and both fallbacks,
settings erase, write and reload, DShot frames on all six timers, telemetry capture, UART, I2C, NOR, SD, ADC,
USB setup and ROM bootloader entry. The model was written from the same manual as the drivers, so
it catches coding errors and regressions, not a shared misreading of the manual. It says nothing
about signal timing, interrupt latency, USB enumeration or CPU load. Those need a board.
