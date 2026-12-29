/* SPDX-License-Identifier: Apache-2.0 */
#include "drivers/imu_orientation.h"
#include "flight/attitude.h"
#include <math.h>
#include <stdio.h>
#include <string.h>

#if !BOBFLIGHT_HOST
#error "Native characterization only"
#endif

/* Each pair describes the same ideal pose in two different input contracts.
 * The first triple is synthetic sensor specific force. The second is the
 * down direction in aircraft FRD. Only the yaw rows have nonzero rates.
 * At 30 degrees the transverse component is 1/2 and the vertical is sqrt(3)/2.
 */
typedef struct {
    const char *name;
    float force[3], down[3], yaw_rate;
    float reference[3], observed[3];
} sample_t;

static const float tolerance = 0.03f;
#define C30 0.866025404f
static const sample_t samples[] = {
    {"left bank",  {0, .5f,-C30}, {0,-.5f,C30},  0, {-30,0,0}, {-30,0,0}},
    {"right bank", {0,-.5f,-C30}, {0, .5f,C30},  0, { 30,0,0}, { 30,0,0}},
    {"nose down",  {-.5f,0,-C30}, {.5f,0,C30},   0, {0,-30,0}, {0, 30,0}},
    {"nose up",    { .5f,0,-C30}, {-.5f,0,C30},  0, {0, 30,0}, {0,-30,0}},
    {"CCW above",  {0,0,-1},      {0,0,1},     -30, {0,0,-30}, {0,0, 30}},
    {"CW above",   {0,0,-1},      {0,0,1},      30, {0,0, 30}, {0,0,-30}},
};

static bool measure(const float rate[3], const float observation[3], float result[3])
{
    attitude_init();
    for (unsigned i = 0; i < 1000; ++i) {
        if (!attitude_update(rate, observation, .001f)) return false;
    }
    memcpy(result, attitude_degrees(), 3 * sizeof(float));
    return attitude_ready();
}

static bool near3(const float a[3], const float b[3])
{
    for (unsigned axis = 0; axis < 3; ++axis) {
        if (!isfinite(a[axis]) || fabsf(a[axis] - b[axis]) > tolerance) return false;
    }
    return true;
}

int main(int argc, char **argv)
{
    imu_orientation_t factory;
    if (argc != 2 || !imu_orientation_parse(argv[1], &factory) || factory != IMU_CW180_FLIP) {
        fputs("Unexpected factory orientation. Review the fixture assumptions.\n", stderr);
        return 1;
    }

    unsigned differences = 0;
    for (unsigned i = 0; i < sizeof samples / sizeof samples[0]; ++i) {
        const sample_t *s = &samples[i];
        float rate[3] = {0, 0, s->yaw_rate}, force[3], control[3], aligned[3];
        memcpy(force, s->force, sizeof force);
        if (!measure(rate, s->down, control) ||
            !imu_orientation_apply(factory, rate) ||
            !imu_orientation_apply(factory, force) ||
            !measure(rate, force, aligned)) {
            fprintf(stderr, "%s failed to produce a valid observation\n", s->name);
            return 1;
        }
        bool differs = !near3(aligned, s->reference);
        differences += differs;
        printf("%-11s FRD [%6.2f %6.2f %6.2f]  factory [%6.2f %6.2f %6.2f]  %s\n",
               s->name, control[0], control[1], control[2], aligned[0], aligned[1],
               aligned[2], differs ? "DISAGREES" : "agrees");
        if (!near3(control, s->reference) || !near3(aligned, s->observed)) {
            fputs("Reference or baseline changed. Review the frame contract.\n", stderr);
            return 1;
        }
    }
    printf("Characterization only. %u disagreements with the conditional FRD reference.\n",
           differences);
    return differences == 4 ? 0 : 1;
}
