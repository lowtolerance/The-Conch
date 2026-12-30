// Dedicated WPA2 SoftAP, one station. No station mode, LAN bridge or cloud.
#include "local_wifi.h"
#include "ir_console.h"
#include "cec_control.h"
#include "cec_service.h"
#include "esp_http_server.h"
#include "esp_wifi.h"
#include "esp_random.h"
#include "bootloader_random.h"
#include "esp_mac.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include <stdio.h>
#include <string.h>

static SemaphoreHandle_t gate;
static nvs_handle_t settings;
static bool online, initialized;
static char password[25], ssid[24], token[33];
static uint32_t next;
static httpd_handle_t server;
extern const uint8_t island[] asm("_binary_island_html_gz_start");
extern const uint8_t island_end[] asm("_binary_island_html_gz_end");

void wifi_lock(void) { xSemaphoreTake(gate,portMAX_DELAY); }
void wifi_unlock(void) { xSemaphoreGive(gate); }
void wifi_unpair(void) { token[0]=0; next=0; }

static void random_hex(char *out, size_t bytes) {
    uint8_t raw[16];
    esp_fill_random(raw,bytes);
    for (size_t i=0;i<bytes;i++) snprintf(out+2*i,3,"%02x",raw[i]);
}

static bool header(httpd_req_t *r, const char *name, const char *expected) {
    char value[64];
    return httpd_req_get_hdr_value_str(r,name,value,sizeof value)==ESP_OK &&
           !strcmp(value,expected);
}

static esp_err_t serve(httpd_req_t *r) {
    if (!header(r,"Host","192.168.4.1")) return httpd_resp_send_err(r,HTTPD_403_FORBIDDEN,"Host");
    httpd_resp_set_hdr(r,"Cache-Control","no-store");
    httpd_resp_set_hdr(r,"X-Frame-Options","DENY");
    if (r->method==HTTP_GET) {
        httpd_resp_set_type(r,"text/html; charset=utf-8");
        httpd_resp_set_hdr(r,"Content-Encoding","gzip");
        return httpd_resp_send(r,(const char *)island,island_end-island);
    }
    // No CORS. Require the board origin and a non-simple custom header.
    if (!header(r,"Origin","http://192.168.4.1") || !header(r,"X-Conch","7"))
        return httpd_resp_send_err(r,HTTPD_403_FORBIDDEN,"Origin");
    bool pair=!strcmp(r->uri,"/pair");
    char line[80], reply[1024];
    size_t n=r->content_len;
    if (n>=sizeof line || (pair && n)) return httpd_resp_send_err(r,HTTPD_400_BAD_REQUEST,"Length");
    for (size_t i=0;i<n;) {
        int got=httpd_req_recv(r,line+i,n-i);
        if (got<=0) return ESP_FAIL;
        i+=got;
    }
    line[n]=0;
    if (xSemaphoreTake(gate,0)!=pdTRUE) return httpd_resp_send_err(r,HTTPD_500_INTERNAL_SERVER_ERROR,"Busy");
    cec_control_tick();
    if (pair) {
        random_hex(token,16);
        next=1;
        snprintf(reply,sizeof reply,"%s",token);
    } else {
        if (!token[0] || !header(r,"X-Session",token) || !wifi_frame(line,n,&next)) {
            wifi_unlock();
            return httpd_resp_send_err(r,HTTPD_403_FORBIDDEN,"Session");
        }
        snprintf(reply,sizeof reply,"%s",ir_network_request(line));
    }
    wifi_unlock();
    httpd_resp_set_type(r,"text/plain");
    return httpd_resp_sendstr(r,reply);
}

static bool start_ap(void) {
    if (!initialized) {
        if (esp_netif_init()!=ESP_OK || esp_event_loop_create_default()!=ESP_OK ||
            !esp_netif_create_default_wifi_ap()) return false;
        wifi_init_config_t init=WIFI_INIT_CONFIG_DEFAULT();
        if (esp_wifi_init(&init)!=ESP_OK || esp_wifi_set_storage(WIFI_STORAGE_RAM)!=ESP_OK ||
            esp_wifi_set_mode(WIFI_MODE_AP)!=ESP_OK) return false;
        initialized=true;
    }
    wifi_config_t config={.ap={.authmode=WIFI_AUTH_WPA2_PSK,.channel=6,.max_connection=1}};
    snprintf((char *)config.ap.ssid,sizeof config.ap.ssid,"%s",ssid);
    snprintf((char *)config.ap.password,sizeof config.ap.password,"%s",password);
    if (esp_wifi_set_config(WIFI_IF_AP,&config)!=ESP_OK || esp_wifi_start()!=ESP_OK) return false;
    httpd_config_t cfg=HTTPD_DEFAULT_CONFIG();
    cfg.stack_size=12288;
    cfg.lru_purge_enable=true;

    const httpd_uri_t routes[]={
        {.uri="/",.method=HTTP_GET,.handler=serve},
        {.uri="/pair",.method=HTTP_POST,.handler=serve},
        {.uri="/command",.method=HTTP_POST,.handler=serve}
    };
    bool ok=httpd_start(&server,&cfg)==ESP_OK;
    for (size_t i=0;ok && i<3;i++) ok=httpd_register_uri_handler(server,&routes[i])==ESP_OK;
    if (!ok) {
        if (server) httpd_stop(server);
        server=NULL;
        esp_wifi_stop();
    }
    online=ok;
    return ok;
}

void wifi_boot(void) {
    gate=xSemaphoreCreateMutex();
    ESP_ERROR_CHECK(gate ? ESP_OK : ESP_ERR_NO_MEM);
    uint8_t mac[6];
    if (esp_read_mac(mac,ESP_MAC_WIFI_SOFTAP)!=ESP_OK || nvs_flash_init()!=ESP_OK ||
        nvs_open("conch_wifi",NVS_READWRITE,&settings)!=ESP_OK) return;
    snprintf(ssid,sizeof ssid,"Conch-%02X%02X%02X",mac[3],mac[4],mac[5]);
    size_t size=sizeof password;
    if (nvs_get_str(settings,"key",password,&size)==ESP_OK && size==sizeof password)
        start_ap();
}

const char *wifi_setup(const char *line) {
    static char info[112];
    if (!settings) return "Wi-Fi storage unavailable";
    if (!strcmp(line,"WIFI OFF")) {
        esp_err_t err=nvs_erase_key(settings,"key");
        if ((err!=ESP_OK && err!=ESP_ERR_NVS_NOT_FOUND) || nvs_commit(settings)!=ESP_OK)
            return "Could not clear Wi-Fi settings";
        cec_close();
        wifi_unpair();
        if (online) {
            httpd_stop(server);
            server=NULL;
            esp_wifi_stop();
            online=false;
        }
        memset(password,0,sizeof password);
        return "Wi-Fi off";
    }
    if (!strcmp(line,"WIFI ON") && !online) {
        // First provisioning uses the chip's internal entropy source before RF starts.
        bootloader_random_enable();
        random_hex(password,12);
        bootloader_random_disable();
        if (!start_ap()) return "Wi-Fi failed. Restart and check settings";
        if (nvs_set_str(settings,"key",password)!=ESP_OK || nvs_commit(settings)!=ESP_OK)
            return "Wi-Fi temporary. Type WIFI for credentials";
    } else if (strcmp(line,"WIFI") && strcmp(line,"WIFI ON")) return "Use WIFI, WIFI ON or WIFI OFF";
    if (!online) return "Wi-Fi off. Type WIFI ON to enable";
    snprintf(info,sizeof info,"%s  WPA2 %s  http://192.168.4.1/",ssid,password);
    return info;
}
