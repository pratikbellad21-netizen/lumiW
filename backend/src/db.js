import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { DEFAULTS } from './config.js';
import 'dotenv/config';

const db = new Database(process.env.DB_PATH || './lumiwatch.sqlite');
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS street_lights(id TEXT PRIMARY KEY,name TEXT,area TEXT,lat REAL,lng REAL,pos_x REAL,pos_y REAL,pos_z REAL,status TEXT DEFAULT 'unknown',installed_on TEXT);
CREATE TABLE IF NOT EXISTS sensor_readings(id INTEGER PRIMARY KEY AUTOINCREMENT,light_id TEXT NOT NULL REFERENCES street_lights(id),ldr REAL,current REAL,voltage REAL,lamp_on INTEGER,brightness_pct REAL,ambient_lux REAL,recorded_at TEXT);
CREATE TABLE IF NOT EXISTS complaints(id TEXT PRIMARY KEY,light_id TEXT REFERENCES street_lights(id),type TEXT,category TEXT CHECK(category IN ('technical','manual')),source TEXT CHECK(source IN ('auto','citizen')),description TEXT,priority TEXT,status TEXT CHECK(status IN ('open','assigned','in_progress','resolved','closed','self_recovered')) DEFAULT 'open',photo_path TEXT,reporter_name TEXT,reporter_phone TEXT,created_at TEXT,updated_at TEXT,resolved_at TEXT,last_seen_at TEXT,assigned_to TEXT);
CREATE TABLE IF NOT EXISTS complaint_history(id INTEGER PRIMARY KEY AUTOINCREMENT,complaint_id TEXT REFERENCES complaints(id),old_status TEXT,new_status TEXT,note TEXT,changed_by TEXT,changed_at TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS admins(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT UNIQUE,password_hash TEXT);
CREATE INDEX IF NOT EXISTS idx_complaints_light ON complaints(light_id);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status);
CREATE INDEX IF NOT EXISTS idx_complaints_created ON complaints(created_at);
CREATE INDEX IF NOT EXISTS idx_readings_light ON sensor_readings(light_id,recorded_at);
`);
try { db.exec('ALTER TABLE sensor_readings ADD COLUMN ambient_ldr REAL'); } catch {}
try { db.exec('ALTER TABLE complaints ADD COLUMN assigned_phone TEXT'); } catch {}
try { db.exec('ALTER TABLE complaints ADD COLUMN resolved_photo_path TEXT'); } catch {}

const set = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
Object.entries(DEFAULTS).forEach(([k, v]) => set.run(k, v));

const DEMO_LIGHTS = [
  { id: 'SL-001', name: 'Street Light 01 (LED 1)', area: 'LED 1 · Main Road North', lat: 12.9716, lng: 77.5946, pos_x: -4.8, pos_y: 0, pos_z: -5.5 },
  { id: 'SL-002', name: 'Street Light 02 (LED 2)', area: 'LED 2 · Main Road South', lat: 12.9728, lng: 77.5960, pos_x: -4.8, pos_y: 0, pos_z: 5.5 }
];

const upsertLight = db.prepare(`
  INSERT INTO street_lights(id,name,area,lat,lng,pos_x,pos_y,pos_z,status,installed_on)
  VALUES(?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET name=excluded.name, area=excluded.area, pos_x=excluded.pos_x, pos_y=excluded.pos_y, pos_z=excluded.pos_z
`);
for (const l of DEMO_LIGHTS) {
  upsertLight.run(l.id, l.name, l.area, l.lat, l.lng, l.pos_x, l.pos_y, l.pos_z, 'unknown', '2025-01-15');
}

// Keep only the 2 hardware-mapped streetlights (SL-001 and SL-002)
const extraLights = db.prepare("SELECT id FROM street_lights WHERE id NOT IN ('SL-001','SL-002')").all();
if (extraLights.length) {
  db.exec(`
    DELETE FROM complaint_history WHERE complaint_id IN (SELECT id FROM complaints WHERE light_id NOT IN ('SL-001','SL-002'));
    DELETE FROM complaints WHERE light_id NOT IN ('SL-001','SL-002');
    DELETE FROM sensor_readings WHERE light_id NOT IN ('SL-001','SL-002');
    DELETE FROM street_lights WHERE id NOT IN ('SL-001','SL-002');
  `);
}

const admins = db.prepare('SELECT COUNT(*) n FROM admins').get().n;
if (!admins) {
  db.prepare('INSERT INTO admins(username,password_hash) VALUES(?,?)').run(
    process.env.ADMIN_USERNAME || 'admin',
    bcrypt.hashSync(process.env.ADMIN_PASSWORD || 'ChangeMe123!', 10)
  );
}

const ccount = db.prepare('SELECT COUNT(*) n FROM complaints').get().n;
if (!ccount) {
  const ins = db.prepare(`INSERT INTO complaints(id,light_id,type,category,source,description,priority,status,reporter_name,created_at,updated_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  const samples = [
    ['CMP-2026-0001', 'SL-001', 'Streetlight is dim', 'technical', 'auto', 'Sample report: Streetlight 1 brightness dropped', 'MEDIUM', 'resolved', 'Citizen 1'],
    ['CMP-2026-0002', 'SL-002', 'Streetlight did not turn on at night', 'technical', 'auto', 'Sample report: Streetlight 2 turned off', 'MEDIUM', 'open', 'Citizen 2']
  ];
  samples.forEach(([id, lid, type, cat, src, desc, prio, st, rep], idx) => {
    const d = new Date(Date.now() - (idx + 1) * 3600e3).toISOString();
    ins.run(id, lid, type, cat, src, desc, prio, st, rep, d, d, d);
  });
}

export default db;
