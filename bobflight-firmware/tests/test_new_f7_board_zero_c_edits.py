#!/usr/bin/env python3
# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Wave 3 Step 1: a new STM32F722 / STM32F745 board builds from boards/<board_id>.yaml alone.

1. Static guard: no driver/board/app source under src/ (or include/) selects behaviour by a
   board name (kakute / matek / tmotor) outside comments. include/bobflight/version.h may
   still pick the legacy per-board version string.
2. Synthesizes temporary new boards in a temporary copy of the firmware tree (the real
   boards/ directory is never touched):
     w3_test_f745  STM32F745, Kakute-style TIM3/TIM1 motors, SPI4 gyro, PC0/PC1 ADC
     w3_test_f722  STM32F722, NOR on SPI4, baro on I2C2 (PB10/PB11), Matek-style TIM8/TIM3
                   motors, different UART pins, settings-reserving linker script
     w3_test_f722b STM32F722, NOR on SPI4 (alternate PE12/13/14 route), baro on I2C2 (PF1/PF0), no settings reservation
   Each is validated, its pin header generated, built as a host target (with ctest) and,
   when arm-none-eabi-gcc is available (or --arm is given), cross-built to HEX and checked
   with scripts/check_tmotor_image.py. The synthesized sources must be byte-identical to
   the originals (zero C edits).
Usage: test_new_f7_board_zero_c_edits.py [--arm] [--cc COMPILER]
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME_RE = re.compile(r"kakute|matek|tmotor", re.I)
VERSION_IDENTITY = {"include/bobflight/version.h"}
CATALOG_TESTS = "^(" + "|".join([
    "target_registry_validation", "target_artifact_publication", "board_definition_schema",
    "board_migration_equivalence", "tmotor_image_validator", "report_bytes_contract",
    "report_keys_contract", "loop_status_cli", "board_id_version_cli", "loop_rate_setting_cli",
    "gyro_notch_cli", "rpm_filter_cli", "p1_dump_restore_cli", "defaults_scoped_cli",
]) + ")$"


def strip_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def board_name_guards() -> list[str]:
    hits = []
    for base in ("src", "include"):
        for p in sorted((ROOT / base).rglob("*")):
            if p.suffix not in (".c", ".h") or p.name == "pins_generated.h":
                continue
            rel = p.relative_to(ROOT).as_posix()
            if rel in VERSION_IDENTITY:
                continue
            for n, line in enumerate(strip_comments(p.read_text(encoding="utf-8")).splitlines(), 1):
                if NAME_RE.search(line):
                    hits.append(f"{rel}:{n}: {line.strip()}")
    return hits


def replace_once(text: str, old: str, new: str) -> str:
    assert text.count(old) == 1, (old, text.count(old))
    return text.replace(old, new)


def synth_boards(boards: Path) -> dict[str, str]:
    kak = (boards / "kakute_f7_hdv.yaml").read_text()
    mat = (boards / "matek_f722_px.yaml").read_text()
    f745 = replace_once(kak, "board_id: kakute_f7_hdv", "board_id: w3_test_f745")
    f745 = re.sub(r"^display_name: .*$", "display_name: W3 Test F745", f745, count=1, flags=re.M)
    f745 = replace_once(f745, "adc: {vbat: PC3, current: PC2}", "adc: {vbat: PC0, current: PC1}")
    f722 = replace_once(mat, "board_id: matek_f722_px", "board_id: w3_test_f722")
    f722 = re.sub(r"^display_name: .*$", "display_name: W3 Test F722", f722, count=1, flags=re.M)
    f722 = replace_once(f722, "  i2c_bus: 1\n  scl: PB8\n  sda: PB9", "  i2c_bus: 2\n  scl: PB10\n  sda: PB11")
    f722 = replace_once(f722, "nor_flash:\n  spi_bus: 2\n  cs: PB12\n  sck: PB13\n  miso: PB14\n  mosi: PC3",
                        "nor_flash:\n  spi_bus: 4\n  cs: PE4\n  sck: PE2\n  miso: PE5\n  mosi: PE6")
    f722b = replace_once(f722, "board_id: w3_test_f722", "board_id: w3_test_f722b")
    f722b = re.sub(r"^display_name: .*$", "display_name: W3 Test F722 B", f722b, count=1, flags=re.M)
    f722b = replace_once(f722b, "  i2c_bus: 2\n  scl: PB10\n  sda: PB11", "  i2c_bus: 2\n  scl: PF1\n  sda: PF0")
    f722b = replace_once(f722b, "nor_flash:\n  spi_bus: 4\n  cs: PE4\n  sck: PE2\n  miso: PE5\n  mosi: PE6",
                         "nor_flash:\n  spi_bus: 4\n  cs: PE3\n  sck: PE12\n  miso: PE13\n  mosi: PE14")
    f722b = replace_once(f722b, "linker_script: cmake/stm32f722_config.ld", "linker_script: cmake/stm32f722.ld")
    out = {"w3_test_f745": f745, "w3_test_f722": f722, "w3_test_f722b": f722b}
    for bid, text in out.items():
        (boards / f"{bid}.yaml").write_text(text)
    return out


def run(cmd: list[str], cwd: Path, env: dict) -> None:
    r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True)
    if r.returncode != 0:
        # The temporary test log disappears on exit. A failing case may be
        # followed by many passing cases, outside the usual build output tail.
        sys.stdout.write(r.stdout if cmd[0] == "ctest" else r.stdout[-6000:])
        sys.stderr.write(r.stderr[-6000:])
        raise SystemExit(f"FAIL command: {' '.join(cmd)}")


def source_digest(tree: Path) -> dict[str, bytes]:
    out = {}
    for base in ("src", "include", "cmake"):
        for p in sorted((tree / base).rglob("*")):
            if p.is_file():
                out[p.relative_to(tree).as_posix()] = p.read_bytes()
    out["CMakeLists.txt"] = (tree / "CMakeLists.txt").read_bytes()
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--arm", action="store_true", help="require the ARM cross builds")
    ap.add_argument("--cc", default=None)
    args = ap.parse_args()

    hits = board_name_guards()
    if hits:
        print("FAIL board-name guards remain in firmware sources:")
        print("\n".join(hits))
        return 1
    print("PASS static guard: no kakute/matek/tmotor board-name selection in src/ or include/ (comments excluded)")

    env = dict(os.environ)
    env.setdefault("CMAKE_GENERATOR", "Ninja")
    arm = shutil.which("arm-none-eabi-gcc", path=env.get("PATH"))
    if args.arm and not arm:
        print("FAIL --arm requested but arm-none-eabi-gcc is not on PATH")
        return 1

    with tempfile.TemporaryDirectory(prefix="w3s1-new-board-") as td:
        tree = Path(td) / "bobflight-firmware"
        shutil.copytree(ROOT, tree, ignore=lambda d, names: [n for n in names if n in (".git", "__pycache__")
                                                   or (Path(d) == ROOT and n.startswith("build") and (Path(d) / n).is_dir())])
        before_src = source_digest(tree)
        boards_before = sorted(p.name for p in (ROOT / "boards").iterdir())
        synth_boards(tree / "boards")
        run([sys.executable, "scripts/board_def.py"], tree, env)
        expect = {
            "w3_test_f745": ["BOARD_GENERATED_VBAT_PIN    HAL_PIN_PACK(2u, 0u)"],
            "w3_test_f722": ["BOARD_GENERATED_FLASH_SPI 4u", "BOARD_GENERATED_BARO_I2C 2u"],
            "w3_test_f722b": ["BOARD_GENERATED_FLASH_SPI 4u", "BOARD_GENERATED_BARO_I2C 2u", "BOARD_GENERATED_BARO_SCL HAL_PIN_PACK(5u, 1u)"],
        }
        for bid, needles in expect.items():
            hdr = tree / f"{bid}.h"
            run([sys.executable, "scripts/ir_codegen.py", f"boards/{bid}.yaml", "-o", str(hdr)], tree, env)
            text = hdr.read_text()
            for needle in needles:
                assert needle in text, (bid, needle)
            host = Path(td) / f"host-{bid}"
            run(["cmake", "-S", str(tree), "-B", str(host), f"-DBOBFLIGHT_BOARD={bid}"], tree, env)
            run(["cmake", "--build", str(host), "-j", "4"], tree, env)
            # Tests that pin the shipped board catalog, or look up expected CLI
            # values by an existing board id, cannot apply to a board that is not
            # in that catalog. Everything else must pass unchanged.
            run(["ctest", "--output-on-failure", "--test-dir", str(host), "-j", "4", "-E", CATALOG_TESTS], tree, env)
            print(f"PASS {bid}: host build + ctest from boards/{bid}.yaml only")
            if arm:
                tc = "cmake/stm32f745.cmake" if bid.endswith("f745") else "cmake/stm32f722.cmake"
                cross = Path(td) / f"arm-{bid}"
                run(["cmake", "-S", str(tree), "-B", str(cross), f"-DCMAKE_TOOLCHAIN_FILE={tc}",
                     f"-DBOBFLIGHT_BOARD={bid}", "-DBOBFLIGHT_HOST_SMOKE=OFF"], tree, env)
                run(["cmake", "--build", str(cross), "-j", "4"], tree, env)
                run(["cmake", "--build", str(cross), "--target", "check_bootloader_image"], tree, env)
                # Wave 3 Step 2: the new board HEX carries its own embedded board identity stamp.
                run([sys.executable, str(tree / "scripts" / "board_identity_stamp.py"), "verify",
                     str(cross / "bobflight.hex"), "--board", bid, "--profile", "main"], tree, env)
                if bid.endswith("f745"):
                    # Same board declared sensor-only: the image must not be able to arm.
                    y = tree / "boards" / f"{bid}s.yaml"
                    t = (tree / "boards" / f"{bid}.yaml").read_text()
                    for old, new in ((f"board_id: {bid}", f"board_id: {bid}s"),
                                     ("display_name: W3 Test F745", "display_name: W3 Test F745 sensor"), ("support: development", "support: sensor-only"),
                                     ("motor_output: true", "motor_output: false")):
                        t = replace_once(t, old, new)
                    y.write_text(t)
                    sens = Path(td) / f"arm-{bid}s"
                    run(["cmake", "-G", "Ninja", "-S", str(tree), "-B", str(sens), f"-DCMAKE_TOOLCHAIN_FILE={tc}",
                         f"-DBOBFLIGHT_BOARD={bid}s", "-DBOBFLIGHT_HOST_SMOKE=OFF"], tree, env)
                    assert "BOBFLIGHT_FLIGHT_ENABLE=1" not in (sens / "build.ninja").read_text(), "sensor-only board can arm"
                    y.unlink()
                cache = (cross / "CMakeCache.txt").read_text()
                print(f"PASS {bid}: ARM cross build + HEX check ({tc}); cache ok={bool(cache)}")
        assert source_digest(tree) == before_src, "synthesized build modified firmware sources"
        assert sorted(p.name for p in (ROOT / "boards").iterdir()) == boards_before, "real boards/ changed"
    print("PASS new F722/F745 boards built with zero C edits; boards/ unchanged" + ("" if arm else " (ARM toolchain absent: host only)"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
