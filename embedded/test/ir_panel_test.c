// Native TAF canvas with deterministic device doubles. No IR or flash IO.
#include "ir_panel.h"
#include "ir_service.h"
#include "taf_native.h"
#include <assert.h>
#include <string.h>

const char *const ir_keys[] = {"tv.powerOn", "tv.hdmi1", "bar.volumeUp"};
const size_t ir_key_count = sizeof ir_keys / sizeof ir_keys[0];
static bool saved[3];
static unsigned captures, sends, deletes;
static uint32_t frequency;
static const char *failure;

bool ir_has(size_t slot) {
    assert(slot < ir_key_count);
    return saved[slot];
}

const char *ir_capture(size_t slot, uint32_t hz, uint16_t *count) {
    assert(slot == 2);
    ++captures;
    if (failure) return failure;
    saved[slot] = true;
    frequency = hz;
    *count = 67;
    return NULL;
}

const char *ir_replay(size_t slot) {
    assert(slot == 2 && saved[slot]);
    ++sends;
    return failure;
}

const char *ir_forget(size_t slot) {
    assert(slot == 2 && saved[slot]);
    ++deletes;
    if (!failure) saved[slot] = false;
    return failure;
}

static void check(const char *command, const char *message) {
    const uint8_t *cells = ir_panel_line(command);
    char text[TAF_CELLS + 1];
    for (unsigned i = 0; i < TAF_CELLS; ++i) text[i] = (char)cells[2 * i];
    text[TAF_CELLS] = 0;
    assert(strstr(text, message));
}

int main(void) {
    ir_panel_start();
    check("", "tv.powerOn");
    check("s", "Empty slot. Learn");
    check("F", "Empty slot. Learn");
    check("P", "bar.volumeUp");
    check("n", "tv.powerOn");
    check("2", "tv.hdmi1");
    check("2x", "Unknown command");
    check("0", "Unknown command");
    check("4", "Unknown command");
    check("bar.volumeUp", "3 of 3");
    check("c", "40 kHz");
    check("C", "56 kHz");
    check("C", "36 kHz");
    check("l", "Learn a signal?");
    check("", "within 8 s");
    assert(!captures && !sends && !deletes);
    check("y", "Saved 67 pulses");
    assert(captures == 1 && frequency == 36000 && saved[2]);

    check("C", "38 kHz");
    check("L", "Replace this signal?");
    check("Y!", "Cancelled");
    check("Y", "Unknown command");
    assert(captures == 1);
    failure = "TIMEOUT";
    check("L", "Replace this signal?");
    check("Y", "IR error / TIMEOUT");
    assert(captures == 2 && saved[2] && frequency == 36000);
    failure = NULL;

    check("S", "Send this signal once?");
    check("N", "Cancelled");
    check("S", "Send this signal once?");
    ir_panel_start();
    check("Y", "Unknown command");
    assert(!sends);
    check("3", "Signal saved");
    check("S", "Send this signal once?");
    check("Y", "Sent once");
    check("Y", "Unknown command");
    assert(sends == 1);
    check("F", "Forget this signal?");
    check("Y", "Removed saved signal");
    check("S", "Empty slot. Learn");
    assert(deletes == 1 && !saved[2] && sends == 1);
    return 0;
}
