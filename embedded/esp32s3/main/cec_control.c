#include "cec_control.h"
#include "cec_service.h"
#include "ir_service.h"
#include "taf_native.h"
#include <stdio.h>
#include <string.h>

static uint32_t last_use;
static const char *pending;

void cec_control_tick(void) {
    if (!cec_active()) return;
    // UART bridges need not signal host removal. Bound unattended bus ownership.
    if ((uint32_t)(cec_now_ms() - last_use) >= 300000) {
        pending = NULL;
        cec_close();
    } else {
        cec_tick();
    }
}

static bool path(const char *s, uint16_t *value) {
    if (strlen(s) != 4) return false;
    *value = 0;
    for (int i = 0; i < 4; ++i) {
        const char *digits = "0123456789ABCDEF";
        const char *p = strchr(digits, s[i]);
        if (!p) return false;
        *value = (uint16_t)(*value * 16 + (p - digits));
    }
    return true;
}

static uint8_t address(const char *s) {
    if (!strcmp(s, "4")) return 4;
    if (!strcmp(s, "8")) return 8;
    if (!strcmp(s, "11")) return 11;
    return 15;
}

static const char *route(size_t slot, const char *source, const char *mode) {
    if (!cec_active()) return "INACTIVE";
    if (slot >= ir_key_count) return "SLOT";
    if (strcmp(source, "xbox") && strcmp(source, "stream") && strcmp(source, "none"))
        return "INVALID";
    // An IR-only step of a live CEC plan must expire with the session too.
    if (!strcmp(mode, "IR")) {
        const char *error = ir_replay(slot);
        return error ? error : "IR";
    }
    const bool fallback = !strcmp(mode, "AUTO");
    if (!fallback && strcmp(mode, "ONLY")) return "INVALID";
    const char *delivery = cec_send(ir_keys[slot], source);
    // A missing header ACK or an explicitly unsupported command is safe to
    // substitute. A timeout, partial delivery or broadcast can never be retried.
    if (fallback && (!strcmp(delivery, "NACK") || !strcmp(delivery, "UNSUPPORTED"))) {
        const char *error = ir_replay(slot);
        if (error) return error;
        return !strcmp(delivery, "NACK") ? "IR_NACK" : "IR_UNSUPPORTED";
    }
    return delivery;
}

static const char *execute(char *args) {
    char *part[6];
    size_t n = 0;
    while (args) {
        if (n == 6 || *args == 0 || *args == ' ') return "INVALID";
        part[n++] = args;
        args = strchr(args, ' ');
        if (args) *args++ = 0;
    }
    if (n == 1 && !strcmp(part[0], "CLOSE")) {
        cec_close();
        return "CLOSED";
    }
    if (n == 6 && !strcmp(part[0], "OPEN")) {
        uint16_t own, xbox, stream;
        if (!path(part[1], &own) || !path(part[3], &xbox) || !path(part[5], &stream))
            return "INVALID";
        return cec_open(own, address(part[2]), xbox, address(part[4]), stream);
    }
    if (n == 2 && !strcmp(part[0], "PROBE")) {
        uint8_t la = !strcmp(part[1],"0") ? 0 : !strcmp(part[1],"5") ? 5 : address(part[1]);
        return cec_probe(la);
    }
    if (n == 2 && !strcmp(part[0], "POWER")) return cec_power(part[1]);
    if (n == 4 && !strcmp(part[0], "RUN")) {
        size_t slot = 0;
        while (slot < ir_key_count && strcmp(ir_keys[slot], part[1])) ++slot;
        return route(slot, part[2], part[3]);
    }
    return "INVALID";
}

const char *cec_command(char *args) {
    pending = NULL;
    last_use = cec_now_ms();
    return execute(args);
}

// A terminal needs neither Web Serial nor a host program. The same routing
// function drives both the native panel and The Island's framed requests.
const uint8_t *cec_panel_line(char *line, int start) {
    static taf_canvas panel;
    static uint8_t slot, source;
    static const char *const inputs[] = {"none", "xbox", "stream"};
    static const char *status;
    if (start) {
        slot = source = 0;
        pending = NULL;
        status = "Set actual paths before opening";
    } else if (pending) {
        const char *mode = pending;
        pending = NULL;
        status = !strcmp(line, "Y") ? route(slot, inputs[source], mode) : "Cancelled";
    } else if (!strcmp(line, "N") || !strcmp(line, "P")) {
        taf_navigate(*line == 'N' ? TAF_DOWN : TAF_UP, &slot, (uint8_t)ir_key_count);
        status = "";
    } else if (!strcmp(line, "I")) {
        taf_navigate(TAF_DOWN, &source, 3);
        status = "";
    } else if (!strcmp(line, "S") || !strcmp(line, "A")) {
        if (cec_active()) pending = *line == 'A' ? "AUTO" : "ONLY";
        else status = "INACTIVE";
    } else if (!strncmp(line, "PROBE ", 6) || !strncmp(line, "OPEN ", 5) || !strncmp(line, "POWER ", 6) || !strcmp(line, "CLOSE")) {
        status = cec_command(line);
    } else {
        status = "Unknown command or signal";
        for (size_t i = 0; i < ir_key_count; ++i) {
            if (!strcmp(line, ir_keys[i])) {
                slot = (uint8_t)i;
                status = "";
                break;
            }
        }
    }
    last_use = cec_now_ms();
    for (unsigned i = 0; i < TAF_ROWS; ++i) taf_fill(&panel, 0, i, TAF_COLS, ' ', 7);
    taf_center(&panel, 0, "THE CONCH   /   HDMI-CEC", 14);
    taf_center(&panel, 1, cec_active() ? "Bus active   /   Address E" : "Bus inactive", 11);
    taf_center(&panel, 2, "Example  OPEN 3000 4 1000 8 2000", 7);
    taf_center(&panel, 3, "POWER tv / bar / xbox / stream", 7);
    taf_button(&panel, 5, ir_keys[slot], 224);
    taf_center(&panel, 6, ir_has(slot) ? "Learned IR available" : "No IR backup", 7);
    taf_center(&panel, 7, "P previous   N next   or type key", 7);
    char text[41];
    snprintf(text, sizeof text, "I  Change audio source / %s", inputs[source]);
    taf_center(&panel, 8, text, 7);
    taf_center(&panel, 9, "S CEC only   A CEC with IR fallback", 15);
    if (pending) {
        snprintf(text, sizeof text, "Send %s? Y confirms", pending);
        taf_center(&panel, 11, text, 14);
    } else taf_center(&panel, 11, status, 14);
    taf_center(&panel, 13, "ACK means delivery only", 11);
    taf_center(&panel, 14, "CLOSE releases bus   EXIT quits", 7);
    return panel.cells;
}
