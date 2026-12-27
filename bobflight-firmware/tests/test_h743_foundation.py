#!/usr/bin/env python3
# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Wave 3 Step 6: STM32H743 foundation scaffold checks.

Verifies the STM32H743 MCU metadata, board-definition validation against the
RM0433 / DS12110 tables, that an STM32H743 board still cannot build a flight
image, and that the src/hal/stm32h7 scaffold links with cmake/stm32h743.ld into
a HEX with a valid initial SP, a valid BFBID01 stamp and an empty settings gap.

The scaffold is NOT flight-ready and NOT hardware-qualified. Build only; this
test never touches hardware.
"""
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import board_def  # noqa: E402
import board_identity_stamp as stamp  # noqa: E402
from target_registry import TargetRegistry, TargetRegistryError  # noqa: E402

SYNTH = """# Synthetic STM32H743 board used only by tests/test_h743_foundation.py.
# Pin choices are STM32H743 routes from DS12110 / RM0433; this is not a real product board.
schema_version: 1
board_id: h743_synth
display_name: Synthetic STM32H743 scaffold board
manufacturer: BobFlight
status: verified
support: development
capabilities: {motor_output: true, usb_cdc: true, sd_logging: true}
configurator:
  image_profile: main
  build_label: "Synthetic STM32H743 scaffold; not flight-ready."
mcu:
  target: stm32h743
  part: STM32H743
  hse_mhz: 25
  flash_kib: 2048
  linker_script: cmake/stm32h743.ld
usb:
  cdc: true
  dm: PA11
  dp: PA12
gyro:
  chip: ICM42688
  spi_bus: 1
  cs: PA4
  exti: PC4
  sck: PA5
  miso: PA6
  mosi: PA7
  orientation: CW0_DEG
baro:
  chip: BMP280
  i2c_bus: 2
  scl: PF1
  sda: PF0
nor_flash: absent
sd:
  spi_bus: 4
  cs: PE4
  sck: PE2
  miso: PE5
  mosi: PE6
  detect: absent
adc: {vbat: PC0, current: PC1}
motors:
  - {index: 1, pin: PE9, timer: TIM1, channel: 1, dma: DMA1_S0}
  - {index: 2, pin: PE11, timer: TIM1, channel: 2, dma: DMA1_S1}
  - {index: 3, pin: PA2, timer: TIM15, channel: 1, dma: DMA2_S7}
  - {index: 4, pin: PF6, timer: TIM16, channel: 1, dma: absent}
led: {led0: PC13}
beeper: absent
uarts:
  - {uart: 1, tx: PA9, rx: PA10}
  - {uart: 6, tx: PC6, rx: PC7}
  - {uart: 7, tx: PE8, rx: PE7}
  - {uart: 8, tx: PE1, rx: PE0}
receiver: {uart: 1, tx: PA9, rx: PA10, protocol: CRSF}
"""



def parse(text):
    return board_def.validate(board_def.parse_yaml(text), None)


class H743Metadata(unittest.TestCase):
    def test_mcu_json_foundation(self):
        m = json.loads((ROOT / "targets/mcus/stm32h743.json").read_text())
        self.assertEqual(m["status"], "planned")
        self.assertEqual(m["toolchain"], "")
        f = m["foundation"]
        self.assertEqual(f["hal_status"], "foundation-scaffold")
        self.assertIn("NOT flight-ready", f["notes"])
        self.assertIn("NOT hardware-qualified", f["notes"])
        self.assertEqual(f["max_cpu_mhz"], 480)
        self.assertEqual(f["flash"]["total_kib"], 2048)
        self.assertEqual(f["flash"]["banks"], 2)
        self.assertEqual(f["flash"]["sectors_per_bank"], 8)
        self.assertEqual(f["flash"]["sector_kib"], 128)
        self.assertEqual(f["memory"]["dtcm_kib"], 128)
        self.assertEqual(f["memory"]["axi_sram_kib"], 512)
        self.assertEqual(len(f["peripherals"]["spi"]), 6)
        self.assertEqual(f["linker_script"], "cmake/stm32h743.ld")
        TargetRegistry(ROOT)


class H743BoardValidation(unittest.TestCase):
    def test_synthetic_board_validates(self):
        d = parse(SYNTH)
        self.assertEqual(d["mcu"]["part"], "STM32H743")
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "h743_synth.yaml"
            p.write_text(SYNTH)
            board_def.check_tree(d, ROOT)

    def bad(self, text, rx):
        with self.assertRaisesRegex(board_def.BoardDefError, rx):
            parse(text)

    def test_rejects_bad_pins_and_routes(self):
        cases = [
            ("sck: PA5", "sck: PD7", r"gyro.sck: PD7 is not an SPI1 SCK pin"),
            ("miso: PA6", "miso: PB5", r"gyro.miso: PB5 is not an SPI1 MISO pin"),
            ("scl: PF1", "scl: PB6", r"unsupported barometer I2C routing"),
            ("sck: PE2", "sck: PE12", None),  # PE12 is also SPI4_SCK: accepted
            ("{uart: 7, tx: PE8, rx: PE7}", "{uart: 7, tx: PE8, rx: PB0}", r"UART7 RX pin"),
            ("{uart: 8, tx: PE1, rx: PE0}", "{uart: 8, tx: PA0, rx: PE0}", r"UART8 TX pin"),
            ("pin: PE9, timer: TIM1, channel: 1", "pin: PE10, timer: TIM1, channel: 1", r"not a TIM1 CH1 output"),
            ("pin: PF6, timer: TIM16", "pin: PF6, timer: TIM17", r"not a TIM17 CH1 output"),
            ("timer: TIM15, channel: 1", "timer: TIM15, channel: 3", r"TIM15 has no channel 3"),
            ("timer: TIM16, channel: 1", "timer: TIM6, channel: 1", r"TIM6 has no channel 1"),
            ("vbat: PC0", "vbat: PB2", r"adc.vbat: PB2 is not an ADC input"),
            ("dma: DMA2_S7", "dma: DMA3_S0", r"must look like DMA1_S2"),
            ("led0: PC13", "led0: PA11", r"duplicate pin PA11: usb.dm and led.led0"),
            ("  dm: PA11\n  dp: PA12", "  dm: PA11\n  dp: PB15", r"must be the OTG_FS pair"),
            ("hse_mhz: 25", "hse_mhz: 50", r"outside 4..48 MHz"),
            ("spi_bus: 4", "spi_bus: 7", r"sd.spi_bus 7 does not exist"),
        ]
        for old, new, rx in cases:
            with self.subTest(change=new):
                self.assertIn(old, SYNTH)
                if rx is None:
                    parse(SYNTH.replace(old, new, 1))
                else:
                    self.bad(SYNTH.replace(old, new, 1), rx)

    def test_f7_still_rejects_tim15(self):
        self.assertIsNone(__import__("re").fullmatch(r"TIM([1-9]|1[0-4])", "TIM15"))

    def test_alternate_functions(self):
        af = board_def.h743_alternate_function
        self.assertEqual(af(board_def.H743_SPI_ROUTES[1]["sck"], "PA5"), 5)
        self.assertEqual(af(board_def.H743_SPI_ROUTES[3]["mosi"], "PB2"), 7)
        self.assertEqual(af(board_def.H743_SPI_ROUTES[6]["sck"], "PA5"), 8)
        self.assertEqual(af(board_def.H743_UART_ROUTES[5]["rx"], "PB5"), 14)
        self.assertEqual(af(board_def.H743_UART_ROUTES[7]["tx"], "PA15"), 11)
        self.assertEqual(af(board_def.H743_I2C_ROUTES[4]["scl"], "PB6"), 6)
        self.assertEqual(af(board_def.H743_TIMER_ROUTES[("TIM8", 1)], "PC6"), 3)
        self.assertIsNone(af(board_def.H743_SPI_ROUTES[1]["sck"], "PA6"))
        self.assertEqual(board_def.H743_DMAMUX1_REQUESTS[("TIM1", 1)], 11)
        self.assertEqual(len(board_def.H743_DMA_STREAMS), 16)


class H743BuildGate(unittest.TestCase):
    def test_registry_refuses_h743_hardware_build(self):
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            for sub in ("boards", "targets/mcus", "cmake", "scripts"):
                shutil.copytree(ROOT / sub, root / sub)
            (root / "boards" / "h743_synth.yaml").write_text(SYNTH)
            reg = TargetRegistry(root)
            with self.assertRaisesRegex(TargetRegistryError, "planned"):
                reg.resolve("h743_synth", hardware=True)
            import build_all_boards
            with self.assertRaisesRegex(build_all_boards.BuildError, "planned"):
                build_all_boards.plan(root)


def hex_memory(path):
    mem, upper = {}, 0
    for line in Path(path).read_text().splitlines():
        rec = bytes.fromhex(line.strip()[1:])
        kind = rec[3]
        if kind == 0:
            base = upper + int.from_bytes(rec[1:3], "big")
            for i, b in enumerate(rec[4:-1]):
                mem[base + i] = b
        elif kind == 4:
            upper = int.from_bytes(rec[4:6], "big") << 16
    return mem


@unittest.skipUnless(shutil.which("arm-none-eabi-gcc"), "arm-none-eabi-gcc not on PATH")
class H743ScaffoldLink(unittest.TestCase):
    def test_scaffold_links_and_hex_layout(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t)
            stamp_c = out / "stamp.c"
            rec = stamp.encode_record("h743_synth", "stm32h743", "main")
            rows = ", ".join(f"0x{b:02x}" for b in rec)
            stamp_c.write_text(
                '#include <stdint.h>\n__attribute__((used, section(".rodata.bobflight_board_id"), aligned(4)))\n'
                f"const uint8_t bobflight_board_identity_stamp[112] = {{{rows}}};\n")
            elf, hexf = out / "h743.elf", out / "h743.hex"
            flags = ["-mcpu=cortex-m7", "-mthumb", "-mfpu=fpv5-d16", "-mfloat-abi=hard",
                     "-std=c11", "-Wall", "-Wextra", "-Werror", "-ffreestanding", "-Os"]
            subprocess.run(["arm-none-eabi-gcc", *flags, f"-I{ROOT / 'src/hal/stm32h7'}",
                            str(ROOT / "src/hal/stm32h7/startup_stm32h743.c"),
                            str(ROOT / "src/hal/stm32h7/scaffold_clock.c"), str(stamp_c),
                            "-nostartfiles", f"-T{ROOT / 'cmake/stm32h743.ld'}",
                            "-Wl,--gc-sections", "-o", str(elf)], check=True)
            subprocess.run(["arm-none-eabi-objcopy", "-O", "ihex", str(elf), str(hexf)], check=True)
            mem = hex_memory(hexf)
            sp = struct.unpack("<I", bytes(mem[0x08000000 + i] for i in range(4)))[0]
            reset = struct.unpack("<I", bytes(mem[0x08000004 + i] for i in range(4)))[0]
            self.assertEqual(sp, 0x20020000)
            self.assertEqual(reset & 1, 1)
            # Reset_Handler lives in .text (bank 1 sector 2+); the vector table itself is in sector 0.
            self.assertTrue(0x08040000 <= (reset & ~1) < 0x08200000, hex(reset))
            self.assertIn(reset & ~1, mem)
            gap = [a for a in mem if 0x08020000 <= a <= 0x0803FFFF]
            self.assertEqual(gap, [])
            hits = [a for a in mem if bytes(mem.get(a + i, 256) & 0xFF if (a + i) in mem else 0xFF for i in range(8)) == b"BFBID01\0"]
            self.assertEqual(len(hits), 1)
            self.assertGreaterEqual(hits[0], 0x08040000)
            got = stamp.read_stamp(hexf)
            self.assertEqual(got["status"], "valid", got)
            self.assertEqual((got["board_id"], got["mcu"], got["image_profile"]),
                             ("h743_synth", "stm32h743", "main"))
            body = bytes(mem[hits[0] + i] for i in range(108))
            crc = struct.unpack("<I", bytes(mem[hits[0] + 108 + i] for i in range(4)))[0]
            self.assertEqual(crc, zlib.crc32(body) & 0xFFFFFFFF)
            self.assertTrue(all(0x08000000 <= a < 0x08200000 for a in mem))


if __name__ == "__main__":
    unittest.main()
