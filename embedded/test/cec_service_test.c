// Run the firmware protocol against a deterministic wire, including replies
// that arrive between a press and its release, stale frames and lost ACKs.
#include "cec_service.h"
#include "cec_wire.h"
#include <assert.h>
#include <string.h>

static uint32_t now;
static bool init_ok, sampling;
static uint8_t address = 15;
static cec_message sent[32], incoming[32];
static cec_tx_status results[32];
static size_t sends, head, tail, after[32];

uint32_t cec_now_ms(void) { return now; }
bool cec_wire_init(void) { return init_ok; }
void cec_wire_set_address(uint8_t addr) {
    address = addr;
    if (addr == 15) sampling = false;
}

cec_tx_status cec_wire_send(const uint8_t *data, size_t len) {
    assert(len && len <= 16 && sends < 32);
    sampling = true;
    now += (uint32_t)(22 + 24 * len);
    memcpy(sent[sends].data, data, len);
    sent[sends].len = len;
    return results[sends++];
}

bool cec_wire_receive(cec_message *out, unsigned timeout_ms) {
    if (head < tail && after[head] <= sends) {
        *out = incoming[head++];
        return true;
    }
    now += timeout_ms;
    return false;
}

static void reset(void) {
    sends = head = tail = 0;
    memset(results, 0, sizeof results);
    now += 2000;
}

static void queue(size_t tx_count, const uint8_t *msg, size_t len) {
    assert(tail < 32 && len <= 16);
    memcpy(incoming[tail].data, msg, len);
    incoming[tail].len = len;
    after[tail++] = tx_count;
}

#define RX(count, ...) queue(count, (const uint8_t[]){__VA_ARGS__}, sizeof((uint8_t[]){__VA_ARGS__}))
#define TX(i, ...) do { \
    const uint8_t bytes[] = {__VA_ARGS__}; \
    assert((i) < sends && sent[i].len == sizeof bytes && !memcmp(bytes, sent[i].data, sizeof bytes)); \
} while (0)
#define IS(x, s) assert(!strcmp((x), (s)))
#define OPEN() cec_open(0x3000, 4, 0x1000, 11, 0x2120)
#define SEND(key) cec_send((key), "none")

static void claim(void) {
    IS(SEND("tv.powerOn"), "INACTIVE");
    IS(OPEN(), "INACTIVE");
    init_ok = true;
    IS(cec_open(0x0100, 4, 0x1000, 8, 0x2000), "INVALID");
    IS(cec_open(0x3000, 4, 0x1010, 8, 0x2000), "INVALID");
    IS(cec_open(0x3000, 4, 0x3000, 8, 0x2000), "INVALID");
    IS(cec_open(0x3000, 4, 0x1000, 8, 0xffff), "INVALID");
    IS(cec_open(0x3000, 4, 0x1000, 4, 0x2000), "INVALID");
    IS(cec_open(0x3000, 5, 0x1000, 4, 0x2000), "INVALID");
    assert(!sends);
    IS(OPEN(), "OCCUPIED");
    assert(!sampling && address == 15 && sends == 1);
    reset();
    results[0] = CEC_TX_NACK;
    IS(OPEN(), "OCCUPIED");
    assert(!sampling && address == 15 && sends == 2);
    reset();
    results[0] = CEC_TX_BUSY;
    IS(OPEN(), "BUSY");
    assert(!sampling && address == 15 && sends == 1);
    reset();
    results[0] = results[1] = CEC_TX_NACK;
    results[2] = CEC_TX_UNKNOWN;
    IS(OPEN(), "UNCERTAIN");
    assert(!cec_active() && !sampling && address == 15);
    reset();
    results[0] = results[1] = CEC_TX_NACK;
    IS(OPEN(), "READY");
    TX(0, 0xee);
    TX(1, 0xee);
    TX(2, 0xef, 0x84, 0x30, 0x00, 0x07);
    assert(cec_active() && sampling && address == 14);
}

static void controls(void) {
    reset();
    IS(SEND("tv.powerOn"), "ACK");
    IS(SEND("xbox.powerOff"), "ACK");
    IS(SEND("tv.hdmi1"), "BROADCAST");
    IS(SEND("tv.hdmi2"), "BROADCAST");
    IS(cec_send("tv.audioBar", "stream"), "ACK");
    IS(cec_send("tv.audioBar", "xbox"), "ACK");
    IS(SEND("tv.audioTv"), "ACK");
    IS(SEND("tv.audioBar"), "UNSUPPORTED");
    TX(0, 0xe0, 0x04);
    TX(1, 0xe4, 0x36);
    TX(2, 0xe4);
    TX(3, 0xef, 0x86, 0x10, 0x00);
    TX(4, 0xeb);
    TX(5, 0xef, 0x86, 0x21, 0x20);
    TX(6, 0xe5, 0x70, 0x21, 0x20);
    TX(7, 0xe5, 0x70, 0x10, 0x00);
    TX(8, 0xe5, 0x70);
    IS(SEND("tv.play"), "INVALID");
    IS(SEND("xbox.foo"), "INVALID");
    IS(SEND("bar."), "INVALID");
    IS(SEND("stream.volumeUp"), "INVALID");
    assert(sends == 9);

    static const struct {const char *key; uint8_t addr, code;} buttons[] = {
        {"bar.powerOn", 5, 0x6d}, {"stream.powerOn", 11, 0x6d},
        {"tv.volumeUp", 0, 0x41}, {"bar.volumeDown", 5, 0x42}, {"bar.mute", 5, 0x43},
        {"xbox.play", 4, 0x44}, {"xbox.pause", 4, 0x46},
        {"stream.up", 11, 1}, {"stream.down", 11, 2}, {"stream.left", 11, 3},
        {"stream.right", 11, 4}, {"stream.ok", 11, 0}, {"stream.back", 11, 0x0d},
        {"xbox.home", 4, 0x09},
    };
    for (size_t i = 0; i < sizeof buttons / sizeof buttons[0]; ++i) {
        reset();
        IS(SEND(buttons[i].key), "ACK");
        TX(0, 0xe0 | buttons[i].addr, 0x44, buttons[i].code);
        TX(1, 0xe0 | buttons[i].addr, 0x45);
        assert(sends == 2);
    }
}

static void errors(void) {
    reset();
    results[0] = results[1] = CEC_TX_NACK;
    IS(SEND("bar.mute"), "NACK");
    TX(0, 0xe5, 0x44, 0x43);
    TX(1, 0xe5, 0x44, 0x43);
    assert(sends == 2);
    reset();
    results[0] = CEC_TX_LOST;
    IS(SEND("tv.volumeUp"), "ACK");
    assert(sends == 3);
    reset();
    results[0] = CEC_TX_UNKNOWN;
    IS(SEND("bar.mute"), "UNCERTAIN");
    TX(1, 0xe5, 0x45);
    assert(sends == 2);
    reset();
    results[1] = results[2] = CEC_TX_NACK;
    IS(SEND("bar.mute"), "UNCERTAIN");
    assert(sends == 3);
    reset();
    results[0] = results[1] = CEC_TX_NACK;
    IS(SEND("tv.hdmi1"), "NACK");
    TX(1, 0xe4);
    assert(sends == 2);
    reset();
    results[1] = CEC_TX_UNKNOWN;
    IS(SEND("tv.hdmi1"), "UNCERTAIN");
    assert(sends == 2);
    reset();
    RX(0, 0x5e, 0, 0x44, 0); // stale abort
    RX(1, 0x0e, 0, 0x44, 0); // different sender
    RX(2, 0x5e, 0, 0x36, 0); // wrong opcode
    IS(SEND("bar.volumeUp"), "ACK");
    RX(3, 0x5e, 0, 0x44, 0); // previous key's delayed abort is possible
    IS(SEND("bar.volumeDown"), "UNCERTAIN");
    reset();
    RX(1, 0x5e, 0, 0x44, 0);
    IS(SEND("bar.volumeUp"), "UNSUPPORTED");
    TX(1, 0xe5, 0x45);
    reset();
    RX(2, 0x5e, 0, 0x45, 0);
    IS(SEND("bar.volumeUp"), "UNCERTAIN");
    reset();
    RX(1, 0x0e, 0, 0x04, 4);
    IS(SEND("tv.powerOn"), "REFUSED");
    assert(sends == 1);
}

static void feedback(void) {
    static const char *const statuses[] = {"ON", "OFF", "STARTING", "STOPPING"};
    for (uint8_t i = 0; i < 4; ++i) {
        reset();
        RX(0, 0xbe, 0x90, 3);
        RX(1, 0xb5, 0x90, 3);
        RX(1, 0x4e, 0x90, 3);
        RX(1, 0xbe, 0x90, 9);
        RX(1, 0xbe, 0x90, i);
        IS(cec_power("stream"), statuses[i]);
        TX(0, 0xeb, 0x8f);
    }
    reset();
    now = UINT32_MAX - 90;
    RX(1, 0x0e, 0x9f);
    IS(cec_power("bar"), "TIMEOUT");
    TX(0, 0xe5, 0x8f);
    TX(1, 0xe0, 0x9e, 5);
    reset();
    RX(0, 0x0e, 0x83);
    RX(0, 0x0e, 0x8f);
    RX(0, 0x0e, 0x46);
    RX(0, 0x4e, 0xff);
    RX(0, 0x4e, 0x77);
    RX(0, 0x0f, 0x77);
    RX(0, 0x4e, 0x00, 0x77, 0);
    while (head < tail) cec_tick();
    TX(0, 0xef, 0x84, 0x30, 0, 7);
    TX(1, 0xe0, 0x90, 0);
    TX(2, 0xe0, 0x47, 'T','h','e',' ','C','o','n','c','h');
    TX(3, 0xe4, 0x00, 0xff, 4);
    TX(4, 0xe4, 0x00, 0x77, 0);
    assert(sends == 5);
    RX(5, 0xef, 0x84, 0x40, 0, 7);
    cec_tick();
    assert(!cec_active() && !sampling && address == 15);
    IS(cec_power("tv"), "INACTIVE");
    IS(SEND("tv.powerOn"), "INACTIVE");
    cec_close();
}

int main(void) {
    claim();
    controls();
    errors();
    feedback();
    IS(cec_probe(4), "INACTIVE");
    reset();
    results[0] = results[1] = CEC_TX_NACK;
    IS(OPEN(), "READY");
    reset();
    IS(cec_probe(14), "INVALID");
    RX(1, 0x8f, 0x84, 0x20, 0x00, 4);
    RX(1, 0x4f, 0x84, 0x10, 0x20, 4);
    RX(1, 0x4f, 0x84, 0x21, 0x00, 4);
    IS(cec_probe(4), "FOUND 2100 4");
    TX(0, 0xe4, 0x83);
    IS(cec_probe(5), "PRESENT");
    results[2] = results[3] = CEC_TX_NACK;
    IS(cec_probe(11), "NACK");
    assert(sends == 4);
    return 0;
}
