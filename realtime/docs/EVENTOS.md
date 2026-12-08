# Eventos de tiempo real (Socket.IO) — TS-02, TS-03, US-13 y US-14

Servidor: carpeta `realtime/` del repositorio `salon-estudio-backend` (servicio propio en Render). Todos los nombres de eventos y campos están en español.

## 1. Conexión (handshake autenticado)

```ts
io(VITE_REALTIME_URL, { auth: { token: await user.getIdToken() } })
```

El servidor verifica el ID token con Firebase Admin y lee el perfil (`users/{uid}`). El nombre de usuario que se muestra en el chat sale de ahí, **nunca del cliente**.

Si rechaza la conexión, el cliente recibe `connect_error` con:

| `err.message` | `err.data.mensaje` | Qué hacer en el frontend |
|---|---|---|
| `NO_AUTENTICADO` | Debes iniciar sesión para continuar. | Llevar a **Ingresar** |
| `SESION_INVALIDA` | Tu sesión expiró o no es válida. Vuelve a iniciar sesión. | Renovar el token (`getIdToken(true)`) y reconectar; si falla, **Ingresar** |
| `PERFIL_INCOMPLETO` | Aún no has elegido tu nombre de usuario. | Llevar a **Elegir nombre de usuario** |
| `ERROR_SERVIDOR` | No pudimos conectarte. Intenta de nuevo. | Mostrar el mensaje y botón «Reintentar» |

## 2. Del cliente al servidor

Todos responden con *acknowledgement* (`socket.emitWithAck(evento, datos)`):
- Éxito: `{ ok: true, ... }`
- Error: `{ ok: false, codigo, error }` (`error` es un texto listo para mostrar)

| Evento | Datos | Respuesta si `ok` |
|---|---|---|
| `sala:unirse` | `{ salaId }` | `{ sala: { id, nombre, ambiente, anfitrionUid }, esAnfitrion, participantes }` |
| `sala:salir` | `{ salaId }` | `{}` |
| `chat:enviar` | `{ salaId, texto }` (1 a 1000 caracteres) | `{ mensaje }` |
| `chat:historial` | `{ salaId, antesDe? }` | `{ mensajes, hayMas }` — 30 por página, del más viejo al más nuevo. Para cargar los anteriores, enviar `antesDe` = `creadoEn` del mensaje más viejo que ya se muestra |
| `presencia:estado` | `{ salaId, microfono: boolean, camara: boolean, pantalla?: boolean }` | `{}`. Si no se manda `pantalla`, se conserva la anterior. Un estado igual al que ya tenía no se reenvía a la sala |

Códigos de error: `SALA_NO_ENCONTRADA` (la sala no existe o fue eliminada mientras estaban conectados; en `chat:enviar` y `chat:historial` se valida en memoria desde el listener de `rooms`, sin leer Firestore en cada mensaje ni guardar mensajes en salas eliminadas), `NO_ESTAS_EN_SALA` (intenta usar una sala a la que no entró), `MENSAJE_VACIO`, `MENSAJE_LARGO`, `DATOS_INVALIDOS`, `ERROR_SERVIDOR`.

## 3. Del servidor al cliente

Se envían con `io.to(salaId)`: **solo los reciben los sockets que entraron a esa sala**.

| Evento | Datos | Cuándo |
|---|---|---|
| `sala:participantes` | `{ salaId, participantes }` | Cada vez que alguien entra, sale o se desconecta |
| `sala:participante-entro` | `{ salaId, participante }` | Entró alguien (no le llega al que entró). Útil para el anuncio accesible «Ana entró a la sala» |
| `sala:participante-salio` | `{ salaId, socketId, uid, username }` | Salió o se desconectó alguien |
| `sala:actualizada` | `{ salaId, nombre }` | Cambió el nombre de la sala en Firestore |
| `sala:eliminada` | `{ salaId }` | La sala fue eliminada (desde «Mis salones» o al borrar la cuenta del anfitrión); luego se sacan los sockets de la sala y se limpia la presencia |
| `chat:mensaje` | `mensaje` | Nuevo mensaje (también le llega al que lo envió) |
| `presencia:actualizada` | `{ salaId, socketId, uid, microfono, camara, pantalla }` | Alguien prendió o apagó micrófono o cámara, o empezó o dejó de compartir pantalla (US-13, US-14) |

Tipos:

```ts
interface Participante {
  socketId: string;   // una conexión por pestaña (usado como destino en señalización WebRTC)
  uid: string;
  username: string;
  avatarUrl: string | null;
  microfono: boolean;
  camara: boolean;
  pantalla: boolean;   // true mientras comparte pantalla (US-14)
}

interface Mensaje {
  id: string;
  salaId: string;
  autorUid?: string;          // no viene si el autor eliminó su cuenta
  autorUsername: string;      // «Cuenta eliminada» si el autor eliminó su cuenta
  autorEliminado?: boolean;   // true si el autor eliminó su cuenta (US-05)
  texto: string;
  creadoEn: string;           // ISO 8601
}
```

## 4. Señalización WebRTC (TS-03)

El servidor de tiempo real actúa como canal de señalización punto a punto para que los participantes de una sala intercambien descripciones de sesión (SDP) y candidatos de conectividad (ICE). El audio y el video viajan por WebRTC (P2P o a través de TURN), nunca por Socket.IO.

### Eventos de señalización

| Evento | Dirección | Datos enviados | Destinatario y respuesta (*ack*) |
|---|---|---|---|
| `webrtc:oferta` | Cliente → Servidor | `{ salaId, para, sdp }` (`sdp` string no vacío ≤ 20 000 caracteres) | Ack: `{ ok: true }` o `{ ok: false, codigo, error }` |
| `webrtc:oferta` | Servidor → Cliente destino | `{ salaId, de, sdp }` (`de` = `socketId` de quien envía) | Solo `io.to(para)`, nunca a toda la sala |
| `webrtc:respuesta` | Cliente → Servidor | `{ salaId, para, sdp }` (`sdp` string no vacío ≤ 20 000 caracteres) | Ack: `{ ok: true }` o `{ ok: false, codigo, error }` |
| `webrtc:respuesta` | Servidor → Cliente destino | `{ salaId, de, sdp }` (`de` = `socketId` de quien envía) | Solo `io.to(para)`, nunca a toda la sala |
| `webrtc:candidato` | Cliente → Servidor | `{ salaId, para, candidato }` (objeto con `candidate` string ≤ 1 000 caracteres) | Ack: `{ ok: true }` o `{ ok: false, codigo, error }` |
| `webrtc:candidato` | Servidor → Cliente destino | `{ salaId, de, candidato }` (`de` = `socketId` de quien envía) | Solo `io.to(para)`, nunca a toda la sala |

Todos los envíos del servidor usan exclusivamente `io.to(para)` (el `socketId` del destinatario dentro de la misma sala). Jamás se hace *broadcast* de ofertas, respuestas o candidatos ICE al resto de la sala.

Códigos de error en el *ack* (`{ ok: false, codigo, error }`):

| Código | Mensaje (`error`) | Cuándo ocurre |
|---|---|---|
| `DESTINO_NO_ESTA` | «Esa persona ya no está en la sala.» | `para` no corresponde a un participante conectado en esa misma sala (salió, se desconectó o está en otra sala) |
| `NO_ESTAS_EN_SALA` | «Primero debes entrar a la sala.» | Quien envía no ha entrado a esa sala |
| `DATOS_INVALIDOS` | «La solicitud no es válida.» | `para` inválido, falta `sdp`/`candidato`, `sdp` vacío o > 20 000 caracteres, o `candidato.candidate` no es string o > 1 000 caracteres |
| `ERROR_SERVIDOR` | «No se pudo completar la acción. Intenta de nuevo.» | Error inesperado al procesar o reenviar el evento |

Por privacidad y tamaño de los registros, `registrarError` **nunca** guarda el contenido de `sdp` ni de los candidatos ICE en los logs; solo registra los metadatos seguros (`nivel`, `servicio`, `contexto`, `codigo`, `tipo`, `fecha`).

### Regla de la malla (evitar colisiones de oferta)

Para evitar que dos participantes envíen ofertas al mismo tiempo (*glare*):

1. Quien **acaba de entrar** a la sala usa la lista `participantes` devuelta en el *ack* de `sala:unirse` y envía `webrtc:oferta` a cada participante que ya estaba en la sala (excluyendo su propio `socketId`).
2. Quienes **ya estaban** en la sala reciben `sala:participante-entro`, esperan la `webrtc:oferta` del recién llegado y responden con `webrtc:respuesta`.

### Limpieza al salir

La señalización reutiliza el evento existente `sala:participante-salio` (`{ salaId, socketId, uid, username }`), que el servidor emite tanto cuando alguien llama `sala:salir` como cuando cierra la pestaña o pierde la conexión (`disconnecting`). Al recibir `sala:participante-salio`, los demás participantes cierran y eliminan el `RTCPeerConnection` asociado a ese `socketId`.

### Servidores ICE (STUN/TURN)

Antes de crear las conexiones `RTCPeerConnection`, el frontend consulta la configuración ICE en la API REST:

- Endpoint: `GET /api/rtc/ice-servers` (requiere `Authorization: Bearer <Firebase ID token>`).
- Respuesta `200`: `{ iceServers }`, armado con las variables de entorno `STUN_URLS` (lista separada por comas; por defecto `stun:stun.l.google.com:19302`), `TURN_URLS`, `TURN_USERNAME` y `TURN_CREDENTIAL` (si falta cualquiera de estas tres últimas, solo se devuelven servidores STUN).

### Diagrama de secuencia

Flujo completo cuando el participante B entra a una sala donde ya se encuentra A:

```mermaid
sequenceDiagram
  autonumber
  participant A as Participante A (ya en sala)
  participant API as API REST (/api/rtc/ice-servers)
  participant RT as Servidor Tiempo Real (Socket.IO)
  participant B as Participante B (recién llegado)

  B->>API: GET /api/rtc/ice-servers (Bearer token)
  API-->>B: 200 { iceServers: STUN + TURN }

  B->>RT: sala:unirse { salaId }
  RT-->>B: ack { ok: true, participantes: [A, B] }
  RT-->>A: sala:participante-entro { salaId, participante: B }

  Note over A,B: Regla de la malla: quien entra (B) envía la oferta; A espera y responde
  B->>RT: webrtc:oferta { salaId, para: A.socketId, sdp }
  RT-->>B: ack { ok: true }
  RT->>A: io.to(A) webrtc:oferta { salaId, de: B.socketId, sdp }

  A->>RT: webrtc:respuesta { salaId, para: B.socketId, sdp }
  RT-->>A: ack { ok: true }
  RT->>B: io.to(B) webrtc:respuesta { salaId, de: A.socketId, sdp }

  par Intercambio de candidatos ICE
    B->>RT: webrtc:candidato { salaId, para: A.socketId, candidato }
    RT->>A: io.to(A) webrtc:candidato { salaId, de: B.socketId, candidato }
  and
    A->>RT: webrtc:candidato { salaId, para: B.socketId, candidato }
    RT->>B: io.to(B) webrtc:candidato { salaId, de: A.socketId, candidato }
  end

  A<-->B: Media WebRTC (audio / video P2P o vía TURN)

  B->>RT: sala:salir { salaId } (o disconnecting)
  RT-->>A: sala:participante-salio { salaId, socketId: B.socketId, uid, username }
  Note over A: Cierra y elimina RTCPeerConnection de B
```

## 5. Modelo de datos en Firestore

| Ruta | Quién escribe | Campos |
|---|---|---|
| `rooms/{salaId}` | API (`POST /api/salas`) | `nombre`, `ambiente` (`ninguno`/`blue`/`green`), `anfitrionUid`, `anfitrionUsername`, `creadaEn`, `actualizadaEn?` |
| `rooms/{salaId}/messages/{id}` | Servidor de tiempo real (`chat:enviar`) | `autorUid`, `autorUsername`, `texto`, `creadoEn`. Si el autor eliminó su cuenta: `autorUsername` = «Cuenta eliminada», `autorEliminado: true` y sin `autorUid` |
| `users/{uid}`, `usernames/{username}` | API | Perfiles (Sprint 1) |

Al eliminar una sala o una cuenta, la API borra también los mensajes de esas salas. Los mensajes que la persona escribió en salas de otros se conservan como «Cuenta eliminada» (US-05).

## 6. Resumen: quién recibe cada evento del servidor

| Evento | Lo recibe |
|---|---|
| `chat:mensaje` | Todos los de la sala, incluido quien lo envió |
| `sala:participantes` | Todos los de la sala |
| `sala:participante-entro` | Todos los de la sala menos quien entró |
| `sala:participante-salio` | Los que siguen en la sala |
| `sala:actualizada` | Todos los de la sala |
| `sala:eliminada` | Todos los de la sala; después el servidor los saca de ella |
| `presencia:actualizada` | Todos los de la sala |
| `webrtc:oferta` | Únicamente el participante destino `para` (`io.to(para)`) |
| `webrtc:respuesta` | Únicamente el participante destino `para` (`io.to(para)`) |
| `webrtc:candidato` | Únicamente el participante destino `para` (`io.to(para)`) |

Ningún evento sale con `io.emit` a todo el servidor: los eventos de sala usan `io.to(salaId)` y los de señalización WebRTC usan `io.to(para)`.

## 7. Estados de medios y pantalla compartida (US-13, US-14)

- **Cambiar el estado:** el cliente corta la pista de verdad (`track.enabled = false` o la detiene) y luego envía `presencia:estado` con `microfono`, `camara` y `pantalla`. El servidor lo guarda y lo reenvía a toda la sala con `presencia:actualizada`.
- **Quien entra tarde:** la respuesta de `sala:unirse` trae `participantes` con el estado actual de cada uno, así que ve los íconos correctos desde el primer momento.
- **Compartir pantalla:** el cliente cambia la pista de video con `RTCRtpSender.replaceTrack(pistaDePantalla)` en cada conexión. No hace falta una oferta nueva, así que la llamada no se corta. Después envía `presencia:estado` con `pantalla: true` para que los demás sepan quién presenta (y se anuncie de forma accesible).
- **Detener la presentación** (desde la aplicación o desde el botón del navegador, evento `ended` de la pista): vuelve a `replaceTrack(pistaDeCamara)`, o a `null` si la cámara estaba apagada, y envía `pantalla: false`.
- **Prender y apagar muchas veces:** un estado repetido no se reenvía, y estos cambios no tocan las conexiones WebRTC.
- **Al salir o desconectarse:** se quita a la persona de la presencia, así que también deja de figurar como quien presenta.

## 8. Registro de errores

Los errores del servidor de tiempo real y de la API se escriben en los logs de Render como una línea JSON: `{ nivel, servicio, contexto, codigo, tipo, fecha }`. `contexto` dice dónde pasó (`sala:unirse`, `chat:enviar`, `chat:historial`, `handshake`, `escuchar-salas`, `webrtc:oferta`, `webrtc:respuesta`, `webrtc:candidato`). Nunca se registran correos, nombres de usuario, textos de mensajes, tokens, descripciones `sdp` ni candidatos ICE.

## 9. Historial por sprint

- **Sprint 2 (TS-02):** handshake autenticado, salas, chat en vivo con historial paginado y presencia de micrófono/cámara.
- **Sprint 3 (US-07, US-10, US-11):** avisos en vivo `sala:actualizada` y `sala:eliminada`, y rechazo de `chat:enviar` / `chat:historial` con `SALA_NO_ENCONTRADA` cuando la sala ya no existe.
- **Sprint 4 (TS-03):** señalización WebRTC punto a punto (`webrtc:oferta`, `webrtc:respuesta`, `webrtc:candidato`) con `io.to(para)`, endpoint `GET /api/rtc/ice-servers` (STUN/TURN) y limpieza al salir mediante `sala:participante-salio`.
- **Sprint 5 (US-13, US-14):** campo `pantalla` en la presencia para saber quién comparte pantalla, estado completo para quien entra tarde y sin reenvíos de estados repetidos.
