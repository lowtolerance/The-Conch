# C6 · Local HDMI-CEC with infrared fallback

For the current firmware use [C7 setup](WIFI.md). Build the board page with `node build.mjs` from embedded before compiling from source.

The Conch can control the TV, sound system and two playback devices from a spare ESP32-S3. The board handles CEC timing, replies and IR playback. Use The Island over local USB, or use the TAF terminal panel with no browser. No account, Internet or Wi-Fi setup is involved. The browser starts in simulation every time.

**Experimental hardware support.** The automated tests use synthetic CEC waveforms and simulated appliances. The firmware has not been qualified on a physical HDMI bus. Verify one command at a time before trying activities. C6 provides control only. It does not transport video, negotiate ARC/eARC, read EDID or discover the room automatically.

## Connect a dedicated board

Use a spare ESP32-S3-DevKitC-1 with at least 2 MiB flash, a USB data cable and a protected HDMI-CEC interface with a bidirectional, non-inverting, open-drain 3.3 V logic connection. For fallback, keep the [C5 receiver and current-limited IR emitter](INFRARED.md#hardware). Leave the A2 guitar pedal separate.

| ESP32-S3 | Interface |
| --- | --- |
| USB-to-UART | Computer, 115200 baud, 8N1 |
| GPIO6 | 3.3 V logic side of the CEC interface, open-drain input/output |
| GND | Logic ground of the interface and IR modules |
| GPIO4 | Active-low IR receiver output |
| GPIO5 | Active-high IR emitter driver input |

Wire with power disconnected. Use an interface designed for HDMI-CEC with appropriate bus biasing, ESD protection and isolation when unpowered. Follow its supply and grounding instructions. On the HDMI Type A side the adapter handles CEC on pin 13 and DDC/CEC ground on pin 17. Never connect HDMI +5 V to a GPIO, drive the CEC line high, or wire the HDMI connector directly to the board. The firmware disables the internal GPIO pulls. A USB-only CEC dongle with its own host protocol cannot substitute for the GPIO interface.

Use a CEC-capable connection to the same HDMI bus as the target equipment. Some displays isolate idle ports or require a recognized source. Enable CEC on the TV, soundbar and sources. Check whether any HDMI switch passes CEC.

## Install C6

Back up the dedicated board first. Flashing replaces the bootloader, partition table and application. The merged image ends before the existing C5 `conch_ir` partition at 0x110000 (64 KiB). Avoid a full erase. Recheck the learned slots after upgrading.

1. Extract the C6 kit. Compare the binary's SHA-256 with `SHA256SUMS` using `Get-FileHash` on Windows or `sha256sum -c SHA256SUMS` on Linux.
2. Close serial terminals. Verify the port belongs to the spare S3. Use esptool 5 and run the command for your system, replacing the example port.

Windows

```powershell
python -m esptool --chip esp32s3 --port COM7 write-flash 0x0 Conch-C6-ESP32S3.bin
```

Linux

```sh
python3 -m esptool --chip esp32s3 --port /dev/ttyUSB0 write-flash 0x0 Conch-C6-ESP32S3.bin
```

For a source build, use the [pinned TAF checkout](README.md#build-the-standalone-html-and-taf-panel) and ESP-IDF 5.5.2. In `embedded/esp32s3` run `idf.py set-target esp32s3`, optionally `idf.py menuconfig`, then `idf.py build` and `idf.py -p PORT flash`. The Conch HDMI-CEC menu lets you change GPIO6. Choose a free pin from GPIO1–18 other than GPIO3 and the IR pins. Check your module's schematic.

## Map the room

Physical paths identify HDMI connections. Logical addresses identify devices on the bus and can change after reconnecting equipment. Use the equipment's diagnostics or a CEC monitor to verify them. These examples assume three separate TV ports.

| Role | Physical path | Logical address |
| --- | --- | --- |
| TV | 0000 | 0 |
| Xbox | 1000 (HDMI 1) | 4 |
| Streamer | 2000 (HDMI 2) | 8 |
| Conch | 3000 (HDMI 3) | 14 (E) |
| Sound system | Addressed directly | 5 |

Enter four hex digits. A device behind port 2 of a switch on HDMI 1 might be 1200. Use distinct paths with zeros only at the end. The two playback addresses must differ and be 4, 8 or 11. Never assume a missing response means a device is powered off.

Opening a session polls E twice, then announces the Conch's path as a processor (type 7). This experimental Specific Use profile refuses to claim an occupied address. Do not assign the Conch the TV's address. A successful open alone cannot prove that another device is listening.

## First run in The Island

1. On the USB host, start `node embedded/start.mjs` from the repository root and open [The Island](http://127.0.0.1:8787/) in desktop Chrome or Edge. The self-contained HTML also works offline where the browser permits local Web Serial. A phone viewing the LAN page has no bridge to the computer's USB port.
2. Choose **Hardware → Connect via USB**. Select the S3. Older C5 firmware offers IR only. Use **Infrared** to [learn and test](INFRARED.md#first-optical-test) any desired backups. Start with a single volume-down step. Never teach a toggle as discrete power on or off. Starting IR learning ends an open CEC session.
3. Choose **HDMI-CEC**. Enter the actual paths and playback addresses, then **Open CEC session**. This joins the bus. Remote actions remain simulated. The browser saves the addresses locally. The board keeps learned signals in flash.
4. Select **TV → Check power**. Look for a confirmed on or off report. Check the other devices. Repeat a transitional reading after the device settles. If nothing answers, check CEC settings, bus access and the interface before enabling live commands.
5. Confirm the simulated room matches the actual source, input and sound output. Device settings control which protocols each profile allows. With the IR emitter covered, try **Enable live CEC + IR** and one reversible action. Inspect **Activity → Show route** and the appliance. For a CEC-only test, disable IR on the target profile first. A room activity may power up multiple devices.
6. To check fallback, use a device with a known learned signal and no CEC listener at its address. Enable both protocols for that profile, uncover the emitter and send one volume-down step. Verify a single change and an IR fallback entry. If an address is occupied by a different device, correct the mapping first.
7. **Stop live** prevents later steps. Open **Hardware → CEC active → End CEC** to release the bus, or disconnect from the panel. The board also releases E after five minutes without CEC commands. A stale session is detected on the next request. Check actual device states before reopening after an interruption.

## What the result means

| Result | Behavior |
| --- | --- |
| Directed ACK | The addressed device acknowledged the frame. Effects are estimates. Only a matching power report confirms on or off. |
| Broadcast | A playback address answered its poll and Set Stream Path was transmitted. Input selection remains unverified. Some devices ignore this message from a non-TV initiator. |
| IR_NACK | Neither header attempt was acknowledged. The board sent the enabled, learned backup once. |
| IR_UNSUPPORTED | The device explicitly reported an unrecognized opcode, or no source path was available for the system audio request. The board sent the enabled, learned backup once. |
| IR | A profile specifies IR only. The Island checks all required IR-only slots before starting a plan. |
| Refused, busy, timeout, ambiguous delivery or missing backup | Stop the sequence. No blind IR retry. A late data NACK or failed key release can follow an already delivered command. Inspect the completed steps before trying again. |

The board sends directed standby, Image View On for the TV, discrete power-on keys for other devices, paired key presses and releases for navigation, transport and volume, and System Audio Mode Request to address 5. Equipment support varies. A silent ACK or an ignored broadcast cannot trigger fallback. For equipment that ignores CEC, select IR only for that profile and teach the required signals. The stable `tv.hdmi1` slot must select the Xbox and `tv.hdmi2` must select the streamer even when using custom paths. Audio selection uses the TV's `tv.audioTv` and `tv.audioBar` slots.

A failed plan leaves the previous room model in place. Physical changes already made cannot be undone. Confirm power and correct the model manually before another activity.

## Terminal and local integration

Close the browser port. Open a line-oriented terminal at 115200 8N1. Type `CEC` to enter the native 40×15 TAF panel. Use one command per line.

| Input | Effect |
| --- | --- |
| `OPEN 3000 4 1000 8 2000` | Own path, Xbox address/path, streamer address/path. Replace the example values. |
| `POWER tv` | Query power. Also accepts `bar`, `xbox` and `stream`. |
| `N`, `P` or `bar.volumeDown` | Move between the 36 named signals or select one directly. |
| `I` | Cycle the source for system audio. |
| `S` or `A`, then `Y` | Send once over CEC only or allow learned fallback. Any other confirmation cancels. |
| `CLOSE`, `EXIT`, `MENU` | Release the bus, exit the panel or switch to the IR panel. |

The local serial API keeps the C5 envelope. Send one line at a time and correlate replies by the eight lowercase hex digits. The following sequence includes a real volume-down command. Omit the RUN line for read-only device checks.

```text
C5 00000001 HELLO
C5 00000002 CAPS
C5 00000003 CEC OPEN 3000 4 1000 8 2000
C5 00000004 CEC POWER tv
C5 00000005 CEC RUN bar.volumeDown xbox AUTO
C5 00000006 CEC CLOSE
```

HELLO closes any earlier session. CAPS returns `OK CEC1` on C6. A CEC reply's final status matters, including `OK INACTIVE` or `OK NACK`. RUN takes a signal, audio source (`xbox`, `stream` or `none`) and policy (`ONLY`, `AUTO` or explicit `IR`). All three require an open session. Never retry a lost RUN reply. The board owns fallback. Raw arbitrary CEC frames are outside this interface.

## Verification

Run `npm test` in `embedded` after [setup](README.md#verify). Tests cover bus timing, contention, ACK handling, full queues, address collisions, status correlation, fallback, incomplete sends, expiry and browser-to-C control. An on-device check still needs the protected adapter, a CEC monitor and actual equipment. Check the idle level and frame timing, E address polls, TV power report, one key press/release, exactly one learned fallback and pin release on close.

Protocol references include the [HDMI 1.4a CEC supplement](https://felloff.net/doc/comp/spec/HDMISpecification14a.pdf#page=230), the [Linux CEC framework](https://docs.kernel.org/driver-api/media/cec-core.html) and [CEC interface notes](https://esphome.io/components/hdmi_cec/).
