# C7 · Phone control and HDMI discovery

C7 serves The Island directly from the ESP32-S3. A dedicated, single-phone WPA2 network keeps commands local. No router, Internet connection, phone app or home Wi-Fi password is needed. The phone may lose Internet access while connected. There is no home LAN mode, IP device scan or cloud relay. Device discovery uses the HDMI-CEC wire.

## Set up once over USB

1. Use the [dedicated C6 board and protected interface](HDMI-CEC.md#connect-a-dedicated-board) with the same GPIO4/5 IR hardware and GPIO6 CEC interface. Do not connect HDMI pins directly to the S3. Keep the A2 guitar pedal separate.
2. Back up the board. Extract the kit and compare the image hash with SHA256SUMS. Use esptool 5 with the correct USB-to-UART port. Flashing replaces the bootloader, partition table and application. Avoid a full erase to preserve the C5/C6 learned slots.
3. Run one command for your OS, replacing the sample port.

Windows

```powershell
python -m esptool --chip esp32s3 --port COM7 write-flash 0x0 Conch-C7-ESP32S3.bin
```

Linux

```sh
python3 -m esptool --chip esp32s3 --port /dev/ttyUSB0 write-flash 0x0 Conch-C7-ESP32S3.bin
```

4. Open a serial terminal at 115200 baud, 8N1. Enter `WIFI ON`. Save the displayed Conch network name and generated 24-character password privately. The board remembers this choice across power cycles. Wi-Fi starts disabled on an unconfigured board.
5. Close the terminal. You can now power the board from a suitable USB supply. Type `WIFI` over USB to show the current settings again. Use `WIFI OFF` to stop the network and clear its saved key. Enabling again generates a new one. Forget the old network on your phone when rotating the key.

## Use your phone

1. Join the displayed Conch network and stay connected if prompted about missing Internet. Open **http://192.168.4.1/** in Safari or Chrome. Bookmark it. Use the page served by the board for phone control. The separate downloadable HTML supports simulation and desktop USB.
2. Select **Hardware → Connect via Wi-Fi**. Connecting takes over from the previous session. Live control is initially off. Only one phone can join at once. The room model and button mappings live in that browser, while IR signals live on the board. Recheck the room when switching boards or browsers.
3. Use **Infrared** to [teach and test backups](INFRARED.md#first-optical-test) before opening CEC. For IR-only use, enable live IR. For HDMI discovery, open **HDMI-CEC**. Enter the Conch's actual physical path. The example 3000 means HDMI 3. Keep distinct provisional playback paths until discovery. Select **Open CEC session → Discover devices**.
4. The board asks the TV (0), audio system (5) and playback devices (4, 8, 11) for their physical addresses. Only a matching broadcast report supplies a path. A device that acknowledges without a valid report appears with an unknown path. Sleeping or CEC-disabled equipment may be absent. No scan request changes power or input.
5. Compare the paths with your HDMI ports. Select **End CEC** to assign discovered playback devices to Xbox and streamer. The pickers fill in both path and logical address. Leave unused profiles on distinct unoccupied values. Verify the assignments, then reopen the session. CEC cannot reliably distinguish a console from a streamer by device type. The board's own port still needs manual configuration.
6. Select **Check power** before enabling **live CEC + IR**. Verify one reversible action and inspect **Activity → Show route**. See [delivery and IR fallback rules](HDMI-CEC.md#what-the-result-means). Stop live before leaving the page. End CEC to release the bus. A five-minute CEC idle timeout also releases it.
7. If Wi-Fi drops during a send, verify the appliance before reconnecting. A command can arrive even when its reply is lost. The app stops on a failed request and never resends it automatically. An earlier completed action cannot be undone.

## Access and limitations

Treat the Wi-Fi key as control permission. Anyone who has it and can join the network can start a new session, operate equipment and change learned signals. HTTP runs only on this dedicated network, without TLS. Keep the serial port and stored credentials private. The app uses a per-session token and increasing request numbers. A new pairing invalidates the previous token. USB control commands also take priority. No credentials are included in exported room files. Live permission and session keys are never saved in browser storage.

The board limits discovery to the five supported logical addresses. It does not read EDID, guess vendor identities or discover IR-only devices. USB remains available with the network off. For a serial-only discovery check, open the [CEC menu](HDMI-CEC.md#terminal-and-local-integration) and use `PROBE 4` after OPEN. C6 firmware supports manual addresses only.

## Build and verify

Follow [the pinned TAF setup](README.md#build-the-standalone-html-and-taf-panel) first. Run `node build.mjs` from embedded before each ESP-IDF build. This produces the compressed board page in out/island.html.gz and the separate offline HTML. Use ESP-IDF 5.5.2 in embedded/esp32s3 and run `idf.py set-target esp32s3`, `idf.py build`, then `idf.py -p PORT flash`.

Run `npm test` in embedded. The browser test connects to a loopback HTTP fixture backed by the compiled controller with synthetic CEC peers. It covers discovery, assignment and a dropped reply after a send. Physical checks remain necessary. Verify first-boot radio state, power-cycle persistence, phone association, discovery against known ports, IR fallback, no repeat on link loss and WIFI OFF before relying on the remote.
