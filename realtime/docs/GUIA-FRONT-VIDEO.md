# Guía de integración de videollamada en el frontend (TS-03 · US-09 y US-12)

Esta guía contiene el código completo y probado para conectar audio y video P2P (WebRTC) en `salon-estudio-frontend` usando el servidor de señalización y el endpoint `GET /api/rtc/ice-servers` que ya están desplegados en producción (ver [`EVENTOS.md`](./EVENTOS.md), sección 4).

- **Base verificada:** rama `main` de `salon-estudio-frontend` (commit `e11cef9`), sin instalar paquetes nuevos (usa `socket.io-client`, `lucide-react` y Tailwind ya presentes).
- **Rama sugerida en el frontend:** `feature/US-12-videollamada` (creada desde `main`).

---

## 1. Crear `src/services/iceServers.ts`

Consulta `GET ${VITE_API_URL}/api/rtc/ice-servers` con el token de Firebase (mismo patrón que `src/services/roomsApi.ts`). Si falla o estamos en modo mock, devuelve el STUN público de respaldo.

```ts
import { isMocksEnabled } from './mockConfig';
import { resolveAuthToken } from '../utils/roomHelpers';

const ICE_RESPALDO: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

function getApiBaseUrl(): string {
  return (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/$/, '');
}

/**
 * Pide los servidores STUN/TURN a la API (GET /api/rtc/ice-servers).
 * Si el servidor falla o no hay sesión disponible, devuelve el STUN de respaldo.
 */
export async function obtenerIceServers(idToken: string | null): Promise<RTCIceServer[]> {
  if (isMocksEnabled()) {
    return ICE_RESPALDO;
  }

  const token = await resolveAuthToken(idToken);
  if (!token) {
    return ICE_RESPALDO;
  }

  try {
    const response = await fetch(`${getApiBaseUrl()}/api/rtc/ice-servers`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok) {
      return ICE_RESPALDO;
    }

    const data = (await response.json()) as { iceServers?: RTCIceServer[] };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      return data.iceServers;
    }
    return ICE_RESPALDO;
  } catch {
    return ICE_RESPALDO;
  }
}
```

---

## 2. Ajustar `src/hooks/useRoomRealtime.ts`

Tres cambios puntuales sobre el hook actual:

1. Exponer `conexion` (`RealtimeConnection | null`) para reutilizar el mismo socket autenticado en WebRTC.
2. Exponer `union` (`{ n, participantes }`) cada vez que `sala:unirse` responde `ok`, incluso tras reconectar (cuando cambia el `socketId`).
3. Escuchar `presencia:actualizada` para actualizar los íconos de micrófono y cámara de cada participante en `MemberGrid`.

```diff
diff --git a/src/hooks/useRoomRealtime.ts b/src/hooks/useRoomRealtime.ts
index 5e40b3c..3d016d9 100644
--- a/src/hooks/useRoomRealtime.ts
+++ b/src/hooks/useRoomRealtime.ts
@@ -36,6 +36,10 @@ export interface UseRoomRealtimeResult {
   salaEliminada: boolean;
   /** Último cambio de nombre recibido en vivo por `sala:actualizada`. */
   salaActualizada: { salaId: string; nombre: string } | null;
+  /** Conexión de tiempo real activa (para reutilizarla en señalización WebRTC). */
+  conexion: RealtimeConnection | null;
+  /** Se incrementa cada vez que `sala:unirse` responde `ok` (también al reconectar). */
+  union: { n: number; participantes: Participante[] } | null;
   participantes: Participante[];
   mensajes: Mensaje[];
   historial: EstadoHistorial;
@@ -100,6 +104,8 @@ export function useRoomRealtime(
   const [salaActualizada, setSalaActualizada] = useState<{ salaId: string; nombre: string } | null>(
     null
   );
+  const [conexion, setConexion] = useState<RealtimeConnection | null>(null);
+  const [union, setUnion] = useState<{ n: number; participantes: Participante[] } | null>(null);
   const [participantes, setParticipantes] = useState<Participante[]>([]);
   const [mensajes, setMensajes] = useState<Mensaje[]>([]);
   const [historial, setHistorial] = useState<EstadoHistorial>('cargando');
@@ -152,6 +158,7 @@ export function useRoomRealtime(
       return;
     }
     conexionRef.current = conexion;
+    setConexion(conexion);
     yaSalioRef.current = false;
     renovoTokenRef.current = false;
     let vivo = true;
@@ -173,7 +180,9 @@ export function useRoomRealtime(
           return;
         }
         renovoTokenRef.current = false;
-        setParticipantes(res.participantes ?? []);
+        const lista = res.participantes ?? [];
+        setParticipantes(lista);
+        setUnion((u) => ({ n: (u?.n ?? 0) + 1, participantes: lista }));
         setEstado('conectado');
         await pedirHistorial(conexion, salaId);
       })();
@@ -241,6 +250,22 @@ export function useRoomRealtime(
       setSalaEliminada(true);
     };
 
+    const alActualizarPresencia = (datos: {
+      salaId: string;
+      socketId: string;
+      microfono: boolean;
+      camara: boolean;
+    }) => {
+      if (datos?.salaId !== salaId) return;
+      setParticipantes((prev) =>
+        prev.map((p) =>
+          p.socketId === datos.socketId
+            ? { ...p, microfono: datos.microfono, camara: datos.camara }
+            : p
+        )
+      );
+    };
+
     conexion.on('connect', alConectar);
     conexion.on('disconnect', alDesconectar);
     conexion.on('connect_error', alFallarConexion);
@@ -250,6 +275,7 @@ export function useRoomRealtime(
     conexion.on('chat:mensaje', alRecibirMensaje);
     conexion.on('sala:actualizada', alActualizarSala);
     conexion.on('sala:eliminada', alEliminarSala);
+    conexion.on('presencia:actualizada', alActualizarPresencia);
     setEstado('conectando');
     conexion.connect();
 
@@ -264,11 +290,14 @@ export function useRoomRealtime(
       conexion.off('chat:mensaje', alRecibirMensaje);
       conexion.off('sala:actualizada', alActualizarSala);
       conexion.off('sala:eliminada', alEliminarSala);
+      conexion.off('presencia:actualizada', alActualizarPresencia);
       if (!yaSalioRef.current && conexion.connected) {
         void conexion.request('sala:salir', { salaId });
       }
       conexion.disconnect();
       conexionRef.current = null;
+      setConexion(null);
+      setUnion(null);
       mensajesRef.current = [];
       setMensajes([]);
       setParticipantes([]);
@@ -384,6 +413,8 @@ export function useRoomRealtime(
     salaNoEncontrada,
     salaEliminada,
     salaActualizada,
+    conexion,
+    union,
     participantes,
     mensajes,
     historial,
```

---

## 3. Crear `src/hooks/useVideoLlamada.ts`

Hook central de la videollamada:

- Pide `GET /api/rtc/ice-servers` y `getUserMedia({ audio: true, video: true })` solo cuando hay conexión en vivo y `RTCPeerConnection` disponible (así no rompe las pruebas en jsdom ni los mocks).
- Maneja los 4 estados de `permiso`: `pidiendo`, `concedido`, `denegado` (`NotAllowedError`) y `sin-dispositivo` (`NotFoundError` o sin `navigator.mediaDevices`). Si el estudiante no tiene cámara o micrófono (o niega el permiso), igual negocia transceivers `recvonly` para ver y escuchar a los demás.
- Aplica la **regla de la malla**: al cambiar `union.n`, cierra conexiones viejas y envía `webrtc:oferta` a cada participante previo (`p.uid !== miUid`). Quienes ya estaban esperan la oferta y responden `webrtc:respuesta`.
- Guarda candidatos ICE en cola por `socketId` si llegan antes de `setRemoteDescription`.
- Alterna micrófono y cámara con `track.enabled` y notifica `presencia:estado`. Al salir o desmontar cierra todos los peers y detiene las pistas para apagar la cámara.

```ts
import { useCallback, useEffect, useRef, useState } from 'react';
import { obtenerIceServers } from '../services/iceServers';
import type { Participante, RealtimeConnection } from '../services/realtime';

export type EstadoPermisoVideo = 'pidiendo' | 'concedido' | 'denegado' | 'sin-dispositivo';

export interface UnionSala {
  n: number;
  participantes: Participante[];
}

export interface UseVideoLlamadaParams {
  conexion: RealtimeConnection | null;
  salaId: string | undefined;
  miUid: string | null | undefined;
  union: UnionSala | null;
  idToken: string | null;
}

export interface UseVideoLlamadaResult {
  miStream: MediaStream | null;
  remotos: Record<string, MediaStream>;
  permiso: EstadoPermisoVideo;
  micOn: boolean;
  camOn: boolean;
  alternarMic: () => void;
  alternarCam: () => void;
}

interface SenalSdp {
  salaId: string;
  de: string;
  sdp: string;
}

interface SenalCandidato {
  salaId: string;
  de: string;
  candidato: RTCIceCandidateInit;
}

interface SalidaParticipante {
  salaId: string;
  socketId: string;
}

/**
 * Conecta audio y video P2P en malla usando la señalización del servidor (TS-03).
 * Regla de la malla: quien entra ofrece a cada participante previo del ack de `sala:unirse`.
 */
export function useVideoLlamada({
  conexion,
  salaId,
  miUid,
  union,
  idToken,
}: UseVideoLlamadaParams): UseVideoLlamadaResult {
  const [miStream, setMiStream] = useState<MediaStream | null>(null);
  const [remotos, setRemotos] = useState<Record<string, MediaStream>>({});
  const [permiso, setPermiso] = useState<EstadoPermisoVideo>('pidiendo');
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [listo, setListo] = useState(false);

  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const candidatosPendientesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>([{ urls: 'stun:stun.l.google.com:19302' }]);
  const miStreamRef = useRef<MediaStream | null>(null);
  const micOnRef = useRef(false);
  const camOnRef = useRef(false);
  const ultimaUnionRef = useRef<number>(0);
  const preparacionRef = useRef<Promise<void>>(Promise.resolve());

  const cerrarPeer = useCallback((peerSocketId: string) => {
    const peer = peersRef.current.get(peerSocketId);
    if (peer) {
      peer.onicecandidate = null;
      peer.ontrack = null;
      peer.close();
      peersRef.current.delete(peerSocketId);
    }
    candidatosPendientesRef.current.delete(peerSocketId);
    setRemotos((prev) => {
      if (!(peerSocketId in prev)) return prev;
      const copia = { ...prev };
      delete copia[peerSocketId];
      return copia;
    });
  }, []);

  const cerrarTodosLosPeers = useCallback(() => {
    for (const peer of peersRef.current.values()) {
      peer.onicecandidate = null;
      peer.ontrack = null;
      peer.close();
    }
    peersRef.current.clear();
    candidatosPendientesRef.current.clear();
    setRemotos({});
  }, []);

  const vaciarCandidatosPendientes = useCallback(
    async (peerSocketId: string, peer: RTCPeerConnection) => {
      const cola = candidatosPendientesRef.current.get(peerSocketId);
      if (!cola || cola.length === 0) return;
      candidatosPendientesRef.current.delete(peerSocketId);
      for (const candidato of cola) {
        try {
          await peer.addIceCandidate(candidato);
        } catch {
          // Candidato obsoleto tras renegociación o cierre
        }
      }
    },
    []
  );

  const crearPeer = useCallback(
    (peerSocketId: string, conn: RealtimeConnection, idSala: string): RTCPeerConnection => {
      const anterior = peersRef.current.get(peerSocketId);
      if (anterior) {
        anterior.onicecandidate = null;
        anterior.ontrack = null;
        anterior.close();
      }

      const peer = new RTCPeerConnection({ iceServers: iceServersRef.current });
      peersRef.current.set(peerSocketId, peer);

      const streamLocal = miStreamRef.current;
      const pistasAudio = streamLocal?.getAudioTracks() ?? [];
      const pistasVideo = streamLocal?.getVideoTracks() ?? [];

      if (streamLocal && pistasAudio.length > 0) {
        for (const pista of pistasAudio) peer.addTrack(pista, streamLocal);
      } else if (typeof peer.addTransceiver === 'function') {
        peer.addTransceiver('audio', { direction: 'recvonly' });
      }

      if (streamLocal && pistasVideo.length > 0) {
        for (const pista of pistasVideo) peer.addTrack(pista, streamLocal);
      } else if (typeof peer.addTransceiver === 'function') {
        peer.addTransceiver('video', { direction: 'recvonly' });
      }

      peer.onicecandidate = (evento) => {
        if (!evento.candidate) return;
        void conn.request('webrtc:candidato', {
          salaId: idSala,
          para: peerSocketId,
          candidato: evento.candidate.toJSON(),
        });
      };

      peer.ontrack = (evento) => {
        const streamRemoto =
          evento.streams[0] ?? (typeof MediaStream !== 'undefined' ? new MediaStream([evento.track]) : null);
        if (!streamRemoto) return;
        setRemotos((prev) =>
          prev[peerSocketId] === streamRemoto ? prev : { ...prev, [peerSocketId]: streamRemoto }
        );
      };

      return peer;
    },
    []
  );

  // 1. Obtener servidores ICE y pedir cámara/micrófono al entrar a la sala
  useEffect(() => {
    if (!salaId || !conexion || typeof RTCPeerConnection === 'undefined') return;
    let activo = true;
    setListo(false);
    setPermiso('pidiendo');

    const tarea = (async () => {
      const icePromise = obtenerIceServers(idToken);
      let stream: MediaStream | null = null;
      let estadoPermiso: EstadoPermisoVideo = 'sin-dispositivo';

      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
          estadoPermiso = 'concedido';
        } catch (err) {
          const nombre = err instanceof DOMException || err instanceof Error ? err.name : '';
          if (nombre === 'NotAllowedError' || nombre === 'PermissionDeniedError') {
            estadoPermiso = 'denegado';
          } else {
            estadoPermiso = 'sin-dispositivo';
          }
        }
      }

      const servidores = await icePromise;
      if (!activo) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }

      iceServersRef.current = servidores;
      miStreamRef.current = stream;
      setMiStream(stream);
      setPermiso(estadoPermiso);

      const tieneAudio = Boolean(stream && stream.getAudioTracks().some((t) => t.enabled));
      const tieneVideo = Boolean(stream && stream.getVideoTracks().some((t) => t.enabled));
      micOnRef.current = tieneAudio;
      camOnRef.current = tieneVideo;
      setMicOn(tieneAudio);
      setCamOn(tieneVideo);
      setListo(true);
    })();
    preparacionRef.current = tarea;

    return () => {
      activo = false;
      ultimaUnionRef.current = 0;
      cerrarTodosLosPeers();
      if (miStreamRef.current) {
        miStreamRef.current.getTracks().forEach((t) => t.stop());
        miStreamRef.current = null;
      }
      setMiStream(null);
      micOnRef.current = false;
      camOnRef.current = false;
      setMicOn(false);
      setCamOn(false);
      setListo(false);
    };
  }, [salaId, conexion, idToken, cerrarTodosLosPeers]);

  // 2. Escuchar ofertas, respuestas, candidatos ICE y salidas del servidor
  useEffect(() => {
    if (!conexion || !salaId || typeof RTCPeerConnection === 'undefined') return;

    const alRecibirOferta = (datos: SenalSdp) => {
      if (!datos || datos.salaId !== salaId || !datos.de || !datos.sdp) return;
      void (async () => {
        try {
          await preparacionRef.current;
          const peer = crearPeer(datos.de, conexion, salaId);
          await peer.setRemoteDescription({ type: 'offer', sdp: datos.sdp });
          await vaciarCandidatosPendientes(datos.de, peer);
          const respuesta = await peer.createAnswer();
          await peer.setLocalDescription(respuesta);
          if (respuesta.sdp) {
            await conexion.request('webrtc:respuesta', {
              salaId,
              para: datos.de,
              sdp: respuesta.sdp,
            });
          }
        } catch {
          cerrarPeer(datos.de);
        }
      })();
    };

    const alRecibirRespuesta = (datos: SenalSdp) => {
      if (!datos || datos.salaId !== salaId || !datos.de || !datos.sdp) return;
      const peer = peersRef.current.get(datos.de);
      if (!peer) return;
      void (async () => {
        try {
          await peer.setRemoteDescription({ type: 'answer', sdp: datos.sdp });
          await vaciarCandidatosPendientes(datos.de, peer);
        } catch {
          cerrarPeer(datos.de);
        }
      })();
    };

    const alRecibirCandidato = (datos: SenalCandidato) => {
      if (!datos || datos.salaId !== salaId || !datos.de || !datos.candidato) return;
      const peer = peersRef.current.get(datos.de);
      if (peer && peer.remoteDescription) {
        void peer.addIceCandidate(datos.candidato).catch(() => {});
        return;
      }
      const cola = candidatosPendientesRef.current.get(datos.de) ?? [];
      cola.push(datos.candidato);
      candidatosPendientesRef.current.set(datos.de, cola);
    };

    const alSalirParticipante = (datos: SalidaParticipante) => {
      if (!datos || datos.salaId !== salaId || !datos.socketId) return;
      cerrarPeer(datos.socketId);
    };

    conexion.on('webrtc:oferta', alRecibirOferta);
    conexion.on('webrtc:respuesta', alRecibirRespuesta);
    conexion.on('webrtc:candidato', alRecibirCandidato);
    conexion.on('sala:participante-salio', alSalirParticipante);

    return () => {
      conexion.off('webrtc:oferta', alRecibirOferta);
      conexion.off('webrtc:respuesta', alRecibirRespuesta);
      conexion.off('webrtc:candidato', alRecibirCandidato);
      conexion.off('sala:participante-salio', alSalirParticipante);
      cerrarTodosLosPeers();
    };
  }, [conexion, salaId, crearPeer, vaciarCandidatosPendientes, cerrarPeer, cerrarTodosLosPeers]);

  // 3. Regla de la malla: al unirse (o reconectar) con medios e ICE listos, ofrecer a quienes ya estaban
  useEffect(() => {
    if (!conexion || !salaId || !listo || !union) return;
    if (union.n === ultimaUnionRef.current) return;
    ultimaUnionRef.current = union.n;

    if (conexion.connected) {
      void conexion.request('presencia:estado', {
        salaId,
        microfono: micOnRef.current,
        camara: camOnRef.current,
      });
    }

    if (typeof RTCPeerConnection === 'undefined') return;

    cerrarTodosLosPeers();

    for (const participante of union.participantes) {
      if (participante.uid === miUid) continue;
      void (async () => {
        try {
          const peer = crearPeer(participante.socketId, conexion, salaId);
          const oferta = await peer.createOffer();
          await peer.setLocalDescription(oferta);
          if (oferta.sdp) {
            await conexion.request('webrtc:oferta', {
              salaId,
              para: participante.socketId,
              sdp: oferta.sdp,
            });
          }
        } catch {
          cerrarPeer(participante.socketId);
        }
      })();
    }
  }, [conexion, salaId, miUid, union, listo, crearPeer, cerrarPeer, cerrarTodosLosPeers]);

  const alternarMic = useCallback(() => {
    const stream = miStreamRef.current;
    if (!stream) return;
    const pistas = stream.getAudioTracks();
    if (pistas.length === 0) return;

    const siguiente = !micOnRef.current;
    for (const pista of pistas) pista.enabled = siguiente;
    micOnRef.current = siguiente;
    setMicOn(siguiente);

    if (conexion?.connected && salaId) {
      void conexion.request('presencia:estado', {
        salaId,
        microfono: siguiente,
        camara: camOnRef.current,
      });
    }
  }, [conexion, salaId]);

  const alternarCam = useCallback(() => {
    const stream = miStreamRef.current;
    if (!stream) return;
    const pistas = stream.getVideoTracks();
    if (pistas.length === 0) return;

    const siguiente = !camOnRef.current;
    for (const pista of pistas) pista.enabled = siguiente;
    camOnRef.current = siguiente;
    setCamOn(siguiente);

    if (conexion?.connected && salaId) {
      void conexion.request('presencia:estado', {
        salaId,
        microfono: micOnRef.current,
        camara: siguiente,
      });
    }
  }, [conexion, salaId]);

  return {
    miStream,
    remotos,
    permiso,
    micOn,
    camOn,
    alternarMic,
    alternarCam,
  };
}
```

---

## 4. Crear `src/components/VideoTile.tsx` y actualizar `src/components/MemberGrid.tsx`

### 4.1. Archivo nuevo `src/components/VideoTile.tsx`

Mantiene el elemento `<video autoPlay playsInline>` montado aunque la cámara esté apagada para no cortar el audio remoto, usa `object-cover` dentro de `aspect-video` para no deformar la imagen, silencia el video propio (`muted`) y declara `aria-label="Video de @usuario"`.

```tsx
import { useEffect, useRef } from 'react';

export interface VideoTileProps {
  stream: MediaStream | null;
  camaraActiva: boolean;
  esYo: boolean;
  username: string;
}

/**
 * Reproduce el stream WebRTC dentro de la tarjeta del participante.
 * Mantiene `<video>` montado aunque la cámara esté apagada para no cortar el audio remoto.
 */
export function VideoTile({ stream, camaraActiva, esYo, username }: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const elemento = videoRef.current;
    if (!elemento) return;
    elemento.srcObject = stream;
    if (stream && typeof elemento.play === 'function') {
      const promesa = elemento.play();
      if (promesa && typeof promesa.catch === 'function') {
        promesa.catch(() => {});
      }
    }
  }, [stream]);

  if (!stream) {
    return null;
  }

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted={esYo}
      aria-label={`Video de @${username}`}
      className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 motion-reduce:transition-none ${
        camaraActiva ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    />
  );
}
```

### 4.2. Cambios en `src/components/MemberGrid.tsx`

Recibe `miStream`, `remotos`, `micOn` y `camOn` de forma opcional (sin romper pruebas previas), cruza los streams remotos por `Participante.socketId` (`ficha.clave`) y conserva el avatar encima cuando la cámara está apagada. La cuadrícula muestra 1 cuadro centrado si estás solo, 2 columnas con 2 personas y 2×2 con 3–4 personas.

```diff
diff --git a/src/components/MemberGrid.tsx b/src/components/MemberGrid.tsx
index f230c8c..dadae0f 100644
--- a/src/components/MemberGrid.tsx
+++ b/src/components/MemberGrid.tsx
@@ -2,6 +2,7 @@ import { MicOff, UserPlus, VideoOff } from 'lucide-react';
 import { type StudentProfile } from '../services/authApi';
 import { type Participante } from '../services/realtime';
 import { resolveAvatarEmoji } from './AvatarPicker';
+import { VideoTile } from './VideoTile';
 
 export interface MemberGridProps {
   currentUser: StudentProfile | null;
@@ -9,6 +10,14 @@ export interface MemberGridProps {
   anfitrionUid?: string;
   /** Participantes reales que envía el servidor (`sala:participantes`). */
   participantes?: Participante[];
+  /** Stream local de cámara y micrófono (TS-03 / US-12). */
+  miStream?: MediaStream | null;
+  /** Streams remotos indexados por `Participante.socketId`. */
+  remotos?: Record<string, MediaStream>;
+  /** Estado local del micrófono propio (opcional para pruebas sin video). */
+  micOn?: boolean;
+  /** Estado local de la cámara propia (opcional para pruebas sin video). */
+  camOn?: boolean;
   visible?: boolean;
 }
 
@@ -97,6 +106,10 @@ export function MemberGrid({
   currentUser,
   anfitrionUid,
   participantes = [],
+  miStream = null,
+  remotos = {},
+  micOn,
+  camOn,
   visible = true,
 }: MemberGridProps) {
   if (!visible) {
@@ -113,11 +126,16 @@ export function MemberGrid({
       <ul
         aria-label="Participantes de la sala"
         className={`grid grid-cols-1 ${columnas} gap-3 list-none p-0 m-0 ${
-          solo ? 'max-w-[420px] mx-auto' : ''
+          solo ? 'max-w-[560px] mx-auto' : ''
         }`}
       >
         {fichas.map((ficha) => {
           const esAnfitrion = Boolean(anfitrionUid && ficha.uid === anfitrionUid);
+          const stream = ficha.esYo ? miStream : (remotos[ficha.clave] ?? null);
+          const microfonoActivo = ficha.esYo && micOn !== undefined ? micOn : ficha.microfono;
+          const camaraActiva = ficha.esYo && camOn !== undefined ? camOn : ficha.camara;
+          const mostrarAvatar = !stream || !camaraActiva;
+
           return (
             <li
               key={ficha.clave}
@@ -126,9 +144,20 @@ export function MemberGrid({
                 ficha.esYo ? 'border-[#7dd3fc]' : 'border-white/25'
               }`}
             >
-              <Avatar ficha={ficha} />
+              <VideoTile
+                stream={stream}
+                camaraActiva={camaraActiva}
+                esYo={ficha.esYo}
+                username={ficha.username}
+              />
+
+              {mostrarAvatar && (
+                <div className="relative z-10">
+                  <Avatar ficha={ficha} />
+                </div>
+              )}
 
-              <div className="absolute inset-x-2.5 bottom-2.5 px-3 py-1.5 rounded-[10px] bg-[#080d18]/90 border border-white/20 flex items-center justify-between gap-2 text-[13px] text-[#f8fafc]">
+              <div className="absolute z-10 inset-x-2.5 bottom-2.5 px-3 py-1.5 rounded-[10px] bg-[#080d18]/90 border border-white/20 flex items-center justify-between gap-2 text-[13px] text-[#f8fafc]">
                 <span className="inline-flex items-center gap-2 min-w-0">
                   <span className="font-mono font-semibold truncate">@{ficha.username}</span>
                   {ficha.esYo && (
@@ -141,10 +170,10 @@ export function MemberGrid({
                   {esAnfitrion && (
                     <span className="text-xs font-semibold text-[#cbd5e1]">Anfitrión</span>
                   )}
-                  {!ficha.microfono && (
+                  {!microfonoActivo && (
                     <MicOff className="w-3.5 h-3.5 text-[#fca5a5]" aria-label="Micrófono apagado" role="img" />
                   )}
-                  {!ficha.camara && (
+                  {!camaraActiva && (
                     <VideoOff className="w-3.5 h-3.5 text-[#fca5a5]" aria-label="Cámara apagada" role="img" />
                   )}
                 </span>
```

---

## 5. Conectar en `src/pages/RoomPage.tsx`

Conecta `useVideoLlamada`, pasa los streams a `MemberGrid`, agrega la barra accesible con botones de micrófono y cámara (`aria-pressed`, `Mic`/`MicOff`, `Video`/`VideoOff`, mínimo 44 px de alto) y muestra la guía si el navegador negó los permisos.

```diff
diff --git a/src/pages/RoomPage.tsx b/src/pages/RoomPage.tsx
index e7b8703..675b66e 100644
--- a/src/pages/RoomPage.tsx
+++ b/src/pages/RoomPage.tsx
@@ -1,5 +1,15 @@
 import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
-import { AlertCircle, ArrowLeft, Loader2, RotateCcw, WifiOff } from 'lucide-react';
+import {
+  AlertCircle,
+  ArrowLeft,
+  Loader2,
+  Mic,
+  MicOff,
+  RotateCcw,
+  Video,
+  VideoOff,
+  WifiOff,
+} from 'lucide-react';
 import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
 import { useRoomTopbarTitle } from '../components/Layout';
 import { MemberGrid } from '../components/MemberGrid';
@@ -13,6 +23,7 @@ import { useRooms } from '../context/RoomsContext';
 import { useTheme, type ThemeMode } from '../context/ThemeContext';
 import { useDocumentTitle } from '../hooks/useDocumentTitle';
 import { useRoomRealtime, type UseRoomRealtimeResult } from '../hooks/useRoomRealtime';
+import { useVideoLlamada } from '../hooks/useVideoLlamada';
 import { getRoomById, RoomsApiError, type Room } from '../services/roomsApi';
 import { copyText, resolveAuthToken } from '../utils/roomHelpers';
 import {
@@ -206,6 +217,13 @@ export function RoomPage() {
 
   // Se conecta al tiempo real cuando la API confirmó que la sala existe (SDECG6-50).
   const realtime = useRoomRealtime(room?.id, user?.uid, Boolean(room));
+  const video = useVideoLlamada({
+    conexion: realtime.conexion,
+    salaId: room?.id,
+    miUid: user?.uid,
+    union: realtime.union,
+    idToken,
+  });
   const codigoErrorConexion = realtime.errorConexion?.codigo;
   const chatVisible = esDesktop || mobileTab === 'chat';
 
@@ -590,6 +608,21 @@ export function RoomPage() {
 
         <ConnectionStatus realtime={realtime} theme={theme} />
 
+        {video.permiso === 'denegado' && (
+          <div
+            role="alert"
+            className={`rounded-xl p-3 text-sm font-semibold flex items-center gap-2 ${getErrorAlertClasses(
+              theme
+            )}`}
+          >
+            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
+            <span className="text-pretty">
+              Activa la cámara y el micrófono desde el candado de la barra de direcciones y recarga.
+              Mientras tanto puedes seguir en el chat.
+            </span>
+          </div>
+        )}
+
         {/* En celular: pestañas «Participantes / Chat». En computador: chat a la derecha. */}
         <div role="tablist" aria-label="Secciones de la sala" className="lg:hidden grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0b1220]/80 border border-white/15">
           {(['participantes', 'chat'] as const).map((tab) => (
@@ -631,14 +664,64 @@ export function RoomPage() {
             id="room-panel-participantes"
             role="tabpanel"
             aria-labelledby="room-tab-participantes"
-            className={`${mobileTab === 'participantes' ? 'flex' : 'hidden'} lg:flex items-center py-2`}
+            className={`${mobileTab === 'participantes' ? 'flex' : 'hidden'} lg:flex flex-col items-center justify-center gap-4 py-2`}
           >
             <MemberGrid
               currentUser={user}
               anfitrionUid={isHost && user?.uid ? user.uid : room.anfitrionUid}
               participantes={realtime.participantes}
+              miStream={video.miStream}
+              remotos={video.remotos}
+              micOn={video.micOn}
+              camOn={video.camOn}
               visible={participantsOpen}
             />
+
+            <div
+              role="group"
+              aria-label="Controles de micrófono y cámara"
+              className="flex flex-wrap items-center justify-center gap-2.5"
+            >
+              <button
+                type="button"
+                aria-pressed={video.micOn}
+                disabled={!video.miStream}
+                onClick={video.alternarMic}
+                className={`min-h-[44px] px-4 py-2 rounded-xl border text-sm font-semibold inline-flex items-center gap-2 active:scale-[0.96] transition-[transform,background-color,border-color] duration-150 motion-reduce:transition-none motion-reduce:active:scale-100 disabled:opacity-50 disabled:cursor-not-allowed ${
+                  video.micOn
+                    ? 'border-[#7dd3fc] bg-[#0c4a6e]/90 text-[#f0f9ff] hover:bg-[#075985]'
+                    : 'border-white/35 bg-[#0b1220]/90 text-[#f8fafc] hover:bg-[#1e293b]'
+                }`}
+              >
+                {video.micOn ? (
+                  <Mic className="w-4 h-4 shrink-0" aria-hidden="true" />
+                ) : (
+                  <MicOff className="w-4 h-4 shrink-0 text-[#fca5a5]" aria-hidden="true" />
+                )}
+                <span>Micrófono</span>
+                <span className="sr-only">{video.micOn ? 'activado' : 'apagado'}</span>
+              </button>
+
+              <button
+                type="button"
+                aria-pressed={video.camOn}
+                disabled={!video.miStream}
+                onClick={video.alternarCam}
+                className={`min-h-[44px] px-4 py-2 rounded-xl border text-sm font-semibold inline-flex items-center gap-2 active:scale-[0.96] transition-[transform,background-color,border-color] duration-150 motion-reduce:transition-none motion-reduce:active:scale-100 disabled:opacity-50 disabled:cursor-not-allowed ${
+                  video.camOn
+                    ? 'border-[#7dd3fc] bg-[#0c4a6e]/90 text-[#f0f9ff] hover:bg-[#075985]'
+                    : 'border-white/35 bg-[#0b1220]/90 text-[#f8fafc] hover:bg-[#1e293b]'
+                }`}
+              >
+                {video.camOn ? (
+                  <Video className="w-4 h-4 shrink-0" aria-hidden="true" />
+                ) : (
+                  <VideoOff className="w-4 h-4 shrink-0 text-[#fca5a5]" aria-hidden="true" />
+                )}
+                <span>Cámara</span>
+                <span className="sr-only">{video.camOn ? 'activada' : 'apagada'}</span>
+              </button>
+            </div>
           </div>
 
           <div
```

---

## 6. Verificación y pruebas antes de abrir el PR

Desde `salon-estudio-frontend/` en la rama `feature/US-12-videollamada`:

```bash
git checkout main && git pull origin main
git checkout -b feature/US-12-videollamada
npm run lint
npx tsc --noEmit
npm test
npm run build
```

### Prueba en producción (Vercel)

1. Abrir la app desplegada (`https://salon-estudio-g6.vercel.app`) **2 minutos antes de la exposición** para despertar los servicios gratuitos en Render (API y tiempo real).
2. Entrar a una misma sala con 2 o 3 cuentas distintas (o en computador y celular en redes diferentes para probar el servidor TURN).
3. Comprobar que:
   - Todos ven y escuchan los videos de los demás sin deformar la proporción.
   - Al apagar la cámara se muestra el avatar y el ícono «Cámara apagada» cambia en los demás sin cortar la voz.
   - Al negar el permiso de cámara/micrófono aparece el aviso para habilitarlo desde el candado y se puede seguir usando el chat.
   - Al pulsar «Salir de la sala» se apaga la luz de la cámara y el cuadro desaparece en los demás participantes.
