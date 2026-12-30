#include "ir_panel.h"
#include "ir_service.h"
#include "taf_native.h"
#include <ctype.h>
#include <stdio.h>
#include <string.h>

// Serial terminals consume a complete frame, so one native canvas suffices.
static taf_canvas screen;
static const uint32_t carriers[] = {38000, 40000, 56000, 36000};
static uint8_t slot, carrier;
static int pending;
static char status[TAF_COLS + 1];

void ir_panel_start(void) {
    slot = carrier = pending = 0;
    status[0] = 0;
}

static void confirm(int action) {
    const char *error;
    if (action == 'L') {
        uint16_t count = 0;
        error = ir_capture(slot, carriers[carrier], &count);
        snprintf(status, sizeof status, "Saved %u pulses", (unsigned)count);
    } else if (action == 'S') {
        error = ir_replay(slot);
        strcpy(status, "Sent once. Device state unconfirmed.");
    } else {
        error = ir_forget(slot);
        strcpy(status, "Removed saved signal");
    }
    if (error) snprintf(status, sizeof status, "IR error / %.28s", error);
}

static void command(const char *line) {
    const int key = line[1] ? 0 : toupper((unsigned char)line[0]);
    status[0] = 0;
    if (pending) {
        const int action = pending;
        pending = 0;
        if (key == 'Y') confirm(action);
        else strcpy(status, "Cancelled");
    } else if (key == 'N' || key == 'P') {
        taf_navigate(key == 'N' ? TAF_DOWN : TAF_UP, &slot, (uint8_t)ir_key_count);
    } else if (key == 'C') {
        taf_navigate(TAF_DOWN, &carrier, sizeof carriers / sizeof carriers[0]);
    } else if (key == 'L' || key == 'S' || key == 'F') {
        if (key == 'L' || ir_has(slot)) pending = key;
        else strcpy(status, "Empty slot. Learn a signal first.");
    } else {
        for (size_t i = 0; i < ir_key_count; ++i) {
            char number[12];
            snprintf(number, sizeof number, "%u", (unsigned)i + 1);
            if (!strcmp(number, line) || !strcmp(ir_keys[i], line)) {
                slot = (uint8_t)i;
                return;
            }
        }
        strcpy(status, "Unknown command or slot");
    }
}

const uint8_t *ir_panel_line(const char *line) {
    for (unsigned row = 0; row < TAF_ROWS; ++row)
        taf_fill(&screen, 0, row, TAF_COLS, ' ', 7);
    taf_center(&screen, 0, "THE CONCH   /   LOCAL INFRARED", 14);
    if (!ir_key_count || ir_key_count > UINT8_MAX) {
        taf_center(&screen, 2, "Invalid slot table", 12);
        return screen.cells;
    }
    if (*line) command(line);
    const bool saved = ir_has(slot);
    char label[TAF_COLS + 1];
    snprintf(label, sizeof label, "%u of %u    %s", (unsigned)slot + 1,
             (unsigned)ir_key_count, saved ? "Signal saved" : "Empty slot");
    taf_center(&screen, 1, label, saved ? 10 : 7);
    taf_button(&screen, 2, ir_keys[slot], 224);
    taf_center(&screen, 4, "P previous   /   N next", 11);
    taf_center(&screen, 5, "Jump by slot number or exact key", 7);
    snprintf(label, sizeof label, "C  Learn carrier    %u kHz", (unsigned)(carriers[carrier] / 1000));
    taf_center(&screen, 7, label, 11);
    taf_center(&screen, 8, "L learn    S send    F forget", 15);
    if (pending) {
        const char *prompt = pending == 'S' ? "Send this signal once?" :
                             pending == 'F' ? "Forget this signal?" :
                             saved ? "Replace this signal?" : "Learn a signal?";
        taf_center(&screen, 10, prompt, 14);
        if (pending == 'L')
            taf_center(&screen, 11, "After Y press the remote within 8 s", 15);
        taf_center(&screen, 12, "Y confirms. Any other key cancels.", 11);
    } else {
        taf_center(&screen, 10, status, 14);
        taf_center(&screen, 12, "Replay uses the saved carrier", 7);
    }
    taf_center(&screen, 14, "Enter after each command   EXIT quits", 7);
    return screen.cells;
}
