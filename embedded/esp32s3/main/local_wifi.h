#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
bool wifi_frame(char *line, size_t size, uint32_t *next);
#ifdef ESP_PLATFORM
void wifi_boot(void);
const char *wifi_setup(const char *line);
void wifi_lock(void);
void wifi_unlock(void);
void wifi_unpair(void);
#endif
