/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * BMI270 initialization configuration file (Bosch Sensortec BMI270_SensorAPI,
 * BSD-3-Clause; see bmi270_config.c for the verbatim notice and provenance).
 */
#ifndef BOBFLIGHT_BMI270_CONFIG_H
#define BOBFLIGHT_BMI270_CONFIG_H
#include <stdint.h>
#define BMI270_CONFIG_FILE_SIZE 8192u
extern const uint8_t bmi270_config_file[BMI270_CONFIG_FILE_SIZE];
#endif
