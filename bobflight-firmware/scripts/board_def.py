#!/usr/bin/env python3
# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""BobFlight board definitions: boards/<board_id>.yaml (schema_version 1).

One file per board is the single source of truth for pin codegen
(scripts/ir_codegen.py), the target registry (scripts/target_registry.py)
and the Configurator catalog / local HEX builder.

Standard library only. The YAML accepted is a strict subset (block mappings,
block lists, one-line flow mappings/lists, plain or quoted scalars, comments).
Anything outside that subset, duplicate keys and unknown fields are errors.
`absent` means "not present on this board or not verified"; never guess a pin.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

SCHEMA_VERSION = 1
ABSENT = None
PIN_RE = re.compile(r"P([A-K])(1[0-5]|[0-9])")  # no leading zeros: PA09 is not PA9
ID_RE = re.compile(r"[a-z][a-z0-9_]*")
STATUSES = ("stub", "draft", "bf-derived", "verified", "golden", "ready")
PACKABLE = {"bf-derived", "verified", "golden", "ready"}
SUPPORTS = ("host-only", "sensor-only", "development", "diagnostic")
ORIENTATIONS = ("CW0_DEG", "CW90_DEG", "CW180_DEG", "CW270_DEG", "CW180_DEG_FLIP")
IMAGE_PROFILES = ("main", "f405-usb-diagnostic")


class BoardDefError(ValueError):
    pass


def _req(ok, msg):
    if not ok:
        raise BoardDefError(msg)


# Driver allowlists: src/drivers/gyro.c probes, src/drivers/bmp280.c, src/drivers/crsf.c.
GYRO_CHIPS = ("MPU6000", "ICM42688", "BMI270")
BARO_CHIPS = ("BMP280",)
RX_PROTOCOLS = ("CRSF",)
# General-purpose/advanced timers and their capture/compare channel counts, identical on
# STM32F405 (RM0090), STM32F722 (RM0431) and STM32F745 (RM0385). TIM6/TIM7 are basic
# timers without channels and are therefore absent.
_F4F7_TIMERS = {"TIM1": 4, "TIM2": 4, "TIM3": 4, "TIM4": 4, "TIM5": 4, "TIM8": 4, "TIM9": 2,
                "TIM10": 1, "TIM11": 1, "TIM12": 2, "TIM13": 1, "TIM14": 1}
# Per-part maxima from the reference manuals / datasheets above (largest package; the
# schema carries no package, so a pin that exists only on bigger packages is not caught).
# Implemented NOR SPI signal routes (mirror src/hal/stm32f7/nor_probe_hw.c).
NOR_SPI_ROUTES = {
    1: {"sck": ("PA5", "PB3"), "miso": ("PA6", "PB4"), "mosi": ("PA7", "PB5")},
    2: {"sck": ("PA9", "PB10", "PB13", "PD3", "PI1"),
        "miso": ("PB14", "PC2", "PI2"), "mosi": ("PB15", "PC1", "PC3", "PI3")},
    3: {"sck": ("PB3", "PC10"), "miso": ("PB4", "PC11"), "mosi": ("PB5", "PC12", "PD6")},
    4: {"sck": ("PE2", "PE12"), "miso": ("PE5", "PE13"), "mosi": ("PE6", "PE14")},
}
# Implemented barometer I2C AF4 routes (mirror src/hal/stm32f7/i2c_reg.c).
BARO_I2C_ROUTES = {
    1: {"scl": ("PB6", "PB8"), "sda": ("PB7", "PB9")},
    2: {"scl": ("PB10", "PF1", "PH4"), "sda": ("PB11", "PF0", "PH5")},
    3: {"scl": ("PA8", "PH7"), "sda": ("PC9", "PH8")},
}
# STM32F405 main images: implemented pin routes (DS8626 table 9). Each table mirrors the
# C table named beside it; tests/test_new_f405_board_zero_c_edits.py compares them.
F405_LINKER_SCRIPT = "cmake/stm32f405.ld"
F405_FLASH_KIB = 1024
F405_SPI_ROUTES = {   # hal_f4_priv.c k_spi_pins
    1: {"sck": ("PA5", "PB3"), "miso": ("PA6", "PB4"), "mosi": ("PA7", "PB5")},
    2: {"sck": ("PB10", "PB13", "PI1"), "miso": ("PB14", "PC2", "PI2"), "mosi": ("PB15", "PC3", "PI3")},
    3: {"sck": ("PB3", "PC10"), "miso": ("PB4", "PC11"), "mosi": ("PB5", "PC12")},
}
F405_I2C_ROUTES = BARO_I2C_ROUTES   # i2c_reg.c k_pins
F405_UART_ROUTES = {   # hal_uart.c k_uart_pins
    1: {"tx": ("PA9", "PB6"), "rx": ("PA10", "PB7")},
    2: {"tx": ("PA2", "PD5"), "rx": ("PA3", "PD6")},
    3: {"tx": ("PB10", "PC10", "PD8"), "rx": ("PB11", "PC11", "PD9")},
    4: {"tx": ("PA0", "PC10"), "rx": ("PA1", "PC11")},
    5: {"tx": ("PC12",), "rx": ("PD2",)},
    6: {"tx": ("PC6", "PG14"), "rx": ("PC7", "PG9")},
}
F405_MOTOR_ROUTES = {   # hal_tim_dma.c k_pins
    ("TIM1", 1): ("PA8", "PE9"), ("TIM1", 2): ("PA9", "PE11"), ("TIM1", 3): ("PA10", "PE13"),
    ("TIM1", 4): ("PE14",),
    ("TIM2", 1): ("PA0", "PA5", "PA15"), ("TIM2", 2): ("PA1", "PB3"),
    ("TIM2", 3): ("PA2", "PB10"), ("TIM2", 4): ("PA3", "PB11"),
    ("TIM3", 1): ("PA6", "PB4", "PC6"), ("TIM3", 2): ("PA7", "PB5", "PC7"),
    ("TIM3", 3): ("PB0", "PC8"), ("TIM3", 4): ("PB1", "PC9"),
    ("TIM4", 1): ("PB6", "PD12"), ("TIM4", 2): ("PB7", "PD13"),
    ("TIM4", 3): ("PB8", "PD14"), ("TIM4", 4): ("PB9", "PD15"),
    ("TIM5", 1): ("PA0",), ("TIM5", 2): ("PA1",), ("TIM5", 3): ("PA2",), ("TIM5", 4): ("PA3",),
    ("TIM8", 1): ("PC6",), ("TIM8", 2): ("PC7",), ("TIM8", 3): ("PC8",), ("TIM8", 4): ("PC9",),
}
F405_ADC_PINS = tuple(f"PA{n}" for n in range(8)) + ("PB0", "PB1") + tuple(f"PC{n}" for n in range(6))
F405_USB_PINS = ("PA11", "PA12")
# STM32H743 (RM0433 Rev 9, DS12110 Rev 11). FOUNDATION ONLY: these tables let a board
# definition be checked, but the STM32H743 backend is a scaffold (src/hal/stm32h7) and
# targets/mcus/stm32h743.json stays "planned", so no H743 board can build a flight image.
# Pin alternate functions are the AF numbers from DS12110 Table 10 "Alternate functions"
# and ST STM32_open_pin_data (GPIO-STM32H747 modes, STM32H743 LQFP208/TFBGA240 pin lists).
# Ports A..K exist on the largest packages (LQFP208, TFBGA240); the schema has no package.
# Each entry is (pin, AF).
H743_SPI_ROUTES = {   # SPI1..SPI6 SCK/MISO/MOSI: pin -> AF
    1: {"sck": (("PA5", 5), ("PB3", 5), ("PG11", 5),), "miso": (("PA6", 5), ("PB4", 5), ("PG9", 5),), "mosi": (("PA7", 5), ("PB5", 5), ("PD7", 5),)},
    2: {"sck": (("PA9", 5), ("PA12", 5), ("PB10", 5), ("PB13", 5), ("PD3", 5), ("PI1", 5),), "miso": (("PB14", 5), ("PC2", 5), ("PI2", 5),), "mosi": (("PB15", 5), ("PC1", 5), ("PC3", 5), ("PI3", 5),)},
    3: {"sck": (("PB3", 6), ("PC10", 6),), "miso": (("PB4", 6), ("PC11", 6),), "mosi": (("PB2", 7), ("PB5", 7), ("PC12", 6), ("PD6", 5),)},
    4: {"sck": (("PE2", 5), ("PE12", 5),), "miso": (("PE5", 5), ("PE13", 5),), "mosi": (("PE6", 5), ("PE14", 5),)},
    5: {"sck": (("PF7", 5), ("PH6", 5), ("PK0", 5),), "miso": (("PF8", 5), ("PH7", 5), ("PJ11", 5),), "mosi": (("PF9", 5), ("PF11", 5), ("PJ10", 5),)},
    6: {"sck": (("PA5", 8), ("PB3", 8), ("PG13", 5),), "miso": (("PA6", 8), ("PB4", 8), ("PG12", 5),), "mosi": (("PA7", 8), ("PB5", 8), ("PG14", 5),)},
}

H743_UART_ROUTES = {   # USART1/2/3/6, UART4/5/7/8 TX/RX: pin -> AF
    1: {"tx": (("PA9", 7), ("PB6", 7), ("PB14", 4),), "rx": (("PA10", 7), ("PB7", 7), ("PB15", 4),)},
    2: {"tx": (("PA2", 7), ("PD5", 7),), "rx": (("PA3", 7), ("PD6", 7),)},
    3: {"tx": (("PB10", 7), ("PC10", 7), ("PD8", 7),), "rx": (("PB11", 7), ("PC11", 7), ("PD9", 7),)},
    4: {"tx": (("PA0", 8), ("PA12", 6), ("PB9", 8), ("PC10", 8), ("PD1", 8), ("PH13", 8),), "rx": (("PA1", 8), ("PA11", 6), ("PB8", 8), ("PC11", 8), ("PD0", 8), ("PH14", 8), ("PI9", 8),)},
    5: {"tx": (("PB6", 14), ("PB13", 14), ("PC12", 8),), "rx": (("PB5", 14), ("PB12", 14), ("PD2", 8),)},
    6: {"tx": (("PC6", 7), ("PG14", 7),), "rx": (("PC7", 7), ("PG9", 7),)},
    7: {"tx": (("PA15", 11), ("PB4", 11), ("PE8", 7), ("PF7", 7),), "rx": (("PA8", 11), ("PB3", 11), ("PE7", 7), ("PF6", 7),)},
    8: {"tx": (("PE1", 8), ("PJ8", 8),), "rx": (("PE0", 8), ("PJ9", 8),)},
}

H743_I2C_ROUTES = {   # I2C1..I2C4 SCL/SDA: pin -> AF
    1: {"scl": (("PB6", 4), ("PB8", 4),), "sda": (("PB7", 4), ("PB9", 4),)},
    2: {"scl": (("PB10", 4), ("PF1", 4), ("PH4", 4),), "sda": (("PB11", 4), ("PF0", 4), ("PH5", 4),)},
    3: {"scl": (("PA8", 4), ("PH7", 4),), "sda": (("PC9", 4), ("PH8", 4),)},
    4: {"scl": (("PB6", 6), ("PB8", 6), ("PD12", 4), ("PF14", 4), ("PH11", 4),), "sda": (("PB7", 6), ("PB9", 6), ("PD13", 4), ("PF15", 4), ("PH12", 4),)},
}

H743_TIMER_ROUTES = {   # timer channel outputs (not complementary CHxN): pin -> AF
    ("TIM1", 1): (("PA8", 1), ("PE9", 1), ("PK1", 1),),
    ("TIM1", 2): (("PA9", 1), ("PE11", 1), ("PJ11", 1),),
    ("TIM1", 3): (("PA10", 1), ("PE13", 1), ("PJ9", 1),),
    ("TIM1", 4): (("PA11", 1), ("PE14", 1),),
    ("TIM2", 1): (("PA0", 1), ("PA5", 1), ("PA15", 1),),
    ("TIM2", 2): (("PA1", 1), ("PB3", 1),),
    ("TIM2", 3): (("PA2", 1), ("PB10", 1),),
    ("TIM2", 4): (("PA3", 1), ("PB11", 1),),
    ("TIM3", 1): (("PA6", 2), ("PB4", 2), ("PC6", 2),),
    ("TIM3", 2): (("PA7", 2), ("PB5", 2), ("PC7", 2),),
    ("TIM3", 3): (("PB0", 2), ("PC8", 2),),
    ("TIM3", 4): (("PB1", 2), ("PC9", 2),),
    ("TIM4", 1): (("PB6", 2), ("PD12", 2),),
    ("TIM4", 2): (("PB7", 2), ("PD13", 2),),
    ("TIM4", 3): (("PB8", 2), ("PD14", 2),),
    ("TIM4", 4): (("PB9", 2), ("PD15", 2),),
    ("TIM5", 1): (("PA0", 2), ("PH10", 2),),
    ("TIM5", 2): (("PA1", 2), ("PH11", 2),),
    ("TIM5", 3): (("PA2", 2), ("PH12", 2),),
    ("TIM5", 4): (("PA3", 2), ("PI0", 2),),
    ("TIM8", 1): (("PC6", 3), ("PI5", 3), ("PJ8", 3),),
    ("TIM8", 2): (("PC7", 3), ("PI6", 3), ("PJ6", 3), ("PJ10", 3),),
    ("TIM8", 3): (("PC8", 3), ("PI7", 3), ("PK0", 3),),
    ("TIM8", 4): (("PC9", 3), ("PI2", 3),),
    ("TIM12", 1): (("PB14", 2), ("PH6", 2),),
    ("TIM12", 2): (("PB15", 2), ("PH9", 2),),
    ("TIM13", 1): (("PA6", 9), ("PF8", 9),),
    ("TIM14", 1): (("PA7", 9), ("PF9", 9),),
    ("TIM15", 1): (("PA2", 4), ("PE5", 4),),
    ("TIM15", 2): (("PA3", 4), ("PE6", 4),),
    ("TIM16", 1): (("PB8", 1), ("PF6", 1),),
    ("TIM17", 1): (("PB9", 1), ("PF7", 1),),
}

H743_ADC_PINS = {   # analog inputs: pin -> ADC instances that can sample it (INP channels)
    "PA0": ("ADC1", "ADC2",),
    "PA1": ("ADC1", "ADC2",),
    "PA2": ("ADC1", "ADC2",),
    "PA3": ("ADC1", "ADC2",),
    "PA4": ("ADC1", "ADC2",),
    "PA5": ("ADC1", "ADC2",),
    "PA6": ("ADC1", "ADC2",),
    "PA7": ("ADC1", "ADC2",),
    "PB0": ("ADC1", "ADC2",),
    "PB1": ("ADC1", "ADC2",),
    "PC0": ("ADC1", "ADC2", "ADC3",),
    "PC1": ("ADC1", "ADC2", "ADC3",),
    "PC2": ("ADC1", "ADC2", "ADC3",),
    "PC3": ("ADC1", "ADC2", "ADC3",),
    "PC4": ("ADC1", "ADC2",),
    "PC5": ("ADC1", "ADC2",),
    "PF3": ("ADC3",),
    "PF4": ("ADC3",),
    "PF5": ("ADC3",),
    "PF6": ("ADC3",),
    "PF7": ("ADC3",),
    "PF8": ("ADC3",),
    "PF9": ("ADC3",),
    "PF10": ("ADC3",),
    "PF11": ("ADC1",),
    "PF12": ("ADC1",),
    "PF13": ("ADC2",),
    "PF14": ("ADC2",),
    "PH2": ("ADC3",),
    "PH3": ("ADC3",),
    "PH4": ("ADC3",),
    "PH5": ("ADC3",),
}

H743_USB_PINS = {   # USB_OTG_FS PA11/PA12 (AF10); USB_OTG_HS internal FS PHY PB14/PB15 (AF12)
    "OTG_FS": (("PA11", 10), ("PA12", 10)),
    "OTG_HS": (("PB14", 12), ("PB15", 12)),
}

# DMAMUX1 request inputs (RM0433 Rev 9 Table 103). On STM32H7 any DMA1/DMA2 stream can
# serve any request through DMAMUX1, so a motor DMA field names a stream, not a fixed channel.
H743_DMAMUX1_REQUESTS = {
    "ADC1": 9, "ADC2": 10,
    ("TIM1", 1): 11, ("TIM1", 2): 12, ("TIM1", 3): 13, ("TIM1", 4): 14,
    ("TIM2", 1): 18, ("TIM2", 2): 19, ("TIM2", 3): 20, ("TIM2", 4): 21,
    ("TIM3", 1): 23, ("TIM3", 2): 24, ("TIM3", 3): 25, ("TIM3", 4): 26,
    ("TIM4", 1): 29, ("TIM4", 2): 30, ("TIM4", 3): 31,
    ("TIM8", 1): 47, ("TIM8", 2): 48, ("TIM8", 3): 49, ("TIM8", 4): 50,
    ("TIM5", 1): 55, ("TIM5", 2): 56, ("TIM5", 3): 57, ("TIM5", 4): 58,
    ("TIM15", 1): 105, ("TIM16", 1): 109, ("TIM17", 1): 111,
}
H743_DMA_STREAMS = tuple(f"DMA{c}_S{s}" for c in (1, 2) for s in range(8))
# General-purpose/advanced timers with capture/compare channels (RM0433 timer overview).
# TIM6/TIM7 are basic timers without channels. TIM15 has CH1/CH2, TIM16/TIM17 have CH1.
_H7_TIMERS = {"TIM1": 4, "TIM2": 4, "TIM3": 4, "TIM4": 4, "TIM5": 4, "TIM8": 4, "TIM12": 2,
              "TIM13": 1, "TIM14": 1, "TIM15": 2, "TIM16": 1, "TIM17": 1}
H743_HSE_MHZ = (4, 48)   # DS12110: HSE oscillator 4-48 MHz
MCU_RESOURCES = {
    "STM32F405": {"ports": "ABCDEFGHI", "spi": 3, "i2c": 3, "uart": 6, "timers": _F4F7_TIMERS},
    "STM32F722": {"ports": "ABCDEFGHI", "spi": 5, "i2c": 3, "uart": 8, "timers": _F4F7_TIMERS},
    "STM32F745": {"ports": "ABCDEFGHIJK", "spi": 6, "i2c": 4, "uart": 8, "timers": _F4F7_TIMERS},
    "STM32H743": {"ports": "ABCDEFGHIJK", "spi": 6, "i2c": 4, "uart": 8, "timers": _H7_TIMERS},
}
# targets/mcus/*.json (check_tree also requires the JSON to exist).
KNOWN_MCU_TARGETS = ("stm32f405", "stm32f411", "stm32f722", "stm32f745", "stm32h743")
HSE_MHZ = (4, 26)
FLASH_KIB = (16, 2048)     # STM32F4/F7 flash densities in the supported range          # F4/F7 datasheets: 4-26 MHz HSE oscillator
DMA_RE = re.compile(r"DMA([12])_S([0-7])")   # stream form; DMA stays absent unless verified
STR_MAX = 200


# --------------------------------------------------------------------------- YAML subset
def _scalar(tok: str):
    t = tok.strip()
    _req(t != "", "empty value (write `absent`)")
    if len(t) >= 2 and t[0] == t[-1] and t[0] in "\"'":
        inner = t[1:-1]
        _req(not any(c in inner for c in "\"'\\"), f"quotes/backslashes not allowed inside strings: {t!r}")
        return inner
    if t in ("true", "false"):
        return t == "true"
    if t == "absent":
        return ABSENT
    _req(t.isascii(), f"non-ASCII scalar {t!r} (Unicode digits/letters are not accepted)")
    _req(re.fullmatch(r"-?0[0-9]+", t) is None, f"ambiguous scalar {t!r} (leading zero)")
    if re.fullmatch(r"-?[0-9]+", t):
        return int(t)
    _req(t.lower() not in ("null", "~", "yes", "no", "on", "off", "y", "n", "true", "false"), f"ambiguous scalar {t!r}")
    _req(re.fullmatch(r"[0-9.:_+-]+", t) is None, f"ambiguous scalar {t!r} (number-like)")
    _req(not any(c in t for c in "{}[],&*!|>%@`\"'\\"), f"unsupported scalar {t!r}")
    return t


def _split_flow(body: str) -> list[str]:
    parts, depth, cur, quote = [], 0, "", ""
    for c in body:
        if quote:
            cur += c
            if c == quote:
                quote = ""
            continue
        if c in "\"'":
            quote = c
        elif c in "{[":
            depth += 1
        elif c in "}]":
            depth -= 1
        if c == "," and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += c
    _req(depth == 0 and not quote, "unbalanced flow collection")
    if cur.strip():
        parts.append(cur)
    return [p.strip() for p in parts]


def _value(tok: str):
    t = tok.strip()
    if t.startswith("{"):
        _req(t.endswith("}"), "unterminated flow mapping")
        out = {}
        for item in _split_flow(t[1:-1]):
            k, sep, v = item.partition(":")
            _req(sep == ":" and re.fullmatch(r"[a-z][a-z0-9_]*", k.strip()), f"bad flow item {item!r}")
            _req(k.strip() not in out, f"duplicate key: {k.strip()}")
            out[k.strip()] = _value(v)
        return out
    if t.startswith("["):
        _req(t.endswith("]"), "unterminated flow list")
        return [_value(i) for i in _split_flow(t[1:-1])]
    return _scalar(t)


def _strip_comment(line: str) -> str:
    quote = ""
    for i, c in enumerate(line):
        if quote:
            if c == quote:
                quote = ""
        elif c in "\"'":
            quote = c
        elif c == "#" and (i == 0 or line[i - 1] in " \t"):
            return line[:i]
    return line


def parse_yaml(text: str):
    lines = []
    for n, raw in enumerate(text.splitlines(), 1):
        _req("\t" not in raw, f"line {n}: tabs are not allowed")
        s = _strip_comment(raw).rstrip()
        if s.strip():
            lines.append((n, len(s) - len(s.lstrip(" ")), s.strip()))
    pos = 0

    def block(indent):
        nonlocal pos
        _req(pos < len(lines), "unexpected end of file")
        if lines[pos][2].startswith("- ") or lines[pos][2] == "-":
            out = []
            while pos < len(lines) and lines[pos][1] == indent and lines[pos][2].startswith("- "):
                n, _, s = lines[pos]
                _req(not re.match(r"- [a-z_]+:\s", s) or s[2] in "{[", f"line {n}: use `- {{...}}` list items")
                out.append(_value(s[2:]))
                pos += 1
            return out
        out = {}
        while pos < len(lines) and lines[pos][1] == indent:
            n, _, s = lines[pos]
            m = re.fullmatch(r"([a-z][a-z0-9_]*):(?:\s+(.*))?", s)
            _req(m is not None, f"line {n}: expected `key: value`")
            key = m.group(1)
            _req(key not in out, f"line {n}: duplicate key: {key}")
            pos += 1
            if m.group(2) is None:
                _req(pos < len(lines) and lines[pos][1] > indent, f"line {n}: `{key}:` needs a nested block (or `absent`)")
                out[key] = block(lines[pos][1])
            else:
                out[key] = _value(m.group(2))
        return out

    _req(lines and lines[0][1] == 0, "empty board definition")
    doc = block(0)
    _req(pos == len(lines), f"line {lines[pos][0] if pos < len(lines) else '?'}: bad indentation")
    return doc


# --------------------------------------------------------------------------- schema
# field: (type, required). Types: str, int, bool, pin, id, enum tuple, dict-schema, ("list", schema)
OPT = False
REQ = True
CUSTOM_SCHEMA = {"mcu": (str, REQ), "flash_kib": (int, REQ), "hse_hz": (int, REQ)}
CONFIGURATOR_SCHEMA = {
    "image_profile": (IMAGE_PROFILES, REQ),
    "build_label": (str, OPT),
    "artifact_name": (str, OPT),
    "mcu_display": (str, OPT),
    "support_label": (str, OPT),
    "menu_order": (int, OPT),
    "custom": (CUSTOM_SCHEMA, OPT),
}
SCHEMA = {
    "schema_version": (int, REQ),
    "board_id": ("id", REQ),
    "display_name": (str, REQ),
    "manufacturer": (str, OPT),
    "status": (STATUSES, REQ),
    "support": (SUPPORTS, REQ),
    "capabilities": ({"motor_output": (bool, REQ), "usb_cdc": (bool, REQ), "sd_logging": (bool, REQ)}, REQ),
    "configurator": (CONFIGURATOR_SCHEMA, REQ),
    "mcu": ({"target": ("id", REQ), "part": (str, REQ), "hse_mhz": (int, OPT),
             "flash_kib": (int, OPT), "linker_script": (str, OPT)}, REQ),
    "usb": ({"cdc": (bool, REQ), "dm": ("pin", OPT), "dp": ("pin", OPT)}, REQ),
    "gyro": ({"chip": (GYRO_CHIPS, REQ), "spi_bus": (int, REQ), "cs": ("pin", REQ), "exti": ("pin", OPT),
              "sck": ("pin", OPT), "miso": ("pin", OPT), "mosi": ("pin", OPT),
              "orientation": (ORIENTATIONS, REQ),
              "loop_8k": (bool, OPT), "loop_default_hz": (int, OPT)}, OPT),
    "baro": ({"chip": (BARO_CHIPS, OPT), "i2c_bus": (int, REQ), "scl": ("pin", REQ), "sda": ("pin", REQ)}, OPT),
    "nor_flash": ({"spi_bus": (int, REQ), "cs": ("pin", REQ), "sck": ("pin", REQ),
                   "miso": ("pin", REQ), "mosi": ("pin", REQ)}, OPT),
    "sd": ({"spi_bus": (int, REQ), "cs": ("pin", REQ), "sck": ("pin", REQ), "miso": ("pin", REQ),
            "mosi": ("pin", REQ), "detect": ("pin", OPT)}, OPT),
    "adc": ({"vbat": ("pin", OPT), "current": ("pin", OPT)}, REQ),
    "motors": (("list", {"index": (int, REQ), "pin": ("pin", REQ), "timer": (str, REQ),
                         "channel": (int, REQ), "dma": (str, OPT)}), REQ),
    "led": ({"led0": ("pin", OPT)}, REQ),
    "beeper": ({"pin": ("pin", REQ), "inverted": (bool, REQ)}, OPT),
    "uarts": (("list", {"uart": (int, REQ), "tx": ("pin", OPT), "rx": ("pin", OPT)}), REQ),
    "receiver": ({"uart": (int, REQ), "tx": ("pin", OPT), "rx": ("pin", OPT), "protocol": (RX_PROTOCOLS, REQ)}, OPT),
}


LOOP_8K_MCUS = ("STM32F722", "STM32F745")
LOOP_8K_SPI_BUSES = (1, 4)


def _check(value, spec, where):
    typ, required = spec
    if value is ABSENT:
        _req(not required, f"{where}: required field missing or absent")
        return
    if isinstance(typ, dict):
        _req(isinstance(value, dict), f"{where}: expected mapping")
        for k in value:
            _req(k in typ, f"{where}: unknown field {k!r}")
        for k, sub in typ.items():
            _req(k in value or not sub[1], f"{where}.{k}: required field missing")
            _check(value.get(k, ABSENT), sub, f"{where}.{k}")
    elif isinstance(typ, tuple) and typ and typ[0] == "list":
        _req(isinstance(value, list), f"{where}: expected list (use [] for none)")
        for i, item in enumerate(value):
            _check(item, (typ[1], REQ), f"{where}[{i}]")
    elif isinstance(typ, tuple):
        _req(value in typ, f"{where}: {value!r} not one of {', '.join(typ)}")
    elif typ == "pin":
        m = PIN_RE.fullmatch(value) if isinstance(value, str) else None
        _req(m is not None and int(m.group(2)) <= 15, f"{where}: invalid pin {value!r}")
    elif typ == "id":
        _req(isinstance(value, str) and ID_RE.fullmatch(value), f"{where}: invalid identifier")
    elif typ is int:
        _req(type(value) is int and value >= 0, f"{where}: expected non-negative integer")
    else:
        _req(type(value) is typ, f"{where}: expected {typ.__name__}")
        if typ is str:
            _req(value not in ("", "absent"), f"{where}: empty or quoted 'absent' string (write bare `absent`)")
            _req(len(value) <= STR_MAX, f"{where}: string too long")


def _pins(d):
    """Every (owner, pin) claimed by the definition. UART table rows are
    alternatives for one serial port, so the default receiver may repeat its row."""
    out = []
    add = lambda owner, p: p and out.append((owner, p))
    for blk in ("gyro", "baro", "nor_flash", "sd"):
        for k, v in (d.get(blk) or {}).items():
            if k in ("cs", "exti", "sck", "miso", "mosi", "scl", "sda", "detect"):
                add(f"{blk}.{k}", v)
    for k in ("dm", "dp"):
        add(f"usb.{k}", d["usb"].get(k))
    for k in ("vbat", "current"):
        add(f"adc.{k}", d["adc"].get(k))
    add("led.led0", d["led"].get("led0"))
    if d.get("beeper"):
        add("beeper.pin", d["beeper"]["pin"])
    for m in d["motors"]:
        add(f"motors[{m['index']}]", m["pin"])
    for u in d["uarts"]:
        add(f"uart{u['uart']}.tx", u.get("tx"))
        add(f"uart{u['uart']}.rx", u.get("rx"))
    rx = d.get("receiver")
    if rx and not any(u["uart"] == rx["uart"] for u in d["uarts"]):
        add("receiver.tx", rx.get("tx"))
        add("receiver.rx", rx.get("rx"))
    return out


def _check_f405_main(d, pins) -> None:
    """Refuse an STM32F405 flight board that src/hal/stm32f4 could not drive.

    The HAL refuses an unknown route at run time (sensor or motor simply absent), so a
    wrong pin is reported here instead of on the bench.
    """
    mcu = d["mcu"]
    _req(mcu.get("linker_script") == F405_LINKER_SCRIPT,
         f"STM32F405 main images need mcu.linker_script: {F405_LINKER_SCRIPT}")
    _req(mcu.get("flash_kib") == F405_FLASH_KIB, f"STM32F405 main images need mcu.flash_kib: {F405_FLASH_KIB}")
    _req(mcu.get("hse_mhz") is not None, "STM32F405 main images need mcu.hse_mhz: USB timing comes from the crystal")
    for owner, pin in pins:
        _req(pin not in F405_USB_PINS or owner.startswith("usb."), f"{owner}: {pin} is a USB data pin on STM32F405")
    for blk in ("gyro", "nor_flash", "sd"):
        b = d.get(blk)
        if b:
            routes = F405_SPI_ROUTES.get(b["spi_bus"], {})
            for sig in ("sck", "miso", "mosi"):
                _req(b.get(sig) in routes.get(sig, ()),
                     f"{blk}.{sig}: {b.get(sig)} is not an SPI{b['spi_bus']} {sig.upper()} pin on STM32F405")
    for u in d["uarts"] or ([d["receiver"]] if d.get("receiver") else []):
        routes = F405_UART_ROUTES.get(u["uart"], {})
        for sig in ("tx", "rx"):
            _req(u.get(sig) is None or u[sig] in routes.get(sig, ()),
                 f"uart {u['uart']} {sig}: {u.get(sig)} is not a USART{u['uart']} {sig.upper()} pin on STM32F405")
    for m in d["motors"]:
        _req(m["pin"] in F405_MOTOR_ROUTES.get((m["timer"], m["channel"]), ()),
             f"motors[{m['index']}]: {m['pin']} is not an implemented {m['timer']} CH{m['channel']} output on STM32F405")
    for name, pin in (d.get("adc") or {}).items():
        _req(pin is None or pin in F405_ADC_PINS, f"adc.{name}: {pin} is not an ADC1 input on STM32F405")


def _h743_pins(routes):
    """Drop the AF numbers: {signal: ((pin, af), ...)} -> {signal: (pin, ...)}."""
    if routes is None:
        return None
    return {sig: tuple(pin for pin, _af in pins) for sig, pins in routes.items()}


def h743_alternate_function(signal_routes, pin):
    """AF number for pin in a H743 (pin, af) route tuple, or None if the pin is not routed."""
    for p, af in signal_routes:
        if p == pin:
            return af
    return None


def _check_h743(d) -> None:
    """Check an STM32H743 board definition against the RM0433 / DS12110 pin tables.

    Foundation only: passing here does not make an H743 image buildable. The MCU stays
    "planned" in targets/mcus/stm32h743.json, so the target registry refuses hardware builds.
    """
    part = "STM32H743"
    for blk in ("gyro", "nor_flash", "sd"):
        b = d.get(blk)
        if b:
            routes = _h743_pins(H743_SPI_ROUTES.get(b["spi_bus"])) or {}
            for sig in ("sck", "miso", "mosi"):
                if b.get(sig) is not None:
                    _req(b[sig] in routes.get(sig, ()),
                         f"{blk}.{sig}: {b[sig]} is not an SPI{b['spi_bus']} {sig.upper()} pin on {part}")
    rows = list(d["uarts"])
    rx = d.get("receiver")
    if rx and not any(u["uart"] == rx["uart"] for u in rows):
        rows.append(rx)
    for u in rows:
        routes = _h743_pins(H743_UART_ROUTES.get(u["uart"])) or {}
        for sig in ("tx", "rx"):
            if u.get(sig) is not None:
                _req(u[sig] in routes.get(sig, ()),
                     f"uart {u['uart']} {sig}: {u[sig]} is not a UART{u['uart']} {sig.upper()} pin on {part}")
    for m in d["motors"]:
        routes = tuple(pin for pin, _af in H743_TIMER_ROUTES.get((m["timer"], m["channel"]), ()))
        _req(m["pin"] in routes, f"motors[{m['index']}]: {m['pin']} is not a {m['timer']} CH{m['channel']} output on {part}")
        dm = m.get("dma")
        _req(dm is None or dm in H743_DMA_STREAMS, f"motors[{m['index']}].dma {dm!r} is not a DMA1/DMA2 stream on {part}")
    for name, pin in (d.get("adc") or {}).items():
        _req(pin is None or pin in H743_ADC_PINS, f"adc.{name}: {pin} is not an ADC input on {part}")
    usb_pins = tuple(pin for pair in H743_USB_PINS.values() for pin, _af in pair)
    for owner, pin in _pins(d):
        _req(pin not in usb_pins or owner.startswith("usb."), f"{owner}: {pin} is a USB data pin on {part}")
    for k in ("dm", "dp"):
        pin = d["usb"].get(k)
        if pin is not None:
            want = {("OTG_FS", "dm"): "PA11", ("OTG_FS", "dp"): "PA12", ("OTG_HS", "dm"): "PB14", ("OTG_HS", "dp"): "PB15"}
            _req(pin in (want[("OTG_FS", k)], want[("OTG_HS", k)]),
                 f"usb.{k}: {pin} is not an OTG_FS or OTG_HS {k.upper()} pin on {part}")
    dm, dp = d["usb"].get("dm"), d["usb"].get("dp")
    if dm is not None and dp is not None:
        _req((dm, dp) in (("PA11", "PA12"), ("PB14", "PB15")),
             f"usb: {dm}/{dp} must be the OTG_FS pair PA11/PA12 or the OTG_HS pair PB14/PB15 on {part}")


def validate(d: dict, stem: str | None = None) -> dict:
    _req(isinstance(d, dict), "board definition must be a mapping")
    for k in d:
        _req(k in SCHEMA, f"unknown top-level field {k!r}")
    for k, spec in SCHEMA.items():
        _req(k in d, f"{k}: required field missing (write `absent` if the board has none)")
        _check(d[k], spec, k)
    _req(d["schema_version"] == SCHEMA_VERSION, "unsupported schema_version")
    if stem is not None:
        _req(d["board_id"] == stem, f"board_id {d['board_id']!r} must match file name {stem!r}")
    _req(len(d["board_id"]) < 48, "board_id too long")
    _req(d["mcu"]["part"] == d["mcu"]["target"].upper(), "mcu.part must match mcu.target")
    _req(d["mcu"]["target"] in KNOWN_MCU_TARGETS, f"mcu.target {d['mcu']['target']!r} is not a known MCU target")
    res = MCU_RESOURCES.get(d["mcu"]["part"])
    hse = d["mcu"].get("hse_mhz")
    hse_range = H743_HSE_MHZ if d["mcu"]["part"] == "STM32H743" else HSE_MHZ
    _req(hse is None or hse_range[0] <= hse <= hse_range[1], f"mcu.hse_mhz {hse} outside {hse_range[0]}..{hse_range[1]} MHz")
    for where, fk in (("mcu.flash_kib", d["mcu"].get("flash_kib")),
                      ("configurator.custom.flash_kib", (d["configurator"].get("custom") or {}).get("flash_kib"))):
        _req(fk is None or FLASH_KIB[0] <= fk <= FLASH_KIB[1], f"{where} {fk} outside {FLASH_KIB[0]}..{FLASH_KIB[1]} KiB")
    g = d.get("gyro")   # chip/protocol lengths are bounded by the driver allowlists
    rx = d.get("receiver")

    # duplicates: pins, timer/channel, motor indices, uart numbers
    seen = {}
    pins = _pins(d)
    if pins or d["motors"] or d["uarts"] or rx is not None or g is not None:
        _req(res is not None, f"no verified resource table for {d['mcu']['part']}: pins, buses and timers cannot be checked")
    for owner, pin in pins:
        _req(pin[1] in res["ports"], f"{owner}: {pin} is on port {pin[1]}, which {d['mcu']['part']} does not have")
        _req(pin not in seen, f"duplicate pin {pin}: {seen.get(pin)} and {owner}")
        seen[pin] = owner
    idx = [m["index"] for m in d["motors"]]
    _req(idx == list(range(1, len(idx) + 1)), "motors must be indexed 1..N in order")
    dmas = {}
    for m in d["motors"]:
        dm = m.get("dma")
        if dm is not None:
            _req(DMA_RE.fullmatch(dm) is not None, f"motors[{m['index']}].dma {dm!r} must look like DMA1_S2")
            _req(dm not in dmas, f"duplicate DMA stream {dm}: motors[{dmas.get(dm)}] and motors[{m['index']}]")
            dmas[dm] = m["index"]
    tc = set()
    for m in d["motors"]:
        # TIM15..TIM17 exist on STM32H743 only; F4/F7 keep the original TIM1..TIM14 spelling check.
        timer_re = r"TIM([1-9]|1[0-7])" if d["mcu"]["part"] == "STM32H743" else r"TIM([1-9]|1[0-4])"
        _req(re.fullmatch(timer_re, m["timer"]) is not None, f"motors[{m['index']}].timer invalid")
        _req(1 <= m["channel"] <= res["timers"].get(m["timer"], 0),
             f"motors[{m['index']}]: {m['timer']} has no channel {m['channel']} on {d['mcu']['part']}")
        key = (m["timer"], m["channel"])
        _req(key not in tc, f"duplicate timer use {m['timer']} CH{m['channel']}")
        tc.add(key)
    nums = [u["uart"] for u in d["uarts"]]
    _req(len(nums) == len(set(nums)), "duplicate uart in uarts")
    for n in nums:
        _req(1 <= n <= res["uart"], f"uart {n} does not exist on {d['mcu']['part']} (1..{res['uart']})")
    if rx is not None:
        _req(1 <= rx["uart"] <= res["uart"], f"receiver.uart {rx['uart']} does not exist on {d['mcu']['part']}")
        row = next((u for u in d["uarts"] if u["uart"] == rx["uart"]), None)
        _req(row is not None or not d["uarts"], f"receiver.uart {rx['uart']} is not in the uarts table")
        if row is not None:
            _req(row.get("tx") == rx.get("tx") and row.get("rx") == rx.get("rx"),
                 "receiver pins must equal its uarts row")
    # buses
    buses = {}
    for blk, key in (("gyro", "spi_bus"), ("nor_flash", "spi_bus"), ("sd", "spi_bus")):
        if d.get(blk):
            b = d[blk][key]
            _req(1 <= b <= res["spi"], f"{blk}.{key} {b} does not exist on {d['mcu']['part']} (1..{res['spi']})")
            _req(b not in buses, f"duplicate SPI bus {b}: {buses.get(b)} and {blk}")
            buses[b] = blk
    # Driver routing: the SPI NOR probe and I2C barometer drivers accept any
    # implemented peripheral route (bus instance + AF signal pins from this file),
    # never a fixed SPI2/I2C1 pin set and never a board name.
    nf = d.get("nor_flash")
    if nf:
        bus = nf["spi_bus"]
        routes = NOR_SPI_ROUTES.get(bus)
        if d["mcu"]["part"] == "STM32F405":
            routes = F405_SPI_ROUTES.get(bus)
        if d["mcu"]["part"] == "STM32H743":
            routes = _h743_pins(H743_SPI_ROUTES.get(bus))
        _req(routes is not None and d["mcu"]["part"] in ("STM32F405", "STM32F722", "STM32F745", "STM32H743"),
             "unsupported flash SPI routing")
        _req(nf["sck"] in routes["sck"] and nf["miso"] in routes["miso"] and nf["mosi"] in routes["mosi"],
             "unsupported flash SPI routing")
        _req(nf["cs"] not in (nf["sck"], nf["miso"], nf["mosi"]), "unsupported flash SPI routing")
    br = d.get("baro")
    if br:
        _req(1 <= br["i2c_bus"] <= res["i2c"], f"baro.i2c_bus {br['i2c_bus']} does not exist on {d['mcu']['part']}")
        routes = BARO_I2C_ROUTES.get(br["i2c_bus"])
        if d["mcu"]["part"] == "STM32H743":
            routes = _h743_pins(H743_I2C_ROUTES.get(br["i2c_bus"]))
        _req(routes is not None and d["mcu"]["part"] in ("STM32F405", "STM32F722", "STM32F745", "STM32H743")
             and br["scl"] in routes["scl"] and br["sda"] in routes["sda"],
             "unsupported barometer I2C routing")
    # support / status / capabilities
    caps, sup, st = d["capabilities"], d["support"], d["status"]
    if sup == "host-only":
        _req(not any(caps.values()), "host-only board cannot advertise hardware capabilities")
        _req(st not in PACKABLE, "host-only board must be stub/draft")
    elif sup == "diagnostic":
        _req(not caps["motor_output"] and not caps["sd_logging"], "diagnostic profiles have no motor/SD capability")
    else:
        _req(st in PACKABLE, "hardware target requires a bf-derived/verified IR status")
    if sup != "host-only":
        _req(d["usb"]["cdc"] == caps["usb_cdc"], "usb.cdc must equal capabilities.usb_cdc")
    _req(not caps["motor_output"] or d["motors"], "capabilities.motor_output requires motors")
    _req(not caps["sd_logging"] or d.get("sd") is not None, "capabilities.sd_logging requires an sd block")
    if sup == "sensor-only":
        _req(not caps["motor_output"], "sensor-only target cannot advertise motor output")
    if st in PACKABLE and sup != "diagnostic":
        _req(g is not None, "physical board requires a gyro block with exactly one orientation")
    cfg = d["configurator"]
    _req((cfg["image_profile"] == "main") == (sup != "diagnostic"), "configurator.image_profile must match support")
    if d["mcu"]["part"] == "STM32F405" and sup not in ("diagnostic", "host-only"):
        _check_f405_main(d, pins)
    if d["mcu"]["part"] == "STM32H743":
        _check_h743(d)
    if sup == "diagnostic":
        for k in ("build_label", "artifact_name", "mcu_display", "support_label"):
            _req(cfg.get(k), f"diagnostic profile requires configurator.{k}")
    else:
        _req(cfg.get("custom") is None and cfg.get("support_label") is None and cfg.get("mcu_display") is None,
             "only diagnostic profiles carry custom/support_label/mcu_display")
        _req(cfg.get("artifact_name") is None, "main builds name their artifact from board_id")
        _req(cfg.get("menu_order") is None, "menu_order applies to diagnostic profiles only")
    if cfg.get("artifact_name") is not None:
        _req(re.fullmatch(r"bobflight-[a-z0-9-]+\.hex", cfg["artifact_name"]) is not None, "invalid artifact_name")
    g = d.get("gyro")
    if g is not None:
        # W4-006: the 8 kHz gyro path (4000/8000 loop rates) is a board-definition flag.
        # The driver only re-clocks an MPU6000, and hal_spi_set_hz() derives the
        # clock from PCLK2, so the gyro must sit on an APB2 SPI (SPI1/SPI4) of an F7.
        if g.get("loop_8k"):
            _req(g["chip"] == "MPU6000", "gyro.loop_8k requires gyro.chip MPU6000")
            _req(d["mcu"]["part"] in LOOP_8K_MCUS, f"gyro.loop_8k needs one of {', '.join(LOOP_8K_MCUS)}")
            _req(g["spi_bus"] in LOOP_8K_SPI_BUSES, "gyro.loop_8k needs the gyro on SPI1 or SPI4 (APB2)")
        ldh = g.get("loop_default_hz")
        _req(ldh in (None, 1000, 4000), "gyro.loop_default_hz must be 1000 or 4000")
        _req(ldh != 4000 or g.get("loop_8k") is True, "gyro.loop_default_hz 4000 requires gyro.loop_8k: true")
    return d


def check_tree(d: dict, root: Path) -> dict:
    """Checks that need the firmware tree: MCU definition and linker script."""
    root = Path(root).resolve()
    _req((root / "targets/mcus" / f"{d['mcu']['target']}.json").is_file(),
         f"mcu.target {d['mcu']['target']!r} has no targets/mcus definition")
    ls = d["mcu"].get("linker_script")
    if ls is not None:
        _req(re.fullmatch(r"cmake/[A-Za-z0-9_./-]+\.ld", ls) is not None and ".." not in ls.split("/"),
             f"mcu.linker_script {ls!r} must be a cmake/*.ld path inside the tree")
        _req((root / ls).resolve().is_file(), f"mcu.linker_script {ls!r} does not exist")
        family = d["mcu"]["target"].removeprefix("stm32")
        _req(Path(ls).stem.removeprefix("stm32").startswith(family),
             f"mcu.linker_script {ls!r} is not for {d['mcu']['target']}")
    return d


def load(path: Path, root: Path | None = None) -> dict:
    path = Path(path)
    d = validate(parse_yaml(path.read_text(encoding="utf-8")), path.stem)
    return check_tree(d, Path(root) if root else path.resolve().parent.parent)


def board_files(root: Path) -> list[Path]:
    """Every entry in boards/ must be a <board_id>.yaml file (README.md excepted)."""
    out = []
    for p in sorted((Path(root) / "boards").iterdir()):
        if p.name == "README.md":
            continue
        _req(p.is_file() and p.suffix == ".yaml" and ID_RE.fullmatch(p.stem) is not None,
             f"boards/{p.name}: only <board_id>.yaml files belong in boards/ (no .yml, subdirectories or other files)")
        out.append(p)
    return out


# --------------------------------------------------------------------------- codegen view
def to_ir(d: dict) -> dict:
    """Flat view consumed by ir_codegen.render (same keys as the legacy IR parser)."""
    g = d.get("gyro") or {}
    rx = d.get("receiver") or {}
    nf = d.get("nor_flash") or {}
    br = d.get("baro") or {}
    sd = d.get("sd") or {}
    s = lambda v: v or ""
    return {
        "status": d["status"],
        "board_id": d["board_id"],
        "mcu": d["mcu"]["part"],
        "mcu_target": d["mcu"]["target"],
        "hse": d["mcu"].get("hse_mhz") or 0,
        "chip": g.get("chip", "none"),
        "spi": g.get("spi_bus", 0),
        "cs": s(g.get("cs")), "exti": s(g.get("exti")),
        "rx_uart": rx.get("uart", 0), "tx": s(rx.get("tx")), "rx": s(rx.get("rx")),
        "proto": rx.get("protocol", "CRSF"),
        "led0": s(d["led"].get("led0")),
        "vbat": s(d["adc"].get("vbat")), "current": s(d["adc"].get("current")),
        "sck": s(g.get("sck")), "miso": s(g.get("miso")), "mosi": s(g.get("mosi")),
        "align": g.get("orientation", "CW0_DEG"),
        "motors": [{"index": m["index"], "pin": m["pin"], "timer": m["timer"], "channel": m["channel"]}
                   for m in d["motors"]],
        "baro_i2c": br.get("i2c_bus", 0), "baro_pins": [s(br.get("scl")), s(br.get("sda"))],
        "flash_spi": nf.get("spi_bus", 0),
        "flash_kib": d["mcu"].get("flash_kib") or 0,
        "flash_pins": [s(nf.get(k)) for k in ("cs", "sck", "miso", "mosi")],
        "sd_spi": sd.get("spi_bus", 0),
        "sd_cs": s(sd.get("cs")), "sd_sck": s(sd.get("sck")), "sd_miso": s(sd.get("miso")),
        "sd_mosi": s(sd.get("mosi")), "sd_detect": s(sd.get("detect")),
        "uarts": [{"uart": u["uart"], "tx": s(u.get("tx")), "rx": s(u.get("rx"))} for u in d["uarts"]],
    }


def check_set(defs) -> None:
    """Cross-file rules: display names are unique across boards and diagnostic profiles."""
    seen = {}
    for d in defs:
        name = d["display_name"]
        _req(name not in seen, f"duplicate display_name {name!r}: {seen.get(name)} and {d['board_id']}")
        seen[name] = d["board_id"]


def main() -> int:
    ap = argparse.ArgumentParser(description="Validate BobFlight board definitions")
    ap.add_argument("files", nargs="*", type=Path)
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    ap.add_argument("--json", action="store_true", help="print the parsed definitions")
    a = ap.parse_args()
    try:
        files = a.files or board_files(a.root)
    except BoardDefError as e:
        print(f"FAIL {e}", file=sys.stderr)
        return 2
    out, bad = {}, 0
    for f in files:
        try:
            out[f.stem] = load(f)
        except (BoardDefError, OSError) as e:
            bad += 1
            print(f"FAIL {f}: {e}", file=sys.stderr)
    try:
        check_set(out.values())
    except BoardDefError as e:
        bad += 1
        print(f"FAIL {e}", file=sys.stderr)
    if a.json:
        print(json.dumps(out, indent=2))
    if bad:
        return 2
    print(f"PASS {len(out)} board definitions: {', '.join(out)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
