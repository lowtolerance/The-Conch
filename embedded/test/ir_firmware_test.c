// Hardware boundary doubles. Keep the production record, TAF panel, console,
// service and RMT symbol conversion in the command path on both host OSes.
#include "ir_console.h"
#include "local_wifi.h"
#include "cec_wire.h"
#include "cec_service.h"
#include "cec_control.h"
#include "ir_rmt.h"
#include "ir_service.h"
#include "ir_store.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static uint8_t records[40][IR_RECORD_SIZE];
static size_t sizes[40];
static const char *capture_error, *store_error;
static unsigned saves, sends;
static ir_signal sent;

// Deterministic peers for serial integration. TV and Xbox support CEC.
// The soundbar and streamer have no listener. A TV mute press is ambiguous.
static uint32_t clock_ms;
static uint8_t address = 15;
static cec_message report;
static unsigned bus_writes;
uint32_t cec_now_ms(void) { return clock_ms; }
bool cec_wire_init(void) { return true; }
void cec_wire_set_address(uint8_t addr) { address = addr; }
bool cec_wire_receive(cec_message *out, unsigned timeout_ms) {
    if (report.len) {
        *out = report;
        report.len = 0;
        return true;
    }
    clock_ms += timeout_ms;
    return false;
}
cec_tx_status cec_wire_send(const uint8_t *data, size_t len) {
    assert(len && len <= 16);
    ++bus_writes;
    if (data[0] == 0xee || data[0] == 0xe5 || data[0] == 0xe8) return CEC_TX_NACK;
    assert(address == 14);
    if (len == 2 && data[1] == 0x83 && (data[0] == 0xe0 || data[0] == 0xe4)) {
        bool tv = data[0] == 0xe0;
        report = (cec_message){.len = 5, .data = {tv ? 0x0f : 0x4f, 0x84, tv ? 0 : 0x12, 0, tv ? 0 : 4}};
    }
    if (len == 2 && data[1] == 0x8f)
        report = (cec_message){.len = 3, .data = {((data[0] & 15) << 4) | address, 0x90, 0}};
    if (len == 3 && data[1] == 0x44 && data[2] == 0x43) return CEC_TX_UNKNOWN;
    if (len == 3 && data[1] == 0x44 && data[2] == 0x44)
        report = (cec_message){.len = 4, .data = {0x4e, 0x00, 0x44, 0}};
    return CEC_TX_OK;
}

static size_t index_of(const char *key) {
    for (size_t i = 0; i < ir_key_count; ++i) if (!strcmp(ir_keys[i], key)) return i;
    assert(0);
    return 0;
}

const char *ir_load(const char *key, uint8_t *record, size_t *n) {
    size_t i = index_of(key);
    if (!sizes[i]) return "MISSING";
    assert(*n >= sizes[i]);
    *n = sizes[i];
    memcpy(record, records[i], *n);
    return NULL;
}

const char *ir_save(const char *key, const uint8_t *record, size_t n) {
    if (store_error) return store_error;
    size_t i = index_of(key);
    assert(n <= IR_RECORD_SIZE);
    memcpy(records[i], record, n);
    sizes[i] = n;
    ++saves;
    return NULL;
}

const char *ir_erase(const char *key) {
    sizes[index_of(key)] = 0;
    return NULL;
}

static ir_signal sample(uint32_t hz) {
    ir_signal s = {.carrier_hz = hz, .count = 67, .us = {9000, 4500}};
    for (size_t i = 2; i < s.count; ++i) s.us[i] = i % 4 == 3 ? 1688 : 562;
    return s;
}

const char *ir_rmt_learn(ir_signal *s, uint32_t hz) {
    if (capture_error) return capture_error;
    *s = sample(hz);
    return NULL;
}

const char *ir_rmt_send(const ir_signal *s) {
    assert(ir_valid(s));
    sent = *s;
    ++sends;
    return NULL;
}

static const char *line(const char *text) {
    while (*text) {
        const char *part = ir_console_feed((uint8_t)*text++);
        assert(!part);
    }
    return ir_console_feed('\n');
}

static void conversion(void) {
    ir_signal s = sample(38000), recovered = {0};
    rmt_symbol_word_t symbols[IR_RMT_MAX_SYMBOLS];
    size_t n = ir_rmt_encode(&s, symbols);
    assert(n == 34 && symbols[0].duration0 == 9000 && symbols[0].duration1 == 4500);
    assert(symbols[0].level0 == 1 && !symbols[0].level1);
    assert(symbols[n-1].duration1 == IR_RMT_IDLE_US);
    assert(!ir_rmt_decode(&recovered, 38000, symbols, n));
    assert(recovered.count == 67 && !memcmp(s.us, recovered.us, 67 * sizeof(uint16_t)));
    symbols[n-1].duration1 = 0;
    assert(!ir_rmt_decode(&recovered, 38000, symbols, n));
    symbols[n-1].duration1 = 999;
    assert(ir_rmt_decode(&recovered, 38000, symbols, n));
    symbols[0].level0 = 0;
    assert(ir_rmt_decode(&recovered, 38000, symbols, n));
    assert(ir_rmt_decode(&recovered, 38000, symbols, IR_RMT_MAX_SYMBOLS + 1));
    s.count = IR_MAX_PULSES;
    for (size_t i = 0; i < s.count; ++i) s.us[i] = 500;
    assert(ir_rmt_encode(&s, symbols) == IR_RMT_MAX_SYMBOLS);
    assert(!ir_rmt_decode(&recovered, 56000, symbols, IR_RMT_MAX_SYMBOLS));
    assert(recovered.count == IR_MAX_PULSES);
    uint8_t record[IR_RECORD_SIZE];
    assert(ir_pack(&s, record) == sizeof record);
    assert(ir_unpack(&recovered, record, sizeof record));
    for (size_t i = 0; i < sizeof record; ++i) {
        assert(!ir_unpack(&recovered, record, i));
        record[i] ^= 1;
        assert(!ir_unpack(&recovered, record, sizeof record));
        record[i] ^= 1;
    }
    s.count = 6;
    assert(!ir_valid(&s));
    s.count = 8;
    assert(!ir_valid(&s));
    s.count = IR_MAX_PULSES;
    s.us[0] = 99;
    assert(!ir_valid(&s));
    s.us[0] = IR_RMT_IDLE_US;
    assert(!ir_valid(&s));
    for (size_t i = 0; i < s.count; ++i) s.us[i] = 900;
    assert(!ir_valid(&s)); // mark budget
    for (size_t i = 0; i < s.count; ++i) s.us[i] = (i & 1) ? 2000 : 200;
    assert(!ir_valid(&s)); // total duration
}

static void commands(void) {
    assert(!strcmp(line("C5 000000a1 HELLO"), "C5 000000a1 OK CONCH_IR_1"));
    assert(!strcmp(line("C5 000000a2 LIST"), "C5 000000a2 OK"));
    assert(strstr(line("C5 000000a3 SEND tv.powerOn"), "ERR MISSING"));
    assert(strstr(line("C5 000000a4 LEARN tv.powerOn 20000"), "ERR CARRIER"));
    assert(strstr(line("C5 000000a5 LEARN xyz.unknown 38000"), "ERR SLOT"));
    assert(!saves && !sends);
    assert(strstr(line("C5 000000a6 LEARN tv.powerOn 38000"), "OK 67 38000"));
    assert(strstr(line("C5 000000a7 LIST"), "OK tv.powerOn"));
    assert(strstr(line("C5 000000a8 SEND tv.powerOn x"), "ERR COMMAND"));
    assert(!line("C5 123456789 SEND tv.powerOn"));
    for (int i = 0; i < 100; ++i) ir_console_feed('X');
    assert(!line("C5 000000a9 SEND tv.powerOn"));
    ir_console_feed(0);
    assert(!line("C5 000000aa SEND tv.powerOn"));
    assert(!sends);
    capture_error = "TIMEOUT";
    assert(strstr(line("C5 000000ab LEARN tv.powerOn 56000"), "ERR TIMEOUT"));
    capture_error = NULL;
    store_error = "STORAGE";
    assert(strstr(line("C5 000000ac LEARN tv.powerOn 40000"), "ERR STORAGE"));
    store_error = NULL;
    assert(!strcmp(line("C5 000000ad SEND tv.powerOn"), "C5 000000ad OK"));
    assert(saves == 1 && sends == 1 && sent.carrier_hz == 38000 && sent.count == 67);
    assert(strstr(line("MENU"), "THE CONCH"));
    assert(strstr(line("S"), "Send this signal"));
    ir_console_feed(0);
    line("Y");
    line("Y");
    assert(sends == 1);
    line("EXIT");
    records[0][11] ^= 1;
    assert(strstr(line("C5 000000ae SEND tv.powerOn"), "ERR DAMAGED"));
    assert(sends == 1);
    assert(strstr(line("C5 000000af FORGET tv.powerOn"), "OK"));
    assert(!ir_has(0));
    for (size_t i = 0; i < ir_key_count; ++i) {
        uint16_t count;
        assert(strlen(ir_keys[i]) <= 15 && index_of(ir_keys[i]) == i);
        assert(!ir_capture(i, 36000, &count));
        assert(ir_has(i));
    }
    assert(strstr(line("C5 000000b0 LIST"), ir_keys[ir_key_count-1]));
}

static void mixed_routes(void) {
    unsigned before = sends;
    assert(strstr(line("C5 000000c0 CAPS"), "OK CEC1"));
    assert(strstr(line("C5 000000c1 CEC OPEN 3000 4 1000 4 2000"), "INVALID"));
    assert(strstr(line("C5 000000c2 CEC OPEN 3000 4 1000 8 2000 extra"), "INVALID"));
    assert(strstr(line("C5 000000c3 CEC RUN bar.volumeUp xbox AUTO"), "INACTIVE"));
    assert(bus_writes == 0 && sends == before);
    assert(strstr(line("C5 000000c4 CEC OPEN 3000 4 1000 8 2000"), "OK READY"));
    assert(strstr(line("C5 000000c5 CEC POWER tv"), "OK ON"));
    assert(strstr(line("C5 000000c6 CEC RUN tv.powerOn xbox AUTO"), "OK ACK"));
    assert(strstr(line("C5 000000c7 CEC RUN tv.hdmi1 xbox AUTO"), "OK BROADCAST"));
    assert(strstr(line("C5 000000c8 CEC RUN bar.volumeUp xbox ONLY"), "OK NACK"));
    assert(strstr(line("C5 000000c9 CEC RUN tv.mute xbox AUTO"), "OK UNCERTAIN"));
    assert(strstr(line("C5 000000ca CEC RUN bar.volumeUp xbox AUTO extra"), "INVALID"));
    assert(strstr(line("C5 000000cb CEC RUN tv.invalid xbox AUTO"), "SLOT"));
    assert(sends == before);
    assert(strstr(line("C5 000000cc CEC RUN bar.volumeUp xbox AUTO"), "IR_NACK"));
    assert(strstr(line("C5 000000cd CEC RUN xbox.play xbox AUTO"), "IR_UNSUPPORTED"));
    assert(sends == before + 2);
    assert(strstr(line("CEC"), "HDMI-CEC"));
    assert(strstr(line("bar.mute"), "bar.mute"));
    assert(strstr(line("A"), "Y confirms"));
    line("N");
    assert(sends == before + 2);
    line("A");
    assert(strstr(line("Y"), "IR_NACK"));
    assert(sends == before + 3);
    const unsigned frames = bus_writes;
    assert(strstr(line("C5 000000d0 CEC RUN bar.volumeUp xbox INVALID"), "INVALID"));
    assert(strstr(line("C5 000000d1 CEC RUN bar.volumeUp xbox IR"), "OK IR"));
    assert(bus_writes == frames && sends == before + 4);
    clock_ms += 300000;
    cec_control_tick();
    assert(!cec_active() && address == 15);
    assert(strstr(line("C5 000000ce CEC RUN bar.volumeUp xbox AUTO"), "INACTIVE"));
    assert(strstr(line("C5 000000d2 CEC RUN bar.volumeUp xbox IR"), "INACTIVE"));
    assert(strstr(line("C5 000000cf CEC CLOSE"), "CLOSED"));
    assert(sends == before + 4);
}

int main(int argc, char **argv) {
    assert(ir_key_count <= 40);
    if (argc == 2 && !strcmp(argv[1], "--wifi")) {
        uint32_t next = 1;
        char frame[128];
        while (fgets(frame, sizeof frame, stdin)) {
            size_t n = strcspn(frame, "\r\n");
            frame[n] = 0;
            puts(wifi_frame(frame, n, &next) ? ir_network_request(frame) : "REJECTED");
            fflush(stdout);
        }
        return 0;
    }
    if (argc == 2 && !strcmp(argv[1], "--serial")) {
        int c;
        while ((c = getchar()) != EOF) {
            const char *result = ir_console_feed((uint8_t)c);
            if (result) { puts(result); fflush(stdout); }
        }
        return 0;
    }
    uint32_t seq=1;
    char request[]="C5 00000001 HELLO";
    assert(!wifi_frame("MENU",4,&seq));
    assert(!wifi_frame("C5 00000001 X\n",14,&seq));
    assert(!wifi_frame("C5 00000002 HELLO",17,&seq));
    assert(wifi_frame(request,strlen(request),&seq));
    assert(!wifi_frame(request,strlen(request),&seq));
    assert(!strcmp(ir_network_request(request),"C5 00000001 OK CONCH_IR_1"));
    assert(!*ir_network_request("WIFI ON"));
    conversion();
    commands();
    mixed_routes();
    return 0;
}
