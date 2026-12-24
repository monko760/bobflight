/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * N11 host-only deterministic 6-DOF quad-X rigid-body plant for the closed-loop
 * flight simulator. Never compiled into STM32 images (host test targets only).
 *
 * Conventions follow the real BobFlight firmware:
 *  - body frame x forward, y right, z down (src/flight/attitude.c);
 *  - quaternion q = (w, x, y, z) rotates body vectors into earth (NED-like, z down);
 *  - gyro_dps[3] = body angular rates in deg/s, positive = right-hand about the
 *    body axes (attitude.c integrates q = q * dq(gyro));
 *  - accel_g[3] = body specific force in g as attitude.c expects it: at rest
 *    level it reads (0, 0, +1);
 *  - motor[4] = mixer order M1 rear-right, M2 front-right, M3 rear-left,
 *    M4 front-left (src/flight/mixer.c), command in [0, 1]. With the mixer
 *    signs (+roll banks right, +pitch mixer output raises the rear motors,
 *    +yaw on M2/M3) a closed loop is stable only with the geometry below; the
 *    simulator checks this by flying.
 */
#ifndef BOBFLIGHT_SIM_PLANT_H
#define BOBFLIGHT_SIM_PLANT_H

#ifdef __cplusplus
extern "C" {
#endif

#define SIM_PLANT_DT (1.0f / 4000.0f)

typedef struct {
    float mass_kg;
    float arm_m;          /* centre-to-motor distance */
    float inertia[3];     /* Ixx, Iyy, Izz (kg m^2) */
    float thrust_max_n;   /* per motor at command 1 (thrust ~ command^2) */
    float motor_tau_s;    /* first-order motor/ESC lag */
    float yaw_torque_per_n; /* reaction torque per unit thrust (m), props-out */
    float ang_damping[3]; /* linear rotational drag (N m s) */
    float lin_drag;       /* linear translational drag (1/s) */
} sim_plant_params_t;

typedef struct {
    float q[4];           /* w x y z, body -> earth */
    float omega[3];       /* body rates rad/s */
    float vel[3];         /* earth velocity m/s (z down) */
    float pos[3];         /* earth position m (z down); altitude = -pos[2] */
    float motor[4];       /* lagged motor command [0, 1] */
    float ext_torque_nm[3];
    sim_plant_params_t p;
} sim_plant_t;

void sim_plant_default_params(sim_plant_params_t *p);
/* Level, at rest, altitude start_alt_m, motors stopped. */
void sim_plant_reset(sim_plant_t *s, const sim_plant_params_t *p, float start_alt_m);
/* Set the true attitude (deg) keeping the rest of the state. */
void sim_plant_set_attitude_deg(sim_plant_t *s, float roll_deg, float pitch_deg, float yaw_deg);
/* Advance one fixed 4 kHz step (RK4) with mixer outputs motor_cmd[4] in [0, 1]. */
void sim_plant_step(sim_plant_t *s, const float motor_cmd[4], float dt);

void sim_plant_gyro_dps(const sim_plant_t *s, float gyro_dps[3]);
void sim_plant_accel_g(const sim_plant_t *s, float accel_g[3]);
/* Euler angles in degrees, same extraction as attitude.c. */
void sim_plant_euler_deg(const sim_plant_t *s, float euler_deg[3]);
/* Total rotation angle (deg) between the current attitude and level, [0, 180]. */
float sim_plant_tilt_deg(const sim_plant_t *s);
float sim_plant_altitude_m(const sim_plant_t *s);

#ifdef __cplusplus
}
#endif

#endif /* BOBFLIGHT_SIM_PLANT_H */
