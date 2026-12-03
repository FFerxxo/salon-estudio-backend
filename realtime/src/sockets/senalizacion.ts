import type { Server, Socket } from 'socket.io';
import { registrarError } from '../log';
import { type Ack, comoAck, fallo, leerSalaId } from './eventos';
import type { Presencia } from './presencia';

export const LARGO_MAXIMO_SDP = 20000;
export const LARGO_MAXIMO_CANDIDATO = 1000;

type EventoSenal = 'webrtc:oferta' | 'webrtc:respuesta' | 'webrtc:candidato';

function esObjetoPlano(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function esSdpValido(sdp: unknown): sdp is string {
  return typeof sdp === 'string' && sdp.trim().length > 0 && sdp.length <= LARGO_MAXIMO_SDP;
}

interface CandidatoIce {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

function extraerCandidatoValido(candidato: unknown): CandidatoIce | null {
  if (!esObjetoPlano(candidato)) return null;
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = candidato;
  if (typeof candidate !== 'string' || candidate.length > LARGO_MAXIMO_CANDIDATO) {
    return null;
  }
  if (sdpMid !== undefined && sdpMid !== null && typeof sdpMid !== 'string') {
    return null;
  }
  if (
    sdpMLineIndex !== undefined &&
    sdpMLineIndex !== null &&
    (typeof sdpMLineIndex !== 'number' || !Number.isFinite(sdpMLineIndex))
  ) {
    return null;
  }
  if (
    usernameFragment !== undefined &&
    usernameFragment !== null &&
    typeof usernameFragment !== 'string'
  ) {
    return null;
  }

  const limpio: CandidatoIce = { candidate };
  if (sdpMid !== undefined) limpio.sdpMid = sdpMid;
  if (sdpMLineIndex !== undefined) limpio.sdpMLineIndex = sdpMLineIndex;
  if (usernameFragment !== undefined) limpio.usernameFragment = usernameFragment;
  return limpio;
}

function validarSenal(
  socket: Socket,
  presencia: Presencia,
  datos: unknown,
  ack: Ack | undefined,
  extraerCarga: (cuerpo: Record<string, unknown>) => Record<string, unknown> | null
): { salaId: string; para: string; carga: Record<string, unknown> } | null {
  const salaId = leerSalaId(datos);
  if (!salaId || !socket.rooms.has(salaId)) {
    fallo(ack, 'NO_ESTAS_EN_SALA');
    return null;
  }

  if (!esObjetoPlano(datos)) {
    fallo(ack, 'DATOS_INVALIDOS');
    return null;
  }

  const { para } = datos;
  if (typeof para !== 'string' || para.trim() === '' || para === socket.id) {
    fallo(ack, 'DATOS_INVALIDOS');
    return null;
  }

  const carga = extraerCarga(datos);
  if (!carga) {
    fallo(ack, 'DATOS_INVALIDOS');
    return null;
  }

  const estaEnSala = presencia.listar(salaId).some((p) => p.socketId === para);
  if (!estaEnSala) {
    fallo(ack, 'DESTINO_NO_ESTA');
    return null;
  }

  return { salaId, para, carga };
}

/**
 * Señalización WebRTC punto a punto (TS-03).
 * Reenvía ofertas, respuestas y candidatos ICE solo al socket destinatario dentro de la misma sala.
 */
export function registrarSenalizacion(io: Server, socket: Socket, presencia: Presencia): void {
  const registrar = (
    evento: EventoSenal,
    extraerCarga: (cuerpo: Record<string, unknown>) => Record<string, unknown> | null
  ) => {
    socket.on(evento, (datos: unknown, callback: unknown) => {
      const ack = comoAck(callback);
      try {
        const resultado = validarSenal(socket, presencia, datos, ack, extraerCarga);
        if (!resultado) return;

        const { salaId, para, carga } = resultado;
        io.to(para).emit(evento, { salaId, de: socket.id, ...carga });
        ack?.({ ok: true });
      } catch (error) {
        registrarError(evento, error);
        fallo(ack, 'ERROR_SERVIDOR');
      }
    });
  };

  const extraerSdp = (cuerpo: Record<string, unknown>) =>
    esSdpValido(cuerpo.sdp) ? { sdp: cuerpo.sdp } : null;

  const extraerCandidato = (cuerpo: Record<string, unknown>) => {
    const candidato = extraerCandidatoValido(cuerpo.candidato);
    return candidato ? { candidato } : null;
  };

  registrar('webrtc:oferta', extraerSdp);
  registrar('webrtc:respuesta', extraerSdp);
  registrar('webrtc:candidato', extraerCandidato);
}
