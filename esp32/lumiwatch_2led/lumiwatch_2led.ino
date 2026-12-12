/*
  SMART STREETLIGHT WITH FLAME/GAS SAFETY & CLOUD SYNC - ESP32
  ------------------------------------------------------------
  Parts : ESP32, 3x LDR (+3x 10k), MQ / Flame sensor (analog AO),
          2x street LEDs, 1x red alert LED, buzzer, 16x2 I2C LCD

  PINS
    Ambient LDR   -> GPIO34
    Feedback LDR1 -> GPIO35  (placed facing street LED 1)
    Feedback LDR2 -> GPIO32  (placed facing street LED 2)
    Gas/Flame AO  -> GPIO33  (use a voltage divider if 5V output)
    Street LED 1  -> GPIO26  (via 220 ohm)
    Street LED 2  -> GPIO27  (via 220 ohm)
    Red alert LED -> GPIO25  (via 220 ohm)
    Buzzer (+)    -> GPIO14  (active buzzer)
    LCD I2C       -> SDA GPIO21, SCL GPIO22, VCC 5V, GND

  LIBRARY NEEDED: "LiquidCrystal I2C" (Frank de Brabander) via Library Manager
*/

#include <WiFi.h>
#include <WebServer.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>

// ---------------- WIFI & CLOUD ----------------
const char* ssid      = "oppo";
const char* password  = "12345678";
const char* CLOUD_URL = "https://lumiw-2.onrender.com/api/esp32/ingest";

// Fixed local dashboard address
IPAddress local_IP(192, 168, 175, 178);
IPAddress gateway(192, 168, 175, 1);
IPAddress subnet(255, 255, 255, 0);
IPAddress dns(8, 8, 8, 8);

// ---------------- PINS ----------------
#define AMBIENT_LDR   34
#define FEEDBACK_LDR1 35
#define FEEDBACK_LDR2 32
#define GAS_PIN       33

#define LED1          26
#define LED2          27
#define RED_LED       25
#define BUZZER        14

// ---------------- SETTINGS ----------------
const int DARK_THRESHOLD   = 3000;  // ambient reading above this = night
const int FEEDBACK_FAULT   = 3200;  // LED ON but feedback LDR still above this = lamp fault
const int GAS_ALARM_ON     = 2000;  // sensor raw value to trigger alarm
const int GAS_ALARM_OFF    = 1700;  // must fall below this to clear (hysteresis)
const unsigned long GAS_WARMUP_MS = 20000; // sensor warm-up, alarm ignored

LiquidCrystal_I2C lcd(0x27, 16, 2);  // change to 0x3F if screen stays blank
WebServer server(80);
WiFiClientSecure cloudClient;

// ---------------- STATE ----------------
int ambientValue = 0, feedback1 = 0, feedback2 = 0, gasValue = 0;
bool darkness = false;
bool led1Status = false, led2Status = false;
bool gasAlarm = false;
bool fault1 = false, fault2 = false;
bool staticIP = true;

// Two-way control: 0 = AUTO (LDR), 1 = FORCE ON, 2 = FORCE OFF
int mode1 = 0, mode2 = 0;

unsigned long lastLcd = 0, lastBeep = 0, lastSensor = 0, lastCloud = 0;
bool beepState = false;
int lcdPage = 0;

// ---------------- DASHBOARD ----------------
const char INDEX_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Streetlight Control Center</title>
<style>
:root{
  --bg:#0b1220; --panel:#111a2e; --panel2:#16223b; --line:#22304f;
  --text:#e6edf7; --muted:#8a9bb8; --blue:#38bdf8; --green:#22c55e;
  --red:#ef4444; --amber:#f59e0b;
}
*{box-sizing:border-box}
body{margin:0;font-family:'Segoe UI',Roboto,Arial,sans-serif;background:var(--bg);color:var(--text)}
header{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;
  padding:16px 28px;background:linear-gradient(90deg,#0f1b36,#13294f);border-bottom:1px solid var(--line)}
.brand h1{margin:0;font-size:20px;letter-spacing:1.5px;color:var(--blue)}
.brand p{margin:2px 0 0;font-size:12px;color:var(--muted)}
.conn{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted)}
.dot{width:10px;height:10px;border-radius:50%;background:var(--red)}
.dot.live{background:var(--green);box-shadow:0 0 8px var(--green)}
.banner{margin:20px 28px 0;padding:18px 22px;border-radius:12px;display:flex;align-items:center;
  gap:16px;font-weight:600;border:1px solid var(--line);background:var(--panel)}
.banner .ico{font-size:30px}
.banner small{display:block;font-weight:400;color:var(--muted);margin-top:3px}
.banner.safe{border-color:#14532d;background:linear-gradient(90deg,#0f2a1d,var(--panel))}
.banner.danger{border-color:#7f1d1d;background:linear-gradient(90deg,#3b1212,var(--panel));animation:pulse 1s infinite}
@keyframes pulse{50%{box-shadow:0 0 22px rgba(239,68,68,.55)}}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;padding:20px 28px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:20px}
.card h3{margin:0 0 14px;font-size:12px;letter-spacing:1.2px;color:var(--muted);text-transform:uppercase}
.big{font-size:34px;font-weight:700;color:var(--blue)}
.sub{font-size:12px;color:var(--muted);margin-top:4px}
.bar{height:8px;background:var(--panel2);border-radius:6px;margin-top:14px;overflow:hidden}
.bar>div{height:100%;width:0;background:var(--blue);transition:width .5s}
.pill{display:inline-block;padding:5px 14px;border-radius:20px;font-size:13px;font-weight:700}
.on{background:rgba(34,197,94,.15);color:var(--green)}
.off{background:rgba(138,155,184,.15);color:var(--muted)}
.bad{background:rgba(239,68,68,.18);color:var(--red)}
.warn{background:rgba(245,158,11,.18);color:var(--amber)}
.lamp{display:flex;align-items:center;gap:14px}
.bulb{width:46px;height:46px;border-radius:50%;background:#1e2a45;border:2px solid var(--line);transition:.4s}
.bulb.lit{background:#fde047;box-shadow:0 0 22px #fde047;border-color:#fde047}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:18px;padding:0 28px 20px}
canvas{width:100%;height:170px;display:block}
.log{padding:0 28px 28px}
.log .card{max-height:240px;overflow:auto}
.row{display:flex;gap:12px;font-size:13px;padding:7px 0;border-bottom:1px solid var(--line)}
.row:last-child{border:0}
.row .t{color:var(--muted);min-width:78px}
.sysgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;font-size:13px}
.sysgrid span{color:var(--muted);display:block;font-size:11px}
.ctl{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;flex-wrap:wrap}
.ctl b{font-size:13px}
.seg{display:flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.seg button{background:var(--panel2);color:var(--muted);border:0;padding:8px 12px;font-size:12px;
  font-weight:700;cursor:pointer;border-right:1px solid var(--line)}
.seg button:last-child{border:0}
.seg button:hover{color:var(--text)}
.seg button.act{background:var(--blue);color:#06121f}
.seg button.act.fon{background:var(--green)}
.seg button.act.foff{background:var(--red);color:#fff}
footer{text-align:center;padding:18px;color:var(--muted);font-size:12px;border-top:1px solid var(--line)}
</style>
</head>
<body>

<header>
  <div class="brand">
    <h1>SMART STREETLIGHT CONTROL CENTER</h1>
    <p>ESP32 IoT Monitoring &amp; Flame Safety System</p>
  </div>
  <div class="conn"><span class="dot" id="dot"></span><span id="connText">Connecting...</span>
    <span id="clock" style="margin-left:14px"></span></div>
</header>

<div class="banner safe" id="banner">
  <div class="ico" id="bIco">&#9989;</div>
  <div><span id="bTitle">System Normal</span><small id="bSub">All sensors operating normally</small></div>
</div>

<div class="grid">
  <div class="card">
    <h3>Ambient Light (LDR)</h3>
    <div class="big" id="ambPct">--%</div>
    <div class="sub">Raw: <span id="amb">--</span> &bull; <span id="mode">--</span></div>
    <div class="bar"><div id="ambBar"></div></div>
  </div>
  <div class="card">
    <h3>Flame Concentration</h3>
    <div class="big" id="gasPct" style="color:var(--green)">--%</div>
    <div class="sub">Raw: <span id="gas">--</span> &bull; <span id="gasState">--</span></div>
    <div class="bar"><div id="gasBar" style="background:var(--green)"></div></div>
  </div>
  <div class="card">
    <h3>Street Light 1</h3>
    <div class="lamp"><div class="bulb" id="b1"></div>
      <div><span class="pill off" id="l1">OFF</span>
      <div class="sub">Feedback: <span id="f1">--</span></div></div></div>
    <div style="margin-top:12px"><span class="pill on" id="h1">--</span></div>
  </div>
  <div class="card">
    <h3>Street Light 2</h3>
    <div class="lamp"><div class="bulb" id="b2"></div>
      <div><span class="pill off" id="l2">OFF</span>
      <div class="sub">Feedback: <span id="f2">--</span></div></div></div>
    <div style="margin-top:12px"><span class="pill on" id="h2">--</span></div>
  </div>
  <div class="card">
    <h3>Alert Devices</h3>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <span class="pill off" id="redled">RED LED OFF</span>
      <span class="pill off" id="buzz">BUZZER OFF</span>
    </div>
    <div class="sub" style="margin-top:12px">Triggered automatically on flame detection</div>
  </div>
  <div class="card">
    <h3>Manual Control</h3>
    <div class="ctl"><b>SL-001</b>
      <div class="seg" id="seg1">
        <button data-m="auto" onclick="setMode(1,'auto')">AUTO</button>
        <button data-m="on" class="fon" onclick="setMode(1,'on')">FORCE ON</button>
        <button data-m="off" class="foff" onclick="setMode(1,'off')">FORCE OFF</button>
      </div></div>
    <div class="ctl"><b>SL-002</b>
      <div class="seg" id="seg2">
        <button data-m="auto" onclick="setMode(2,'auto')">AUTO</button>
        <button data-m="on" class="fon" onclick="setMode(2,'on')">FORCE ON</button>
        <button data-m="off" class="foff" onclick="setMode(2,'off')">FORCE OFF</button>
      </div></div>
    <div class="sub">Flame alarm always overrides manual ON for safety.</div>
  </div>
  <div class="card">
    <h3>System Info</h3>
    <div class="sysgrid">
      <div><span>IP Address</span><b id="ip">--</b></div>
      <div><span>WiFi Signal</span><b id="rssi">--</b></div>
      <div><span>Uptime</span><b id="up">--</b></div>
      <div><span>Sensor Warm-up</span><b id="warm">--</b></div>
    </div>
  </div>
</div>

<div class="charts">
  <div class="card"><h3>Ambient Light Trend (%)</h3><canvas id="c1"></canvas></div>
  <div class="card"><h3>Flame Concentration Trend (%)</h3><canvas id="c2"></canvas></div>
</div>

<div class="log">
  <div class="card"><h3>Event Log</h3><div id="log"></div></div>
</div>

<footer>Smart Streetlight &bull; ESP32 &bull; Live update every second</footer>

<script>
const $=id=>document.getElementById(id);
const hist={amb:[],gas:[]}, MAX=60;
let last={}, first=true;

function logEvent(msg,cls){
  const d=document.createElement('div');d.className='row';
  d.innerHTML='<span class="t">'+new Date().toLocaleTimeString()+'</span><span class="pill '+cls+'">'+msg+'</span>';
  $('log').prepend(d);
  while($('log').children.length>40)$('log').removeChild($('log').lastChild);
}

function draw(id,arr,color){
  const c=$(id),r=window.devicePixelRatio||1;
  c.width=c.clientWidth*r;c.height=c.clientHeight*r;
  const x=c.getContext('2d');x.scale(r,r);
  const w=c.clientWidth,h=c.clientHeight;
  x.clearRect(0,0,w,h);
  x.strokeStyle='#22304f';x.fillStyle='#8a9bb8';x.font='10px Arial';x.lineWidth=1;
  for(let i=0;i<=4;i++){const y=10+(h-24)*i/4;
    x.beginPath();x.moveTo(28,y);x.lineTo(w,y);x.stroke();x.fillText(100-i*25,2,y+3);}
  if(arr.length<2)return;
  const st=(w-34)/(MAX-1);
  x.beginPath();
  arr.forEach((v,i)=>{const px=30+i*st,py=10+(h-24)*(1-v/100);i?x.lineTo(px,py):x.moveTo(px,py);});
  x.strokeStyle=color;x.lineWidth=2;x.stroke();
  x.lineTo(30+(arr.length-1)*st,h-14);x.lineTo(30,h-14);x.closePath();
  x.globalAlpha=.12;x.fillStyle=color;x.fill();x.globalAlpha=1;
}

const MODES=['auto','on','off'];
async function setMode(lamp,mode){
  try{
    const r=await fetch('/control?lamp='+lamp+'&mode='+mode,{cache:'no-store'});
    const j=await r.json();
    if(j.ok){
      logEvent('SL-00'+lamp+' set to '+(mode==='auto'?'AUTO (LDR)':'FORCE '+mode.toUpperCase()),'warn');
      if(j.gasOverride&&mode==='on')logEvent('Flame alarm active - lamp stays OFF','bad');
      update();
    }
  }catch(e){logEvent('Control command failed','bad');}
}
function markSeg(id,m){
  document.querySelectorAll('#'+id+' button').forEach(b=>{
    b.classList.toggle('act',b.dataset.m===MODES[m]);
  });
}
function pill(el,txt,cls){el.textContent=txt;el.className='pill '+cls;}
function fmtUp(s){const h=Math.floor(s/3600),m=Math.floor(s%3600/60);return h+'h '+m+'m '+(s%60)+'s';}

async function update(){
  try{
    const d=await (await fetch('/data',{cache:'no-store'})).json();
    $('dot').className='dot live';$('connText').textContent='Live';

    $('amb').textContent=d.ambient;$('ambPct').textContent=d.ambientPct+'%';
    $('ambBar').style.width=d.ambientPct+'%';
    $('mode').textContent=d.darkness?'NIGHT MODE':'DAY MODE';
    $('gas').textContent=d.gas;$('gasPct').textContent=d.gasPct+'%';
    $('gasBar').style.width=d.gasPct+'%';
    const gc=d.alarm?'var(--red)':'var(--green)';
    $('gasPct').style.color=gc;$('gasBar').style.background=gc;
    $('gasState').textContent=d.warmup?'WARMING UP':(d.alarm?'HIGH FLAME':'NORMAL');

    pill($('l1'),d.led1?'ON':'OFF',d.led1?'on':'off');
    pill($('l2'),d.led2?'ON':'OFF',d.led2?'on':'off');
    $('b1').className='bulb'+(d.led1?' lit':'');
    $('b2').className='bulb'+(d.led2?' lit':'');
    $('f1').textContent=d.fb1;$('f2').textContent=d.fb2;

    const hs=(f,l)=>f?['LAMP FAULT','bad']:(l?['BRIGHTNESS OK','on']:['STANDBY','off']);
    let a=hs(d.fault1,d.led1),b=hs(d.fault2,d.led2);
    pill($('h1'),a[0],a[1]);pill($('h2'),b[0],b[1]);

    markSeg('seg1',d.mode1);markSeg('seg2',d.mode2);
    pill($('redled'),d.alarm?'RED LED ON':'RED LED OFF',d.alarm?'bad':'off');
    pill($('buzz'),d.alarm?'BUZZER ON':'BUZZER OFF',d.alarm?'bad':'off');

    $('ip').textContent=d.ip;$('rssi').textContent=d.rssi+' dBm';
    $('up').textContent=fmtUp(d.uptime);
    $('warm').textContent=d.warmup?'In progress':'Ready';

    const bn=$('banner');
    if(d.alarm){
      bn.className='banner danger';$('bIco').innerHTML='&#9888;&#65039;';
      $('bTitle').textContent='HIGH FLAME DETECTED - STREETLIGHTS SHUT OFF';
      $('bSub').textContent='Buzzer and red indicator active. Evacuate and inspect the area.';
    }else{
      bn.className='banner safe';$('bIco').innerHTML='&#9989;';
      $('bTitle').textContent=d.darkness?'System Normal - Night Mode':'System Normal - Day Mode';
      $('bSub').textContent=d.darkness?'Streetlights ON automatically':'Streetlights OFF (daylight)';
    }

    if(!first){
      if(last.alarm!==d.alarm)logEvent(d.alarm?'HIGH FLAME DETECTED - Lights OFF, Buzzer ON':'Flame cleared - System restored',d.alarm?'bad':'on');
      if(last.darkness!==d.darkness)logEvent(d.darkness?'Night detected':'Daylight detected',d.darkness?'warn':'on');
      if(last.fault1!==d.fault1&&d.fault1)logEvent('Street light 1 fault (no light feedback)','bad');
      if(last.fault2!==d.fault2&&d.fault2)logEvent('Street light 2 fault (no light feedback)','bad');
    }else logEvent('Dashboard connected','on');
    last=d;first=false;

    hist.amb.push(d.ambientPct);hist.gas.push(d.gasPct);
    if(hist.amb.length>MAX){hist.amb.shift();hist.gas.shift();}
    draw('c1',hist.amb,'#38bdf8');draw('c2',hist.gas,d.alarm?'#ef4444':'#22c55e');
  }catch(e){
    $('dot').className='dot';$('connText').textContent='Connection lost';
  }
  $('clock').textContent=new Date().toLocaleTimeString();
}
setInterval(update,1000);update();
</script>
</body>
</html>
)rawliteral";

// ---------------- HELPERS ----------------
int toPercentLight(int raw) {              // bright = high %
  return constrain(100 - (raw * 100 / 4095), 0, 100);
}
int toPercentGas(int raw) {
  return constrain(raw * 100 / 4095, 0, 100);
}
bool warmingUp() { return millis() < GAS_WARMUP_MS; }

String buildDataJson() {
  String j = "{";
  j += "\"ambient\":" + String(ambientValue) + ",";
  j += "\"ambientPct\":" + String(toPercentLight(ambientValue)) + ",";
  j += "\"fb1\":" + String(feedback1) + ",";
  j += "\"fb2\":" + String(feedback2) + ",";
  j += "\"gas\":" + String(gasValue) + ",";
  j += "\"gasPct\":" + String(toPercentGas(gasValue)) + ",";
  j += "\"led1\":" + String(led1Status ? "true" : "false") + ",";
  j += "\"led2\":" + String(led2Status ? "true" : "false") + ",";
  j += "\"darkness\":" + String(darkness ? "true" : "false") + ",";
  j += "\"alarm\":" + String(gasAlarm ? "true" : "false") + ",";
  j += "\"warmup\":" + String(warmingUp() ? "true" : "false") + ",";
  j += "\"mode1\":" + String(mode1) + ",";
  j += "\"mode2\":" + String(mode2) + ",";
  j += "\"fault1\":" + String(fault1 ? "true" : "false") + ",";
  j += "\"fault2\":" + String(fault2 ? "true" : "false") + ",";
  j += "\"rssi\":" + String(WiFi.RSSI()) + ",";
  j += "\"uptime\":" + String(millis() / 1000) + ",";
  j += "\"ip\":\"" + WiFi.localIP().toString() + "\"";
  j += "}";
  return j;
}

void applyLampOutputs() {
  if (gasAlarm) {
    led1Status = false;
    led2Status = false;
  } else {
    led1Status = (mode1 == 1) ? true : (mode1 == 2) ? false : darkness;
    led2Status = (mode2 == 1) ? true : (mode2 == 2) ? false : darkness;
  }
  digitalWrite(LED1, led1Status);
  digitalWrite(LED2, led2Status);
  fault1 = led1Status && feedback1 > FEEDBACK_FAULT;
  fault2 = led2Status && feedback2 > FEEDBACK_FAULT;
  digitalWrite(RED_LED, gasAlarm ? HIGH : LOW);
}

int parseCmdMode(const String& body, const char* key) {
  int idx = body.indexOf(key);
  if (idx < 0) return -1;
  int start = idx + strlen(key);
  while (start < (int)body.length() && body[start] == ' ') start++;
  if (start < (int)body.length() && body[start] == '-') return -1;
  int val = body.substring(start).toInt();
  return (val >= 0 && val <= 2) ? val : -1;
}

void pushToCloud() {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  http.setTimeout(2500);
  if (!http.begin(cloudClient, CLOUD_URL)) return;
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(buildDataJson());
  if (code == 200) {
    String resp = http.getString();
    int m1 = parseCmdMode(resp, "\"setMode1\":");
    int m2 = parseCmdMode(resp, "\"setMode2\":");
    if (m1 >= 0) mode1 = m1;
    if (m2 >= 0) mode2 = m2;
    if (m1 >= 0 || m2 >= 0) applyLampOutputs();
  }
  http.end();
}

void handleRoot() {
  server.send_P(200, "text/html", INDEX_HTML);
}

void handleData() {
  server.sendHeader("Cache-Control", "no-store");
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", buildDataJson());
}

void handleControl() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");

  if (server.method() == HTTP_OPTIONS) {
    server.send(204);
    return;
  }

  String lamp = server.arg("lamp");
  String m    = server.arg("mode");
  m.toLowerCase();

  int newMode;
  if (m == "auto")                         newMode = 0;
  else if (m == "on"  || m == "force_on")  newMode = 1;
  else if (m == "off" || m == "force_off") newMode = 2;
  else {
    server.send(400, "application/json", "{\"ok\":false,\"error\":\"mode must be auto|on|off\"}");
    return;
  }

  if (lamp == "1" || lamp == "sl-001")      mode1 = newMode;
  else if (lamp == "2" || lamp == "sl-002") mode2 = newMode;
  else if (lamp == "all")                   { mode1 = newMode; mode2 = newMode; }
  else {
    server.send(400, "application/json", "{\"ok\":false,\"error\":\"lamp must be 1|2|all\"}");
    return;
  }

  applyLampOutputs();
  String r = "{\"ok\":true,\"mode1\":" + String(mode1) + ",\"mode2\":" + String(mode2) +
             ",\"gasOverride\":" + String(gasAlarm ? "true" : "false") + "}";
  server.send(200, "application/json", r);
  Serial.println("Control: lamp=" + lamp + " mode=" + m);
}

int readAvg(int pin) {
  long s = 0;
  for (int i = 0; i < 8; i++) s += analogRead(pin);
  return s / 8;
}

void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.config(local_IP, gateway, subnet, dns);
  WiFi.begin(ssid, password);

  lcd.clear();
  lcd.print("Connecting WiFi");
  Serial.print("Connecting to WiFi");

  unsigned long t = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t < 12000) {
    delay(500);
    Serial.print(".");
  }

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("\nStatic IP failed, trying DHCP...");
    staticIP = false;
    WiFi.disconnect();
    WiFi.config(IPAddress(0, 0, 0, 0), IPAddress(0, 0, 0, 0), IPAddress(0, 0, 0, 0));
    WiFi.begin(ssid, password);
    while (WiFi.status() != WL_CONNECTED) {
      delay(500);
      Serial.print(".");
    }
  }

  Serial.println("\nWiFi Connected!");
  Serial.print("Dashboard: http://");
  Serial.println(WiFi.localIP());
}

void updateLCD() {
  lcd.clear();
  if (gasAlarm) {
    lcd.setCursor(0, 0);
    lcd.print("!! FLAME ALERT !!");
    lcd.setCursor(0, 1);
    lcd.print("Lights OFF Val:");
    lcd.print(toPercentGas(gasValue) > 99 ? 99 : toPercentGas(gasValue));
    return;
  }
  if (lcdPage == 0) {
    lcd.setCursor(0, 0);
    lcd.print(darkness ? "Night - Lights ON" : "Day - Lights OFF");
    lcd.setCursor(0, 1);
    lcd.print(warmingUp() ? "Sensor: warming" : "Flame: Normal");
  } else if (lcdPage == 1) {
    lcd.setCursor(0, 0);
    lcd.print("Light:");
    lcd.print(toPercentLight(ambientValue));
    lcd.print("% F:");
    lcd.print(toPercentGas(gasValue));
    lcd.print("%");
    lcd.setCursor(0, 1);
    lcd.print("L1:");
    lcd.print(fault1 ? "ERR" : (led1Status ? "ON " : "OFF"));
    lcd.print(" L2:");
    lcd.print(fault2 ? "ERR" : (led2Status ? "ON " : "OFF"));
  } else {
    lcd.setCursor(0, 0);
    lcd.print("Dashboard IP:");
    lcd.setCursor(0, 1);
    lcd.print(WiFi.localIP());
  }
}

// ---------------- SETUP ----------------
void setup() {
  Serial.begin(115200);

  pinMode(LED1, OUTPUT);
  pinMode(LED2, OUTPUT);
  pinMode(RED_LED, OUTPUT);
  pinMode(BUZZER, OUTPUT);
  digitalWrite(LED1, LOW);
  digitalWrite(LED2, LOW);
  digitalWrite(RED_LED, LOW);
  digitalWrite(BUZZER, LOW);

  analogReadResolution(12);

  Wire.begin(21, 22);
  lcd.init();
  lcd.backlight();
  lcd.setCursor(0, 0);
  lcd.print("Smart Streetlight");
  lcd.setCursor(0, 1);
  lcd.print("Cloud Sync Sys");
  delay(1500);

  connectWiFi();
  cloudClient.setInsecure();

  server.on("/", handleRoot);
  server.on("/data", handleData);
  server.on("/control", HTTP_ANY, handleControl);
  server.begin();

  lcd.clear();
  lcd.print("Dashboard Ready");
  lcd.setCursor(0, 1);
  lcd.print(WiFi.localIP());
  delay(2500);
}

// ---------------- LOOP ----------------
void loop() {
  server.handleClient();

  // ---- read sensors every 100 ms ----
  if (millis() - lastSensor >= 100) {
    lastSensor = millis();

    ambientValue = readAvg(AMBIENT_LDR);
    feedback1    = readAvg(FEEDBACK_LDR1);
    feedback2    = readAvg(FEEDBACK_LDR2);
    gasValue     = readAvg(GAS_PIN);

    if (ambientValue > DARK_THRESHOLD + 100) darkness = true;
    else if (ambientValue < DARK_THRESHOLD - 100) darkness = false;

    if (!warmingUp()) {
      if (gasValue > GAS_ALARM_ON) gasAlarm = true;
      else if (gasValue < GAS_ALARM_OFF) gasAlarm = false;
    }

    applyLampOutputs();
  }

  // ---- push live telemetry & receive cloud Two-Way Control every 1.5 s ----
  if (millis() - lastCloud >= 1500) {
    lastCloud = millis();
    pushToCloud();
  }

  // ---- buzzer: beeping pattern during alarm ----
  if (gasAlarm) {
    if (millis() - lastBeep >= 300) {
      lastBeep = millis();
      beepState = !beepState;
      digitalWrite(BUZZER, beepState);
    }
  } else {
    beepState = false;
    digitalWrite(BUZZER, LOW);
  }

  // ---- LCD refresh ----
  unsigned long interval = gasAlarm ? 500 : 2500;
  if (millis() - lastLcd >= interval) {
    lastLcd = millis();
    updateLCD();
    lcdPage = (lcdPage + 1) % 3;
  }
}
