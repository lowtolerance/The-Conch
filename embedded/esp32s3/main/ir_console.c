#include "ir_console.h"
#include "local_wifi.h"
#include "cec_control.h"
#include "cec_service.h"
#include "ir_service.h"
#include "ir_panel.h"
#include "taf_native.h"
#include <stdio.h>
#include <string.h>

static char response[1024];
static enum { NO_MENU, IR_MENU, CEC_MENU } menu;

static const char *screen(char *line, int start) {
    const uint8_t *cells = menu == CEC_MENU ? cec_panel_line(line, start) : ir_panel_line(line);
    size_t len = 0;
    for (size_t row = 0; row < TAF_ROWS; ++row) {
        for (size_t x = 0; x < TAF_COLS; ++x)
            response[len++] = (char)cells[(row * TAF_COLS + x) * 2];
        response[len++] = '\n';
    }
    response[len - 1] = 0;
    return response;
}

// C5 <eight lowercase hex digits> <verb> [device.action] [carrier Hz]
// Each operation is explicit. The legacy envelope also supports CEC1.
static const char *command(char *line) {
    if (!strcmp(line, "CEC")) {
        menu = CEC_MENU;
        return screen("", 1);
    }
    if (!strcmp(line, "MENU")) {
        cec_close();
        ir_panel_start();
        menu = IR_MENU;
        return screen("", 1);
    }
    if (!strcmp(line, "EXIT")) {
        cec_close();
        menu = NO_MENU;
        return "Menu closed";
    }
    if (strncmp(line, "C5 ", 3)) return menu ? screen(line, 0) : NULL;
    menu = NO_MENU;
    char *id = line + 3;
    if (strspn(id, "0123456789abcdef") != 8 || id[8] != ' ') return NULL;
    id[8] = 0;
    char *verb = id + 9;
    size_t used = (size_t)snprintf(response, sizeof response, "C5 %s OK", id);
    if (!strcmp(verb, "HELLO")) {
        cec_close();
        strcat(response, " CONCH_IR_1");
        return response;
    }
    if (!strcmp(verb, "CAPS")) {
        strcat(response, " CEC1");
        return response;
    }
    if (!strncmp(verb, "CEC ", 4)) {
        const char *result = cec_command(verb + 4);
        snprintf(response + used, sizeof response - used, " %s", result);
        return response;
    }
    if (!strcmp(verb, "LIST")) {
        for (size_t i = 0; i < ir_key_count; ++i) {
            if (!ir_has(i)) continue;
            size_t n = strlen(ir_keys[i]);
            if (used + n + 2 > sizeof response) return NULL;
            response[used++] = ' ';
            memcpy(response + used, ir_keys[i], n + 1);
            used += n;
        }
        return response;
    }
    char *key = strchr(verb, ' ');
    const char *error = "COMMAND";
    if (key) {
        *key++ = 0;
        char *arg = strchr(key, ' ');
        if (arg) *arg++ = 0;
        size_t slot = 0;
        while (slot < ir_key_count && strcmp(key, ir_keys[slot])) ++slot;
        if (slot == ir_key_count) error = "SLOT";
        else if (!arg && !strcmp(verb, "SEND")) error = ir_replay(slot);
        else if (!arg && !strcmp(verb, "FORGET")) error = ir_forget(slot);
        else if (arg && !strcmp(verb, "LEARN")) {
            if (strlen(arg) != 5 || strspn(arg, "0123456789") != 5) error = "CARRIER";
            else {
                uint32_t hz = 0;
                for (int i = 0; i < 5; ++i) hz = hz * 10 + (unsigned)(arg[i] - '0');
                uint16_t count = 0;
                error = ir_capture(slot, hz, &count);
                if (!error) snprintf(response + used, sizeof response - used, " %u %s", (unsigned)count, arg);
            }
        }
    }
    if (error) snprintf(response, sizeof response, "C5 %s ERR %s", id, error);
    return response;
}

// No mixing partial serial lines and network input. Only framed commands.
const char *ir_network_request(char *line) {
    if (strncmp(line,"C5 ",3)) return "";
    const char *result=command(line);
    return result ? result : "";
}

const char *ir_console_feed(uint8_t byte) {
    static char line[80];
    static size_t n;
    static bool invalid;
    if (byte != '\r' && byte != '\n') {
        if (byte < 32 || byte > 126 || n >= sizeof line - 1) invalid = true;
        else if (!invalid) line[n++] = (char)byte;
        return NULL;
    }
    line[n] = 0;
    n = 0;
    if (invalid) {
        invalid = false;
        return menu ? screen("?", 0) : NULL;
    }
#ifdef ESP_PLATFORM
    if (!strncmp(line,"WIFI",4)) return wifi_setup(line);
    if (*line) wifi_unpair();
#endif
    return *line ? command(line) : NULL;
}
