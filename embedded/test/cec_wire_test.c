// No board or external library. Exercise the same sampled engine as the ISR
// on a wired-AND bus. Check actual outgoing edge timing independently too.
#include "cec_phy.h"
#include <assert.h>
#include <string.h>

static cec_phy a, b;
static unsigned done_a, done_b, frames_a, frames_b;
static uint32_t now;

static void reset(uint8_t peer) {
    now = UINT32_MAX - 20000; // exercise timer wrap inside the first frame
    cec_phy_reset(&a, now);
    cec_phy_reset(&b, now);
    a.address = 14;
    b.address = peer;
    done_a = done_b = frames_a = frames_b = 0;
}

static void tick(bool pull, bool room) {
    now += CEC_TICK_US;
    const bool low = a.drive_low || b.drive_low || pull;
    unsigned x = cec_phy_tick(&a, now, low, true);
    unsigned y = cec_phy_tick(&b, now, low, room);
    done_a += !!(x & CEC_TX_FINISHED);
    done_b += !!(y & CEC_TX_FINISHED);
    frames_a += !!(x & CEC_RX_FRAME);
    frames_b += !!(y & CEC_RX_FRAME);
}

static void run(bool room) {
    for (unsigned i = 0; i < 14000 && (a.waiting || a.sending || b.waiting || b.sending); ++i)
        tick(false, room);
    assert(!a.drive_low && !b.drive_low && done_a == 1 && !frames_a);
}

static void direct(void) {
    const uint8_t power[] = {0xe0, 0x8f};
    reset(0);
    assert(cec_phy_request(&a, now, power, sizeof power));
    assert(!cec_phy_request(&a, now, power, sizeof power));
    unsigned idle = 0;
    while (!a.drive_low && idle < 20000) {
        tick(false, true);
        idle += CEC_TICK_US;
    }
    assert(idle == 16800);
    unsigned current = 0;
    for (unsigned t = 0; t < 4500 + 20 * 2400; t += CEC_TICK_US) {
        if (t < 4500) assert(a.drive_low == (t < 3700));
        else {
            const unsigned k = (t - 4500) / 2400, bit = k % 10, elapsed = (t - 4500) % 2400;
            const bool one = bit == 9 || (bit == 8 ? k >= 10 :
                              !!(power[k / 10] & (0x80 >> bit)));
            assert(a.drive_low == (elapsed < (one ? 600u : 1500u)));
            if (bit == 9 && elapsed == 1050) {
                assert(b.drive_low);
                ++current;
            }
        }
        tick(false, true);
    }
    assert(current == 2 && done_a == 1 && a.result == CEC_TX_OK);
    assert(frames_b == 1 && b.rx.len == 2 && !memcmp(b.rx.data, power, 2));
    assert(!a.drive_low && !b.drive_low && !frames_a);

    reset(15);
    assert(cec_phy_request(&a, now, power, 2));
    run(true);
    assert(a.result == CEC_TX_NACK && frames_b == 0 && a.index == 0);
    reset(0);
    assert(cec_phy_request(&a, now, power, 2));
    run(false); // full follower queue must suppress direct ACK
    assert(a.result == CEC_TX_NACK && !frames_b);

    reset(0);
    assert(cec_phy_request(&a, now, power, 2));
    for (unsigned i = 0; i < 5000 && !done_a; ++i) tick(false, a.index == 0);
    assert(done_a && a.result == CEC_TX_UNKNOWN && !frames_b); // later NACK
}

static void polls_and_broadcast(void) {
    const uint8_t poll = 0xee;
    reset(14);
    a.address = 15;
    assert(cec_phy_request(&a, now, &poll, 1));
    run(true);
    assert(a.result == CEC_TX_OK && !frames_b);
    reset(15);
    a.address = 15;
    assert(cec_phy_request(&a, now, &poll, 1));
    run(true);
    assert(a.result == CEC_TX_NACK && !frames_b);

    const uint8_t bytes[16] = {0xef, 0x86, 0x10};
    reset(0);
    assert(!cec_phy_request(&a, now, bytes, 17));
    assert(!cec_phy_request(&a, now, bytes, 0));
    assert(cec_phy_request(&a, now, bytes, sizeof bytes));
    run(true);
    assert(a.result == CEC_TX_OK && frames_b == 1 && b.rx.len == 16);
    assert(!memcmp(b.rx.data, bytes, sizeof bytes));
    reset(0);
    assert(cec_phy_request(&a, now, bytes, 4));
    for (unsigned i = 0; i < 5000 && !done_a; ++i)
        tick(a.bit == 9 && now - a.edge < 1500, true); // another follower vetoes
    assert(done_a && a.result == CEC_TX_UNKNOWN && !frames_b);
}

static void arbitration(void) {
    const uint8_t incoming[] = {0xce, 0x8f};
    const uint8_t losing[] = {0xe0, 0x04};
    reset(12);
    assert(cec_phy_request(&a, now, losing, 2));
    assert(cec_phy_request(&b, now, incoming, 2));
    for (unsigned i = 0; i < 5000 && !done_b; ++i) tick(false, true);
    assert(done_a == 1 && done_b == 1 && a.result == CEC_TX_LOST && b.result == CEC_TX_OK);
    assert(frames_a == 1 && !frames_b && !memcmp(a.rx.data, incoming, 2));
}

static void faults(void) {
    const uint8_t key[] = {0xe0, 0x44, 0x42};
    reset(0);
    assert(cec_phy_request(&a, now, key, 3));
    for (unsigned i = 0; i < 5000; ++i) tick(true, true);
    assert(a.result == CEC_TX_BUSY && done_a == 1 && !a.drive_low && !b.drive_low);
    reset(0);
    assert(cec_phy_request(&a, now, key, 3));
    for (unsigned i = 0; i < 500 && !a.drive_low; ++i) tick(false, true);
    assert(a.drive_low);
    now += 650; // delayed alarm while driving must release the pin
    tick(false, true);
    assert(a.result == CEC_TX_UNKNOWN && done_a == 1 && !a.drive_low);

    reset(0);
    assert(cec_phy_request(&a, now, key, 3));
    for (unsigned i = 0; i < 5000 && !b.drive_low; ++i) tick(false, true);
    assert(b.drive_low); // faulty external sink fails to hold the ACK low
    for (unsigned i = 0; i < 12; ++i) {
        now += CEC_TICK_US;
        cec_phy_tick(&b, now, i < 11, true);
    }
    assert(!b.drive_low);

    reset(0);
    for (unsigned t = 0; t < 4500 + 30 * 2400; t += CEC_TICK_US) {
        const unsigned elapsed = t >= 4500 ? (t - 4500) % 2400 : t;
        tick(t < 4500 ? t < 3700 : elapsed < 1000, true); // invalid bit width
        assert(!a.drive_low && !b.drive_low);
    }
    assert(!frames_a && !frames_b);
}

int main(void) {
    direct();
    polls_and_broadcast();
    arbitration();
    faults();
    return 0;
}
