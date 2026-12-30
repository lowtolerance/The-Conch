# The Conch on TAF Embedded

[C7 phone setup](WIFI.md) covers the private network hosted by the S3 and automatic HDMI device discovery. Run the HTML build before compiling the firmware.

The Island starts in local simulation mode. Use an existing phone or computer. The default room contains a TV, soundbar, Xbox on HDMI 1 and streamer on HDMI 2. Simulation needs no hardware. [C5 infrared setup](INFRARED.md) adds real signal capture and replay over USB. [C6 HDMI-CEC](HDMI-CEC.md) adds a wired CEC controller with learned IR fallback. All modes work without accounts, telemetry or cloud services.

## Try it

From the repository root with Node 24, run `node embedded/start.mjs`. Open [The Island](http://127.0.0.1:8787/). No package installation is needed to run the browser app. Leave the historical root package and services alone.

For a phone on the same trusted network, start with `node embedded/start.mjs --lan` and open the computer's LAN address on port 8787. This opts into unauthenticated HTTP on all IPv4 interfaces. Only static UI files are served. Use Ctrl+C to stop. Each browser origin keeps its own room in local storage. A phone and computer do not share live state.

1. Select **Xbox**. Expand **Show route** under Activity to see power, input and audio commands. Select Xbox again to see the redundant sends suppressed.
2. Choose **Movie night** to switch to HDMI 2 and start playback. The previous source goes to standby. Try the D-pad, Play or Pause. Arrow keys and +/- also work.
3. In **Settings**, switch audio to the TV and disable HDMI-CEC. Press Volume up and inspect the infrared route. Device settings also let you rename a device, select its protocols and simulate power feedback.
4. With CEC disabled, select a different source. **Source** power refuses to toggle an estimated or unknown source. Confirm it is on in device settings and retry. **All off** uses discrete standby.
5. Choose **Learn**, press a virtual key, assign an action and save. Press it, reload and try it again. Edit or delete a binding with its pencil. Settings can restore the default room. Activity keeps the latest 25 events in memory until reload.
6. **Export TAF panel** downloads a validated room snapshot as JSON. Keep private snapshots outside version control.
7. For physical control, choose **Hardware → Connect via USB** on this computer. A C5 board offers [infrared](INFRARED.md). With C6 firmware and a protected CEC interface, follow the [HDMI-CEC guide](HDMI-CEC.md) to configure addresses and check power. The browser never opens a port or starts live control automatically.

## Build the standalone HTML and TAF panel

Use a separate adjacent checkout of [TAF Embedded E17](https://github.com/lowtolerance/TAF/commit/ba2eb3e066d52212554b71e67624da2e2b92183f). From a directory containing this repository as `The-Conch`, run the following commands once. The checkout is detached and the compiler builds into the Conch directory.

```sh
git clone --branch experimental/taf-embedded --single-branch https://github.com/lowtolerance/TAF.git TAF
git -C TAF checkout --detach ba2eb3e066d52212554b71e67624da2e2b92183f
npm --prefix TAF ci --ignore-scripts --no-audit --no-fund
cd The-Conch/embedded
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run panel
```

To start the panel with a saved room, replace the build command with `npm run build -- /path/to/conch-room.json`. Rebuilding is local after setup. Generated files live in the ignored `out/` directory.

| File | Purpose |
| --- | --- |
| The-Island.html | Self-contained browser app. Open directly offline. Starts with defaults and uses the opening browser's storage, which may be unavailable for local files. |
| island.jsx | Portable JSX specialized for the selected room by replaying the router over reachable states. |
| island.mjs | TAF desktop program used by `npm run panel`. |
| portable_apps.h | Native C registry for the TAF Embedded launcher, tested in an isolated build of the Studio harness. |

Use a terminal at least 40 columns by 15 rows. Up/down moves focus. The first three rows have left, Enter and right shortcuts in that order. On any of the eight key rows, left/right changes the binding and Enter sends it. Escape or Q exits. For compactness the panel uses fixed device aliases and H1/H2 for the HDMI inputs. On-panel edits last until exit. Rebuild from a browser export to change defaults. The HTML never includes the exported room.

## Design and scope

| Stage | Code | Responsibility |
| --- | --- | --- |
| C1 | `start.mjs`, `build.mjs` | Isolated local app, static server and reproducible build. No dependencies on the legacy services. |
| C2 · The Ocean | `src/ocean.mjs` | Local profiles, capabilities, universal actions, versioned validation and virtual button mappings. |
| C3 · The Conch | `src/conch.mjs` | Atomic planning and simulation. Prefer CEC where available, otherwise try IR. A missing route cancels the plan. A learned button resolves its targets against current room state on each press. |
| C4 · The Island | `public/`, `panel/` | Responsive browser editor and TAF Embedded panel. Both consume the same room schema and command semantics. |
| C5 · Infrared | `src/infrared.mjs`, `esp32s3/` | ESP-IDF firmware for raw RMT learning, nonvolatile slots, playback, native TAF control and an optional Web Serial bridge. |
| C6 · HDMI-CEC | `src/cec.mjs`, `esp32s3/main/cec_*` | ESP32-S3 open-drain bus driver, message handling, device power reports, native panel and per-step IR fallback. |
| C7 · Wi-Fi | `esp32s3/main/local_wifi.c`, `src/infrared.mjs` | Private access point, board-hosted phone UI, sequenced local requests and CEC physical address discovery. |

Power has a per-device confidence level. The simulator models CEC as confirmed, infrared as estimated and missing observations as unknown. Live IR uses learned signals exclusively. Live CEC + IR estimates the effects of sends and uses matching on/off reports to confirm power. The board decides whether a fallback is safe. Check the Activity log after a partial sequence. Hardware control stays on the USB host.

The panel generator compiles the finite set of source, power, transport and routing transitions for one validated room. Volume and mute remain separate registers. The ESP32-S3 target uses the same generated JSX as desktop TAF and requires no JavaScript runtime or local server. That C4 simulation build produces a native header. The separate C6 board build links the native TAF infrared and HDMI-CEC menus directly.

## Verify

Use `npm test` in this directory after setup. The native tests need a C11 compiler (`cc` on Linux, MinGW `gcc` on Windows or override `CC`). Browser tests use installed Chrome by default. Set `CHROME_PATH` to a Chromium executable or `WEBKIT_PATH` to a Playwright WebKit executable to override. The tests compare complete 40×15 color cell frames from the ESP32-S3 native simulator with TAF desktop captures, exercise the room model, verify the static server and drive both served and offline browser interfaces. C6 also tests the wire engine against synthesized waveforms and connects the browser to the C firmware service with simulated devices on the hardware side.

The workflow runs on pushes affecting this experiment on `experimental/conch-embedded` in a public repository, using the standard Windows and Ubuntu runners. It also compiles the ESP32-S3 image with ESP-IDF 5.5.2. It has read-only repository permissions and no deployment step.
