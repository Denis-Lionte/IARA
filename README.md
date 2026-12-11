# GPS Drift & Smoothing Visualizer

A mobile-first WebAR prototype built with **Vite**, **Vanilla JavaScript (ES Modules)**, **Three.js**, and **locar.js** to evaluate smartphone GPS drift and compass heading jitter in location-based Augmented Reality.

## Methodology Overview

1. **Local Tangent-Plane Projection (`src/geo.js`)**:
   - Locks the first valid GPS fix (or a user-triggered **Set Origin**) as `(0, 0)`.
   - Projects incoming `(lat, lon)` coordinates into local East-North meter offsets `(x, z)` using `R = 6,378,137 m`, avoiding floating-point precision loss in filter updates.
2. **Simple Moving Average (`MovingAverage2D` in `src/filters.js`)**:
   - Computes the arithmetic mean over a configurable sliding window (`N = 2..20`, default `5`) in local meters.
   - Smooths high-frequency jitter but lags behind step changes and is pulled by large multipath spikes.
3. **Accuracy-Weighted 2D Kalman Filter (`KalmanFilter2D` in `src/filters.js`)**:
   - Uses a diagonal-covariance constant-position model with tunable process noise `Q` (`0.05..5.0 m^2`, default `0.5`).
   - Dynamically computes measurement variance `R = max(1, accuracy)^2` from the device's reported `coords.accuracy`, automatically down-weighting low-accuracy multipath spikes.
4. **Circular Heading Smoothing (`CircularEMA` in `src/filters.js`)**:
   - Applies an Exponential Moving Average (`alpha = 0.2`) to `sin(theta)` and `cos(theta)` independently and recovers the smoothed heading via `atan2`, eliminating the `359° -> 0°` wraparound discontinuity.
5. **Simultaneous AR & 2D Mini-Map Visualization (`src/arScene.js`, `src/minimap.js`)**:
   - Anchors a virtual reference target **20 meters North** of the origin `(0, 0, -20)` and renders all three estimators (`RAW` red octahedron, `SMA` amber sphere, `KALMAN` green beacon) showing their apparent offset around the anchor, plus a live `coords.accuracy` ring and a 100-sample 2D radar scatter plot.

---

## Setup & Build Commands

```bash
# Install dependencies
npm install

# Start local development server
npm run dev

# Build production bundle into dist/
npm run build
```

---

## Testing on a Real Phone over HTTPS

Mobile browsers (iOS Safari and Android Chrome) **require HTTPS** for `navigator.geolocation`, `getUserMedia` (camera), and `DeviceOrientationEvent`:

1. **Cloudflare Tunnel (quickest)**:
   ```bash
   npm run dev -- --host
   cloudflared tunnel --url http://localhost:5173
   ```
   Open the generated `https://*.trycloudflare.com` URL on your phone.
2. **ngrok**:
   ```bash
   npm run dev -- --host
   ngrok http 5173
   ```
3. **Static Deployment (GitHub Pages / Vercel)**:
   - **GitHub Pages**: Push to `main` with the included `.github/workflows/deploy.yml` (uses `base: './'` in `vite.config.js`).
   - **Vercel**: Connect the repository or run `npx vercel --prod` (build command: `npm run build`, output directory: `dist`).

---

## Known Limitations

- **Stationary Ground-Truth Assumption**: Drift and RMSE metrics are computed relative to the fixed `(0, 0)` origin, assuming the user remains stationary during a drift-evaluation trial.
- **Indoor Magnetometer Interference**: Smartphones indoors experience magnetic distortion from steel structures and electronics, which affects `DeviceOrientationEvent` heading readings.
- **Constant-Position Kalman Model**: The 2D Kalman filter models position `(x, z)` without a velocity state `(vx, vz)`, prioritizing stationary/low-speed drift rejection over high-speed lag compensation.
