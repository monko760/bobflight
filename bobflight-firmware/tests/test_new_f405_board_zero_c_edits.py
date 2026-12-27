#!/usr/bin/env python3
# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""A new STM32F405 flight board needs one YAML file and no C or CMake edit.

Three synthetic boards (fictitious ids and pin choices, not real products) are added to a
temporary copy of the firmware tree as boards/<id>.yaml only. Each is validated, cross
built, checked, stamped and published, then its real ELF is run on a register model
(tests/f405_model.py). Build and model evidence only: no board, bench or flight claim.
"""
import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'scripts'), str(ROOT / 'tests')]
import board_def  # noqa: E402
import f405_model as fm  # noqa: E402

COMMON = '''schema_version: 1
board_id: {id}
display_name: "Synthetic {id}"
manufacturer: Test
status: bf-derived
support: development
capabilities: {{motor_output: true, usb_cdc: true, sd_logging: false}}
configurator:
  image_profile: main
  build_label: "Synthetic STM32F405 test board; not a product."
mcu:
  target: stm32f405
  part: STM32F405
  hse_mhz: {hse}
  flash_kib: 1024
  linker_script: cmake/stm32f405.ld
usb: {{cdc: true, dm: absent, dp: absent}}
'''
# A: three motor timers including both 32-bit ones, SPI NOR, I2C barometer.
BOARD_A = COMMON.format(id='synth_f405_alpha', hse=8) + '''gyro: {chip: MPU6000, spi_bus: 1, cs: PA4, exti: PC4, sck: PA5, miso: PA6, mosi: PA7, orientation: CW0_DEG}
baro: {chip: BMP280, i2c_bus: 1, scl: PB8, sda: PB9}
nor_flash: {spi_bus: 3, cs: PC13, sck: PB3, miso: PB4, mosi: PB5}
sd: absent
adc: {vbat: PC2, current: PC1}
motors:
  - {index: 1, pin: PB0, timer: TIM3, channel: 3, dma: absent}
  - {index: 2, pin: PB1, timer: TIM3, channel: 4, dma: absent}
  - {index: 3, pin: PA3, timer: TIM2, channel: 4, dma: absent}
  - {index: 4, pin: PA2, timer: TIM5, channel: 3, dma: absent}
led: {led0: PB12}
beeper: absent
uarts:
  - {uart: 1, tx: PA9, rx: PA10}
  - {uart: 3, tx: PB10, rx: PB11}
  - {uart: 5, tx: PC12, rx: PD2}
  - {uart: 6, tx: PC6, rx: PC7}
receiver: {uart: 6, tx: PC6, rx: PC7, protocol: CRSF}
'''
# B: TIM3 + TIM1 (the bidirectional DShot layout), SD card, no LED, baro or NOR.
BOARD_B = COMMON.format(id='synth_f405_beta', hse=16) + '''gyro: {chip: MPU6000, spi_bus: 1, cs: PC4, exti: absent, sck: PB3, miso: PB4, mosi: PB5, orientation: CW90_DEG}
baro: absent
nor_flash: absent
sd: {spi_bus: 2, cs: PB12, sck: PB13, miso: PB14, mosi: PB15, detect: absent}
adc: {vbat: absent, current: absent}
motors:
  - {index: 1, pin: PB0, timer: TIM3, channel: 3, dma: absent}
  - {index: 2, pin: PB1, timer: TIM3, channel: 4, dma: absent}
  - {index: 3, pin: PA8, timer: TIM1, channel: 1, dma: absent}
  - {index: 4, pin: PA9, timer: TIM1, channel: 2, dma: absent}
led: {led0: absent}
beeper: absent
uarts:
  - {uart: 2, tx: PA2, rx: PA3}
  - {uart: 4, tx: PA0, rx: PA1}
receiver: {uart: 2, tx: PA2, rx: PA3, protocol: CRSF}
'''
# C: the remaining motor timers, gyro on SPI2, NOR on SPI1, barometer on I2C3.
BOARD_C = COMMON.format(id='synth_f405_gamma', hse=25) + '''gyro: {chip: MPU6000, spi_bus: 2, cs: PB12, exti: PC13, sck: PB13, miso: PC2, mosi: PC3, orientation: CW180_DEG}
baro: {chip: BMP280, i2c_bus: 3, scl: PA8, sda: PC9}
nor_flash: {spi_bus: 1, cs: PA4, sck: PA5, miso: PA6, mosi: PA7}
sd: absent
adc: {vbat: PB0, current: absent}
motors:
  - {index: 1, pin: PC6, timer: TIM8, channel: 1, dma: absent}
  - {index: 2, pin: PC7, timer: TIM8, channel: 2, dma: absent}
  - {index: 3, pin: PB6, timer: TIM4, channel: 1, dma: absent}
  - {index: 4, pin: PB7, timer: TIM4, channel: 2, dma: absent}
led: {led0: PD15}
beeper: absent
uarts:
  - {uart: 1, tx: PA9, rx: PA10}
receiver: {uart: 1, tx: PA9, rx: PA10, protocol: CRSF}
'''
BOARDS = {'synth_f405_alpha': BOARD_A, 'synth_f405_beta': BOARD_B, 'synth_f405_gamma': BOARD_C}
FORBIDDEN = re.compile(r'audit3|fuzz|stress|sim_')
STUB = re.compile(r'(_close|_fstat|_getpid|_isatty|_kill|_lseek|_read|_write) is not implemented and will always fail')
F4 = ROOT / 'src/hal/stm32f4'


class Tree:
    """Temporary firmware copy with the synthetic definitions, built once."""
    dir = None

    @classmethod
    def get(cls):
        if cls.dir is None:
            cls.temp = tempfile.TemporaryDirectory(prefix='bf-new-f405-')
            top = Path(cls.temp.name)
            # A repository of its own: the publisher records git provenance.
            shutil.copytree(ROOT, top / 'bobflight-firmware',
                            ignore=lambda d, names: [n for n in names if n in ('__pycache__', 'out', 'dist')
                                                    or n.startswith('build') and (Path(d) / n).is_dir()])
            cls.dir = top / 'bobflight-firmware'
            cls.before = cls.sources()
            for bid, text in BOARDS.items():
                (cls.dir / 'boards' / f'{bid}.yaml').write_text(text)
            git = ['git', '-C', str(top), '-c', 'user.name=test', '-c', 'user.email=test@example.invalid']
            for args in (['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'synthetic F405 boards']):
                subprocess.run(git + args, check=True, capture_output=True)
            cls.log = {}
            for bid in BOARDS:
                build = top / bid
                out = []
                for cmd in (['cmake', '-S', str(cls.dir), '-B', str(build),
                             f"-DCMAKE_TOOLCHAIN_FILE={cls.dir / 'cmake/stm32f405.cmake'}",
                             f'-DBOBFLIGHT_BOARD={bid}', '-DBOBFLIGHT_HOST_SMOKE=OFF'],
                            ['cmake', '--build', str(build), '-j', '4'],
                            ['cmake', '--build', str(build), '--target', 'check_bootloader_image']):
                    r = subprocess.run(cmd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                    out.append(r.stdout)
                    if r.returncode:
                        raise AssertionError(f'{bid}: {" ".join(cmd)}\n{r.stdout[-6000:]}')
                cls.log[bid] = '\n'.join(out)
        return cls

    @classmethod
    def sources(cls):
        return {p.relative_to(cls.dir): p.read_bytes() for sub in ('src', 'cmake', 'scripts', 'include')
                for p in (cls.dir / sub).rglob('*') if p.is_file() and '__pycache__' not in p.parts} | {
                    Path('CMakeLists.txt'): (cls.dir / 'CMakeLists.txt').read_bytes()}

    @classmethod
    def build(cls, bid):
        return cls.get().dir.parent / bid


def hex_memory(path):
    memory, upper = {}, 0
    for line in path.read_text().split():
        rec = bytes.fromhex(line[1:])
        if rec[3] == 4:
            upper = int.from_bytes(rec[4:6], 'big') << 16
        elif rec[3] == 0:
            at = upper + int.from_bytes(rec[1:3], 'big')
            memory.update((at + i, b) for i, b in enumerate(rec[4:-1]))
    return memory


class NewBoardImage(unittest.TestCase):
    def test_only_yaml_was_added(self):
        tree = Tree.get()
        self.assertEqual(tree.sources(), tree.before)

    def test_definition_is_valid(self):
        for bid, text in BOARDS.items():
            d = board_def.validate(board_def.parse_yaml(text), bid)
            self.assertEqual(d['configurator']['image_profile'], 'main')
            r = subprocess.run([sys.executable, str(Tree.get().dir / 'scripts/board_def.py')],
                               text=True, capture_output=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn(bid, r.stderr)

    def test_cross_build_has_no_warning(self):
        for bid, log in Tree.get().log.items():
            lines = [l for l in log.splitlines() if 'warning' in l.lower()]
            # newlib's nosys stubs are the linker's own note; no compiler warning is accepted.
            self.assertEqual([l for l in lines if not STUB.search(l)], [], bid)
            self.assertIn('-mcpu=cortex-m4', (Tree.build(bid) / 'CMakeCache.txt').read_text())

    def test_no_test_only_symbol(self):
        for bid in BOARDS:
            names = subprocess.check_output(['arm-none-eabi-nm', str(Tree.build(bid) / 'bobflight.elf')], text=True)
            self.assertEqual([l for l in names.splitlines() if FORBIDDEN.search(l)], [], bid)

    def test_image_checker_and_layout(self):
        for bid in BOARDS:
            self.assertRegex(Tree.get().log[bid], rf'PASS {bid} HEX: \d+ programmed bytes')
            memory = hex_memory(Tree.build(bid) / 'bobflight.hex')
            self.assertFalse([a for a in memory if 0x08004000 <= a < 0x0800C000], 'settings sectors in HEX')
            self.assertLess(max(memory), 0x08100000)
            self.assertEqual(max(a for a in memory if a < 0x08004000), 0x08000000 + 392 - 1)
            word = lambda a: int.from_bytes(bytes(memory[a + i] for i in range(4)), 'little')
            self.assertEqual(word(0x08000000), 0x20020000)
            self.assertGreaterEqual(word(0x08000004), 0x0800C001)
            self.assertFalse((Tree.build(bid) / 'bobflight.bin').exists(), 'a flat BIN would erase settings')

    def test_checker_refuses_settings_overlap_and_wrong_stack(self):
        bid = 'synth_f405_alpha'
        checker = Tree.get().dir / 'scripts/check_tmotor_image.py'
        lines = (Tree.build(bid) / 'bobflight.hex').read_text().split()

        def rec(addr, kind, data):
            body = bytes([len(data)]) + addr.to_bytes(2, 'big') + bytes([kind]) + data
            return ':' + (body + bytes([-sum(body) & 255])).hex().upper()
        first = bytes.fromhex(next(l for l in lines if l[7:9] == '00')[1:])
        self.assertEqual(first[4:8], struct.pack('<I', 0x20020000))
        with tempfile.TemporaryDirectory() as t:
            for name, edit, message in (
                    ('settings', lines[:1] + [rec(0x4000, 0, b'\x00')] + lines[1:], 'reserved settings'),
                    ('range', lines[:-1] + [rec(0, 4, b'\x08\x10'), rec(0, 0, b'\x00')] + lines[-1:], 'Data outside'),
                    ('stack', [rec(0, 0, struct.pack('<I', 0x20010000) + first[8:-1]) if l == ':' + first.hex().upper()
                               else l for l in lines], 'stack pointer')):
                p = Path(t) / f'{name}.hex'
                p.write_text('\n'.join(edit) + '\n')
                r = subprocess.run([sys.executable, str(checker), str(p), bid], text=True, capture_output=True)
                self.assertNotEqual(r.returncode, 0, name)
                self.assertIn(message, r.stderr)

    def test_identity_stamp(self):
        for bid in BOARDS:
            memory = hex_memory(Tree.build(bid) / 'bobflight.hex')
            low = min(a for a in memory if a >= 0x0800C000)
            image = bytes(memory.get(a, 0xFF) for a in range(low, max(memory) + 1))
            hits = [m.start() for m in re.finditer(b'BFBID01', image)]
            self.assertEqual(len(hits), 1, bid)
            stamp = image[hits[0]:hits[0] + 112]
            for field in (bid, 'stm32f405', 'main'):
                self.assertIn(field.encode() + b'\0', stamp)
            elf = Tree.build(bid) / 'bobflight.elf'
            sections = subprocess.check_output(['arm-none-eabi-objdump', '-h', str(elf)], text=True)
            text = re.search(r'\.text\s+([0-9a-f]+)\s+([0-9a-f]+)', sections)
            start = int(text[2], 16)
            self.assertTrue(start <= low + hits[0] and low + hits[0] + 112 <= start + int(text[1], 16))
            verify = [sys.executable, str(Tree.get().dir / 'scripts/board_identity_stamp.py'), 'verify',
                      str(Tree.build(bid) / 'bobflight.hex'), '--board']
            self.assertEqual(subprocess.run(verify + [bid], capture_output=True).returncode, 0)
            other = next(b for b in BOARDS if b != bid)
            self.assertNotEqual(subprocess.run(verify + [other], capture_output=True).returncode, 0)

    def test_published_with_manifest(self):
        with tempfile.TemporaryDirectory() as t:
            for bid in BOARDS:
                r = subprocess.run([sys.executable, str(Tree.get().dir / 'scripts/publish_target_image.py'),
                                    '--target', bid, '--hex', str(Tree.build(bid) / 'bobflight.hex'), '--output', t],
                                   text=True, capture_output=True)
                self.assertEqual(r.returncode, 0, r.stderr)
                found = list(Path(t).glob(f'artifacts/{bid}/*/bobflight-{bid}-main.hex.json'))
                self.assertEqual(len(found), 1)
                manifest = json.loads(found[0].read_text())
                self.assertEqual((manifest['mcu']['part'], manifest['board']['id']), ('STM32F405', bid))
                self.assertFalse(manifest['hardware_qualified'])

    def test_all_boards_plan_includes_it(self):
        r = subprocess.check_output([sys.executable, str(Tree.get().dir / 'scripts/build_all_boards.py'),
                                     '--list-flashable'], text=True)
        listed = {e['board_id']: e for e in json.loads(r)['flashable']}
        for bid in BOARDS:
            self.assertEqual(listed[bid]['image_profile'], 'main')
        for bid in ('mltempf4', 'custom_f405xg_usb'):
            self.assertEqual(listed[bid]['image_profile'], 'f405-usb-diagnostic')


class DefinitionRules(unittest.TestCase):
    def bad(self, old, new, message, text=BOARD_A):
        self.assertIn(old, text)
        changed = text.replace(old, new, 1)
        with self.assertRaisesRegex(board_def.BoardDefError, message):
            board_def.validate(board_def.parse_yaml(changed), re.search(r'board_id: (\S+)', text)[1])

    def test_unimplemented_routes_are_refused(self):
        self.bad('sck: PA5', 'sck: PD0', r'gyro\.sck: PD0 is not an SPI1 SCK pin')
        self.bad('spi_bus: 3, cs: PC13, sck: PB3', 'spi_bus: 3, cs: PC13, sck: PB13', 'flash SPI routing')
        self.bad('scl: PB8', 'scl: PB5', 'duplicate pin|barometer I2C routing')
        self.bad('{uart: 5, tx: PC12, rx: PD2}', '{uart: 5, tx: PC12, rx: PD3}', 'uart 5 rx: PD3')
        self.bad('pin: PB0, timer: TIM3, channel: 3', 'pin: PB0, timer: TIM8, channel: 2', 'not an implemented TIM8 CH2')
        self.bad('vbat: PC2', 'vbat: PD1', r'adc\.vbat: PD1 is not an ADC1 input')
        self.bad('led0: PB12', 'led0: PA11', 'USB data pin')
        self.bad('mosi: PB15', 'mosi: PC1', 'sd.mosi: PC1', BOARD_B)  # SPI2_MOSI on F7, not on F405

    def test_layout_fields_are_required(self):
        self.bad('linker_script: cmake/stm32f405.ld', 'linker_script: cmake/components/f405xg.ld', 'mcu.linker_script')
        self.bad('flash_kib: 1024', 'flash_kib: 512', 'mcu.flash_kib')
        self.bad('  hse_mhz: 8\n', '  hse_mhz: absent\n', 'mcu.hse_mhz')

    @staticmethod
    def c_rows(name, table):
        text = (F4 / name).read_text()
        body = re.search(rf'{table}\[\] = \{{(.*?)\n\}};', text, re.S)[1]
        return re.sub(r'/\*.*?\*/', '', body, flags=re.S)

    @staticmethod
    def pin(port, num):
        return f'P{chr(65 + int(port))}{num}'

    def test_python_tables_match_the_c_tables(self):
        spi = {(int(b), s.lower(), self.pin(p, n)) for b, s, p, n in
               re.findall(r'\{(\d), SIG_(\w+), PIN\((\d+), (\d+)\)\}', self.c_rows('hal_f4_priv.c', 'k_spi_pins'))}
        self.assertEqual(spi, {(b, s, p) for b, r in board_def.F405_SPI_ROUTES.items() for s, ps in r.items() for p in ps})
        i2c = {(int(b), 'scl' if s == 'true' else 'sda', self.pin(p, n)) for b, s, p, n in
               re.findall(r'\{(\d), (true|false), PIN\((\d+), (\d+)\)\}', self.c_rows('i2c_reg.c', 'k_pins'))}
        self.assertEqual(i2c, {(b, s, p) for b, r in board_def.F405_I2C_ROUTES.items() for s, ps in r.items() for p in ps})
        uart = set()
        for u, tp, tn, rp, rn in re.findall(r'\{(\d), PIN\((\d+), (\d+)\), PIN\((\d+), (\d+)\)\}',
                                            self.c_rows('hal_uart.c', 'k_uart_pins')):
            uart |= {(int(u), 'tx', self.pin(tp, tn)), (int(u), 'rx', self.pin(rp, rn))}
        self.assertEqual(uart, {(u, s, p) for u, r in board_def.F405_UART_ROUTES.items() for s, ps in r.items() for p in ps})
        motor = {((f'TIM{t}', int(c)), self.pin(p, n)) for t, c, _, p, n in
                 re.findall(r'\{(\d), (\d), (\d), PIN\((\d+), (\d+)\)\}', self.c_rows('hal_tim_dma.c', 'k_pins'))}
        self.assertEqual(motor, {(k, p) for k, ps in board_def.F405_MOTOR_ROUTES.items() for p in ps})

    def test_no_board_name_in_the_f4_hal(self):
        ids = [p.stem for p in (ROOT / 'boards').glob('*.yaml') if p.stem != 'dummy']  # host-only
        self.assertGreaterEqual(len(ids), 9)
        for path in sorted(F4.glob('*.[ch]')):
            text = path.read_text()
            for bid in ids:
                self.assertNotIn(bid, text, path.name)
            code = re.sub(r'/\*.*?\*/|//[^\n]*', '', text, flags=re.S)
            self.assertNotRegex(code, r'board_id|BOBFLIGHT_BOARD_ID|IDENT_BOARD|display_name', path.name)


class FlightHalModel(unittest.TestCase):
    """The real flight image on the register model."""

    def machine(self, bid='synth_f405_alpha', usb=False, cs='PA4', bus=1, stop='scheduler_run', **kw):
        m = fm.Machine(Tree.build(bid) / 'bobflight.elf', **kw)
        m.gyro = fm.Mpu6000()
        m.spi_dev[bus] = (cs, m.gyro)
        m.fast_delays()
        if not usb:
            m.hook('hal_usb_cdc_init', lambda _: 0)
        self.assertTrue(m.boot(stop), 'boot did not reach ' + str(stop))
        return m

    @staticmethod
    def beta():
        return dict(bid='synth_f405_beta', cs='PC4')

    def word(self, m, unit, name):
        return m.get(m.local[(unit, name)])

    def test_reset_to_scheduler(self):
        m = self.machine()
        self.assertEqual(m.get(m.sym['SystemCoreClock']), 168_000_000)
        self.assertEqual(m.cstr(m.call('hal_clock_usb_src')), 'hse-pll')
        self.assertEqual(m.get(fm.RCC + 4) & 0x0F437FFF, 8 | 336 << 6 | 1 << 22 | 7 << 24)
        self.assertEqual(m.get(fm.RCC + 8) & 0xFCF3, 2 | 5 << 10 | 4 << 13)
        self.assertEqual(m.get(fm.FLASH), 0x705)  # 5 WS, prefetch, both caches
        self.assertEqual(m.get(0xE000ED08), 0x08000000)
        self.assertEqual(m.call('hal_time_high_resolution'), 1)
        self.assertEqual(m.call('gyro_is_healthy') & 0xFF, 1)
        self.assertFalse(m.sectors or m.programmed, 'boot must not write settings')
        self.assertEqual((m.get(fm.IWDG + 4), m.get(fm.IWDG + 8)), (3, 249))
        # Gyro bus: SPI1 AF5, mode 3, 8-bit frames, CS idle high.
        for pin in ('PA5', 'PA6', 'PA7'):
            self.assertEqual(m.af(pin), (2, 5))
        cr1 = m.get(fm.SPI[1])
        self.assertEqual(cr1 & 0x0B47, 0x0347)
        self.assertEqual(m.get(fm.SPI[1] + 4), 0)
        self.assertTrue(m.gpio_out[fm.gpio('PA4')[0]] & 1 << 4)
        # Data-ready line routed to EXTI4 from port C, masked because nothing consumes it.
        self.assertEqual(m.get(fm.SYSCFG + 0x0C) & 0xF, 2)
        self.assertEqual(m.get(fm.EXTI + 8) & 1 << 4, 1 << 4)
        self.assertEqual(m.get(fm.EXTI) & 1 << 4, 0)

    def test_second_board_boots_with_its_own_crystal_and_pins(self):
        m = self.machine(**self.beta())
        self.assertEqual(m.get(m.sym['SystemCoreClock']), 168_000_000)
        self.assertEqual(m.get(fm.RCC + 4) & 0x3F, 16)
        self.assertEqual(m.call('gyro_is_healthy') & 0xFF, 1)
        self.assertEqual(m.af('PB3'), (2, 5))

    def test_clock_fallbacks_are_bounded(self):
        m = self.machine(hse_ok=False)
        self.assertEqual(m.cstr(m.call('hal_clock_usb_src')), 'hsi-pll')
        self.assertEqual(m.get(fm.RCC + 4) & 0x0F437FFF, 16 | 336 << 6 | 7 << 24)
        self.assertEqual(m.get(fm.RCC) & 1 << 16, 0)
        m = self.machine(pll_ok=False)
        self.assertEqual(m.cstr(m.call('hal_clock_usb_src')), 'hsi-raw')
        self.assertEqual(m.get(m.sym['SystemCoreClock']), 16_000_000)
        self.assertEqual(m.get(fm.RCC + 8) & 3, 0)

    def test_clocks_inherited_from_the_rom_bootloader(self):
        m = fm.Machine(Tree.build('synth_f405_alpha') / 'bobflight.elf')
        m.fast_delays()
        m.hook('hal_usb_cdc_init', lambda _: 0)
        m.put(fm.RCC, 0x03030083)  # HSE and PLL running
        m.put(fm.RCC + 4, 0x07405408 | 1 << 22)
        m.put(fm.RCC + 8, 2 | 5 << 10 | 4 << 13)
        m.put(fm.FLASH, 5)
        self.assertTrue(m.boot())
        self.assertEqual(m.cstr(m.call('hal_clock_usb_src')), 'hse-pll')
        self.assertEqual(m.get(fm.RCC + 4) & 0x0F437FFF, 8 | 336 << 6 | 1 << 22 | 7 << 24)

    def test_prefetch_stays_off_on_revision_a(self):
        self.assertEqual(self.machine(rev=0x1000).get(fm.FLASH), 0x605)

    def test_wrong_silicon_touches_no_pin(self):
        m = fm.Machine(Tree.build('synth_f405_alpha') / 'bobflight.elf')
        m.put(0xE0042000, 0x10000419)  # STM32F42x
        m.fast_delays()
        self.assertTrue(m.boot())
        self.assertEqual(m.call('board_mmio_permitted') & 0xFF, 0)
        self.assertEqual(m.get(fm.RCC + 0x30), 0, 'no GPIO clock')
        self.assertEqual(m.call('hal_flash_erase_slot', 0) & 0xFF, 0)
        self.assertEqual(m.call('hal_bootloader_supported') & 0xFF, 0)

    # -- settings flash
    def test_settings_flash(self):
        m = self.machine()
        self.assertEqual(m.call('hal_flash_geometry', fm.SCRATCH) & 0xFF, 1)
        self.assertEqual(struct.unpack('<5I', m.u.mem_read(fm.SCRATCH, 20)), (0, fm.SLOT, fm.SLOT, fm.SLOT, 1))
        acr = m.get(fm.FLASH)
        for slot in (0, 1):
            m.u.mem_write(fm.CONFIG, b'\x12' * 2 * fm.SLOT)
            self.assertEqual(m.call('hal_flash_erase_slot', slot) & 0xFF, 1)
            self.assertEqual(m.sectors[-1], slot + 1)
            self.assertEqual(bytes(m.u.mem_read(fm.CONFIG + slot * fm.SLOT, fm.SLOT)), b'\xff' * fm.SLOT)
            self.assertEqual(bytes(m.u.mem_read(fm.CONFIG + (1 - slot) * fm.SLOT, fm.SLOT)), b'\x12' * fm.SLOT)
            self.assertEqual((m.get(fm.IWDG + 4), m.get(fm.IWDG + 8)), (3, 249), 'watchdog window restored')
        data = b'config-record'
        for source in (fm.SCRATCH, 0x1000F000):  # SRAM and CCM
            m.call('hal_flash_erase_slot', 1)
            m.u.mem_write(source, data)
            self.assertEqual(m.call('hal_flash_write', fm.SLOT + 5, source, len(data)) & 0xFF, 1)
            self.assertEqual(m.call('hal_flash_read', fm.SLOT + 5, fm.SCRATCH + 64, len(data)) & 0xFF, 1)
            self.assertEqual(bytes(m.u.mem_read(fm.SCRATCH + 64, len(data))), data)
        self.assertEqual(m.get(fm.FLASH), acr, 'accelerator restored')
        self.assertFalse(m.unlocked)
        m.u.mem_write(fm.SCRATCH, b'\xff' * 4)
        self.assertEqual(m.call('hal_flash_write', fm.SLOT + 5, fm.SCRATCH, 4) & 0xFF, 0, 'cannot set bits')
        count = len(m.programmed)
        for off, src, n in ((2 * fm.SLOT, fm.SCRATCH, 1), (2 * fm.SLOT - 1, fm.SCRATCH, 2),
                            (0xFFFFFFFF, fm.SCRATCH, 8), (0, 0x0800C000, 4), (0, 0x2001FFFE, 4)):
            self.assertEqual(m.call('hal_flash_write', off, src, n) & 0xFF, 0)
        self.assertEqual(m.call('hal_flash_erase_slot', 2) & 0xFF, 0)
        self.assertEqual(len(m.programmed), count)
        m.erase_error = True
        self.assertEqual(m.call('hal_flash_erase_slot', 0) & 0xFF, 0)
        m.erase_error, m.program_error = False, True
        m.status = 0
        self.assertEqual(m.call('hal_flash_write', 0, fm.SCRATCH + 64, 1) & 0xFF, 0)
        self.assertFalse(m.unlocked)

    def test_settings_save_and_reload(self):
        m = self.machine()
        self.assertEqual(m.call('persist_save') & 0xFF, 1)
        self.assertTrue(m.programmed)
        self.assertEqual(m.call('persist_load') & 0xFF, 1)

    # -- motors
    def burst(self, m, frames):
        """Send one frame per motor through the public HAL; returns the bits each timer channel plays."""
        d = board_def.parse_yaml(BOARDS[self.bid])
        slots = []
        for i, mot in enumerate(d['motors']):
            cfg = None
            for hz in (300_000, 600_000):
                m.u.mem_write(fm.SCRATCH, struct.pack('<IIHxxI', int(mot['timer'][3:]), mot['channel'],
                                                      fm.pin_id(mot['pin']), hz))
                cfg = cfg or m.call('hal_tim_dma_open_cfg', fm.SCRATCH)
            self.assertTrue(cfg, mot)
            slots.append(cfg)
        for slot, frame in zip(slots, frames):
            words = [6 if frame >> (15 - b) & 1 else 3 for b in range(16)] + [0] * 4
            m.u.mem_write(fm.SCRATCH, struct.pack('<20H', *words))
            self.assertEqual(m.call('hal_tim_dma_start_burst', slot, fm.SCRATCH, 20) & 0xFF, 1)
        rows, got = {}, []
        for mot in d['motors']:
            tim = int(mot['timer'][3:])
            rows.setdefault(tim, None) or rows.__setitem__(tim, m.run_burst(tim))
            period = m.get(fm.TIM[tim] + 0x2C) + 1
            compare = [r[mot['channel'] - 1] for r in rows[tim]]
            self.assertEqual(len(compare), 20)
            self.assertEqual(compare[16:], [0] * 4)
            self.assertTrue(all(c in (period * 3 // 8, period * 6 // 8) for c in compare[:16]), compare)
            got.append(sum((c == period * 6 // 8) << (15 - b) for b, c in enumerate(compare[:16])))
            mode, af = m.af(mot['pin'])
            self.assertEqual((mode, af), (2, {1: 1, 2: 1, 3: 2, 4: 2, 5: 2, 8: 3}[tim]))
            self.assertTrue(m.get(fm.TIM[tim] + 0x20) & 1 << 4 * (mot['channel'] - 1), 'channel enabled')
            # Channels no motor uses stay off.
            used = sum(1 << 4 * (x['channel'] - 1) for x in d['motors'] if x['timer'] == mot['timer'])
            self.assertEqual(m.get(fm.TIM[tim] + 0x20) & 0x1111, used)
        return got, slots

    def test_dshot_on_three_timers_two_of_them_32_bit(self):
        self.bid = 'synth_f405_alpha'
        m = self.machine()
        frames = [0x0606, 0xFFFF, 0x8001, 0x5A5A]
        self.assertEqual(m.get(fm.TIM[2] + 0x34 + 12), 0)
        got, slots = self.burst(m, frames)
        self.assertEqual(got, frames)
        for tim, clock in ((3, 84_000_000), (2, 84_000_000), (5, 84_000_000)):
            self.assertIn(m.get(fm.TIM[tim] + 0x2C) + 1, (clock // 300_000, clock // 600_000))
        # Busy: the whole next frame is dropped, the running one is left alone.
        self.burst_busy(m, slots)
        m.call('hal_tim_dma_stop')
        for tim in (2, 3, 5):
            self.assertEqual(m.get(fm.TIM[tim]), 0)
            self.assertEqual([m.get(fm.TIM[tim] + 0x34 + 4 * c) for c in range(4)], [0] * 4)
        # This layout has no capture path: arming is refused, output is unaffected.
        self.assertEqual(m.call('hal_dshot_ic_arm', 0, fm.SCRATCH, 32) & 0xFF, 0)
        self.assertEqual(m.call('hal_dshot_ic_result', 0) & 0xFF, 4)

    def test_dshot_on_the_other_two_timers(self):
        self.bid = 'synth_f405_gamma'
        m = self.machine(self.bid, cs='PB12', bus=2)
        self.assertEqual(m.call('gyro_is_healthy') & 0xFF, 1)
        self.assertEqual(m.get(fm.RCC + 4) & 0x3F, 25)
        self.assertEqual([m.af(p) for p in ('PB13', 'PC2', 'PC3')], [(2, 5)] * 3)
        frames = [0x1234, 0xABCD, 0x0F0F, 0x7001]
        self.assertEqual(self.burst(m, frames)[0], frames)
        self.assertEqual(m.get(fm.TIM[8] + 0x44), 1 << 15, 'TIM8 main output enable')
        self.assertIn(m.get(fm.TIM[8] + 0x2C) + 1, (560, 280))  # 168 MHz timer clock

    def burst_busy(self, m, slots):
        stream = fm.DMA1 + 0x10 + 0x18 * 2
        m.put(stream, m.get(stream) | 1)
        for slot in slots:
            self.assertEqual(m.call('hal_tim_dma_start_burst', slot, fm.SCRATCH, 20) & 0xFF, 0)
            self.assertEqual(m.call('hal_tim_dma_last_failure_busy') & 0xFF, 1)
        self.assertTrue(m.get(stream) & 1)
        m.put(stream, m.get(stream) & ~1)

    def test_bidirectional_dshot_capture(self):
        self.bid = 'synth_f405_beta'
        m = self.machine(**self.beta())
        m.call('hal_tim_dma_set_inverted', 1)
        for i in range(4):
            self.assertEqual(m.call('hal_dshot_ic_arm', i, fm.SCRATCH + 0x100 + 0x80 * i, 64) & 0xFF, 1)
        frames = [0x1234, 0xABCD, 0x0F0F, 0x7001]
        got, _ = self.burst(m, frames)
        self.assertEqual(got, frames)
        self.assertEqual(m.get(fm.TIM[1] + 0x44), 1 << 15, 'TIM1 main output enable')
        self.assertEqual(m.get(fm.TIM[3] + 0x20), 0x3300)
        self.assertEqual(m.get(fm.TIM[1] + 0x20), 0x0033)
        for irq, dma, stream, reg, shift in ((13, fm.DMA1, 2, 0, 16), (68, fm.DMA2, 5, 4, 6)):
            self.assertIn(irq, m.irqs)
            self.assertTrue(m.get(dma + 0x10 + 0x18 * stream) & 1 << 4, 'transfer-complete interrupt')
            m.put(dma + reg, 1 << (5 + shift))
        m.call('DMA1_Stream2_IRQHandler')
        m.call('DMA2_Stream5_IRQHandler')
        capture = ((3, 3, fm.DMA1, 7, 5), (3, 4, fm.DMA1, 2, 5), (1, 1, fm.DMA2, 1, 6), (1, 2, fm.DMA2, 2, 6))
        edges = [100, 212, 324, 548]
        for i, (tim, ch, dma, stream, channel) in enumerate(capture):
            s = dma + 0x10 + 0x18 * stream
            cr = m.get(s)
            self.assertEqual((cr & 1, cr >> 25 & 7, cr >> 6 & 3), (1, channel, 0), f'M{i + 1}')
            self.assertEqual(m.get(s + 8), fm.TIM[tim] + 0x34 + 4 * (ch - 1))
            self.assertTrue(m.get(fm.TIM[tim] + 0x0C) & 1 << (8 + ch))
            buf = m.get(s + 12)
            self.assertTrue(0x20000000 <= buf < 0x20020000)
            m.u.mem_write(buf, struct.pack('<4H', *[e + i for e in edges]))
            m.put(s + 4, 60)
        for reg in (fm.DMA1, fm.DMA1 + 4, fm.DMA2, fm.DMA2 + 4):
            m.put(reg, 0)
        m.call('hal_dshot_ic_collect')
        for i in range(4):
            self.assertEqual(m.call('hal_dshot_ic_take', i), 4)
            self.assertEqual(m.call('hal_dshot_ic_result', i) & 0xFF, 0)
            self.assertEqual(struct.unpack('<4H', m.u.mem_read(fm.SCRATCH + 0x100 + 0x80 * i, 8)),
                             tuple(e + i for e in edges))
        self.assertEqual(m.get(fm.TIM[3] + 0x20), 0x3300, 'channels are outputs again')
        self.assertEqual(self.burst(m, frames)[0], frames)

    # -- serial receiver
    def test_receiver_uart(self):
        m = self.machine()
        base, port = fm.USART[6], m.local[('hal_uart.c', 'port')]
        self.assertEqual(m.get(base + 8), (84_000_000 + 210_000) // 420_000)  # CRSF, PCLK2
        self.assertEqual((m.af('PC6'), m.af('PC7')), ((2, 8), (2, 8)))
        self.assertIn(71, m.irqs, 'USART6')
        self.assertEqual(m.get(base + 0xC), 0x202C)
        for i in range(600):  # one byte more than the 511-byte ring, and then some
            m.put(base, 1 << 5)
            m.put(base + 4, i & 0xFF)
            m.call('USART6_IRQHandler')
        self.assertEqual(m.call('hal_uart_read', port, fm.SCRATCH, 1024), 511)
        self.assertEqual(bytes(m.u.mem_read(fm.SCRATCH, 511)), bytes(i & 0xFF for i in range(511)))
        for flag in range(4):  # PE, FE, NF, ORE: the damaged byte is dropped
            m.put(base, 1 << 5 | 1 << flag)
            m.call('USART6_IRQHandler')
        self.assertEqual(m.call('hal_uart_read', port, fm.SCRATCH, 8), 0)
        m.put(base, 0)  # transmitter busy: the write must still return at once
        m.u.mem_write(fm.SCRATCH, b'telemetry')
        self.assertEqual(m.call('hal_uart_write', port, fm.SCRATCH, 9, budget=5000), 9)
        self.assertTrue(m.get(base + 0xC) & 1 << 7)
        self.assertEqual(m.call('hal_uart_write', port, fm.SCRATCH, 55, budget=5000), 0, 'whole buffer or nothing')
        sent = []
        m.on_write[base + 4] = lambda a, v: sent.append(v)
        m.on_read[base] = lambda a: 1 << 7
        for _ in range(12):
            m.call('USART6_IRQHandler')
        self.assertEqual(bytes(sent), b'telemetry')
        self.assertFalse(m.get(base + 0xC) & 1 << 7)

    # -- I2C
    def i2c(self, m, bus, reg, length, read, data=b''):
        now, buf = 1000, fm.SCRATCH
        m.u.mem_write(buf, data or b'\0' * 32)
        if m.call('i2c_reg_begin', bus.addr, reg, buf, length, read, 0, now, 0) & 0xFF != 1:
            return None
        for i in range(400):
            r = m.call('i2c_reg_poll', now + i, 0)
            if r:
                return (r if r == 1 else -1), bytes(m.u.mem_read(buf, length))
            if i % 3 == 0:  # software polls faster than the bus moves bytes
                bus.tick()
        self.fail('I2C transaction never ended')

    def test_i2c_register_reads_and_writes(self):
        m = self.machine()
        regs = {r: (r * 7 + 1) & 0xFF for r in range(256)}
        bus = fm.I2cBus(m, 0x40005400, 0x76, dict(regs))
        self.assertEqual(m.call('i2c_reg_bind', 1, fm.pin_id('PB8'), fm.pin_id('PB9')) & 0xFF, 1)
        self.assertEqual((m.af('PB8'), m.af('PB9')), ((2, 4), (2, 4)))
        self.assertEqual(m.get(0x40020404) & 0x300, 0x300, 'open drain')
        self.assertEqual((m.get(0x40005404), m.get(0x4000541C), m.get(0x40005420)), (42, 210, 43))
        for n in (1, 2, 3, 4, 5, 8, 24):
            with self.subTest(length=n):
                stops = bus.stops
                self.assertEqual(self.i2c(m, bus, 0x88, n, 1), (1, bytes(regs[0x88 + i] for i in range(n))))
                self.assertEqual(bus.received, n, 'clocked exactly the requested bytes')
                self.assertTrue(bus.nacked_last)
                self.assertEqual(bus.stops, stops + 1)
        self.assertEqual(self.i2c(m, bus, 0xF4, 2, 0, b'\x27\x10')[0], 1)
        self.assertEqual(bus.written, [(0xF4, 0x27), (0xF5, 0x10)])
        bus.addr = 0x77
        real, bus.addr = bus.addr, 0x10  # nobody answers at 0x77
        bus_addr = bus.addr
        m.u.mem_write(fm.SCRATCH, b'\0' * 4)
        self.assertEqual(m.call('i2c_reg_begin', real, 0, fm.SCRATCH, 1, 1, 0, 0, 0) & 0xFF, 1)
        for i in range(20):
            r = m.call('i2c_reg_poll', i, 0)
            bus.tick()
            if r:
                break
        self.assertEqual(r, 0xFFFFFFFF, 'NACK is an error')
        bus.tick()
        self.assertFalse(bus.busy, 'STOP released the bus')
        bus.addr = bus_addr = 0x76
        self.assertEqual(self.i2c(m, bus, 0x88, 3, 1)[0], 1, 'usable again after a NACK')
        bus.stuck = True
        self.assertEqual(m.call('i2c_reg_begin', 0x76, 0, fm.SCRATCH, 1, 1, 0, 0, 0) & 0xFF, 1)
        self.assertEqual(m.call('i2c_reg_poll', 19_999, 0), 0)
        self.assertEqual(m.call('i2c_reg_poll', 20_000, 0), 0xFFFFFFFF, 'bounded by a timeout')
        bus.stuck, bus.busy = False, True
        self.assertEqual(m.call('i2c_reg_begin', 0x76, 0, fm.SCRATCH, 1, 1, 0, 0, 0) & 0xFF, 0, 'busy bus is not taken')

    # -- NOR, SD, ADC
    def io_byte(self, m, start, poll, tx):
        m.call(start, tx, 0)
        for _ in range(8):
            r = m.call(poll, fm.SCRATCH, 0)
            if r:
                return r, m.u.mem_read(fm.SCRATCH, 1)[0]
        self.fail('exchange never ended')

    def test_nor_and_sd_buses(self):
        class Echo:
            def select(self, active): self.on = active
            def exchange(self, tx): return tx ^ 0xFF
        m = self.machine()
        m.spi_dev[3] = ('PC13', Echo())
        self.assertEqual(m.call('nor_probe_hw_bind', fm.SCRATCH + 32) & 0xFF, 1)
        select, start, poll, cancel = struct.unpack('<4I', m.u.mem_read(fm.SCRATCH + 32, 16))
        self.assertEqual([m.af(p) for p in ('PB3', 'PB4', 'PB5')], [(2, 6)] * 3)
        self.assertEqual(m.get(fm.SPI[3]) >> 3 & 7, 6, 'PCLK1 / 128 = 328 kHz')
        self.assertEqual(m.get(fm.SPI[3] + 4), 0, 'no F7 DS/FRXTH bits')
        m.call(select, 1, 0)
        self.assertEqual(self.io_byte(m, start, poll, 0x9F), (1, 0x60))
        m.call(cancel, 0)
        self.assertEqual(m.get(fm.SPI[3]), 0)

        m = self.machine(**self.beta())
        m.spi_dev[2] = ('PB12', Echo())
        self.assertEqual(m.call('sd_spi_hw_bind', fm.SCRATCH + 32) & 0xFF, 1)
        select, speed, start, poll = struct.unpack('<4I', m.u.mem_read(fm.SCRATCH + 32, 16))
        self.assertEqual([m.af(p) for p in ('PB13', 'PB14', 'PB15')], [(2, 5)] * 3)
        rate = lambda: 42_000_000 >> ((m.get(fm.SPI[2]) >> 3 & 7) + 1)
        self.assertLessEqual(rate(), 400_000)
        m.call(select, 1, 0)
        status = self.io_byte(m, start, poll, 0x40)
        self.assertEqual(status[1], 0xBF)
        fast = 1 if rate() <= 400_000 else 0
        for mode in (0, 1):
            m.call(speed, mode, 0)
            if rate() > 400_000:
                fast = rate()
        self.assertEqual(fast, 21_000_000)

    def test_battery_adc(self):
        m = self.machine()
        self.assertEqual(m.get(0x40012304) >> 16 & 3, 1, 'PCLK2 / 4')
        self.assertEqual(m.get(fm.gpio('PC2')[0]) >> 4 & 3, 3)
        ms = m.local[('hal_clock.c', 'g_ms')]
        m.call('hal_power_adc_init', fm.pin_id('PC2'), fm.pin_id('PC1'))
        poll = lambda: m.call('hal_power_adc_poll', fm.SCRATCH, fm.SCRATCH + 4) & 0xFF
        m.put(ms, m.get(ms) + 50)
        self.assertEqual(poll(), 0)
        self.assertEqual(m.get(0x40012034), 12)
        self.assertTrue(m.get(0x40012008) & 1 << 30, 'software start')
        m.put(0x40012000, 2)
        m.put(0x4001204C, 1234)
        self.assertEqual(poll(), 0)
        self.assertEqual(m.get(0x40012034), 11)
        m.put(0x40012000, 2)
        m.put(0x4001204C, 567)
        self.assertEqual(poll(), 1)
        self.assertEqual((m.get(fm.SCRATCH) & 0xFFFF, m.get(fm.SCRATCH + 4) & 0xFFFF), (1234, 567))

    # -- USB
    def test_usb_device_setup(self):
        m = fm.Machine(Tree.build('synth_f405_alpha') / 'bobflight.elf')
        m.gyro = fm.Mpu6000()
        m.spi_dev[1] = ('PA4', m.gyro)
        m.fast_delays()
        for off, value in ((0x40, 0x4F54281A), (0x44, 0), (0x48, 0x229DCD20), (0x4C, 0x020001E8), (0x50, 0x0FF08030)):
            m.on_read[fm.OTG + off] = lambda a, v=value: v
        m.on_read[fm.OTG + 0x10] = lambda a: 1 << 31  # AHB idle, resets and flushes done
        m.on_read[fm.OTG + 0x14] = lambda a: 0        # device mode, nothing pending
        m.on_read[fm.OTG + 0x808] = lambda a: 3 << 1  # full speed
        self.assertTrue(m.boot())
        self.assertEqual(m.get(m.local[('hal_usb_cdc.c', 'g_usb_up')]) & 0xFF, 1)
        self.assertEqual((m.af('PA11'), m.af('PA12')), ((2, 10), (2, 10)))
        gccfg = m.get(fm.OTG + 0x38)
        self.assertEqual(gccfg & (1 << 16 | 1 << 18 | 1 << 19 | 1 << 21), 1 << 16 | 1 << 21,
                         'transceiver on, VBUS sensing off')
        self.assertEqual(m.get(fm.OTG + 0x0C) >> 29 & 3, 2, 'forced device mode')
        self.assertEqual(m.get(fm.OTG), 0, 'this core has no B-valid override')
        self.assertFalse(m.get(fm.OTG + 0x804) & 2, 'connected')
        self.assertLessEqual(m.get(fm.OTG + 0x24) & 0xFFFF, 320, 'FIFO RAM is 320 words')
        self.assertIn(67, m.irqs, 'OTG_FS')

    # -- ROM bootloader
    def reset(self, m, csr):
        m.reset_registers(csr)
        m.put(0xE0042000, 0x10070413)

    def test_rom_bootloader_entry(self):
        for csr, enters in ((1 << 28 | 1 << 26, True), (1 << 29 | 1 << 26, False), (1 << 28 | 1 << 29, False),
                            (1 << 27 | 1 << 26, False)):
            with self.subTest(csr=hex(csr)):
                m = self.machine()
                m.u.reg_write(fm.UC_ARM_REG_SP, 0x2001F000)
                m.u.emu_start(m.sym['hal_bootloader_request'] | 1, 0, count=2_000_000)
                self.assertEqual(m.resets, 1)
                self.assertFalse(m.sectors or m.programmed, 'no flash write')
                self.reset(m, csr)
                if enters:
                    self.assertTrue(m.boot(fm.ROM_PC & ~1, budget=20_000_000))
                    self.assertEqual(m.u.reg_read(fm.UC_ARM_REG_SP), fm.ROM_SP)
                    self.assertEqual(m.u.reg_read(fm.UC_ARM_REG_PRIMASK), 0)
                    self.assertEqual(m.get(0xE000ED08), fm.ROM)
                    self.assertEqual(m.get(fm.SYSCFG) & 3, 1)
                    self.assertEqual(m.get(0xE000ED88) & 0xF << 20, 0)
                    self.reset(m, csr)  # one shot: the next reset starts the firmware
                self.assertTrue(m.boot('main'))

    def test_rom_vectors_are_checked(self):
        for vectors in ((0x20002D41, fm.ROM_PC), (0x20020008, fm.ROM_PC), (fm.ROM_SP, 0x1FFF3DB4),
                        (fm.ROM_SP, 0x1FF00001), (0xFFFFFFFF, 0xFFFFFFFF)):
            m = self.machine(stop='main')
            m.call('board_init')
            m.u.mem_write(fm.ROM, struct.pack('<II', *vectors))
            self.assertEqual(m.call('hal_bootloader_supported') & 0xFF, 0, [hex(v) for v in vectors])


if __name__ == '__main__':
    unittest.main(verbosity=2)
