# C5 · ESP32-S3 infrared

For current Wi-Fi and USB firmware see [C7 setup](WIFI.md).

C6 keeps the C5 IR hardware and signal slots. Use the [C6 firmware and setup](HDMI-CEC.md) for HDMI-CEC. In the current Island app, open **Hardware → Connect via USB** and select **Infrared** if tabs appear.

The Conch records a demodulated IR frame under a device and action, saves it in flash and replays it on request. The board uses TAF Embedded for a 40×15 serial menu. You can run this menu with a serial terminal alone. The Island adds browser controls and multi-device plans. No Wi-Fi provisioning, external server, account or network connection is needed at runtime.

## Hardware

Use a spare **ESP32-S3-DevKitC-1** with the USB-to-UART connector, a USB data cable, a 3.3 V active-low demodulating IR receiver and an active-high **unmodulated** IR LED driver module with a 3.3 V logic input. Start with a 38 kHz receiver and a conventional IR remote. This firmware targets a separate board. Flashing replaces the installed application and partition table. Keep the A2 pedalboard separate.

Wire with power off. Follow the actual module pin labels and supply specifications. Use an external current-limited driver with its LED off when the control input is low or floating. Do not drive a bare high-current LED from the GPIO, feed a 5 V output into the ESP32 or use a module that adds a second carrier.

| ESP32-S3 default | Connection |
| --- | --- |
| 3V3 | 3.3 V receiver VCC |
| GPIO4 | Receiver OUT, idle high and active low |
| GPIO5 | Active-high input of the current-limited IR LED driver |
| GND | Common ground for receiver, ESP32 and driver supply |
| USB-to-UART | Host console or Web Serial at 115200 baud, 8N1 |

The output module needs its own specified supply. Aim it toward the appliance. For a different board check pin availability, then select **The Conch infrared** in `idf.py menuconfig` before rebuilding. The two GPIOs must be distinct. The pin selection permits 1–18 except 3.

## Install

Use a dedicated board with at least 2 MiB flash. Back up any existing firmware or data first. Disconnect other serial clients and verify the selected port belongs to the intended board. The software never erases an NVS partition to recover from an error.

**From a C5 build package** — Verify the included SHA256SUMS against the binary using `sha256sum` on Linux or `Get-FileHash` on Windows. With esptool 5 installed, substitute the board's port for COM7 or /dev/ttyUSB0 and run one matching command in the extracted directory. The merged image includes the bootloader, partition table and application at their intended offsets.

```sh
python -m esptool --chip esp32s3 --port COM7 write-flash 0x0 Conch-C5-ESP32S3.bin
```

```sh
python3 -m esptool --chip esp32s3 --port /dev/ttyUSB0 write-flash 0x0 Conch-C5-ESP32S3.bin
```

**From source** — Use ESP-IDF v5.5.2 in an activated IDF shell. Use the adjacent TAF checkout pinned in the [build instructions](README.md). From `The-Conch/embedded/esp32s3` run the following, replacing PORT with the board's serial port. Setting the target regenerates the local SDK configuration. No Node.js build is needed for this firmware.

```sh
idf.py set-target esp32s3
idf.py build
idf.py -p PORT flash
```

## First optical test

1. Start The Island with `node embedded/start.mjs` from the repository root. Open [localhost](http://127.0.0.1:8787/) on the USB host in a desktop browser with Web Serial. A plain LAN HTTP page on a phone cannot access this USB port. Alternatively use the serial menu below.
2. Choose **Hardware → Connect via USB**. Select the board. Connection reads the available slots and leaves simulation active.
3. Choose an action with an obvious, reversible effect such as **TV → Volume down**. Select 38 kHz unless the remote and receiver require another carrier. Choose **Learn code → Start learning**. Aim at the receiver and tap the original remote once within eight seconds. Check the saved pulse count.
4. Set the original remote aside. Aim the emitter at the TV and choose **Test send** once. Check the TV itself. A successful send only confirms that the transmitter completed the frame. This test does not update the simulated room.
5. Unplug and reconnect the board. Verify the slot is still listed and replay it once more. Start a replacement and let it time out. The earlier code should still work. **Forget** removes the selected signal after confirmation.
6. Teach every action required by a planned activity before enabling **Live IR**. For an Xbox start from standby with a soundbar the default slots are `xbox.powerOn`, `tv.powerOn`, `tv.hdmi1`, `bar.powerOn` and `tv.audioBar`. Hardware lacking a dedicated command for one of the steps may only support individual sends. Never teach a toggle as a discrete on or off command.
7. Verify the physical source, input and power states match the starting simulation. Test a learned single command first. Enable Live IR for the session. The Island checks the whole route against the board before sending. **Stop live** prevents later steps. A completed signal cannot be undone. If disconnected or interrupted, check devices manually before trying again. Physical source power-off needs fresh confirmation.

## Serial menu

Close the browser connection and open the UART at 115200 baud with a terminal that sends full lines. Enter `MENU`. End each command with Enter. The terminal displays the native TAF panel after each command.

| Input | Result |
| --- | --- |
| N / P | Move to the next or previous slot |
| 1–36 or an exact key such as `tv.volumeDown` | Jump to a slot |
| C | Cycle the learn carrier through 38, 40, 56 and 36 kHz |
| L, then Y | Listen for one frame. Press the original remote after confirming. |
| S, then Y | Send the stored frame once using its saved carrier |
| F, then Y | Delete the selected slot |
| Any other nonempty command during confirmation | Cancel the pending operation |
| EXIT | Leave the menu |

## Signal and storage limits

- The ESP32-S3 RMT receiver samples the envelope in microseconds. A demodulating receiver strips the carrier, so select the matching carrier manually. Playback uses 33% duty. Only one direction is active at a time.
- One frame contains 7–255 alternating marks and spaces, starting and ending with a mark. Each interval is 100–14,999 µs. A 15 ms idle gap ends capture. Total duration must be 4–250 ms with no more than 100 ms of marks. Rejected or timed-out captures do not replace an existing slot.
- These are raw single frames. Held-button repeats, changing toggle bits, long multi-frame appliance codes, RF and Bluetooth remotes may require other handling. The board listens only during explicit learning. There is no always-on remote interception.
- The board stores 36 device/action slots in a dedicated 64 KiB NVS partition named `conch_ir` at 0x110000. Each record has a version, carrier, pulse count, timings and checksum. Reflashing the same layout leaves that partition outside the merged image. Full-chip erase deletes every slot. A room JSON export includes neither signals nor USB permissions.
- The browser serial protocol uses newline-terminated `C5 id verb` commands with eight lowercase hex digits for the request ID. HELLO identifies the firmware, LIST returns usable slots, LEARN takes a slot and Hz, and SEND and FORGET take one slot. A reply echoes C5 and the ID with OK or ERR. Only HELLO is retried. The USB host must be trusted.
- The C4 simulation can use CEC. Live traffic uses IR only, with a 1.2 s delay after power-on and 200 ms between other steps. Device response times vary. The serial menu supports individual slots independently of the browser's rule engine.

## Reference

[ESP32-S3-DevKitC-1 hardware guide](https://docs.espressif.com/projects/esp-idf/en/v5.0/esp32s3/hw-reference/esp32s3/user-guide-devkitc-1.html) · [RMT](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/peripherals/rmt.html) · [esptool](https://docs.espressif.com/projects/esptool/en/latest/esp32s3/esptool/basic-commands.html) · [Web Serial permission](https://developer.mozilla.org/en-US/docs/Web/API/Serial/requestPort)
