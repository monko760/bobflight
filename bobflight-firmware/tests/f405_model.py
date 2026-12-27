# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Bounded STM32F405 register model that runs a real flight ELF (unicorn).

Models only the behaviour the flight HAL depends on: clock ready flags, flash
key/erase/program rules, SPI/USART/I2C status flags and the DMA/timer registers.
Not silicon: no timing, electrical, interrupt-latency or USB enumeration claim.
"""
import struct

from elftools.elf.elffile import ELFFile
from unicorn import (Uc, UC_ARCH_ARM, UC_HOOK_CODE, UC_HOOK_MEM_READ, UC_HOOK_MEM_WRITE,
                     UC_MODE_MCLASS, UC_MODE_THUMB)
from unicorn.arm_const import (UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_PRIMASK, UC_ARM_REG_R0,
                               UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3, UC_ARM_REG_SP,
                               UC_CPU_ARM_CORTEX_M4)

RCC, FLASH, IWDG = 0x40023800, 0x40023C00, 0x40003000
DMA1, DMA2 = 0x40026000, 0x40026400
SYSCFG, EXTI, OTG = 0x40013800, 0x40013C00, 0x50000000
SPI = {1: 0x40013000, 2: 0x40003800, 3: 0x40003C00}
USART = {1: 0x40011000, 2: 0x40004400, 3: 0x40004800, 4: 0x40004C00, 5: 0x40005000, 6: 0x40011400}
TIM = {1: 0x40010000, 2: 0x40000000, 3: 0x40000400, 4: 0x40000800, 5: 0x40000C00, 8: 0x40010400}
ROM, ROM_SP, ROM_PC = 0x1FFF0000, 0x20002D40, 0x1FFF3DB5
CONFIG, SLOT = 0x08004000, 0x4000
STOP = 0x08003F00  # inside sector 0, never executed: return address of call()
SCRATCH = 0x2001C000


def gpio(pin):
    """'PB3' -> (GPIOB base, 3)"""
    return 0x40020000 + 0x400 * (ord(pin[1]) - 65), int(pin[2:])


def pin_id(pin):
    return ((ord(pin[1]) - 65) << 4) | int(pin[2:])


class Mpu6000:
    """Mode 3 SPI register file; WHO_AM_I 0x68."""

    def __init__(self):
        self.regs = {0x75: 0x68}
        self.addr = None

    def select(self, active):
        self.addr = None

    def exchange(self, tx):
        if self.addr is None:
            self.addr = tx
            return 0
        reg = self.addr & 0x7F
        self.addr = (self.addr & 0x80) | ((reg + 1) & 0x7F)
        if self.addr & 0x80:
            return self.regs.get(reg, 0)
        self.regs[reg] = tx & ~0x80 if reg == 0x6B else tx  # reset bit self-clears
        return 0


class I2cBus:
    """STM32F405 I2C master flags plus one register-addressed slave.

    tick() is one byte time. While both DR and the shift register hold a received
    byte the clock is stretched, so nothing arrives until software reads DR.
    """

    def __init__(self, m, base, addr, regs):
        self.m, self.base, self.addr, self.regs = m, base, addr, regs
        self.sb = self.adr = self.af = self.tx = self.rx = self.busy = self.stop = False
        self.sr1_read = self.next_nack = self.stuck = False
        self.dr, self.shift, self.ptr = [], None, None
        self.received, self.nacked_last, self.stops, self.written = 0, None, 0, []
        for off in (0x00, 0x10, 0x14, 0x18):
            m.on_read[base + off] = lambda a, off=off: self.read(off)
        for off in (0x00, 0x10, 0x14):
            m.on_write[base + off] = lambda a, v, off=off: self.write(off, v)

    def cr1(self):
        return self.m.get(self.base)

    def read(self, off):
        if off == 0x00:
            return self.cr1() & ~0x100  # hardware clears START once it is sent
        if off == 0x14:
            self.sr1_read = True
            rxne = self.rx and bool(self.dr)
            txe = self.tx and not self.dr
            btf = (self.rx and bool(self.dr) and self.shift is not None) or (txe and self.shift is None)
            return (self.sb | self.adr << 1 | btf << 2 | rxne << 6 | txe << 7 | self.af << 10)
        if off == 0x18:
            if self.adr and self.sr1_read:
                self.adr = False
            return self.busy << 1 | self.busy
        value = self.dr.pop(0) if self.dr else 0
        if self.rx and self.shift is not None:
            self.dr.append(self.shift)
            self.shift = None
        return value

    def write(self, off, v):
        if off == 0x14:
            self.af = self.af and bool(v & 0x400)  # write 0 to clear
            return
        if off == 0x00:
            if v & 0x8000:
                self.sb = self.adr = self.af = self.tx = self.rx = self.busy = self.stop = False
                self.dr, self.shift = [], None
            elif v & 0x100:
                assert not self.stop, 'CR1 written while STOP is pending'
                self.sb, self.busy, self.tx, self.rx = not self.stuck, True, False, False
                self.sr1_read = False
                self.dr, self.shift = [], None
                self.next_nack = False
            if v & 0x200:
                self.stop = True
            return
        if self.sb and self.sr1_read:
            self.sb = self.sr1_read = False
            if (v >> 1) != self.addr:
                self.af = True
                return
            self.adr = True
            self.rx, self.tx = bool(v & 1), not v & 1
            if self.tx:
                self.ptr = None
            else:
                self.received, self.nacked_last = 0, False
        elif self.tx:
            self.dr = [v & 0xFF]

    def tick(self):
        cr1 = self.cr1()
        if self.tx and not self.adr and self.dr:
            b = self.dr.pop(0)
            if self.ptr is None:
                self.ptr = b
            else:
                self.regs[self.ptr] = b
                self.written.append((self.ptr, b))
                self.ptr += 1
        elif self.rx and not self.adr and not self.nacked_last and self.shift is None:
            nack_now = not cr1 & 0x400
            nack = self.next_nack if cr1 & 0x800 else nack_now  # POS: ACK applies to the next byte
            self.next_nack = nack_now
            b = self.regs.get(self.ptr, 0)
            self.ptr += 1
            self.received += 1
            if self.dr:
                self.shift = b
            else:
                self.dr.append(b)
            self.nacked_last = nack
        if self.stop and (not self.rx or self.nacked_last) and not self.sb:
            self.stop = self.busy = False
            self.stops += 1
            self.tx = False
        # START, STOP and SWRST are cleared by hardware (SWRST by software).
        self.m.put(self.base, cr1 & ~0x100 & ~(0 if self.stop else 0x200))


class Machine:
    def __init__(self, elf, hse_ok=True, pll_ok=True, rev=0x1007):
        self.u = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        self.u.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
        for base, size in ((0x08000000, 0x100000), (0x20000000, 0x20000), (0x10000000, 0x10000),
                           (0x40000000, 0x80000), (OTG, 0x40000), (0x1FFF0000, 0x8000),
                           (0xE0000000, 0x50000)):
            self.u.mem_map(base, size)
        self.u.mem_write(0x08000000, b'\xff' * 0x100000)
        self.u.mem_write(0x20000000, b'\xa5' * 0x20000)
        self.u.mem_write(0x10000000, b'\xc3' * 0x10000)
        self.sym, self.local = {}, {}
        with open(elf, 'rb') as stream:
            e = ELFFile(stream)
            unit = ''
            for s in e.get_section_by_name('.symtab').iter_symbols():
                if s['st_info']['type'] == 'STT_FILE':
                    unit = s.name
                self.sym[s.name] = s['st_value']
                self.local[(unit, s.name)] = s['st_value']
            for p in e.iter_segments():
                if p['p_type'] == 'PT_LOAD' and p['p_filesz']:
                    self.u.mem_write(p['p_paddr'], p.data())  # load address: reset must copy .data
        self.on_read, self.on_write, self.at = {}, {}, {}
        self.sectors, self.programmed, self.keys, self.resets = [], [], [], 0
        self.erase_error = self.program_error = False
        self.unlocked = False
        self.cycles = 0
        self.reset_registers(0x0C000000)  # power-on: PORRSTF | PINRSTF
        self.u.mem_write(ROM, struct.pack('<II', ROM_SP, ROM_PC))
        self.u.mem_write(0x1FFF7A10, bytes(range(0x30, 0x3C)))
        self.u.mem_write(0x1FFF7A22, struct.pack('<H', 1024))
        self.put(0xE0042000, rev << 16 | 0x413)
        self.on_read[RCC] = lambda a: self.rcc_cr(hse_ok, pll_ok)
        self.on_read[RCC + 8] = lambda a: (self.get(a) & ~0xC) | (self.get(a) & 3) << 2
        self.on_read[0x40007004] = lambda a: 1 << 14 if self.get(RCC) & 1 << 24 else 0
        self.on_write[RCC + 0x74] = self.rcc_csr
        self.on_read[0xE0001004] = self.cyccnt
        for a in (FLASH + 4, FLASH + 0xC, FLASH + 0x10):
            self.on_write[a] = self.flash_reg
        self.gpio_out = {}
        for port in range(9):
            self.on_write[0x40020018 + 0x400 * port] = self.bsrr
        self.spi_dev = {}
        for n, base in SPI.items():
            self.on_read[base + 8] = lambda a: 3  # TXE | RXNE, never BSY
            self.on_write[base + 0xC] = lambda a, v, n=n: self.spi_data(n, v)
        self.on_write[0xE000ED0C] = self.aircr
        # NVIC enables: ISER/ICER are write-one registers
        for i in range(3):
            self.on_write[0xE000E100 + 4 * i] = lambda a, v, i=i: self.irqs.update(
                32 * i + b for b in range(32) if v >> b & 1)
            self.on_write[0xE000E180 + 4 * i] = lambda a, v, i=i: self.irqs.difference_update(
                32 * i + b for b in range(32) if v >> b & 1)
        self.u.hook_add(UC_HOOK_MEM_READ, self._read, begin=0x40000000, end=0xE00FFFFF)
        self.u.hook_add(UC_HOOK_MEM_WRITE, self._write, begin=0x40000000, end=0xE00FFFFF)
        self.u.hook_add(UC_HOOK_MEM_WRITE, self._flash_write, begin=0x08000000, end=0x080FFFFF)

    # -- registers
    def reset_registers(self, csr):
        self.on_read.pop(RCC + 0x74, None)
        self.irqs = set()
        self.u.mem_write(0x40000000, b'\0' * 0x80000)
        self.u.mem_write(OTG, b'\0' * 0x40000)
        self.u.mem_write(0xE0000000, b'\0' * 0x42000)
        self.put(RCC, 0x83)
        self.put(RCC + 4, 0x24003010)
        self.put(RCC + 0x74, csr)
        self.put(0x40007000, 1 << 14)
        self.put(FLASH + 0x10, 1 << 31)
        self.put(0x40020000, 0xA8000000)
        self.put(0x40020400, 0x280)
        self.unlocked = False

    def put(self, a, v):
        self.u.mem_write(a, struct.pack('<I', v & 0xFFFFFFFF))

    def get(self, a):
        return struct.unpack('<I', self.u.mem_read(a, 4))[0]

    def _read(self, u, access, a, n, v, _):
        fn = self.on_read.get(a)
        if fn:
            v = fn(a)
            if v is not None:
                self.put(a, v)

    def _write(self, u, access, a, n, v, _):
        fn = self.on_write.get(a)
        if fn:
            fn(a, v & 0xFFFFFFFF)

    def rcc_cr(self, hse_ok, pll_ok):
        v = self.get(RCC) & ~0x0A020002
        v |= 2 if v & 1 else 0
        v |= 1 << 17 if v & 1 << 16 and hse_ok else 0
        v |= 1 << 25 if v & 1 << 24 and pll_ok else 0
        return v

    def rcc_csr(self, a, v):
        if v & 1 << 24:  # RMVF, applied after the CPU write lands
            self.on_read[a] = lambda addr: self.on_read.pop(addr) and 0

    def cyccnt(self, a):
        self.cycles = (self.cycles + 1680) & 0xFFFFFFFF  # 10 us per read
        return self.cycles

    def bsrr(self, a, v):
        base = a - 0x18
        old = self.gpio_out.get(base, 0)
        new = (old | (v & 0xFFFF)) & ~(v >> 16) if not v & 0xFFFF else old | (v & 0xFFFF)
        self.gpio_out[base] = new
        for n, (cs, dev) in self.spi_dev.items():
            b, bit = gpio(cs)
            if b == base and (old ^ new) & 1 << bit:
                dev.select(not new & 1 << bit)

    def spi_data(self, n, v):
        reply = 0xFF
        if n in self.spi_dev:
            cs, dev = self.spi_dev[n]
            base, bit = gpio(cs)
            if not self.gpio_out.get(base, 0xFFFF) & 1 << bit:
                reply = dev.exchange(v & 0xFF)
        self.on_read[SPI[n] + 0xC] = lambda a: reply

    # -- flash controller
    def flash_reg(self, a, v):
        if a == FLASH + 4:
            self.keys.append(v)
            if self.keys[-2:] == [0x45670123, 0xCDEF89AB]:
                self.on_read[FLASH + 0x10] = lambda addr: self.get(addr) & 0x7FFFFFFF
                self.unlocked = True
        elif a == FLASH + 0xC:
            status = self.status & ~v
            self.status = status
            self.on_read[a] = lambda addr: self.status
        else:
            if v & 1 << 31:
                self.unlocked = False
                self.on_read.pop(a, None)
            if v & 1 << 16:
                sector = v >> 3 & 15
                assert self.unlocked and v & 2 and not v & 5, 'bad erase command'
                assert not self.get(FLASH) & 0x600, 'erase with the ART caches enabled'
                assert self.u.reg_read(UC_ARM_REG_PRIMASK) & 1
                self.sectors.append(sector)
                assert sector in (1, 2), f'erase of firmware sector {sector}'
                if self.erase_error:
                    self.status |= 1 << 4
                else:
                    self.u.mem_write(0x08000000 + sector * SLOT, b'\xff' * SLOT)

    status = 0

    def _flash_write(self, u, access, a, n, v, _):
        assert CONFIG <= a < CONFIG + 2 * SLOT and n == 1, ('write outside settings', hex(a), n)
        assert self.unlocked and self.get(FLASH + 0x10) & 0x303 == 1, 'program without PG / x8'
        assert not self.get(FLASH) & 0x600, 'program with the ART caches enabled'
        self.programmed.append((a, v))
        if self.program_error:
            self.status |= 1 << 6

    def aircr(self, a, v):
        if v >> 16 == 0x05FA and v & 4:
            self.resets += 1
            self.u.emu_stop()

    # -- execution
    def hook(self, name, fn):
        """Run fn instead of the named function; fn returns r0."""
        addr = self.sym[name] & ~1

        def entry(u, a, size, _):
            u.reg_write(UC_ARM_REG_R0, fn(u.reg_read(UC_ARM_REG_R0)) & 0xFFFFFFFF)
            u.reg_write(UC_ARM_REG_PC, u.reg_read(UC_ARM_REG_LR) | 1)
        return self.u.hook_add(UC_HOOK_CODE, entry, begin=addr, end=addr)

    def fast_delays(self):
        def delay(ms):
            ms_addr = self.local[('hal_clock.c', 'g_ms')]
            self.put(ms_addr, self.get(ms_addr) + ms)
            self.cycles = (self.cycles + ms * 168000) & 0xFFFFFFFF
            return 0
        self.hook('hal_delay_ms', delay)

    def boot(self, stop='scheduler_run', budget=400_000_000):
        """Reset vector to the first call of stop. Returns True if it was reached."""
        sp, pc = struct.unpack('<II', self.u.mem_read(0x08000000, 8))
        self.u.reg_write(UC_ARM_REG_SP, sp)
        self.u.reg_write(UC_ARM_REG_PRIMASK, 0)
        target = self.sym[stop] & ~1 if isinstance(stop, str) else stop
        reached = []
        # Not emu_start's own end address: a cached block can run past it.
        h = self.u.hook_add(UC_HOOK_CODE, lambda u, *_: (reached.append(1), u.emu_stop()), begin=target, end=target)
        self.u.emu_start(pc | 1, 0, count=budget)
        self.u.hook_del(h)
        return bool(reached)

    def call(self, fn, *args, budget=60_000_000):
        addr = self.sym[fn] if isinstance(fn, str) else fn
        for r, v in zip((UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3), args):
            self.u.reg_write(r, v)
        sp = 0x2001F000
        self.u.mem_write(sp, b''.join(struct.pack('<I', v & 0xFFFFFFFF) for v in args[4:]) or b'\0')
        self.u.reg_write(UC_ARM_REG_SP, sp)
        self.u.reg_write(UC_ARM_REG_LR, STOP | 1)
        self.u.emu_start(addr | 1, STOP, count=budget)
        assert self.u.reg_read(UC_ARM_REG_PC) == STOP, f'{fn}: did not return'
        return self.u.reg_read(UC_ARM_REG_R0)

    def cstr(self, addr):
        return bytes(self.u.mem_read(addr, 32)).split(b'\0')[0].decode()

    def af(self, pin):
        """(mode, alternate function) of a pin"""
        base, n = gpio(pin)
        return self.get(base) >> 2 * n & 3, self.get(base + 0x20 + 4 * (n >> 3)) >> 4 * (n & 7) & 15

    # -- DShot DMA engine
    def run_burst(self, tim):
        """Play the armed TIMx_UP stream; returns the 20 rows CCR1..4 latched by updates."""
        dma, stream, channel = {1: (DMA2, 5, 6), 8: (DMA2, 1, 7), 2: (DMA1, 1, 3), 3: (DMA1, 2, 5),
                                4: (DMA1, 6, 2), 5: (DMA1, 0, 6)}[tim]
        t, s = TIM[tim], dma + 0x10 + 0x18 * stream
        cr = self.get(s)
        assert cr & 1 and cr >> 25 & 7 == channel, f'TIM{tim}: DMA stream not armed'
        assert cr >> 6 & 3 == 1 and cr >> 11 & 3 == 2 and cr >> 13 & 3 == 2, 'must be 32-bit memory to peripheral'
        assert cr & 1 << 10 and not cr & 1 << 9 and not cr & 1 << 8, 'must increment memory only, no circular mode'
        assert self.get(s + 8) == t + 0x4C and self.get(t + 0x48) == 3 << 8 | 13, 'burst target is not CCR1..4'
        assert self.get(t + 0x0C) == 1 << 8 and self.get(t) == 0x81
        mem, count = self.get(s + 12), self.get(s + 4)
        assert 0x20000000 <= mem and mem + 4 * count <= 0x20020000, 'DMA buffer must be SRAM (CCM has no DMA path)'
        rows = [struct.unpack('<4I', self.u.mem_read(t + 0x34, 16))]
        rows += [struct.unpack('<4I', self.u.mem_read(mem + 16 * i, 16)) for i in range(count // 4)]
        self.put(s, cr & ~1)
        self.put(s + 4, 0)
        return rows
