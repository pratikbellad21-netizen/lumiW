import React, { useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls, Stars, Html } from '@react-three/drei';

function Pole({ light, index, onPick, complaints = [], gasAlarm = false }) {
  const [hover, setHover] = useState(false);
  const beaconRef = useRef();
  const auraRef = useRef();
  const flameRef = useRef();

  const active = complaints.filter(c => !['resolved', 'closed', 'self_recovered'].includes(c.status));
  const danger = active.some(c => c.priority === 'CRITICAL') || gasAlarm;
  const bent = active.some(c => c.type.includes('bent'));
  const wire = active.some(c => c.type.includes('wires'));

  const isFault = light.status === 'faulty';
  const isAlarm = gasAlarm || light.status === 'alarm';
  const isOn = !isAlarm && !isFault && (light.lamp_on === 1 || light.lamp_on === true || light.status === 'working' || light.status === 'dim');
  const isOff = !isOn || light.status === 'off';
  const isDim = !isOff && (light.status === 'dim' || (light.brightness_pct != null && Number(light.brightness_pct) < 35));

  const stateLabel = isAlarm ? 'FLAME SHUTOFF' : isFault ? 'FAULT' : isOff ? 'OFF' : isDim ? 'DIM' : 'ON';
  const bulbColor = (isOff || isAlarm || isFault) ? '#1e293b' : isDim ? '#fde68a' : '#fff7cc';
  const emissiveColor = isAlarm ? '#ef4444' : isFault ? '#ef4444' : isOff ? '#000000' : danger ? '#ff263d' : isDim ? '#fbbf24' : '#76f7a5';
  const emissiveIntensity = (isOff || isAlarm || isFault) ? 0 : isDim ? 0.75 : 2.6;
  const badgeBg = (isAlarm || isFault) ? '#7f1d1d' : isOff ? '#1e293b' : isDim ? '#78350f' : '#14532d';
  const badgeBorder = (isAlarm || isFault) ? '#ef4444' : isOff ? '#64748b' : isDim ? '#fbbf24' : '#4ade80';

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (beaconRef.current && (isAlarm || isFault)) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 7);
      beaconRef.current.material.emissiveIntensity = 0.8 + pulse * 2.5;
      beaconRef.current.scale.setScalar(0.9 + pulse * 0.25);
    }
    if (auraRef.current && isAlarm) {
      const wave = 1 + 0.25 * Math.sin(t * 4 + index);
      auraRef.current.scale.set(wave, 1 + 0.15 * Math.cos(t * 3), wave);
    }
    if (flameRef.current && isAlarm) {
      flameRef.current.scale.y = 0.85 + 0.45 * Math.abs(Math.sin(t * 14 + index));
      flameRef.current.rotation.y = t * 5;
    }
  });

  return (
    <group
      position={[light.pos_x || 0, 0, light.pos_z || 0]}
      onClick={e => { e.stopPropagation(); onPick(light.id); }}
      onPointerOver={e => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer'; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = 'auto'; }}
      rotation={[0, 0, bent ? 0.16 : 0]}
    >
      <mesh position={[0, 1.7, 0]}>
        <cylinderGeometry args={[0.055, 0.085, 3.4, 8]} />
        <meshStandardMaterial color="#8796a8" metalness={0.7} />
      </mesh>
      <mesh position={[0.48, 3.25, 0]} rotation={[0, 0, -Math.PI / 2]}>
        <cylinderGeometry args={[0.04, 0.04, 0.98, 8]} />
        <meshStandardMaterial color="#aab6c5" />
      </mesh>
      <mesh position={[0.92, 3.2, 0]}>
        <boxGeometry args={[0.42, 0.14, 0.24]} />
        <meshStandardMaterial
          color={bulbColor}
          emissive={emissiveColor}
          emissiveIntensity={emissiveIntensity}
        />
      </mesh>

      {!isOff && !isAlarm && !isFault && (
        <>
          <pointLight
            position={[0.92, 2.95, 0]}
            color={isDim ? '#fbbf24' : '#ffe89e'}
            intensity={isDim ? 0.5 : 2.6}
            distance={isDim ? 6 : 11}
          />
          <mesh position={[0.92, 0.015, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <circleGeometry args={[isDim ? 1.4 : 2.4, 24]} />
            <meshBasicMaterial
              color={isDim ? '#fbbf24' : '#fef08a'}
              transparent
              opacity={isDim ? 0.14 : 0.28}
            />
          </mesh>
        </>
      )}

      {(isAlarm || isFault) && (
        <>
          <mesh ref={beaconRef} position={[0, 3.55, 0]}>
            <sphereGeometry args={[0.16, 14, 14]} />
            <meshStandardMaterial color="#ef4444" emissive="#ef4444" emissiveIntensity={2.5} />
          </mesh>
          <pointLight position={[0, 3.5, 0]} color="#ef4444" intensity={2.2} distance={8} />
        </>
      )}

      {isAlarm && (
        <>
          <group ref={flameRef} position={[0.92, 3.38, 0]}>
            <mesh position={[0, 0.25, 0]}>
              <coneGeometry args={[0.26, 0.65, 8]} />
              <meshBasicMaterial color="#ff5500" transparent opacity={0.9} />
            </mesh>
            <mesh position={[0, 0.2, 0]}>
              <coneGeometry args={[0.16, 0.45, 8]} />
              <meshBasicMaterial color="#fbbf24" transparent opacity={0.95} />
            </mesh>
          </group>
          <mesh ref={auraRef} position={[0.4, 1.5, 0]}>
            <cylinderGeometry args={[1.2, 1.6, 2.8, 16]} />
            <meshBasicMaterial color="#ef4444" transparent opacity={0.14} />
          </mesh>
        </>
      )}

      {wire && (
        <mesh position={[0.6, 2.3, 0.1]} rotation={[0, 0, 1]}>
          <cylinderGeometry args={[0.018, 0.018, 1.4, 5]} />
          <meshBasicMaterial color="#fbbf24" />
        </mesh>
      )}

      <Html position={[0.6, 3.95, 0]} center distanceFactor={13}>
        <div
          style={{
            background: hover ? '#08111f' : badgeBg,
            padding: '4px 9px',
            border: `1px solid ${badgeBorder}`,
            borderRadius: 99,
            color: 'white',
            fontSize: 11,
            fontWeight: 700,
            whiteSpace: 'nowrap',
            pointerEvents: 'none'
          }}
        >
          LED {index + 1} ({light.id}) · {stateLabel}
        </div>
      </Html>
    </group>
  );
}

function Scene({ lights, complaints, onPick, day, gasAlarm }) {
  const buildings = useMemo(() => {
    const list = [];
    const xs = [-14, -9.5, 9.5, 14];
    const zs = [-11, -7, 7, 11];
    let i = 0;
    for (const x of xs) {
      for (const z of zs) {
        list.push({
          x,
          z,
          h: 2.2 + ((i * 7) % 7) * 0.5,
          w: 2.1 + ((i * 3) % 3) * 0.35
        });
        i++;
      }
    }
    return list;
  }, []);

  return (
    <>
      <color attach="background" args={[gasAlarm ? '#260b12' : day ? '#8aa9c2' : '#07111f']} />
      <fog attach="fog" args={[gasAlarm ? '#260b12' : day ? '#8aa9c2' : '#07111f', 22, 65]} />
      <ambientLight intensity={day ? 0.9 : 0.25} />
      <directionalLight position={[10, 18, 10]} intensity={day ? 1.6 : 0.35} />
      {!day && <Stars radius={75} depth={40} count={800} factor={3} fade />}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.08, 0]}>
        <planeGeometry args={[60, 45]} />
        <meshStandardMaterial color={day ? '#51665b' : '#111d2a'} />
      </mesh>
      <mesh position={[0, -0.04, 0]}>
        <boxGeometry args={[9, 0.08, 45]} />
        <meshStandardMaterial color="#303b4a" />
      </mesh>
      <mesh position={[0, -0.03, 0]}>
        <boxGeometry args={[60, 0.08, 8]} />
        <meshStandardMaterial color="#303b4a" />
      </mesh>
      {Array.from({ length: 10 }, (_, i) => (
        <mesh key={i} position={[0, 0.012, (i - 4.5) * 4.5]}>
          <boxGeometry args={[0.12, 0.02, 1.8]} />
          <meshBasicMaterial color="#f5d77a" />
        </mesh>
      ))}
      {buildings.map((b, i) => (
        <group key={i} position={[b.x, 0, b.z]}>
          <mesh position={[0, b.h / 2, 0]}>
            <boxGeometry args={[b.w, b.h, b.w]} />
            <meshStandardMaterial color={day ? '#71869b' : '#192b42'} />
          </mesh>
          {!day && Array.from({ length: Math.floor(b.h) }, (_, j) => (
            <mesh key={j} position={[0, j + 0.65, b.w / 2 + 0.006]}>
              <planeGeometry args={[0.16, 0.2]} />
              <meshBasicMaterial color={j % 2 ? '#f6c65b' : '#7cc5ef'} />
            </mesh>
          ))}
        </group>
      ))}
      {lights.map((l, idx) => (
        <Pole
          key={l.id}
          light={l}
          index={idx}
          onPick={onPick}
          gasAlarm={gasAlarm}
          complaints={complaints.filter(c => c.light_id === l.id)}
        />
      ))}
      <OrbitControls makeDefault minDistance={6} maxDistance={45} maxPolarAngle={Math.PI / 2.05} />
    </>
  );
}

export default function City({ lights = [], complaints = [], telemetry = null, onPick }) {
  const [manualDay, setManualDay] = useState(null);
  const autoDay = telemetry ? !telemetry.darkness : (lights[0]?.ambient_lux != null ? Number(lights[0].ambient_lux) >= 30 : false);
  const day = manualDay !== null ? manualDay : autoDay;
  const gasAlarm = Boolean(telemetry?.alarm);

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <span className="muted">Drag to rotate · scroll to zoom · click a pole (LED 1 = SL-001, LED 2 = SL-002)</span>
        <div className="row">
          <button
            className="btn secondary"
            onClick={() => setManualDay(manualDay === null ? !autoDay : null)}
          >
            {manualDay === null ? (day ? '☀️ Auto Day (switch)' : '🌙 Auto Night (switch)') : '↺ Sync Sky to LDR'}
          </button>
        </div>
      </div>
      <div className="city-canvas">
        <Canvas
          camera={{ position: [10, 9, 13], fov: 45 }}
          onCreated={({ gl }) => { gl.setPixelRatio(Math.min(window.devicePixelRatio, 1.5)); }}
        >
          <React.Suspense fallback={null}>
            <Scene lights={lights} complaints={complaints} onPick={onPick} day={day} gasAlarm={gasAlarm} />
          </React.Suspense>
        </Canvas>
      </div>
      <div className="row muted" style={{ marginTop: 10, fontSize: 12 }}>
        <span>🟢 LED ON</span>
        <span>🟡 LED DIM</span>
        <span>⚫ LED OFF</span>
        <span>🔴 Flame Shutoff / Lamp Fault</span>
        <span>🟠 Manual complaint</span>
      </div>
    </div>
  );
}
