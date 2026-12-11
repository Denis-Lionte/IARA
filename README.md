# PHANTOM FIX (v1.1) — AR GPS Telemetry & Anti-Spoofing HUD

A mobile-first WebAR prototype built with **Vite**, **Vanilla JavaScript (ES Modules)**, **Three.js**, and **locar.js** to visualize smartphone GPS drift, heading jitter, and real-time **$\chi^2$ Innovation-Gated** spoof/multipath rejection.

## Methodology Overview

1. **Local ENU Tangent-Plane Projection (`src/geo.js`)**:
   - Locks the first valid fix (or a user-triggered **Re-Anchor**) as `(0, 0)` and projects incoming `(lat, lon)` updates into local East-North meters `(x, z)` using $R = 6,378,137\text{ m}$.
2. **Simple Moving Average (`MovingAverage2D` in `src/filters.js`)**:
   - Sliding-window arithmetic mean (`N = 2..20`, default `5`) used as a baseline smoother.
3. **Adaptive 2D Kalman Filter with $\chi^2$ Innovation Gating (`KalmanFilter2D` in `src/filters.js`)**:
   - Accuracy-weighted measurement variance $R = \max(1, \text{accuracy})^2$ and tunable process noise $Q$.
   - Computes the 2-DOF normalized innovation squared (Mahalanobis $d^2 = \frac{y_x^2}{S_x} + \frac{y_z^2}{S_z}$). Fixes exceeding the $\chi^2$ threshold (default `9.21`, 99% confidence) are rejected and visualized as phantom spikes, with consecutive-reject deadlock recovery (`maxConsecutiveRejects = 6`).
4. **3D AR Telemetry & Tactical Radar (`src/arScene.js`, `src/minimap.js`, `src/audio.js`)**:
   - Renders a True Anchor beacon 20m North `(0, 0, -20)`, pre-allocated 60-sample fading 3D trail ribbons, a Raw-to-Kalman dashed tension tether, a breathing Kalman uncertainty halo ($\sigma_P = \sqrt{P_x + P_z}$), and 2.2s rejection shockwaves/fracture lines, paired with a sweeping 2D radar mini-map and optional procedural Web Audio cues.

---

## Setup & Build

```bash
npm install
npm run dev
npm run build
```

## Mobile HTTPS Testing & Deployment

Mobile browsers require **HTTPS** for `navigator.geolocation`, `getUserMedia`, and `DeviceOrientationEvent`:
- **Cloudflare Tunnel**: `npm run dev -- --host` then `cloudflared tunnel --url http://localhost:5173`
- **GitHub Pages**: Push to `main` to trigger `.github/workflows/deploy.yml` (`https://denis-lionte.github.io/IARA/`).

## Known Limitations

- **Stationary Ground-Truth Assumption**: Drift, RMSE, and Stability Gain % assume a stationary receiver at `(0, 0)`.
- **Indoor Magnetometer Interference**: Nearby steel and electronics distort `DeviceOrientationEvent` headings indoors.
- **Constant-Position Kalman Model**: Models `(x, z)` without velocity state `(vx, vz)`; consecutive-reject deadlock recovery (`6` ticks) handles real movement.
