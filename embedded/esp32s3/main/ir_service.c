#include "ir_service.h"
#include "ir_signal.h"
#include "ir_store.h"
#include "ir_rmt.h"

// Stable NVS key names. Keep aligned with The Ocean (tested on both hosts).
#define POWER(d) d ".powerOn", d ".powerOff"
#define AUDIO(d) d ".volumeUp", d ".volumeDown", d ".mute"
#define SOURCE(d) POWER(d), d ".play", d ".pause", d ".up", d ".down", d ".left", \
                  d ".right", d ".ok", d ".back", d ".home"
const char *const ir_keys[] = {
    POWER("tv"), AUDIO("tv"), "tv.hdmi1", "tv.hdmi2", "tv.audioTv", "tv.audioBar",
    POWER("bar"), AUDIO("bar"), SOURCE("xbox"), SOURCE("stream")
};
const size_t ir_key_count = sizeof ir_keys / sizeof ir_keys[0];

static const char *read_signal(size_t slot, ir_signal *s) {
    if (slot >= ir_key_count) return "SLOT";
    uint8_t record[IR_RECORD_SIZE];
    size_t size = sizeof record;
    const char *error = ir_load(ir_keys[slot], record, &size);
    if (error) return error;
    return ir_unpack(s, record, size) ? NULL : "DAMAGED";
}

bool ir_has(size_t slot) {
    ir_signal s;
    return read_signal(slot, &s) == NULL;
}

const char *ir_capture(size_t slot, uint32_t hz, uint16_t *count) {
    if (slot >= ir_key_count || !count) return "SLOT";
    if (!ir_carrier(hz)) return "CARRIER";
    ir_signal s = {0};
    const char *error = ir_rmt_learn(&s, hz);
    if (error) return error;
    uint8_t record[IR_RECORD_SIZE];
    size_t n = ir_pack(&s, record);
    if (!n || s.carrier_hz != hz) return "INVALID";
    error = ir_save(ir_keys[slot], record, n);
    if (!error) *count = s.count;
    return error;
}

const char *ir_replay(size_t slot) {
    ir_signal s;
    const char *error = read_signal(slot, &s);
    return error ? error : ir_rmt_send(&s);
}

const char *ir_forget(size_t slot) {
    return slot >= ir_key_count ? "SLOT" : ir_erase(ir_keys[slot]);
}
