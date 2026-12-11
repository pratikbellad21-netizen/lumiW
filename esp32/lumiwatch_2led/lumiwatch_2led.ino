#include <WiFi.h>
#include <WebServer.h>
#include <ArduinoJson.h>
#include <time.h>

// ====== Wi-Fi Credentials (update with your Wi-Fi) ======
const char* ssid = "YOUR_WIFI_NAME";
const char* password = "YOUR_WIFI_PASSWORD";
const int WIFI_PORT = 80;

// ====== Hardware Pin Definitions ======
#define AMBIENT_LDR   34
#define FEEDBACK_LDR1 35
#define FEEDBACK_LDR2 32

#define LED1 26
#define LED2 27

// ====== Thresholds ======
const int AMBIENT_THRESHOLD = 3000;      // > 3000 = Daylight (LEDs OFF), <= 3000 = Darkness (LEDs ON)
const int FEEDBACK_LOW_THRESHOLD = 1000; // < 1000 = Low brightness warning (DIM)
const int FEEDBACK_OFF_THRESHOLD = 250;  // < 250  = LED physically OFF / disconnected

// ====== State Variables ======
int ambientValue = 0;
int feedbackValue1 = 0;
int feedbackValue2 = 0;

bool isDarkness = false;
bool led1On = false;
bool led2On = false;
int led1Brightness = 0;
int led2Brightness = 0;

unsigned long lastReadMs = 0;
const unsigned long READ_INTERVAL_MS = 1000;

WebServer server(WIFI_PORT);

int readAveragedAdc(int pin) {
  long total = 0;
  for (int i = 0; i < 8; i++) {
    total += analogRead(pin);
    delayMicroseconds(200);
  }
  return total / 8;
}

void addCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.sendHeader("Cache-Control", "no-store");
}

void handleOptions() {
  addCorsHeaders();
  server.send(204);
}

int calcBrightnessPct(bool commandedOn, int feedbackVal) {
  if (!commandedOn || feedbackVal < FEEDBACK_OFF_THRESHOLD) {
    return 0;
  }
  if (feedbackVal < FEEDBACK_LOW_THRESHOLD) {
    return map(constrain(feedbackVal, FEEDBACK_OFF_THRESHOLD, FEEDBACK_LOW_THRESHOLD),
               FEEDBACK_OFF_THRESHOLD, FEEDBACK_LOW_THRESHOLD, 10, 34);
  }
  return map(constrain(feedbackVal, FEEDBACK_LOW_THRESHOLD, 4095),
             FEEDBACK_LOW_THRESHOLD, 4095, 50, 100);
}

void updateHardwareAndSensors() {
  // Read all LDR sensors
  ambientValue = readAveragedAdc(AMBIENT_LDR);
  feedbackValue1 = readAveragedAdc(FEEDBACK_LDR1);
  feedbackValue2 = readAveragedAdc(FEEDBACK_LDR2);

  // Display sensor readings
  Serial.println("----- SENSOR READINGS -----");
  Serial.print("Ambient LDR: ");
  Serial.println(ambientValue);
  Serial.print("Feedback LDR 1: ");
  Serial.println(feedbackValue1);
  Serial.print("Feedback LDR 2: ");
  Serial.println(feedbackValue2);

  // Ambient light control
  if (ambientValue > AMBIENT_THRESHOLD) {
    isDarkness = false;
    digitalWrite(LED1, LOW);
    digitalWrite(LED2, LOW);

    led1On = false;
    led2On = false;
    led1Brightness = 0;
    led2Brightness = 0;

    Serial.println("DAYLIGHT - BOTH LEDs OFF");
  } else {
    isDarkness = true;
    digitalWrite(LED1, HIGH);
    digitalWrite(LED2, HIGH);

    Serial.println("DARKNESS - BOTH LEDs ON");

    // LED 1 feedback monitoring
    led1Brightness = calcBrightnessPct(true, feedbackValue1);
    led1On = (feedbackValue1 >= FEEDBACK_OFF_THRESHOLD);
    if (!led1On) {
      Serial.println("FAULT: LED 1 OFF / DISCONNECTED");
    } else if (feedbackValue1 < FEEDBACK_LOW_THRESHOLD) {
      Serial.println("WARNING: LED 1 LOW BRIGHTNESS");
    } else {
      Serial.println("LED 1 BRIGHTNESS NORMAL");
    }

    // LED 2 feedback monitoring
    led2Brightness = calcBrightnessPct(true, feedbackValue2);
    led2On = (feedbackValue2 >= FEEDBACK_OFF_THRESHOLD);
    if (!led2On) {
      Serial.println("FAULT: LED 2 OFF / DISCONNECTED");
    } else if (feedbackValue2 < FEEDBACK_LOW_THRESHOLD) {
      Serial.println("WARNING: LED 2 LOW BRIGHTNESS");
    } else {
      Serial.println("LED 2 BRIGHTNESS NORMAL");
    }
  }

  Serial.println("---------------------------");
}

void handleData() {
  StaticJsonDocument<1024> doc;
  JsonArray lights = doc.createNestedArray("lights");

  JsonObject l1 = lights.createNestedObject();
  l1["id"] = "SL-001";
  l1["ldr"] = feedbackValue1;
  l1["current"] = led1On ? (led1Brightness < 35 ? 0.15 : 0.35) : 0.0;
  l1["voltage"] = 229;
  l1["lamp_on"] = led1On;
  l1["brightness_pct"] = led1Brightness;

  JsonObject l2 = lights.createNestedObject();
  l2["id"] = "SL-002";
  l2["ldr"] = feedbackValue2;
  l2["current"] = led2On ? (led2Brightness < 35 ? 0.15 : 0.35) : 0.0;
  l2["voltage"] = 229;
  l2["lamp_on"] = led2On;
  l2["brightness_pct"] = led2Brightness;

  // Map ambient LDR to lux scale expected by LumiWatch (< 30 = Night, >= 30 = Daylight)
  doc["ambient_lux"] = isDarkness ? 10 : 100;
  doc["ambient_ldr"] = ambientValue;
  doc["mode"] = isDarkness ? "DARKNESS" : "DAYLIGHT";
  time_t nowEpoch = time(nullptr);
  doc["timestamp"] = nowEpoch > 100000 ? (uint32_t)nowEpoch : (uint32_t)(millis() / 1000);
  doc["uptime_s"] = millis() / 1000;

  String output;
  serializeJson(doc, output);

  addCorsHeaders();
  server.send(200, "application/json", output);
}

void handleHealth() {
  StaticJsonDocument<256> doc;
  doc["ok"] = true;
  doc["device"] = "LumiWatch ESP32";
  doc["wifi_rssi"] = WiFi.RSSI();
  doc["ip"] = WiFi.localIP().toString();
  doc["uptime_s"] = millis() / 1000;

  String output;
  serializeJson(doc, output);
  addCorsHeaders();
  server.send(200, "application/json", output);
}

void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(ssid, password);

  Serial.print("Connecting to Wi-Fi");
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 30000) {
    delay(500);
    Serial.print(".");
  }

  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("ESP32 IP Address (paste this in LumiWatch): ");
    Serial.println(WiFi.localIP());
    configTzTime("IST-5:30", "pool.ntp.org", "time.nist.gov");
  } else {
    Serial.println("Wi-Fi connection failed. Retrying in the loop.");
  }
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  pinMode(LED1, OUTPUT);
  pinMode(LED2, OUTPUT);
  digitalWrite(LED1, LOW);
  digitalWrite(LED2, LOW);

  Serial.println("Smart Streetlight System Started");
  connectWiFi();

  server.on("/", HTTP_GET, handleData);
  server.on("/data", HTTP_GET, handleData);
  server.on("/health", HTTP_GET, handleHealth);
  server.on("/data", HTTP_OPTIONS, handleOptions);
  server.on("/health", HTTP_OPTIONS, handleOptions);
  server.begin();
  Serial.println("HTTP server started on port 80 (/data)");

  updateHardwareAndSensors();
}

void loop() {
  server.handleClient();

  static unsigned long lastWifiAttemptMs = 0;
  unsigned long now = millis();

  if (WiFi.status() != WL_CONNECTED && now - lastWifiAttemptMs >= 10000) {
    lastWifiAttemptMs = now;
    Serial.println("Wi-Fi disconnected. Reconnecting...");
    WiFi.reconnect();
  }

  if (now - lastReadMs >= READ_INTERVAL_MS) {
    lastReadMs = now;
    updateHardwareAndSensors();
  }
}
