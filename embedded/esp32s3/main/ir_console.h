#pragma once
#include <stdint.h>
// One command task. Each completed reply is borrowed until the next byte.
const char *ir_console_feed(uint8_t byte);
const char *ir_network_request(char *line);
