import React, { useEffect, useRef, useState } from 'react';
import { Routes, Route, NavLink, Link, useNavigate, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { api, SOCKET_URL, mediaUrl } from './lib/api';
import City from './components/City';
import {
  Settings as Gear,
  Lightbulb,
  Search,
  Download,
  Wifi,
  WifiOff,
  Volume2,
  VolumeX,
  MessageCircle,
  ShieldAlert,
  CheckCircle2,
  Zap
} from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, LineChart, Line, AreaChart, Area } from 'recharts';

const TYPES = [
  'Streetlight pole is bent / damaged',
  'Overhanging / loose / exposed wires',
  'Current dripping / electric shock risk',
  'Other'
];

const DEFAULT_TECHNICIANS = [
  { name: 'Pratik', phone: '9535159598' },
  { name: 'Dileep', phone: '8971811544' },
  { name: 'Fayaz', phone: '7483595770' },
  { name: 'Druva', phone: '8431392283' }
];

function playAlertBeep(critical = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = critical ? 'square' : 'sine';
    osc.frequency.value = critical ? 880 : 620;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (critical ? 0.28 : 0.16));
  } catch {}
}

function parseIpAndPort(rawIp, fallbackPort = '80') {
  let clean = String(rawIp || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  let port = String(fallbackPort || '80').trim() || '80';
  if (clean.includes(':')) {
    const [host, p] = clean.split(':');
    clean = host.trim();
    if (p) port = p.trim();
  }
  return { ip: clean, port };
}

function formatUptime(sec) {
  if (sec == null) return '—';
  const s = Number(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m ${s % 60}s`;
}

function formatWhatsAppUrl(phone, complaintId) {
  const digits = String(phone || '').replace(/\D/g, '');
  const intl = digits.length === 10 ? `91${digits}` : digits;
  const text = complaintId
    ? `Hello, I am following up on streetlight complaint ${complaintId}.`
    : 'Hello, I am following up on my streetlight complaint.';
  return `https://api.whatsapp.com/send?phone=${intl}&text=${encodeURIComponent(text)}`;
}

function getLightVisualState(light, gasAlarm = false) {
  if (gasAlarm || light.status === 'alarm') {
    return { label: 'FLAME SHUTOFF', color: '#ef4444', bg: 'rgba(127,29,29,0.4)', border: '#ef4444' };
  }
  if (light.status === 'faulty') {
    return { label: 'LAMP FAULT', color: '#ef4444', bg: 'rgba(127,29,29,0.35)', border: '#ef4444' };
  }
  const isOn = light.lamp_on === 1 || light.lamp_on === true || light.status === 'working' || light.status === 'dim';
  const isOff = !isOn || light.status === 'off';
  const isDim = !isOff && (light.status === 'dim' || (light.brightness_pct != null && Number(light.brightness_pct) < 35));
  if (isOff) return { label: 'OFF', color: '#94a3b8', bg: 'rgba(30,41,59,0.45)', border: '#475569' };
  if (isDim) return { label: 'DIM', color: '#fbbf24', bg: 'rgba(120,53,15,0.35)', border: '#fbbf24' };
  return { label: 'ON', color: '#4ade80', bg: 'rgba(20,83,45,0.35)', border: '#4ade80' };
}

function App() {
  const [lights, setLights] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [stats, setStats] = useState({});
  const [toast, setToast] = useState('');
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [device, setDevice] = useState({});
  const [telemetry, setTelemetry] = useState(null);
  const [trend, setTrend] = useState([]);
  const [events, setEvents] = useState([]);
  const [technicians, setTechnicians] = useState(DEFAULT_TECHNICIANS);
  const [muted, setMuted] = useState(false);
  const [selected, setSelected] = useState(null);
  const navigate = useNavigate();

  const prevTelemetryRef = useRef(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const pushEvent = (msg, tone = 'on') => {
    setEvents(prev => [{ id: Date.now() + Math.random(), time: new Date().toLocaleTimeString(), msg, tone }, ...prev].slice(0, 30));
  };

  const applyTelemetry = t => {
    if (!t) return;
    setTelemetry(t);
    setTrend(prev => [
      ...prev,
      { time: new Date().toLocaleTimeString(), ambientPct: t.ambientPct ?? 0, gasPct: t.gasPct ?? 0 }
    ].slice(-60));

    const prev = prevTelemetryRef.current;
    if (!prev) {
      pushEvent('Dashboard connected to telemetry stream', 'on');
    } else {
      if (prev.alarm !== t.alarm) {
        pushEvent(t.alarm ? 'HIGH FLAME DETECTED - Lights OFF, Buzzer ON' : 'Flame cleared - System restored', t.alarm ? 'bad' : 'on');
        if (t.alarm && !mutedRef.current) playAlertBeep(true);
      }
      if (prev.darkness !== t.darkness) {
        pushEvent(t.darkness ? 'Night detected' : 'Daylight detected', t.darkness ? 'warn' : 'on');
      }
      if (!prev.fault1 && t.fault1) {
        pushEvent('Street light 1 fault (no light feedback)', 'bad');
        if (!mutedRef.current) playAlertBeep(false);
      }
      if (!prev.fault2 && t.fault2) {
        pushEvent('Street light 2 fault (no light feedback)', 'bad');
        if (!mutedRef.current) playAlertBeep(false);
      }
    }
    prevTelemetryRef.current = t;
  };

  const refresh = async (includeTelemetry = false) => {
    try {
      const reqs = [
        api.get('/lights'),
        api.get('/complaints'),
        api.get('/stats'),
        api.get('/settings')
      ];
      if (includeTelemetry) reqs.push(api.get('/telemetry'));
      const res = await Promise.all(reqs);
      setLights(res[0].data);
      setComplaints(res[1].data);
      setStats(res[2].data);
      setDevice(res[3].data);
      if (includeTelemetry && res[4]?.data) applyTelemetry(res[4].data);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    refresh(true);
    api.get('/technicians').then(r => { if (Array.isArray(r.data) && r.data.length) setTechnicians(r.data); }).catch(() => {});

    const s = io(SOCKET_URL);
    s.on('sensor-update', payload => {
      if (payload?.telemetry) applyTelemetry(payload.telemetry);
      refresh(false);
    });
    s.on('device-status', statusObj => {
      setDevice(prev => ({ ...prev, device_status: statusObj?.status || prev.device_status }));
    });
    s.on('new-complaint', c => {
      setToast(`New complaint ${c.id} · ${c.priority}`);
      if (c.priority === 'CRITICAL' && !mutedRef.current) playAlertBeep(true);
      refresh(false);
    });
    s.on('critical-alert', c => {
      setToast(`⚠ Alert: ${c.type} (${c.light_id})`);
      if (!mutedRef.current) playAlertBeep(c.priority === 'CRITICAL');
      refresh(false);
    });
    s.on('complaint-updated', () => refresh(false));

    const timer = setInterval(() => refresh(false), 5000);
    return () => {
      s.disconnect();
      clearInterval(timer);
    };
  }, []);

  return (
    <>
      <header className="shell" style={{ paddingBottom: 5 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <Link to="/" style={{ textDecoration: 'none', color: 'white', fontSize: 22, fontWeight: 850 }}>
            <span className="amber">✦</span> LumiWatch
          </Link>
          <nav className="nav">
            <NavLink to="/dashboard">Live City</NavLink>
            <NavLink to="/report">Report</NavLink>
            <NavLink to="/track">Track</NavLink>
            <NavLink to="/admin">Admin</NavLink>
            <button
              aria-label={muted ? 'Unmute alert sounds' : 'Mute alert sounds'}
              title={muted ? 'Unmute alert sounds' : 'Mute alert sounds'}
              className="btn secondary"
              onClick={() => setMuted(!muted)}
            >
              {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
            </button>
          </nav>
        </div>
      </header>

      {toast && (
        <div className="toast" role="status">
          {toast}
          <button onClick={() => setToast('')} style={{ marginLeft: 15, background: 'none', border: 0, color: 'white' }}>✕</button>
        </div>
      )}

      <main className="shell">
        <Routes>
          <Route
            path="/"
            element={
              <Home
                stats={stats}
                lights={lights}
                complaints={complaints}
                device={device}
                telemetry={telemetry}
                onPick={setSelected}
              />
            }
          />
          <Route
            path="/dashboard"
            element={
              <Dashboard
                stats={stats}
                lights={lights}
                complaints={complaints}
                device={device}
                telemetry={telemetry}
                trend={trend}
                events={events}
                onPick={setSelected}
                selected={selected}
                onReport={() => navigate('/report', { state: { light_id: selected } })}
              />
            }
          />
          <Route path="/report" element={<Report lights={lights} onDone={() => refresh(false)} />} />
          <Route path="/track" element={<Track technicians={technicians} />} />
          <Route path="/track/:id" element={<Track technicians={technicians} />} />
          <Route
            path="/admin"
            element={
              <Admin
                stats={stats}
                technicians={technicians}
                device={device}
                telemetry={telemetry}
                refresh={() => refresh(true)}
                onOpenSettings={() => setDeviceOpen(true)}
                onOpenDashboard={() => navigate('/dashboard')}
              />
            }
          />
        </Routes>
      </main>

      {deviceOpen && (
        <DeviceModal
          device={device}
          setDevice={setDevice}
          close={() => setDeviceOpen(false)}
          refresh={() => refresh(true)}
          onGoDashboard={() => navigate('/dashboard')}
        />
      )}

      <footer className="shell muted" style={{ fontSize: 12 }}>
        LumiWatch · Smart Streetlight &amp; Flame Safety Control Center · 2-LED Live Monitoring
      </footer>
    </>
  );
}

function IpConnectBar({ device, refresh, onConnected, compact = false }) {
  const [ipInput, setIpInput] = useState(device.esp32_ip || '192.168.175.178');
  const [portInput, setPortInput] = useState(device.esp32_port || '80');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (device.esp32_ip) setIpInput(device.esp32_ip);
    if (device.esp32_port) setPortInput(device.esp32_port);
  }, [device.esp32_ip, device.esp32_port]);

  const isDemo = device.demo_mode === 'true';
  const isPush = device.connection_mode === 'push';
  const isConnected = device.device_status === 'connected' && !isDemo;

  async function enablePushMode() {
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await api.post('/settings', { demo_mode: 'false', connection_mode: 'push' });
      setStatusMsg('Switched to Cloud Push mode. Waiting for ESP32 POST to /api/esp32/ingest.');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleConnect(e) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    const { ip, port } = parseIpAndPort(ipInput, portInput);
    if (!ip) {
      setErrorMsg('Please paste your Wi-Fi ESP32 IP address (e.g. 192.168.175.178).');
      return;
    }
    setBusy(true);
    try {
      await api.post('/settings', {
        esp32_ip: ip,
        esp32_port: port,
        demo_mode: 'false',
        connection_mode: 'poll',
        poll_interval: device.poll_interval || '1'
      });
      setIpInput(ip);
      setPortInput(port);
      try {
        const testRes = await api.post('/esp32/test', { ip, port });
        setStatusMsg(`Connected to ${ip}:${port} (${testRes.data.sample_lights} LEDs synced).`);
      } catch (testErr) {
        setStatusMsg(`Saved IP ${ip}:${port}. Polling started (device check: ${testErr.response?.data?.message || 'waiting for /data'}).`);
      }
      await refresh();
      if (onConnected) onConnected();
    } catch (err) {
      setErrorMsg(err.response?.data?.error || 'Failed to save IP settings.');
    } finally {
      setBusy(false);
    }
  }

  async function enableDemo() {
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      await api.post('/settings', { demo_mode: 'true' });
      setStatusMsg('Switched to Demo Simulation Mode.');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ marginTop: compact ? 0 : 16, marginBottom: 16, borderColor: isConnected ? '#22c55e' : '#344a63' }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <div className="row">
          {isConnected ? <Wifi size={18} color="#4ade80" /> : <WifiOff size={18} color="#fbbf24" />}
          <strong>Hardware Wi-Fi Connection (ESP32 IP → Live Dashboard)</strong>
        </div>
        <span
          className="badge"
          style={{
            background: isDemo ? '#3b2f13' : isConnected ? '#14532d' : '#7f1d1d',
            color: isDemo ? '#fbbf24' : isConnected ? '#86efac' : '#fecaca'
          }}
        >
          {isDemo
            ? '● DEMO SIMULATION'
            : isConnected
              ? `● LIVE HARDWARE · ${isPush ? 'CLOUD PUSH' : device.esp32_ip}`
              : `● DISCONNECTED · ${isPush ? 'WAITING FOR ESP32 PUSH' : (device.esp32_ip || 'No IP')}`}
        </span>
      </div>
      <form onSubmit={handleConnect} className="row" style={{ alignItems: 'stretch' }}>
        <input
          className="input"
          style={{ flex: '2 1 240px' }}
          value={ipInput}
          onChange={e => setIpInput(e.target.value)}
          placeholder="Paste Wi-Fi IP address (e.g. 192.168.175.178)"
          aria-label="ESP32 Wi-Fi IP Address"
        />
        <input
          className="input"
          style={{ width: 90 }}
          value={portInput}
          onChange={e => setPortInput(e.target.value)}
          placeholder="Port"
          aria-label="Port"
        />
        <button className="btn" type="submit" disabled={busy}>
          {busy ? 'Connecting...' : onConnected ? 'Connect & Open Dashboard' : 'Connect & Sync'}
        </button>
        <button className="btn secondary" type="button" disabled={busy} onClick={enablePushMode}>
          Cloud Push Mode
        </button>
        {!isDemo && (
          <button className="btn secondary" type="button" disabled={busy} onClick={enableDemo}>
            Use Demo
          </button>
        )}
      </form>
      {statusMsg && <div className="muted" style={{ marginTop: 8, fontSize: 13 }}>{statusMsg}</div>}
      {errorMsg && <div className="danger" style={{ marginTop: 8, fontSize: 13 }}>{errorMsg}</div>}
    </div>
  );
}

function LedSyncPanel({ lights = [], telemetry = null, device = {}, onPick }) {
  const ambientLux = lights[0]?.ambient_lux;
  const ambientLdr = telemetry?.ambient ?? lights[0]?.ambient_ldr;
  const ambientPct = telemetry?.ambientPct ?? (ambientLdr != null ? Math.max(0, Math.min(100, Math.round(100 - (ambientLdr * 100) / 4095))) : null);
  const nightThreshold = Number(device.night_lux || 30);
  const isDarkness = telemetry ? telemetry.darkness : (ambientLux != null ? Number(ambientLux) < nightThreshold : null);

  const gasAlarm = Boolean(telemetry?.alarm);
  const gasRaw = telemetry?.gas;
  const gasPct = telemetry?.gasPct;
  const warmup = Boolean(telemetry?.warmup);

  // Energy savings estimate (assuming 60W per streetlight)
  const activeWatts = lights.reduce((sum, l) => {
    const st = getLightVisualState(l, gasAlarm);
    if (st.label === 'ON') return sum + 60;
    if (st.label === 'DIM') return sum + 20;
    return sum;
  }, 0);
  const savedWatts = Math.max(0, 120 - activeWatts);

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        className="panel"
        role={gasAlarm ? 'alert' : 'status'}
        style={{
          marginBottom: 14,
          borderColor: gasAlarm ? '#ef4444' : '#14532d',
          background: gasAlarm
            ? 'linear-gradient(90deg, #450a0a, #1c1917)'
            : 'linear-gradient(90deg, #0f2a1d, rgba(16,29,48,0.92))',
          display: 'flex',
          alignItems: 'center',
          gap: 14
        }}
      >
        {gasAlarm ? <ShieldAlert size={30} color="#ef4444" /> : <CheckCircle2 size={28} color="#22c55e" />}
        <div>
          <div style={{ fontWeight: 800, fontSize: 17, color: gasAlarm ? '#fecaca' : '#e5edf7' }}>
            {gasAlarm
              ? 'HIGH FLAME CONCENTRATION DETECTED — STREETLIGHTS SHUT OFF'
              : isDarkness === null
                ? 'System Normal'
                : isDarkness
                  ? 'System Normal — Night Mode'
                  : 'System Normal — Day Mode'}
          </div>
          <div className="muted" style={{ fontSize: 13 }}>
            {gasAlarm
              ? 'Red alert LED and buzzer active. "Fire / sparks / burning smell" complaint reported automatically.'
              : isDarkness
                ? 'Streetlights ON automatically'
                : 'Streetlights OFF (daylight)'}
          </div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', marginBottom: 14 }}>
        <div className="panel">
          <div className="muted" style={{ fontSize: 12, textTransform: 'uppercase' }}>Ambient Light (LDR)</div>
          <div className="stat" style={{ color: '#38bdf8', margin: '6px 0' }}>{ambientPct != null ? `${ambientPct}%` : '—'}</div>
          <div className="muted" style={{ fontSize: 12 }}>
            Raw: {ambientLdr ?? '—'} · {isDarkness ? 'NIGHT MODE' : isDarkness === false ? 'DAY MODE' : 'Waiting'}
          </div>
          <div style={{ height: 7, background: '#16223b', borderRadius: 6, marginTop: 10, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${ambientPct ?? 0}%`, background: '#38bdf8', transition: 'width .4s' }} />
          </div>
        </div>

        <div className="panel" style={{ borderColor: gasAlarm ? '#ef4444' : '#26384f' }}>
          <div className="muted" style={{ fontSize: 12, textTransform: 'uppercase' }}>Flame Concentration</div>
          <div className="stat" style={{ color: gasAlarm ? '#ef4444' : '#22c55e', margin: '6px 0' }}>
            {gasPct != null ? `${gasPct}%` : '—'}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            Raw: {gasRaw ?? '—'} · {warmup ? 'WARMING UP' : gasAlarm ? 'HIGH FLAME' : 'NORMAL'}
          </div>
          <div style={{ height: 7, background: '#16223b', borderRadius: 6, marginTop: 10, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${gasPct ?? 0}%`, background: gasAlarm ? '#ef4444' : '#22c55e', transition: 'width .4s' }} />
          </div>
        </div>

        <div className="panel">
          <div className="muted" style={{ fontSize: 12, textTransform: 'uppercase' }}>Alert Devices &amp; System</div>
          <div className="row" style={{ margin: '8px 0' }}>
            <span className="badge" style={{ background: gasAlarm ? '#7f1d1d' : '#1e293b', color: gasAlarm ? '#fecaca' : '#94a3b8' }}>
              {gasAlarm ? 'RED LED ON' : 'RED LED OFF'}
            </span>
            <span className="badge" style={{ background: gasAlarm ? '#7f1d1d' : '#1e293b', color: gasAlarm ? '#fecaca' : '#94a3b8' }}>
              {gasAlarm ? 'BUZZER ON' : 'BUZZER OFF'}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            Mode: {device.demo_mode === 'true' ? 'Demo Simulation' : 'Live Hardware'} · Signal: {telemetry?.rssi != null ? `${telemetry.rssi} dBm` : '—'} · Up: {formatUptime(telemetry?.uptime)}
          </div>
        </div>

        <div className="panel">
          <div className="muted row" style={{ fontSize: 12, textTransform: 'uppercase' }}><Zap size={14} color="#fbbf24" /> Power &amp; Savings</div>
          <div className="stat" style={{ color: '#fbbf24', margin: '6px 0' }}>{activeWatts} W</div>
          <div className="muted" style={{ fontSize: 12 }}>
            Saving {savedWatts} W right now ({Math.round((savedWatts / 120) * 100)}% energy saved)
          </div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))' }}>
        {lights.map((light, idx) => {
          const st = getLightVisualState(light, gasAlarm);
          const healthLabel = st.label === 'LAMP FAULT'
            ? 'LAMP FAULT'
            : st.label === 'FLAME SHUTOFF'
              ? 'FLAME SHUTOFF'
              : st.label === 'ON'
                ? 'BRIGHTNESS OK'
                : st.label === 'DIM'
                  ? 'DIM'
                  : 'STANDBY';
          return (
            <div
              key={light.id}
              className="panel"
              onClick={() => onPick && onPick(light.id)}
              style={{
                cursor: onPick ? 'pointer' : 'default',
                borderColor: st.border,
                background: `linear-gradient(135deg, rgba(16,29,48,0.95), ${st.bg})`
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <div className="row">
                  <Lightbulb size={22} color={st.color} fill={st.label === 'OFF' || st.label === 'FLAME SHUTOFF' || st.label === 'LAMP FAULT' ? 'none' : st.color} />
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 17 }}>Streetlight {idx + 1} ({light.id})</div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Hardware LED {idx + 1} · Mode: {((idx === 0 ? telemetry?.mode1 : telemetry?.mode2) === 1) ? 'MANUAL ON' : ((idx === 0 ? telemetry?.mode1 : telemetry?.mode2) === 2) ? 'MANUAL OFF' : 'AUTO'}
                    </div>
                  </div>
                </div>
                <span
                  className="badge"
                  style={{
                    background: st.bg,
                    border: `1px solid ${st.border}`,
                    color: st.color,
                    fontWeight: 800,
                    fontSize: 13
                  }}
                >
                  {st.label}
                </span>
              </div>
              <div className="grid" style={{ gridTemplateColumns: 'repeat(4,1fr)', gap: 8, fontSize: 13 }}>
                <div><div className="muted">Feedback</div><b>{light.ldr ?? '—'}</b></div>
                <div><div className="muted">Health</div><b style={{ color: st.color }}>{healthLabel}</b></div>
                <div><div className="muted">Level</div><b>{light.brightness_pct ?? '—'}%</b></div>
                <div><div className="muted">Current</div><b>{light.current ?? '—'} A</b></div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LiveTrendsAndLog({ trend = [], events = [], gasAlarm = false }) {
  return (
    <div style={{ marginTop: 17 }}>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))' }}>
        <div className="panel">
          <h2>Ambient Light Trend (%)</h2>
          <div style={{ height: 185 }}>
            <ResponsiveContainer>
              <AreaChart data={trend}>
                <XAxis dataKey="time" hide />
                <YAxis domain={[0, 100]} />
                <Tooltip />
                <Area type="monotone" dataKey="ambientPct" stroke="#38bdf8" fill="#38bdf8" fillOpacity={0.18} dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="panel">
          <h2>Flame Concentration Trend (%)</h2>
          <div style={{ height: 185 }}>
            <ResponsiveContainer>
              <AreaChart data={trend}>
                <XAxis dataKey="time" hide />
                <YAxis domain={[0, 100]} />
                <Tooltip />
                <Area
                  type="monotone"
                  dataKey="gasPct"
                  stroke={gasAlarm ? '#ef4444' : '#22c55e'}
                  fill={gasAlarm ? '#ef4444' : '#22c55e'}
                  fillOpacity={0.18}
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="panel" style={{ marginTop: 17, maxHeight: 220, overflowY: 'auto' }}>
        <h2>Live Event Log</h2>
        {events.length === 0 && <div className="muted">Waiting for live events...</div>}
        {events.map(ev => (
          <div key={ev.id} className="row" style={{ padding: '6px 0', borderBottom: '1px solid #26384f', fontSize: 13 }}>
            <span className="muted" style={{ minWidth: 85 }}>{ev.time}</span>
            <span
              className="badge"
              style={{
                background: ev.tone === 'bad' ? '#7f1d1d' : ev.tone === 'warn' ? '#78350f' : '#14532d',
                color: ev.tone === 'bad' ? '#fecaca' : ev.tone === 'warn' ? '#fde68a' : '#86efac'
              }}
            >
              {ev.msg}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Stat({ label, value, icon }) {
  return (
    <div className="panel">
      <div className="muted row">{icon}{label}</div>
      <div className="stat">{value ?? '—'}</div>
    </div>
  );
}

function Home({ stats, lights, complaints, device, telemetry, onPick }) {
  return (
    <>
      <section className="panel" style={{ padding: '30px 26px', marginTop: 15, background: 'linear-gradient(115deg,#13243a,#172c43 55%,#3c3019)' }}>
        <div className="badge amber">SMART CITY · FLAME SAFETY &amp; 2-LED LIVE SYNC</div>
        <h1>Every street, <span className="amber">brighter</span> and safer.</h1>
        <p className="muted" style={{ maxWidth: 680, lineHeight: 1.7 }}>
          Monitor live streetlights, ambient light, flame concentration alerts, and citizen reports in real time.
        </p>
        <div className="row">
          <Link className="btn" to="/dashboard">Open Dashboard</Link>
          <Link className="btn secondary" to="/report">Report a Problem</Link>
          <Link className="btn secondary" to="/track">Track Complaint</Link>
        </div>
      </section>

      <LedSyncPanel lights={lights} telemetry={telemetry} device={device} onPick={onPick} />

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', marginTop: 12 }}>
        <Stat label="Total street lights" value={stats.total_lights} />
        <Stat label="Lights ON" value={stats.working} />
        <Stat label="Lights OFF / Faulty" value={stats.faulty} />
        <Stat label="Open complaints" value={stats.open_complaints} />
      </div>

      <section className="panel" style={{ marginTop: 18 }}>
        <h2>City at a glance (2 Streetlights)</h2>
        <City lights={lights} complaints={complaints} telemetry={telemetry} onPick={onPick} />
      </section>
    </>
  );
}

function Dashboard({ stats, lights, complaints, device, telemetry, trend, events, onPick, selected, onReport }) {
  const [mode, setMode] = useState('3d');
  const [q, setQ] = useState('');
  const chosen = lights.find(x => x.id === selected);

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <div>
          <h1>Live City Dashboard</h1>
          <p className="muted">Real-time 1:1 hardware sync (LED 1 → SL-001, LED 2 → SL-002, Flame Safety).</p>
        </div>
        <span className="badge">● LIVE MONITORING</span>
      </div>

      <LedSyncPanel lights={lights} telemetry={telemetry} device={device} onPick={onPick} />

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', marginBottom: 17 }}>
        <Stat label="Street lights" value={stats.total_lights} />
        <Stat label="ON / Working" value={stats.working} />
        <Stat label="OFF / Faulty" value={stats.faulty} />
        <Stat label="Open reports" value={stats.open_complaints} />
        <Stat label="Critical alerts" value={stats.critical} />
      </div>

      {device.device_status === 'disconnected' && device.demo_mode !== 'true' && (
        <div className="safety" style={{ marginBottom: 15 }}>
          Hardware telemetry is currently offline. Administrators can check device connection in the Admin panel.
        </div>
      )}

      <div className="panel">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <h2>3D City View</h2>
          <div className="row">
            <button className={`btn ${mode === '3d' ? '' : 'secondary'}`} onClick={() => setMode('3d')}>3D View</button>
            <button className={`btn ${mode === '2d' ? '' : 'secondary'}`} onClick={() => setMode('2d')}>2D List</button>
          </div>
        </div>
        {mode === '3d' ? (
          <City lights={lights} complaints={complaints} telemetry={telemetry} onPick={onPick} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Light</th><th>LED</th><th>State</th><th>Brightness</th><th>Feedback LDR</th><th>Current</th><th></th></tr>
              </thead>
              <tbody>
                {lights.map((l, idx) => {
                  const st = getLightVisualState(l, Boolean(telemetry?.alarm));
                  return (
                    <tr key={l.id}>
                      <td>{l.id}</td>
                      <td>LED {idx + 1}</td>
                      <td><span className="badge" style={{ color: st.color }}>{st.label}</span></td>
                      <td>{l.brightness_pct ?? '—'}%</td>
                      <td>{l.ldr ?? '—'}</td>
                      <td>{l.current ?? '—'} A</td>
                      <td><button className="btn secondary" onClick={() => onPick(l.id)}>Details</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {chosen && (
        <LightDetails
          light={chosen}
          complaints={complaints.filter(c => c.light_id === chosen.id)}
          gasAlarm={Boolean(telemetry?.alarm)}
          onClose={() => onPick(null)}
          onReport={onReport}
        />
      )}

      <LiveTrendsAndLog trend={trend} events={events} gasAlarm={Boolean(telemetry?.alarm)} />

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', marginTop: 17 }}>
        <div className="panel">
          <h2>Recent complaints</h2>
          {complaints.slice(0, 7).map(c => (
            <div key={c.id} className="row" style={{ justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid #26384f' }}>
              <div>
                <b>{c.type}</b>
                <div className="muted" style={{ fontSize: 12 }}>{c.id} · {c.light_id}</div>
              </div>
              <span className="badge">{c.priority}</span>
            </div>
          ))}
        </div>
        <div className="panel">
          <h2>Find a street light</h2>
          <div className="row">
            <Search size={18} />
            <input className="input" placeholder="Search SL-001 or SL-002" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          {lights.filter(l => l.id.toLowerCase().includes(q.toLowerCase()) || l.area.toLowerCase().includes(q.toLowerCase())).map(l => (
            <button
              key={l.id}
              className="row"
              onClick={() => onPick(l.id)}
              style={{ width: '100%', justifyContent: 'space-between', background: 'none', color: 'white', border: 0, padding: 10 }}
            >
              {l.id} · {l.area}
              <span className="badge">{getLightVisualState(l, Boolean(telemetry?.alarm)).label}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

function LightDetails({ light, complaints, gasAlarm, onClose, onReport }) {
  const [readings, setReadings] = useState([]);
  useEffect(() => {
    api.get(`/lights/${light.id}`).then(r => setReadings(r.data.readings.reverse())).catch(() => {});
  }, [light.id]);
  const st = getLightVisualState(light, gasAlarm);
  return (
    <div className="panel" style={{ marginTop: 15 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{light.id} · {light.area}</h2>
        <button className="btn secondary" onClick={onClose}>Close</button>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))' }}>
        {[
          ['LED State', st.label],
          ['Current', `${light.current ?? '—'} A`],
          ['Voltage', `${light.voltage ?? '—'} V`],
          ['Feedback LDR', light.ldr ?? '—'],
          ['Brightness', `${light.brightness_pct ?? '—'}%`]
        ].map(x => (
          <div className="panel" key={x[0]}>
            <div className="muted">{x[0]}</div>
            <b>{x[1]}</b>
          </div>
        ))}
      </div>
      <h3>Recent sensor readings</h3>
      <div style={{ height: 170 }}>
        <ResponsiveContainer>
          <LineChart data={readings.slice(-30)}>
            <XAxis dataKey="recorded_at" hide />
            <YAxis />
            <Tooltip />
            <Line dataKey="brightness_pct" stroke="#fbbf24" dot={false} />
            <Line dataKey="ldr" stroke="#38bdf8" dot={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <h3>Complaints for this light</h3>
      {complaints.map(c => (
        <p key={c.id}>{c.id} · {c.type} · <span className="badge">{c.status}</span></p>
      ))}
      <button className="btn" onClick={onReport}>Report an issue</button>
    </div>
  );
}

function Report({ lights, onDone }) {
  const loc = window.history.state?.usr || {};
  const [form, setForm] = useState({ light_id: loc.light_id || '', type: TYPES[0], description: '', reporter_name: '', reporter_phone: '' });
  const [photo, setPhoto] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const change = e => setForm({ ...form, [e.target.name]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setError('');
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, v));
    if (photo) fd.append('photo', photo);
    try {
      const r = await api.post('/complaints', fd);
      setResult(r.data);
      onDone();
    } catch (e) {
      setError(e.response?.data?.error || 'Unable to submit complaint');
    }
  }

  if (result) {
    return (
      <div className="panel" style={{ maxWidth: 650, margin: '25px auto' }}>
        <div className="amber">✓ REPORT SUBMITTED</div>
        <h1>Your complaint is registered</h1>
        <p className="muted">Keep this unique complaint ID to track progress.</p>
        <h2 className="amber">{result.complaint.id}</h2>
        {result.safety_warning && <div className="safety">Stay away from the pole. Call emergency services.</div>}
        <Link className="btn" to={`/track/${result.complaint.id}`}>Track Complaint</Link>{' '}
        <button className="btn secondary" onClick={() => setResult(null)}>Submit another</button>
      </div>
    );
  }

  return (
    <div className="panel" style={{ maxWidth: 760, margin: '20px auto' }}>
      <h1>Report a Problem</h1>
      <p className="muted">Help your city keep its streets safe and illuminated.</p>
      {error && <p className="danger">{error}</p>}
      <form onSubmit={submit} className="grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))' }}>
        <label>Street light
          <select className="input" name="light_id" required value={form.light_id} onChange={change}>
            <option value="">Select a pole</option>
            {lights.map(l => <option key={l.id} value={l.id}>{l.id} · {l.area}</option>)}
          </select>
        </label>
        <label>Complaint type
          <select className="input" name="type" value={form.type} onChange={change}>
            {TYPES.map(t => <option key={t}>{t}</option>)}
          </select>
        </label>
        <label style={{ gridColumn: '1/-1' }}>Description
          <textarea className="input" name="description" rows="4" required value={form.description} onChange={change} placeholder="Describe the issue and nearby landmark..." />
        </label>
        <label>Your name (optional)<input className="input" name="reporter_name" value={form.reporter_name} onChange={change} /></label>
        <label>Phone (optional)<input className="input" name="reporter_phone" value={form.reporter_phone} onChange={change} /></label>
        <label style={{ gridColumn: '1/-1' }}>Photo (optional, max 5 MB)<input className="input" type="file" accept="image/*" onChange={e => setPhoto(e.target.files[0])} /></label>
        <div style={{ gridColumn: '1/-1' }}><button className="btn">Submit Complaint</button></div>
      </form>
    </div>
  );
}

function Track({ technicians = DEFAULT_TECHNICIANS }) {
  const params = useParams();
  const [id, setId] = useState(params.id || '');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const fetchComplaint = async targetId => {
    const cleanId = String(targetId || '').trim();
    if (!cleanId) return;
    try {
      const r = await api.get(`/complaints/${cleanId}`);
      setData(r.data);
      setError('');
    } catch {
      setData(null);
      setError('No complaint found. Check the complaint ID and try again.');
    }
  };

  const lookup = async e => {
    e?.preventDefault();
    fetchComplaint(id);
  };

  useEffect(() => {
    if (params.id) {
      setId(params.id);
      fetchComplaint(params.id);
    }
  }, [params.id]);

  useEffect(() => {
    const s = io(SOCKET_URL);
    s.on('complaint-updated', updated => {
      if (updated?.id && updated.id === (data?.complaint?.id || id.trim())) {
        fetchComplaint(updated.id);
      }
    });
    return () => s.disconnect();
  }, [data?.complaint?.id, id]);

  const c = data?.complaint;
  const assignedPhone = c?.assigned_phone || (
    c?.assigned_to
      ? technicians.find(t => t.name.toLowerCase() === String(c.assigned_to).toLowerCase())?.phone
      : null
  );

  return (
    <div className="panel" style={{ maxWidth: 760, margin: '20px auto' }}>
      <h1>Track Complaint</h1>
      <form className="row" onSubmit={lookup}>
        <input className="input" style={{ flex: 1 }} value={id} onChange={e => setId(e.target.value)} placeholder="e.g. CMP-2026-0001" />
        <button className="btn">Track</button>
      </form>
      {error && <p className="danger">{error}</p>}
      {c && (
        <div style={{ marginTop: 20 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{c.id}</h2>
            <span className="badge">{c.status}</span>
          </div>
          <p>{c.type} · {c.light_id}</p>
          <p className="muted">Priority: {c.priority} · Submitted: {new Date(c.created_at).toLocaleString()}</p>
          {c.description && <p style={{ marginTop: 6 }}>{c.description}</p>}

          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', margin: '14px 0' }}>
            <div className="panel" style={{ borderColor: '#344a63' }}>
              <div className="muted" style={{ fontSize: 12 }}>Complaint Reported By</div>
              <strong style={{ fontSize: 17 }}>
                {c.source === 'auto' ? 'Automatic Hardware Sensor' : (c.reporter_name || 'Citizen (Anonymous)')}
              </strong>
              <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                Phone: {c.reporter_phone || 'Not provided'}
              </div>
            </div>

            {c.assigned_to && assignedPhone ? (
              <div className="panel" style={{ borderColor: '#22c55e', background: 'rgba(20,83,45,0.28)' }}>
                <div className="muted" style={{ fontSize: 12 }}>Assigned Technician</div>
                <strong style={{ fontSize: 17 }}>{c.assigned_to}</strong>
                <div style={{ marginTop: 8 }}>
                  <a
                    href={formatWhatsAppUrl(assignedPhone, c.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="btn"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 8, textDecoration: 'none', background: '#22c55e', color: '#052e16' }}
                  >
                    <MessageCircle size={17} /> {assignedPhone} · WhatsApp
                  </a>
                </div>
              </div>
            ) : (
              <div className="panel" style={{ borderColor: '#344a63' }}>
                <div className="muted" style={{ fontSize: 12 }}>Assigned Technician</div>
                <div className="muted" style={{ fontSize: 14, marginTop: 4 }}>
                  Not assigned yet (contact appears once Admin assigns a technician)
                </div>
              </div>
            )}
          </div>

          {['Fire / sparks / burning smell', 'Current dripping / electric shock risk'].includes(c.type) && (
            <div className="safety">Stay away from the pole. Call emergency services.</div>
          )}

          {c.photo_path && (
            <div style={{ margin: '14px 0' }}>
              <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>Reported photo</div>
              <a href={mediaUrl(c.photo_path)} target="_blank" rel="noreferrer">
                <img
                  src={mediaUrl(c.photo_path)}
                  alt={`Complaint ${c.id}`}
                  style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 12, border: '1px solid #344a63', display: 'block' }}
                />
              </a>
            </div>
          )}

          {c.resolved_photo_path && (
            <div style={{ margin: '14px 0' }}>
              <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>Technician repair proof photo</div>
              <a href={mediaUrl(c.resolved_photo_path)} target="_blank" rel="noreferrer">
                <img
                  src={mediaUrl(c.resolved_photo_path)}
                  alt={`Repair proof for ${c.id}`}
                  style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 12, border: '1px solid #22c55e', display: 'block' }}
                />
              </a>
            </div>
          )}

          <h3>Status timeline</h3>
          {data.history.map(h => (
            <div key={h.id} style={{ borderLeft: '2px solid #fbbf24', padding: '4px 0 15px 15px', marginLeft: 7 }}>
              <b>{h.new_status}</b>
              <div className="muted">{new Date(h.changed_at).toLocaleString()} · {h.changed_by}</div>
              <div>{h.note}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Admin({ stats, technicians = DEFAULT_TECHNICIANS, device = {}, telemetry = null, refresh, onOpenSettings, onOpenDashboard }) {
  const [logged, setLogged] = useState(!!localStorage.getItem('lw_token'));
  const [user, setUser] = useState('admin');
  const [pass, setPass] = useState('');
  const [rows, setRows] = useState([]);
  const [filter, setFilter] = useState('');
  const [detail, setDetail] = useState(null);
  const [note, setNote] = useState('');
  const [status, setStatus] = useState('in_progress');
  const [assignee, setAssignee] = useState('');
  const [resolvedPhoto, setResolvedPhoto] = useState(null);
  const [analytics, setAnalytics] = useState(false);
  const [err, setErr] = useState('');
  const [controlMsg, setControlMsg] = useState('');
  const [controlBusy, setControlBusy] = useState(false);

  async function sendControl(lamp, mode) {
    setControlBusy(true);
    setControlMsg('');
    try {
      const r = await api.post('/esp32/control', { lamp, mode });
      const label = lamp === 'all' ? 'All streetlights' : `SL-00${lamp}`;
      const mLabel = mode === 'auto' ? 'AUTO (LDR)' : `FORCE ${mode.toUpperCase()}`;
      setControlMsg(
        r.data?.gasOverride && mode === 'on'
          ? `${label} set to ${mLabel} — flame safety alarm is active, so lights stay OFF.`
          : r.data?.queued
            ? `${label} set to ${mLabel} (syncing to ESP32 on next push).`
            : `${label} set to ${mLabel}.`
      );
      await refresh();
    } catch (e) {
      setControlMsg(e.response?.data?.message || 'Control command failed.');
    } finally {
      setControlBusy(false);
    }
  }

  const load = () => api.get('/complaints', filter ? { params: { status: filter } } : {}).then(r => setRows(r.data));
  useEffect(() => {
    if (logged) {
      load();
      refresh();
    }
  }, [logged, filter]);

  async function login(e) {
    e.preventDefault();
    try {
      const r = await api.post('/auth/login', { username: user, password: pass });
      localStorage.setItem('lw_token', r.data.token);
      setLogged(true);
      setErr('');
      refresh();
    } catch {
      setErr('Invalid login credentials');
    }
  }

  async function saveComplaintUpdate() {
    setErr('');
    try {
      const fd = new FormData();
      fd.append('status', status);
      fd.append('note', note);
      fd.append('assigned_to', assignee);
      if (resolvedPhoto) fd.append('resolved_photo', resolvedPhoto);
      await api.patch(`/complaints/${detail.id}`, fd);
      setDetail(null);
      setNote('');
      setResolvedPhoto(null);
      load();
      refresh();
    } catch (e) {
      const msg = e.response?.data?.error || 'Failed to update complaint.';
      setErr(msg);
      if (e.response?.status === 401) {
        localStorage.removeItem('lw_token');
        setLogged(false);
      }
    }
  }

  async function exportCsv() {
    const r = await api.get('/export/complaints', { responseType: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(r.data);
    a.download = 'lumiwatch-complaints.csv';
    a.click();
  }

  if (!logged) {
    return (
      <div className="panel" style={{ maxWidth: 430, margin: '45px auto' }}>
        <h1>Admin Login</h1>
        <p className="muted">Sign in to manage city maintenance.</p>
        {err && <p className="danger">{err}</p>}
        <form onSubmit={login} className="grid">
          <input className="input" value={user} onChange={e => setUser(e.target.value)} placeholder="Username" />
          <input className="input" type="password" value={pass} onChange={e => setPass(e.target.value)} placeholder="Password" />
          <button className="btn">Sign in</button>
        </form>
        <small className="muted">Default demo login: admin / admin123</small>
      </div>
    );
  }

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <div><h1>Admin Panel</h1><p className="muted">Hardware IP settings, complaint operations, technician dispatch, and city analytics.</p></div>
        <div className="row">
          <button className="btn secondary" onClick={onOpenSettings}><Gear size={15} /> Device Settings</button>
          <button className="btn secondary" onClick={() => setAnalytics(!analytics)}>Analytics</button>
          <button className="btn secondary" onClick={exportCsv}><Download size={15} /> CSV Export</button>
          <button className="btn secondary" onClick={() => { localStorage.removeItem('lw_token'); setLogged(false); }}>Logout</button>
        </div>
      </div>

      <IpConnectBar device={device} refresh={refresh} onConnected={onOpenDashboard} compact />

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>Two-Way Manual Control (ESP32)</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Override streetlights remotely or return to AUTO (LDR). High flame concentration always forces lights OFF for safety.
            </div>
          </div>
          <div className="row">
            <button className="btn secondary" disabled={controlBusy} onClick={() => sendControl('all', 'auto')}>ALL AUTO</button>
            <button className="btn secondary" disabled={controlBusy} onClick={() => sendControl('all', 'on')}>ALL ON</button>
            <button className="btn secondary" disabled={controlBusy} onClick={() => sendControl('all', 'off')}>ALL OFF</button>
          </div>
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))' }}>
          {[
            { lamp: '1', id: 'SL-001', activeMode: telemetry?.mode1 ?? 0, ledOn: telemetry?.led1 },
            { lamp: '2', id: 'SL-002', activeMode: telemetry?.mode2 ?? 0, ledOn: telemetry?.led2 }
          ].map(item => (
            <div key={item.id} className="panel" style={{ background: '#0b1628' }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <strong>Streetlight {item.lamp} ({item.id})</strong>
                <span className="badge" style={{ color: item.ledOn ? '#4ade80' : '#94a3b8' }}>
                  {item.ledOn ? 'LED ON' : 'LED OFF'}
                </span>
              </div>
              <div className="row">
                {[
                  { key: 'auto', num: 0, label: 'AUTO (LDR)', bg: '#38bdf8', fg: '#06121f' },
                  { key: 'on', num: 1, label: 'FORCE ON', bg: '#22c55e', fg: '#052e16' },
                  { key: 'off', num: 2, label: 'FORCE OFF', bg: '#ef4444', fg: '#ffffff' }
                ].map(opt => {
                  const active = item.activeMode === opt.num;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={controlBusy}
                      onClick={() => sendControl(item.lamp, opt.key)}
                      className={`btn ${active ? '' : 'secondary'}`}
                      style={active ? { background: opt.bg, color: opt.fg, flex: 1 } : { flex: 1 }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {controlMsg && <div className="muted" style={{ marginTop: 10, fontSize: 13 }}>{controlMsg}</div>}
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))' }}>
        <Stat label="Total reports" value={rows.length} />
        <Stat label="Open" value={stats.open_complaints} />
        <Stat label="Critical" value={stats.critical} />
        <Stat label="Street lights" value={stats.total_lights} />
      </div>

      {analytics && (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', marginTop: 15 }}>
          <Chart title="Complaints by type" data={stats.by_type} />
          <Chart title="Complaints by status" data={stats.by_status} />
          <div className="panel">
            <h2>Daily trend</h2>
            <div style={{ height: 230 }}>
              <ResponsiveContainer>
                <LineChart data={stats.daily}><XAxis dataKey="date" /><YAxis /><Tooltip /><Line dataKey="count" stroke="#fbbf24" /></LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          <Chart title="Complaints by area" data={stats.by_area} />
        </div>
      )}

      <div className="panel" style={{ marginTop: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2>Complaints</h2>
          <select className="input" style={{ maxWidth: 180 }} value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">All statuses</option>
            {['open', 'assigned', 'in_progress', 'resolved', 'closed', 'self_recovered'].map(s => <option key={s}>{s}</option>)}
          </select>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>ID</th><th>Light</th><th>Type</th><th>Photo</th><th>Priority</th><th>Status</th><th>Technician</th><th>Created</th><th></th></tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <td>{r.id}</td><td>{r.light_id}</td><td>{r.type}</td>
                  <td>
                    {r.photo_path ? (
                      <button
                        type="button"
                        onClick={() => { setDetail(r); setStatus(r.status); setAssignee(r.assigned_to || ''); }}
                        title="View reported photo"
                        style={{ background: 'none', border: 0, padding: 0 }}
                      >
                        <img
                          src={mediaUrl(r.photo_path)}
                          alt="Complaint"
                          style={{ width: 46, height: 46, objectFit: 'cover', borderRadius: 8, border: '1px solid #344a63', display: 'block' }}
                        />
                      </button>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td><span className={`badge ${r.priority === 'CRITICAL' ? 'danger' : ''}`}>{r.priority}</span></td>
                  <td>{r.status}</td>
                  <td>
                    {r.assigned_to ? (
                      <span className="badge" style={{ background: '#14532d', color: '#86efac' }}>
                        {r.assigned_to} ({r.assigned_phone})
                      </span>
                    ) : (
                      <span className="muted">Unassigned</span>
                    )}
                  </td>
                  <td>{new Date(r.created_at).toLocaleDateString()}</td>
                  <td>
                    <button
                      className="btn secondary"
                      onClick={() => { setDetail(r); setStatus(r.status); setAssignee(r.assigned_to || ''); }}
                    >
                      Manage
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <div className="panel" style={{ marginTop: 15 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{detail.id} · {detail.type}</h2>
            <button className="btn secondary" onClick={() => setDetail(null)}>Close</button>
          </div>
          <p>{detail.description}</p>
          {(detail.reporter_name || detail.reporter_phone) && (
            <p className="muted" style={{ fontSize: 13 }}>
              Reported by: {detail.reporter_name || 'Anonymous'}{detail.reporter_phone ? ` · ${detail.reporter_phone}` : ''}
            </p>
          )}
          {detail.photo_path && (
            <div style={{ margin: '12px 0 16px' }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <span className="muted" style={{ fontSize: 13 }}>Citizen-submitted photo</span>
                <a href={mediaUrl(detail.photo_path)} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>Open full image</a>
              </div>
              <img
                src={mediaUrl(detail.photo_path)}
                alt={`Evidence for ${detail.id}`}
                style={{ maxWidth: '100%', maxHeight: 360, borderRadius: 12, border: '1px solid #344a63', display: 'block' }}
              />
            </div>
          )}
          {detail.resolved_photo_path && (
            <div style={{ margin: '12px 0 16px' }}>
              <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>Repair proof photo</div>
              <img
                src={mediaUrl(detail.resolved_photo_path)}
                alt={`Repair proof for ${detail.id}`}
                style={{ maxWidth: '100%', maxHeight: 280, borderRadius: 12, border: '1px solid #22c55e', display: 'block' }}
              />
            </div>
          )}
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <label>Status
              <select className="input" value={status} onChange={e => setStatus(e.target.value)}>
                {['open', 'assigned', 'in_progress', 'resolved', 'closed'].map(s => <option key={s}>{s}</option>)}
              </select>
            </label>
            <label>Assign to technician
              <select
                className="input"
                value={assignee}
                onChange={e => {
                  const val = e.target.value;
                  setAssignee(val);
                  if (val && status === 'open') setStatus('assigned');
                }}
              >
                <option value="">Unassigned</option>
                {technicians.map(t => (
                  <option key={t.name} value={t.name}>{t.name} — {t.phone}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 10 }}>
            <label>Update note<textarea className="input" rows="3" value={note} onChange={e => setNote(e.target.value)} /></label>
            <label>Repair proof photo (optional)
              <input className="input" type="file" accept="image/*" onChange={e => setResolvedPhoto(e.target.files[0])} />
            </label>
          </div>
          <button className="btn" style={{ marginTop: 10 }} onClick={saveComplaintUpdate}>Save update</button>
        </div>
      )}
    </>
  );
}

function Chart({ title, data = [] }) {
  return (
    <div className="panel">
      <h2>{title}</h2>
      <div style={{ height: 230 }}>
        <ResponsiveContainer>
          <BarChart data={data}><XAxis dataKey="name" hide /><YAxis /><Tooltip /><Bar dataKey="value" fill="#fbbf24" /></BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function DeviceModal({ device, setDevice, close, refresh, onGoDashboard }) {
  const [form, setForm] = useState({
    esp32_ip: device.esp32_ip || '192.168.175.178',
    esp32_port: device.esp32_port || '80',
    poll_interval: device.poll_interval || '1',
    night_lux: device.night_lux || '30',
    dim_brightness_pct: device.dim_brightness_pct || '35',
    min_current: device.min_current || '0.05',
    fault_delay_seconds: device.fault_delay_seconds || '10',
    demo_mode: device.demo_mode ?? 'true',
    connection_mode: device.connection_mode || 'poll'
  });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const change = e => {
    const val = e.target.type === 'checkbox' ? (e.target.checked ? 'true' : 'false') : e.target.value;
    setForm(prev => ({
      ...prev,
      [e.target.name]: val,
      ...(e.target.name === 'esp32_ip' && val.trim() ? { demo_mode: 'false' } : {})
    }));
  };

  async function save(forceHardwareIfIp = false) {
    setBusy(true);
    try {
      const { ip, port } = parseIpAndPort(form.esp32_ip, form.esp32_port);
      const payload = {
        ...form,
        esp32_ip: ip,
        esp32_port: port,
        demo_mode: forceHardwareIfIp && ip ? 'false' : form.demo_mode
      };
      await api.post('/settings', payload);
      localStorage.setItem('lumiwatch_device', JSON.stringify(payload));
      setDevice({ ...device, ...payload });
      setMessage('Settings saved.');
      refresh();
      return true;
    } catch (e) {
      setMessage(e.response?.data?.error || 'Could not save settings.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    try {
      const { ip, port } = parseIpAndPort(form.esp32_ip, form.esp32_port);
      const r = await api.post('/esp32/test', { ip, port });
      setMessage(`Connected: ${r.data.sample_lights} LEDs found.`);
    } catch (e) {
      setMessage(e.response?.data?.message || 'Connection failed. Check IP and Wi-Fi.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 90, background: '#020813d9', display: 'grid', placeItems: 'center', padding: 15 }}>
      <div className="panel" style={{ width: 'min(720px,100%)', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2>⚙ Device Settings</h2>
          <button className="btn secondary" onClick={close}>✕</button>
        </div>
        <p className="muted">Connect your ESP32 Wi-Fi IP to sync LED 1 (SL-001), LED 2 (SL-002), and Flame Safety.</p>
        <div className="row" style={{ marginBottom: 12 }}>
          <span className="badge">Status: {device.device_status || 'disconnected'}</span>
          <span className="muted" style={{ fontSize: 12 }}>
            Last data: {device.last_data_received ? new Date(device.last_data_received).toLocaleString() : 'Never'}
          </span>
        </div>
        <div className="grid" style={{ gridTemplateColumns: '2fr 1fr' }}>
          <label>ESP32 IP address<input className="input" name="esp32_ip" value={form.esp32_ip} onChange={change} placeholder="192.168.175.178" /></label>
          <label>Port<input className="input" name="esp32_port" value={form.esp32_port} onChange={change} /></label>
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))', marginTop: 12 }}>
          <label>Polling interval (seconds)<input className="input" name="poll_interval" type="number" min="1" value={form.poll_interval} onChange={change} /></label>
          <label>Night lux threshold<input className="input" name="night_lux" type="number" value={form.night_lux} onChange={change} /></label>
          <label>Dim brightness (%)<input className="input" name="dim_brightness_pct" type="number" value={form.dim_brightness_pct} onChange={change} /></label>
          <label>Minimum current (A)<input className="input" name="min_current" type="number" step="0.01" value={form.min_current} onChange={change} /></label>
          <label>Fault delay (seconds)<input className="input" name="fault_delay_seconds" type="number" value={form.fault_delay_seconds} onChange={change} /></label>
          <label>Connection mode
            <select className="input" name="connection_mode" value={form.connection_mode} onChange={change}>
              <option value="poll">Backend polls /data</option>
              <option value="push">ESP32 POST ingest</option>
            </select>
          </label>
        </div>
        <label className="row" style={{ marginTop: 15 }}>
          <input type="checkbox" name="demo_mode" checked={form.demo_mode === 'true'} onChange={change} /> Demo / Simulation Mode
        </label>
        {message && <p className="muted" role="status">{message}</p>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 15 }}>
          <button className="btn secondary" disabled={busy} onClick={test}>Test Connection</button>
          <button className="btn secondary" disabled={busy} onClick={() => save(false)}>Save</button>
          <button
            className="btn"
            disabled={busy}
            onClick={async () => {
              const ok = await save(true);
              if (ok) {
                close();
                if (onGoDashboard) onGoDashboard();
              }
            }}
          >
            Connect &amp; Open Dashboard
          </button>
        </div>
      </div>
    </div>
  );
}

export default App;
