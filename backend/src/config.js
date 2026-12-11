// Change mappings here if your ESP32 uses different JSON property names.
export const DEVICE_MAPPING = {
  lights: 'lights', id: 'id', ldr: 'ldr', current: 'current', voltage: 'voltage',
  lampOn: 'lamp_on', brightness: 'brightness_pct', ambientLux: 'ambient_lux', timestamp: 'timestamp'
};

export const DEFAULTS = {
  esp32_ip: '192.168.175.178', esp32_port: '80', poll_interval: '1', demo_mode: 'true',
  night_lux: '30', dim_brightness_pct: '35', min_current: '0.05', fault_delay_seconds: '10',
  connection_mode: 'poll'
};

export const TECHNICIANS = [
  { name: 'Pratik', phone: '9535159598' },
  { name: 'Dileep', phone: '8971811544' },
  { name: 'Fayaz', phone: '7483595770' },
  { name: 'Druva', phone: '8431392283' }
];
