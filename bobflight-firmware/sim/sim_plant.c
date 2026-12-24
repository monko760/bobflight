/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N11 host-only deterministic 6-DOF quad-X plant. Fixed-step RK4 at 4 kHz.
 * Pure dynamics: no wall clock, no random numbers.
 */
#include "sim/sim_plant.h"
#include <math.h>
#include <string.h>
#include <stdbool.h>

#define SIM_G 9.80665f
#define SIM_DEG 57.29577951f
#define SIM_RAD 0.01745329252f

/* Motor geometry in the body frame (x fwd, y right), mixer order. */
static const float k_mx[4] = {-1.f, +1.f, -1.f, +1.f}; /* rear, front, rear, front */
static const float k_my[4] = {+1.f, +1.f, -1.f, -1.f}; /* right, right, left, left */
/* Prop reaction sign about plant +z (down). M2/M3 give + firmware yaw (z up). */
static const float k_myaw[4] = {+1.f, -1.f, -1.f, +1.f};

void sim_plant_default_params(sim_plant_params_t *p)
{
    p->mass_kg = 0.65f;
    p->arm_m = 0.11f;
    p->inertia[0] = 0.0032f;
    p->inertia[1] = 0.0035f;
    p->inertia[2] = 0.0058f;
    p->thrust_max_n = 5.5f;
    p->motor_tau_s = 0.020f;
    p->yaw_torque_per_n = 0.016f;
    p->ang_damping[0] = 0.0006f;
    p->ang_damping[1] = 0.0006f;
    p->ang_damping[2] = 0.0012f;
    p->lin_drag = 10.f;   /* Test value, not a real quad: free-fall terminal speed is only ~0.98 m/s. It keeps
                            * the accelerometer near gravity; Angle hold at real drag is not covered here. */
}

static void q_normalize(float q[4])
{
    const float n = sqrtf(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if (!(n > 1e-9f) || !isfinite(n)) { q[0] = 1.f; q[1] = q[2] = q[3] = 0.f; return; }
    for (int i = 0; i < 4; i++) q[i] /= n;
}

/* Rotate a body vector into the earth frame with q (body -> earth). */
static void q_rotate(const float q[4], const float v[3], float out[3])
{
    const float w = q[0], x = q[1], y = q[2], z = q[3];
    out[0] = (1.f - 2.f * (y * y + z * z)) * v[0] + 2.f * (x * y - w * z) * v[1] + 2.f * (x * z + w * y) * v[2];
    out[1] = 2.f * (x * y + w * z) * v[0] + (1.f - 2.f * (x * x + z * z)) * v[1] + 2.f * (y * z - w * x) * v[2];
    out[2] = 2.f * (x * z - w * y) * v[0] + 2.f * (y * z + w * x) * v[1] + (1.f - 2.f * (x * x + y * y)) * v[2];
}

/* Rotate an earth vector into the body frame (transpose). */
static void q_rotate_inv(const float q[4], const float v[3], float out[3])
{
    const float qi[4] = {q[0], -q[1], -q[2], -q[3]};
    q_rotate(qi, v, out);
}

void sim_plant_reset(sim_plant_t *s, const sim_plant_params_t *p, float start_alt_m)
{
    memset(s, 0, sizeof(*s));
    s->p = *p;
    s->q[0] = 1.f;
    s->pos[2] = -start_alt_m;
}

void sim_plant_set_attitude_deg(sim_plant_t *s, float roll_deg, float pitch_deg, float yaw_deg)
{
    const float r = roll_deg * SIM_RAD, p = pitch_deg * SIM_RAD, y = yaw_deg * SIM_RAD;
    const float cr = cosf(r * .5f), sr = sinf(r * .5f), cp = cosf(p * .5f), sp = sinf(p * .5f);
    const float cy = cosf(y * .5f), sy = sinf(y * .5f);
    s->q[0] = cr * cp * cy + sr * sp * sy;
    s->q[1] = sr * cp * cy - cr * sp * sy;
    s->q[2] = cr * sp * cy + sr * cp * sy;
    s->q[3] = cr * cp * sy - sr * sp * cy;
    q_normalize(s->q);
}

/* Continuous state used by RK4 (motors are integrated separately, exactly). */
typedef struct { float q[4]; float w[3]; float v[3]; float x[3]; } dyn_t;

static void deriv(const sim_plant_t *s, const dyn_t *d, const float thrust[4], dyn_t *o)
{
    const sim_plant_params_t *p = &s->p;
    const float a = p->arm_m * 0.70710678f;
    float tq[3], tsum;
    tq[0] = s->ext_torque_nm[0];
    tq[1] = s->ext_torque_nm[1];
    tq[2] = s->ext_torque_nm[2];
    tsum = 0.f;
    for (int i = 0; i < 4; i++) {
        const float rx = k_mx[i] * a, ry = k_my[i] * a, t = thrust[i];
        /* tau = r x F, F = (0, 0, -t): tau_x = ry * (-t) * -1? Compute explicitly:
         * tau_x = ry*Fz - rz*Fy = ry * (-t)
         * tau_y = rz*Fx - rx*Fz = -rx * (-t) = rx * t
         * tau_z = reaction torque */
        tq[0] += -ry * t;
        tq[1] += rx * t;
        tq[2] += k_myaw[i] * p->yaw_torque_per_n * t;
        tsum += t;
    }
    for (int i = 0; i < 3; i++) tq[i] -= p->ang_damping[i] * d->w[i];
    /* Euler rigid body: I w' = tau - w x I w */
    const float iw[3] = {p->inertia[0] * d->w[0], p->inertia[1] * d->w[1], p->inertia[2] * d->w[2]};
    o->w[0] = (tq[0] - (d->w[1] * iw[2] - d->w[2] * iw[1])) / p->inertia[0];
    o->w[1] = (tq[1] - (d->w[2] * iw[0] - d->w[0] * iw[2])) / p->inertia[1];
    o->w[2] = (tq[2] - (d->w[0] * iw[1] - d->w[1] * iw[0])) / p->inertia[2];
    /* q' = 0.5 q * (0, w) */
    const float qw = d->q[0], qx = d->q[1], qy = d->q[2], qz = d->q[3];
    o->q[0] = 0.5f * (-qx * d->w[0] - qy * d->w[1] - qz * d->w[2]);
    o->q[1] = 0.5f * (qw * d->w[0] + qy * d->w[2] - qz * d->w[1]);
    o->q[2] = 0.5f * (qw * d->w[1] - qx * d->w[2] + qz * d->w[0]);
    o->q[3] = 0.5f * (qw * d->w[2] + qx * d->w[1] - qy * d->w[0]);
    /* Translation: thrust along body -z, gravity +z earth, linear drag. */
    const float fb[3] = {0.f, 0.f, -tsum};
    float fe[3];
    q_rotate(d->q, fb, fe);
    for (int i = 0; i < 3; i++) o->v[i] = fe[i] / p->mass_kg - p->lin_drag * d->v[i];
    o->v[2] += SIM_G;
    for (int i = 0; i < 3; i++) o->x[i] = d->v[i];
}

static void dyn_add(const dyn_t *a, const dyn_t *k, float h, dyn_t *o)
{
    for (int i = 0; i < 4; i++) o->q[i] = a->q[i] + h * k->q[i];
    for (int i = 0; i < 3; i++) { o->w[i] = a->w[i] + h * k->w[i]; o->v[i] = a->v[i] + h * k->v[i]; o->x[i] = a->x[i] + h * k->x[i]; }
}

void sim_plant_step(sim_plant_t *s, const float motor_cmd[4], float dt)
{
    float t0[4], t1[4], tm[4];
    const float alpha = 1.f - expf(-dt / s->p.motor_tau_s);
    for (int i = 0; i < 4; i++) {
        float c = motor_cmd ? motor_cmd[i] : 0.f;
        if (!isfinite(c)) c = 0.f;
        if (c < 0.f) c = 0.f;
        if (c > 1.f) c = 1.f;
        const float m0 = s->motor[i];
        /* Exact first-order lag; thrust ~ command^2 (props). */
        const float m1 = m0 + (c - m0) * alpha;
        t0[i] = s->p.thrust_max_n * m0 * m0;
        t1[i] = s->p.thrust_max_n * m1 * m1;
        tm[i] = 0.5f * (t0[i] + t1[i]);
        s->motor[i] = m1;
    }
    dyn_t y, k1, k2, k3, k4, tmp;
    memcpy(y.q, s->q, sizeof(y.q));
    memcpy(y.w, s->omega, sizeof(y.w));
    memcpy(y.v, s->vel, sizeof(y.v));
    memcpy(y.x, s->pos, sizeof(y.x));
    deriv(s, &y, t0, &k1);
    dyn_add(&y, &k1, 0.5f * dt, &tmp); deriv(s, &tmp, tm, &k2);
    dyn_add(&y, &k2, 0.5f * dt, &tmp); deriv(s, &tmp, tm, &k3);
    dyn_add(&y, &k3, dt, &tmp); deriv(s, &tmp, t1, &k4);
    for (int i = 0; i < 4; i++)
        s->q[i] = y.q[i] + dt / 6.f * (k1.q[i] + 2.f * k2.q[i] + 2.f * k3.q[i] + k4.q[i]);
    for (int i = 0; i < 3; i++) {
        s->omega[i] = y.w[i] + dt / 6.f * (k1.w[i] + 2.f * k2.w[i] + 2.f * k3.w[i] + k4.w[i]);
        s->vel[i] = y.v[i] + dt / 6.f * (k1.v[i] + 2.f * k2.v[i] + 2.f * k3.v[i] + k4.v[i]);
        s->pos[i] = y.x[i] + dt / 6.f * (k1.x[i] + 2.f * k2.x[i] + 2.f * k3.x[i] + k4.x[i]);
    }
    q_normalize(s->q);
    /* Ground plane: altitude >= 0. */
    if (s->pos[2] > 0.f) {
        s->pos[2] = 0.f;
        if (s->vel[2] > 0.f) s->vel[2] = 0.f;
    }
}

void sim_plant_gyro_dps(const sim_plant_t *s, float g[3])
{
    /* Plant frame (z down) -> firmware sensor frame (x fwd, y left, z up). */
    g[0] = s->omega[0] * SIM_DEG;
    g[1] = -s->omega[1] * SIM_DEG;
    g[2] = -s->omega[2] * SIM_DEG;
}

void sim_plant_accel_g(const sim_plant_t *s, float acc[3])
{
    /* Accelerometer = specific force (non-gravitational acceleration).
     * Free flight: thrust (body -z) and linear drag. Supported on the ground
     * (not climbing): the normal force balances gravity, so the reading is the
     * body "down" direction. Reported as -f/g so a level craft at rest reads
     * (0, 0, +1), exactly what attitude.c seeds and corrects from. */
    const bool supported = s->pos[2] >= 0.f && s->vel[2] >= 0.f;
    float tsum = 0.f;
    for (int i = 0; i < 4; i++) tsum += s->p.thrust_max_n * s->motor[i] * s->motor[i];
    if (supported && tsum <= s->p.mass_kg * SIM_G) {
        const float down[3] = {0.f, 0.f, 1.f};
        q_rotate_inv(s->q, down, acc);
        acc[0] = -acc[0];
        return;
    }
    const float fb[3] = {0.f, 0.f, -tsum};
    float fe[3], f[3];
    q_rotate(s->q, fb, fe);
    for (int i = 0; i < 3; i++) fe[i] = fe[i] / s->p.mass_kg - s->p.lin_drag * s->vel[i];
    q_rotate_inv(s->q, fe, f);
    acc[0] = f[0] / SIM_G;
    acc[1] = -f[1] / SIM_G;
    acc[2] = -f[2] / SIM_G;
}

void sim_plant_euler_deg(const sim_plant_t *s, float e[3])
{
    const float w = s->q[0], x = s->q[1], y = s->q[2], z = s->q[3];
    float sp = 2.f * (w * y - z * x);
    if (sp > 1.f) sp = 1.f;
    if (sp < -1.f) sp = -1.f;
    e[0] = atan2f(2.f * (w * x + y * z), 1.f - 2.f * (x * x + y * y)) * SIM_DEG;
    e[1] = -asinf(sp) * SIM_DEG;
    e[2] = -atan2f(2.f * (w * z + x * y), 1.f - 2.f * (y * y + z * z)) * SIM_DEG;
}

float sim_plant_tilt_deg(const sim_plant_t *s)
{
    float c = fabsf(s->q[0]);
    if (c > 1.f) c = 1.f;
    return 2.f * acosf(c) * SIM_DEG;
}

float sim_plant_altitude_m(const sim_plant_t *s) { return -s->pos[2]; }
