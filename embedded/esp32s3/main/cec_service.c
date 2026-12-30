// HDMI 1.4 Supplement 1: system information, remote control pass-through,
// power status, routing and system audio control. One command-task owner.
#include "cec_service.h"
#include "cec_wire.h"
#include <string.h>

enum {
    TV = 0, AUDIO = 5, LOCAL = 14, ALL = 15, PROCESSOR = 7,
    FEATURE_ABORT = 0x00, IMAGE_VIEW_ON = 0x04, STANDBY = 0x36,
    PRESSED = 0x44, RELEASED = 0x45, GIVE_NAME = 0x46, SET_NAME = 0x47,
    AUDIO_REQUEST = 0x70, GIVE_PATH = 0x83, REPORT_PATH = 0x84, SET_PATH = 0x86,
    GIVE_POWER = 0x8f, REPORT_POWER = 0x90, VERSION = 0x9e, GET_VERSION = 0x9f,
    ABORT = 0xff,
};

typedef struct {
    uint8_t la;
    uint16_t path;
} playback;

static bool initialized, active;
static uint16_t own;
static playback xbox, streamer;

static uint8_t header(uint8_t destination) {
    return (LOCAL << 4) | destination;
}

// Only retry if no opcode was transmitted. A later data NACK or uncertain
// completion must never replay a command that the target might have acted on.
static cec_tx_status send_frame(const uint8_t *bytes, size_t len) {
    cec_tx_status result = cec_wire_send(bytes, len);
    if (result == CEC_TX_NACK || result == CEC_TX_LOST)
        result = cec_wire_send(bytes, len);
    return result;
}

static const char *tx_error(cec_tx_status result) {
    if (result == CEC_TX_NACK) return "NACK";
    if (result == CEC_TX_BUSY || result == CEC_TX_LOST) return "BUSY";
    return "UNCERTAIN";
}

static cec_tx_status report_path(void) {
    const uint8_t msg[] = {header(ALL), REPORT_PATH, own >> 8, (uint8_t)own, PROCESSOR};
    return send_frame(msg, sizeof msg);
}

static bool valid_path(uint16_t path) {
    if (path < 0x1000 || path == 0xffff) return false;
    // A zero nibble terminates a path. E.g. 2.1.0.0 is valid, 2.0.1.0 isn't.
    while (path && !(path & 15)) path >>= 4;
    while (path && (path & 15)) path >>= 4;
    return !path;
}

static bool playback_address(uint8_t la) {
    return la == 4 || la == 8 || la == 11;
}

void cec_close(void) {
    if (initialized) cec_wire_set_address(ALL);
    active = false;
}

bool cec_active(void) {
    return active;
}

const char *cec_open(uint16_t own_path, uint8_t xbox_la, uint16_t xbox_path,
                     uint8_t stream_la, uint16_t stream_path) {
    cec_close();
    if (!valid_path(own_path) || !valid_path(xbox_path) || !valid_path(stream_path) ||
        own_path == xbox_path || own_path == stream_path || xbox_path == stream_path ||
        !playback_address(xbox_la) || !playback_address(stream_la) || xbox_la == stream_la)
        return "INVALID";
    if (!initialized && !cec_wire_init()) return "INACTIVE";
    initialized = true;
    cec_wire_set_address(ALL);
    cec_message stale;
    for (unsigned i = 0; i < 16 && cec_wire_receive(&stale, 0); ++i) {}

    // Two explicit unacknowledged self polls. Never claim on electrical
    // failure, arbitration loss or an occupied Specific Use address.
    uint8_t poll = header(LOCAL);
    for (unsigned i = 0; i < 2; ++i) {
        cec_tx_status result = cec_wire_send(&poll, 1);
        if (result != CEC_TX_NACK) {
            cec_close();
            return result == CEC_TX_OK ? "OCCUPIED" : tx_error(result);
        }
    }
    own = own_path;
    xbox = (playback){xbox_la, xbox_path};
    streamer = (playback){stream_la, stream_path};
    cec_wire_set_address(LOCAL);
    cec_tx_status result = report_path();
    if (result != CEC_TX_OK) {
        cec_close();
        return result == CEC_TX_NACK ? "UNCERTAIN" : tx_error(result);
    }
    active = true;
    return "READY";
}

// Service direct requests without replying to broadcasts or creating
// Feature Abort loops. Do not invent a vendor ID or claim an active source.
static void follow(const cec_message *m) {
    if (m->len < 2 || m->len > sizeof m->data) return;
    const uint8_t from = m->data[0] >> 4, op = m->data[1];
    if (from == LOCAL) {
        cec_close(); // another initiator is using our address
        return;
    }
    // Ignore unsolicited or stale replies, including malformed status
    // reports. They are not requests and must not trigger a new response.
    if ((m->data[0] & 15) != LOCAL || op == FEATURE_ABORT || op == REPORT_POWER ||
        op == SET_NAME || op == REPORT_PATH || op == VERSION) return;
    if (op == GIVE_PATH && m->len == 2) {
        report_path();
        return;
    }
    if (from == ALL) return;
    uint8_t reply[] = {header(from), FEATURE_ABORT, op, 0};
    size_t size = sizeof reply;
    if (op == GIVE_NAME && m->len == 2) {
        const uint8_t name[] = {header(from), SET_NAME, 'T','h','e',' ','C','o','n','c','h'};
        cec_wire_send(name, sizeof name);
        return;
    }
    if ((op == GET_VERSION || op == GIVE_POWER) && m->len == 2) {
        reply[1] = op == GET_VERSION ? VERSION : REPORT_POWER;
        reply[2] = op == GET_VERSION ? 5 : 0; // CEC 1.4, on
        size = 3;
    } else if (op == ABORT || op == STANDBY) {
        reply[3] = 4; // refused
    } else if (op == GIVE_NAME || op == GIVE_POWER || op == GET_VERSION || op == GIVE_PATH) {
        reply[3] = 3; // invalid operand
    }
    cec_wire_send(reply, size);
}

void cec_tick(void) {
    cec_message m;
    if (active && cec_wire_receive(&m, 0)) follow(&m);
}

// Never attribute an already queued Feature Abort or power report to a
// subsequent command. Under load, give the bus time to quiet down.
static bool drain(void) {
    cec_message m;
    const uint32_t start = cec_now_ms();
    for (unsigned i = 0; active && i < 8; ++i) {
        if (!cec_wire_receive(&m, 0)) return true;
        follow(&m);
        if (cec_now_ms() - start >= 250) return false;
    }
    return false;
}

// An ordinary key should not stall the user for a full second just to check
// for a negative response. If the same destination/opcode occurred recently,
// an abort might refer to the previous command. In that case suppress IR.
static uint32_t last_send[15][4];
static bool seen[15][4];

static bool repeated(uint8_t la, uint8_t op) {
    unsigned index = op == PRESSED ? 0 : op == STANDBY ? 1 : op == AUDIO_REQUEST ? 2 : 3;
    uint32_t now = cec_now_ms();
    bool recent = seen[la][index] && now - last_send[la][index] < 1200;
    seen[la][index] = true;
    last_send[la][index] = now;
    return recent;
}

static const char *response(uint8_t la, uint8_t op, bool ambiguous) {
    static const char *const power[] = {"ON", "OFF", "STARTING", "STOPPING"};
    const uint32_t start = cec_now_ms(), timeout = op == GIVE_POWER ? 1150 : 300;
    cec_message m;
    while (active) {
        uint32_t elapsed = cec_now_ms() - start;
        if (elapsed >= timeout || !cec_wire_receive(&m, timeout - elapsed)) break;
        const uint8_t *d = m.data;
        if (m.len >= 2 && d[0] == ((la << 4) | LOCAL)) {
            if (m.len == 4 && d[1] == FEATURE_ABORT) {
                if (d[2] == RELEASED && op == PRESSED) return "UNCERTAIN";
                if (d[2] == op) {
                    if (ambiguous) return "UNCERTAIN";
                    return d[3] == 0 ? "UNSUPPORTED" : "REFUSED";
                }
            }
            if (op == GIVE_POWER && m.len == 3 && d[1] == REPORT_POWER && d[2] < 4)
                return power[d[2]];
        }
        follow(&m);
    }
    if (!active) return "UNCERTAIN";
    return op == GIVE_POWER ? "TIMEOUT" : "ACK";
}

const char *cec_power(const char *device) {
    if (!active) return "INACTIVE";
    if (!device) return "INVALID";
    uint8_t la;
    if (!strcmp(device, "tv")) la = TV;
    else if (!strcmp(device, "bar")) la = AUDIO;
    else if (!strcmp(device, "xbox")) la = xbox.la;
    else if (!strcmp(device, "stream")) la = streamer.la;
    else return "INVALID";
    if (!drain()) return "BUSY";
    const uint8_t query[] = {header(la), GIVE_POWER};
    cec_tx_status result = send_frame(query, sizeof query);
    return result == CEC_TX_OK ? response(la, GIVE_POWER, false) : tx_error(result);
}

static const char *select_input(playback target) {
    uint8_t poll = header(target.la);
    cec_tx_status result = send_frame(&poll, 1);
    if (result != CEC_TX_OK) return tx_error(result);
    // Set Stream Path is normally initiated by a TV. Use our own address,
    // never spoof the display. This broadcast gives no positive confirmation.
    const uint8_t msg[] = {header(ALL), SET_PATH, target.path >> 8, (uint8_t)target.path};
    result = send_frame(msg, sizeof msg);
    return result == CEC_TX_OK ? "BROADCAST" : "UNCERTAIN";
}

const char *cec_send(const char *key, const char *source) {
    if (!active) return "INACTIVE";
    if (!key || !source) return "INVALID";
    uint8_t la;
    const char *action;
    if (!strncmp(key, "tv.", 3)) { la = TV; action = key + 3; }
    else if (!strncmp(key, "bar.", 4)) { la = AUDIO; action = key + 4; }
    else if (!strncmp(key, "xbox.", 5)) { la = xbox.la; action = key + 5; }
    else if (!strncmp(key, "stream.", 7)) { la = streamer.la; action = key + 7; }
    else return "INVALID";

    uint8_t msg[] = {header(la), PRESSED, 0, 0};
    size_t length = 3;
    if (!strcmp(action, "powerOff")) {
        msg[1] = STANDBY;
        length = 2;
    } else if (!strcmp(action, "powerOn")) {
        if (la == TV) { msg[1] = IMAGE_VIEW_ON; length = 2; }
        else msg[2] = 0x6d; // discrete power on, never toggle
    } else if (la == TV && (!strcmp(action, "hdmi1") || !strcmp(action, "hdmi2"))) {
        if (!drain()) return "BUSY";
        return select_input(!strcmp(action, "hdmi1") ? xbox : streamer);
    } else if (la == TV && (!strcmp(action, "audioTv") || !strcmp(action, "audioBar"))) {
        la = AUDIO;
        msg[0] = header(la);
        msg[1] = AUDIO_REQUEST;
        length = 2; // no operand requests system audio off
        if (!strcmp(action, "audioBar")) {
            if (!strcmp(source, "none")) return "UNSUPPORTED";
            if (strcmp(source, "xbox") && strcmp(source, "stream")) return "INVALID";
            uint16_t path = !strcmp(source, "xbox") ? xbox.path : streamer.path;
            msg[2] = path >> 8;
            msg[3] = (uint8_t)path;
            length = 4;
        }
    } else {
        static const struct {const char *action; uint8_t code; bool audio;} buttons[] = {
            {"volumeUp", 0x41, true}, {"volumeDown", 0x42, true}, {"mute", 0x43, true},
            {"up", 0x01, false}, {"down", 0x02, false}, {"left", 0x03, false},
            {"right", 0x04, false}, {"ok", 0x00, false}, {"back", 0x0d, false},
            {"home", 0x09, false}, {"play", 0x44, false}, {"pause", 0x46, false},
        };
        size_t i = 0, n = sizeof buttons / sizeof buttons[0];
        while (i < n && strcmp(buttons[i].action, action)) ++i;
        if (i == n || buttons[i].audio != (la == TV || la == AUDIO)) return "INVALID";
        msg[2] = buttons[i].code;
    }
    if (!drain()) return "BUSY";
    cec_tx_status result = send_frame(msg, length);
    if (result != CEC_TX_OK && result != CEC_TX_UNKNOWN) return tx_error(result);
    bool ambiguous = repeated(la, msg[1]);
    if (msg[1] == PRESSED) {
        const uint8_t release[] = {header(la), RELEASED};
        // Even a timed-out press might have arrived. Try to release it once.
        if (send_frame(release, sizeof release) != CEC_TX_OK) return "UNCERTAIN";
    }
    if (result != CEC_TX_OK) return "UNCERTAIN";
    return response(la, msg[1], ambiguous);
}

#include <stdio.h>
const char *cec_probe(uint8_t la) {
    static char answer[24];
    if (!active) return "INACTIVE";
    if (la != TV && la != AUDIO && !playback_address(la)) return "INVALID";
    if (!drain()) return "BUSY";
    const uint8_t query[] = {header(la), GIVE_PATH};
    cec_tx_status result = send_frame(query, sizeof query);
    if (result != CEC_TX_OK) return tx_error(result);
    const uint32_t start = cec_now_ms();
    cec_message m;
    while (active) {
        uint32_t elapsed = cec_now_ms() - start;
        if (elapsed >= 1150 || !cec_wire_receive(&m, 1150 - elapsed)) break;
        const uint8_t *d = m.data;
        if (m.len == 5 && d[0] == ((la << 4) | ALL) && d[1] == REPORT_PATH) {
            uint16_t value = ((uint16_t)d[2] << 8) | d[3];
            if ((la == TV ? value == 0 : valid_path(value)) && d[4] <= 7) {
                snprintf(answer, sizeof answer, "FOUND %04X %u", (unsigned)value, (unsigned)d[4]);
                return answer;
            }
        }
        follow(&m);
    }
    return active ? "PRESENT" : "INACTIVE";
}
