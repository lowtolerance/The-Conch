#include "local_wifi.h"
#include <string.h>

// One printable framed request per POST. Never expose the UART menu or
// Wi-Fi configuration. Consume sequence before executing even failed sends.
bool wifi_frame(char *line, size_t size, uint32_t *next) {
    if (size < 13 || size >= 80 || !*next || memcmp(line,"C5 ",3) || line[11]!=' ') return false;
    uint32_t id=0;
    for (size_t i=0; i<size; i++) {
        if (line[i] < 32 || line[i] > 126) return false;
        if (i>=3 && i<11) {
            const char *hex="0123456789abcdef";
            const char *p=strchr(hex,line[i]);
            if (!p) return false;
            id=id*16+(unsigned)(p-hex);
        }
    }
    if (id!=*next) return false;
    ++*next;
    return true;
}
