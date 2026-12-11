# LumiWatch — Street Light Fault Reporting System

A runnable smart-city full-stack starter with React/Vite, Express, SQLite, Socket.IO and a low-poly 3D city. The ESP32 is polled by the backend (not by the browser), avoiding browser CORS and HTTPS-to-HTTP mixed-content restrictions.

## Requirements
- Node.js 18.18+ (Node 20 LTS recommended)
- npm
- ESP32 and development PC on the same Wi-Fi network when using hardware mode

## Run locally
```bash
# from the lumiwatch directory
npm install
npm --prefix backend install
npm --prefix frontend install
cp .env.example backend/.env   # Windows: copy .env.example backend\.env
npm run dev
```
Open http://localhost:5173. The API runs on http://localhost:4000. SQLite database is created automatically as `backend/lumiwatch.sqlite` when started from the backend directory. To explicitly seed/migrate, run `npm --prefix backend run seed`.

Default demo administrator: `admin` / `ChangeMe123!`. Change these values in `backend/.env` before deployment. Change `JWT_SECRET` to a long random value. This is a development-ready project scaffold, not a hardened public production deployment; put it behind HTTPS, add CSRF/origin controls, change default credentials, and review privacy/retention requirements before public launch.

## ESP32 setup
1. Keep the ESP32 and PC on the same Wi-Fi network.
2. Find the ESP32's local IP (for example `192.168.1.50`).
3. On first launch the Device Settings modal opens. Enter the IP and port (normally `80`), disable Demo / Simulation Mode, choose backend polling, and Save.
4. Use **Test Connection**. The backend requests `http://<IP>:<PORT>/data` every 3 seconds by default. Set another poll interval in Device Settings.
5. If the ESP32 uses a push model, choose **ESP32 POST ingest** and have the device POST JSON to `http://<PC-LAN-IP>:4000/api/esp32/ingest`.
6. Demo / Simulation Mode produces sensor readings without hardware. Turn it off to use the ESP32.

### Expected ESP32 JSON
```json
{
  "lights": [
    {"id":"SL-001","ldr":2800,"current":0.35,"voltage":229,"lamp_on":true,"brightness_pct":85},
    {"id":"SL-002","ldr":3100,"current":0.0,"voltage":229,"lamp_on":false,"brightness_pct":0}
  ],
  "ambient_lux": 12,
  "timestamp": 1733650000
}
```
The mapping is centralized in `backend/src/config.js` (`DEVICE_MAPPING`). If your ESP32 uses other property names, change those values there. IDs must match seeded/database light IDs (SL-001 through SL-025) or be added to `street_lights`.

### Minimal Arduino ESP32 `/data` endpoint
Install the ArduinoJson library. This example uses placeholder sensor values; replace them with your actual BH1750/LDR/current-sensor readings and Wi-Fi credentials.
```cpp
#include <WiFi.h>
#include <WebServer.h>
#include <ArduinoJson.h>
const char* ssid = "YOUR_WIFI";
const char* password = "YOUR_PASSWORD";
WebServer server(80);
void handleData() {
  StaticJsonDocument<2048> doc;
  JsonArray lights = doc.createNestedArray("lights");
  JsonObject a = lights.createNestedObject();
  a["id"] = "SL-001"; a["ldr"] = analogRead(34); a["current"] = 0.35;
  a["voltage"] = 229; a["lamp_on"] = true; a["brightness_pct"] = 85;
  JsonObject b = lights.createNestedObject();
  b["id"] = "SL-002"; b["ldr"] = analogRead(35); b["current"] = 0.0;
  b["voltage"] = 229; b["lamp_on"] = false; b["brightness_pct"] = 0;
  doc["ambient_lux"] = 12;
  doc["timestamp"] = (uint32_t)(millis() / 1000); // use epoch time from NTP in deployment
  String output; serializeJson(doc, output);
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", output);
}
void setup() {
  Serial.begin(115200); WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) delay(500);
  Serial.println(WiFi.localIP());
  server.on("/data", HTTP_GET, handleData); server.begin();
}
void loop() { server.handleClient(); }
```
CORS headers are included for convenience if you test the endpoint directly, but the production dashboard does not call the device from the browser. For push mode, POST the same JSON to `/api/esp32/ingest`.

## Automatic fault rules
- Night is detected when `ambient_lux < night_lux`.
- Dim: night + lamp on + brightness below `dim_brightness_pct` OR current below `min_current`.
- Not turned on: night + lamp off OR current below `min_current`.
- A fault is created only after `fault_delay_seconds` and duplicate open technical complaints are updated via `last_seen_at`.
- When readings return to normal, active automatic complaints are marked `self_recovered`.
- Thresholds and poll interval are stored in the SQLite `settings` table and editable in Device Settings.

## Main features
- 25 seeded streetlights and 15 sample complaints.
- Public complaint reporting with image-only upload limit of 5 MB, unique complaint ID and citizen tracking.
- Critical fire/electrical-risk warnings and live Socket.IO complaint events.
- Admin JWT login, complaint status/history updates, technician assignment, filters and CSV export.
- Dashboard counters, live 3D city, 2D light list, selected-light telemetry chart and Recharts analytics.
- SQLite migrations/schema and seed initialization are in `backend/src/db.js`.

## Common issues
- **ESP32 unreachable:** confirm PC and ESP32 share the same Wi-Fi, check the ESP32 IP in the serial monitor, firewall rules, port 80 and `/data` response.
- **HTTPS page calling HTTP device:** browsers block this mixed-content request. LumiWatch polls the ESP32 from the backend instead; the browser talks only to the web server.
- **No telemetry:** check `backend/src/config.js` field mapping and ensure the returned light IDs exist in `street_lights`.
- **Native SQLite install errors:** use Node 20 LTS and a supported platform build toolchain, then rerun `npm install`.
- **3D view unavailable:** use the Dashboard's 2D List view; update graphics drivers and enable WebGL in the browser for 3D.
- **Port in use:** change `PORT` in `backend/.env` or the Vite dev port in `frontend/vite.config.js`.
