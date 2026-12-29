#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
set -eu
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
orientation=$(awk '
    /^[^[:space:]#]/ { gyro = ($1 == "gyro:") }
    gyro && $1 == "orientation:" { print $2 }
' boards/matek_f722_px.yaml)
"${CC:-cc}" -std=c11 -Wall -Wextra -Werror -DBOBFLIGHT_HOST=1 -Isrc \
    tests/sensor_frame/characterize.c src/flight/attitude.c -lm -o "$tmp/characterize"
"$tmp/characterize" "$orientation"
