import db from './db.js';
import { DEVICE_MAPPING as M } from './config.js';

let ioRef = null;
let pollTimer = null;
const faultSince = new Map();
let latestTelemetry = null;
let lastGasAlarm = false;
const demoModes = { 1: 0, 2: 0 };
const pendingControl = { 1: null, 2: null };
let lastIngestAt = 0;

export const setIO = io => { ioRef = io; };
export const getTelemetry = () => latestTelemetry;
const setting = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
const emit = (event, data) => ioRef?.emit(event, data);
const complaintId = () => `CMP-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;

const LIGHT_IDS = ['SL-001', 'SL-002'];

function toBool(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val > 0;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    return ['1', 'true', 'on', 'yes', 'working', 'high'].includes(s);
  }
  return false;
}

function mapLightId(rawId, idx) {
  if (rawId !== undefined && rawId !== null && rawId !== '') {
    const s = String(rawId).trim().toUpperCase();
    if (LIGHT_IDS.includes(s)) return s;
    const m = s.match(/(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= LIGHT_IDS.length) return LIGHT_IDS[n - 1];
    }
  }
  return LIGHT_IDS[idx] || null;
}

function toFinite(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Normalize ESP32 JSON payloads into the standard 2-light reading array + rich telemetry.
 * Supports:
 * 1) Gas Safety ESP32 format:
 *    { ambient, ambientPct, fb1, fb2, gas, gasPct, led1, led2, darkness, alarm, warmup, fault1, fault2, rssi, uptime, ip }
 * 2) Previous 2-LED format:
 *    { ambient, ldr1, ldr2, led1, led2, darkness, warning1, warning2 }
 * 3) Standard LumiWatch format:
 *    { lights: [ { id: "SL-001", lamp_on, brightness_pct, ldr, current, voltage }, ... ], ambient_lux }
 */
export function normalizePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid device JSON payload');
  }

  const isGasFormat =
    'fb1' in payload || 'fb2' in payload || 'gas' in payload || 'alarm' in payload;
  const isLegacyLedFormat =
    !isGasFormat &&
    ('led1' in payload || 'led2' in payload) &&
    ('ldr1' in payload || 'ldr2' in payload || 'ambient' in payload || 'darkness' in payload);

  const items = [];
  const ambientLdr = payload.ambient !== undefined
    ? toFinite(payload.ambient, null)
    : (payload.ambient_ldr !== undefined ? toFinite(payload.ambient_ldr, null) : null);
  let ambientLux = payload[M.ambientLux] ?? payload.ambient_lux ?? payload.lux;

  let telemetry = null;

  if (isGasFormat || isLegacyLedFormat) {
    const isDark = 'darkness' in payload ? toBool(payload.darkness) : true;
    if (ambientLux === undefined) {
      ambientLux = isDark ? 10 : 100;
    }

    const warmup = toBool(payload.warmup);
    const gas = toFinite(payload.gas, 0);
    const gasPct = toFinite(payload.gasPct, Math.min(100, Math.round((gas * 100) / 4095)));
    const alarm = toBool(payload.alarm) || (!warmup && gasPct >= 50);
    const ambientPct = toFinite(
      payload.ambientPct,
      ambientLdr !== null ? Math.max(0, Math.min(100, Math.round(100 - (ambientLdr * 100) / 4095))) : (isDark ? 20 : 80)
    );

    const pairs = [
      {
        id: 'SL-001',
        led: payload.led1,
        ldr: 'fb1' in payload ? payload.fb1 : payload.ldr1,
        fault: toBool(payload.fault1),
        warning: toBool(payload.warning1)
      },
      {
        id: 'SL-002',
        led: payload.led2,
        ldr: 'fb2' in payload ? payload.fb2 : payload.ldr2,
        fault: toBool(payload.fault2),
        warning: toBool(payload.warning2)
      }
    ];

    for (const p of pairs) {
      if (p.led === undefined && p.ldr === undefined) continue;
      const lampOn = toBool(p.led);
      const isFault = p.fault;
      const isDim = lampOn && !isFault && p.warning;
      const brightness = !lampOn ? 0 : isFault ? 0 : isDim ? 25 : 100;
      const current = !lampOn ? 0.0 : isFault ? 0.0 : isDim ? 0.15 : 0.35;
      items.push({
        id: p.id,
        ldr: toFinite(p.ldr, 0),
        current,
        voltage: 229,
        lampOn,
        brightness,
        warning: isDim,
        fault: isFault,
        gasAlarm: alarm
      });
    }

    telemetry = {
      ambient: ambientLdr ?? 0,
      ambientPct,
      fb1: toFinite(payload.fb1 ?? payload.ldr1, 0),
      fb2: toFinite(payload.fb2 ?? payload.ldr2, 0),
      gas,
      gasPct,
      led1: toBool(payload.led1),
      led2: toBool(payload.led2),
      darkness: isDark,
      alarm,
      warmup,
      mode1: toFinite(payload.mode1, 0),
      mode2: toFinite(payload.mode2, 0),
      fault1: toBool(payload.fault1),
      fault2: toBool(payload.fault2),
      rssi: payload.rssi !== undefined ? toFinite(payload.rssi, null) : null,
      uptime: payload.uptime !== undefined ? toFinite(payload.uptime, null) : null,
      ip: payload.ip || setting('esp32_ip') || 'Demo',
      received_at: new Date().toISOString()
    };
  } else {
    const arr = Array.isArray(payload[M.lights])
      ? payload[M.lights]
      : Array.isArray(payload.leds)
        ? payload.leds
        : null;

    if (arr) {
      arr.slice(0, LIGHT_IDS.length).forEach((entry, idx) => {
        if (entry && typeof entry === 'object') {
          const id = mapLightId(entry[M.id] ?? entry.led ?? entry.index, idx);
          if (!id) return;
          const rawLamp = entry[M.lampOn] ?? entry.lampOn ?? entry.on ?? entry.state ?? entry.led_on ?? entry.status;
          const lampOn = rawLamp !== undefined ? toBool(rawLamp) : toFinite(entry[M.brightness] ?? entry.brightness, 0) > 0;
          const brightness = toFinite(entry[M.brightness] ?? entry.brightness, lampOn ? 100 : 0);
          const isDim = lampOn && (toBool(entry.warning) || brightness < 35);
          items.push({
            id,
            ldr: toFinite(entry[M.ldr] ?? entry.ldr, 0),
            current: toFinite(entry[M.current] ?? entry.current, !lampOn ? 0 : isDim ? 0.15 : 0.35),
            voltage: toFinite(entry[M.voltage] ?? entry.voltage, 229),
            lampOn,
            brightness,
            warning: isDim,
            fault: toBool(entry.fault),
            gasAlarm: false
          });
        } else {
          const lampOn = toBool(entry);
          items.push({
            id: LIGHT_IDS[idx],
            ldr: 0,
            current: lampOn ? 0.35 : 0,
            voltage: 229,
            lampOn,
            brightness: lampOn ? 100 : 0,
            warning: false,
            fault: false,
            gasAlarm: false
          });
        }
      });
    }
  }

  if (!items.length) {
    throw new Error('Invalid device JSON: lights or leds data is missing');
  }

  return {
    items,
    ambient: toFinite(ambientLux, 12),
    ambientLdr,
    telemetry,
    at: payload[M.timestamp]
      ? new Date(Number(payload[M.timestamp]) * 1000).toISOString()
      : new Date().toISOString()
  };
}

function addReading(light, ambient, ambientLdr, at) {
  db.prepare(
    `INSERT INTO sensor_readings(light_id,ldr,current,voltage,lamp_on,brightness_pct,ambient_lux,ambient_ldr,recorded_at) VALUES(?,?,?,?,?,?,?,?,?)`
  ).run(light.id, light.ldr ?? null, light.current ?? null, light.voltage ?? null, light.lampOn ? 1 : 0, light.brightness ?? null, ambient ?? null, ambientLdr ?? null, at);
}

function createAutoComplaint(lightId, type, priority, note, at) {
  const existing = db.prepare(
    "SELECT id FROM complaints WHERE light_id=? AND type=? AND source='auto' AND status IN ('open','assigned','in_progress')"
  ).get(lightId, type);
  if (existing) {
    db.prepare('UPDATE complaints SET last_seen_at=?,updated_at=? WHERE id=?').run(at, at, existing.id);
    return;
  }
  const id = complaintId();
  db.prepare(
    `INSERT INTO complaints(id,light_id,type,category,source,description,priority,status,created_at,updated_at,last_seen_at) VALUES(?,?,?,'technical','auto',?,?, 'open',?,?,?)`
  ).run(id, lightId, type, note, priority, at, at, at);
  db.prepare(
    'INSERT INTO complaint_history(complaint_id,old_status,new_status,note,changed_by,changed_at) VALUES(?,NULL,?,?,?,?)'
  ).run(id, 'open', 'Automatically generated by ESP32 safety & sensor rules', 'ESP32 System', at);
  emit('critical-alert', { id, light_id: lightId, type, priority });
}

function autoRule(light, ambient, at) {
  const night = Number(ambient) < Number(setting('night_lux') || 30);

  // Instant CRITICAL complaint on high flame concentration
  if (light.gasAlarm) {
    if (light.id === 'SL-001' && !lastGasAlarm) {
      createAutoComplaint(
        'SL-001',
        'Fire / sparks / burning smell',
        'CRITICAL',
        'High flame concentration detected by sensor; streetlights shut off automatically.',
        at
      );
    }
    return;
  }

  let type = null;
  if (light.fault) {
    type = 'Streetlight did not turn on at night';
  } else if (night && light.lampOn && (light.warning || Number(light.brightness) < Number(setting('dim_brightness_pct') || 35) || Number(light.current) < Number(setting('min_current') || 0.05))) {
    type = 'Streetlight is dim';
  } else if (night && (!light.lampOn || Number(light.current) < Number(setting('min_current') || 0.05))) {
    type = 'Streetlight did not turn on at night';
  }

  const key = `${light.id}:${type || 'normal'}`;
  if (type) {
    const since = faultSince.get(key) || Date.now();
    faultSince.set(key, since);
    if (Date.now() - since >= Number(setting('fault_delay_seconds') || 10) * 1000) {
      createAutoComplaint(
        light.id,
        type,
        light.fault ? 'HIGH' : 'MEDIUM',
        light.fault
          ? 'Feedback LDR detected lamp failure while streetlight was commanded ON.'
          : 'Automatically detected by ESP32 sensor monitoring.',
        at
      );
    }
  } else {
    for (const [k] of faultSince) {
      if (k.startsWith(light.id + ':')) faultSince.delete(k);
    }
    db.prepare("UPDATE complaints SET status='self_recovered',resolved_at=?,updated_at=? WHERE light_id=? AND source='auto' AND type IN ('Streetlight is dim','Streetlight did not turn on at night') AND status IN ('open','assigned','in_progress')").run(at, at, light.id);
  }
}

export function processPayload(payload) {
  const { items, ambient, ambientLdr, telemetry, at } = normalizePayload(payload);
  const dimThresh = Number(setting('dim_brightness_pct') || 35);
  const result = [];

  if (telemetry) {
    latestTelemetry = telemetry;
  }

  for (const light of items) {
    if (!db.prepare('SELECT id FROM street_lights WHERE id=?').get(light.id)) continue;
    addReading(light, ambient, ambientLdr, at);
    autoRule(light, ambient, at);

    let status = 'off';
    if (light.gasAlarm) {
      status = 'alarm';
    } else if (light.fault) {
      status = 'faulty';
    } else if (light.lampOn) {
      status = (light.warning || light.brightness < dimThresh) ? 'dim' : 'working';
    }

    db.prepare('UPDATE street_lights SET status=? WHERE id=?').run(status, light.id);
    result.push({ ...light, status, ambient_lux: ambient, ambient_ldr: ambientLdr, recorded_at: at });
  }

  lastGasAlarm = Boolean(telemetry?.alarm);
  emit('sensor-update', { lights: result, telemetry: latestTelemetry, received_at: new Date().toISOString() });
  return result;
}

export async function testDevice(ip, port = '80') {
  const cleanIp = String(ip || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!cleanIp) throw new Error('Enter an ESP32 IP address');
  const url = `http://${cleanIp}:${port}/data`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const r = await fetch(url, { signal: controller.signal });
    if (!r.ok) throw new Error(`Device returned HTTP ${r.status}`);
    const data = await r.json();
    const { items } = normalizePayload(data);
    return { ok: true, message: 'ESP32 responded successfully', sample_lights: items.length };
  } finally {
    clearTimeout(timer);
  }
}

async function poll() {
  const ip = setting('esp32_ip');
  const port = setting('esp32_port') || '80';
  if (setting('demo_mode') === 'true') return;
  if (setting('connection_mode') === 'push') {
    if (lastIngestAt && Date.now() - lastIngestAt > 12000 && setting('device_status') !== 'disconnected') {
      db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('device_status','disconnected')").run();
      emit('device-status', { status: 'disconnected', error: 'No recent push from ESP32' });
    }
    return;
  }
  if (!ip) return;
  try {
    const r = await fetch(`http://${ip}:${port}/data`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    processPayload(await r.json());
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('device_status','connected')").run();
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('last_data_received',?)").run(new Date().toISOString());
    emit('device-status', { status: 'connected' });
  } catch (e) {
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('device_status','disconnected')").run();
    emit('device-status', { status: 'disconnected', error: e.message });
  }
}

export function ingestPayload(payload) {
  const lights = processPayload(payload);
  lastIngestAt = Date.now();
  const now = new Date().toISOString();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('demo_mode','false')").run();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('connection_mode','push')").run();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('device_status','connected')").run();
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('last_data_received',?)").run(now);
  if (payload?.ip) {
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('esp32_ip',?)").run(String(payload.ip));
  }
  emit('device-status', { status: 'connected', mode: 'push' });

  const setMode1 = pendingControl[1] !== null ? pendingControl[1] : -1;
  const setMode2 = pendingControl[2] !== null ? pendingControl[2] : -1;
  pendingControl[1] = null;
  pendingControl[2] = null;

  return { ok: true, processed: lights.length, setMode1, setMode2 };
}

export function getCommands() {
  return {
    mode1: pendingControl[1] !== null ? pendingControl[1] : -1,
    mode2: pendingControl[2] !== null ? pendingControl[2] : -1
  };
}

export function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(poll, Math.max(1, Number(setting('poll_interval') || 1)) * 1000);
  poll();
}

export async function controlDevice(lamp, mode) {
  const cleanLamp = String(lamp || '').toLowerCase();
  const cleanMode = String(mode || '').toLowerCase();
  if (!['1', '2', 'all', 'sl-001', 'sl-002'].includes(cleanLamp)) {
    throw new Error('lamp must be 1, 2, or all');
  }
  if (!['auto', 'on', 'off', 'force_on', 'force_off'].includes(cleanMode)) {
    throw new Error('mode must be auto, on, or off');
  }
  const normMode = cleanMode === 'force_on' ? 'on' : cleanMode === 'force_off' ? 'off' : cleanMode;
  const modeNum = normMode === 'on' ? 1 : normMode === 'off' ? 2 : 0;

  if (setting('demo_mode') === 'true') {
    if (cleanLamp === '1' || cleanLamp === 'sl-001' || cleanLamp === 'all') demoModes[1] = modeNum;
    if (cleanLamp === '2' || cleanLamp === 'sl-002' || cleanLamp === 'all') demoModes[2] = modeNum;
    runDemoTick();
    return { ok: true, mode1: demoModes[1], mode2: demoModes[2], gasOverride: false, demo: true };
  }

  if (setting('connection_mode') === 'push') {
    if (cleanLamp === '1' || cleanLamp === 'sl-001' || cleanLamp === 'all') pendingControl[1] = modeNum;
    if (cleanLamp === '2' || cleanLamp === 'sl-002' || cleanLamp === 'all') pendingControl[2] = modeNum;
    if (latestTelemetry) {
      if (pendingControl[1] !== null) latestTelemetry.mode1 = pendingControl[1];
      if (pendingControl[2] !== null) latestTelemetry.mode2 = pendingControl[2];
    }
    return {
      ok: true,
      queued: true,
      mode1: pendingControl[1] ?? latestTelemetry?.mode1 ?? 0,
      mode2: pendingControl[2] ?? latestTelemetry?.mode2 ?? 0,
      gasOverride: Boolean(latestTelemetry?.alarm)
    };
  }

  const ip = setting('esp32_ip');
  const port = setting('esp32_port') || '80';
  if (!ip) throw new Error('ESP32 IP is not configured');

  const url = `http://${ip}:${port}/control?lamp=${encodeURIComponent(cleanLamp)}&mode=${encodeURIComponent(normMode)}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(`ESP32 returned HTTP ${r.status}`);
  const data = await r.json();
  await poll();
  return data;
}

function runDemoTick() {
  const tick = Math.floor(Date.now() / 3000);
  const isNight = tick % 4 !== 0;
  const led1 = demoModes[1] === 1 ? true : demoModes[1] === 2 ? false : isNight;
  const led2 = demoModes[2] === 1 ? true : demoModes[2] === 2 ? false : isNight;
  const data = {
    ambient: isNight ? 3280 : 2100,
    ambientPct: isNight ? 20 : 49,
    fb1: led1 ? 1850 : 2129,
    fb2: led2 ? 1920 : 2898,
    gas: 778,
    gasPct: 18,
    led1,
    led2,
    darkness: isNight,
    alarm: false,
    warmup: false,
    mode1: demoModes[1],
    mode2: demoModes[2],
    fault1: false,
    fault2: false,
    rssi: -55,
    uptime: Math.floor(process.uptime()),
    ip: 'Demo Simulation'
  };
  try {
    processPayload(data);
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('device_status','connected')").run();
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('last_data_received',?)").run(new Date().toISOString());
    emit('device-status', { status: 'connected', demo: true });
  } catch (e) {
    console.error(e);
  }
}

export function startDemo() {
  setInterval(() => {
    if (setting('demo_mode') !== 'true') return;
    runDemoTick();
  }, 3000);
}
