import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import { io as conectar, Socket as ClienteSocket } from 'socket.io-client';
import { crearServidor } from '../app';
import { tokenVerifier } from '../middleware/socketAuth';
import { perfilRepository } from '../repositories/perfilRepository';
import { salaRepository } from '../repositories/salaRepository';
import { Presencia } from '../sockets/presencia';
import { LARGO_MAXIMO_CANDIDATO, LARGO_MAXIMO_SDP } from '../sockets/senalizacion';

type Respuesta = Record<string, unknown> & { ok: boolean; codigo?: string; error?: string };

const USUARIOS: Record<string, { uid: string; username: string }> = {
  'token-ana': { uid: 'uid-ana', username: 'ana_perez' },
  'token-luis': { uid: 'uid-luis', username: 'luis_g' },
  'token-sofi': { uid: 'uid-sofi', username: 'sofi' },
};
const SALAS = ['SALAAAA2', 'SALABBB3'];

let url = '';
let cerrar: () => Promise<void>;
let clientes: ClienteSocket[] = [];

beforeAll(async () => {
  const { httpServer, io } = crearServidor();
  await new Promise<void>((ok) => httpServer.listen(0, ok));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
  cerrar = () => new Promise((ok) => io.close(() => ok()));
});

afterAll(async () => {
  await cerrar();
});

beforeEach(() => {
  vi.spyOn(tokenVerifier, 'verify').mockImplementation(async (token) => {
    const u = USUARIOS[token];
    if (!u) throw new Error('auth/argument-error');
    return { uid: u.uid };
  });
  vi.spyOn(perfilRepository, 'obtener').mockImplementation(async (uid) => {
    const u = Object.values(USUARIOS).find((x) => x.uid === uid);
    return u ? { username: u.username, avatarUrl: null } : null;
  });
  vi.spyOn(salaRepository, 'obtener').mockImplementation(async (id) =>
    SALAS.includes(id)
      ? { id, nombre: `Sala ${id}`, ambiente: 'ninguno', anfitrionUid: 'uid-ana' }
      : null
  );
});

afterEach(() => {
  clientes.forEach((c) => c.disconnect());
  clientes = [];
  vi.restoreAllMocks();
});

function cliente(token: string): ClienteSocket {
  const c = conectar(url, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  clientes.push(c);
  return c;
}

function conectado(c: ClienteSocket) {
  return new Promise<void>((ok, mal) => {
    c.once('connect', () => ok());
    c.once('connect_error', mal);
  });
}

function emitir(c: ClienteSocket, evento: string, datos: unknown) {
  return c.timeout(2000).emitWithAck(evento, datos) as Promise<Respuesta>;
}

async function entrar(token: string, salaId: string) {
  const c = cliente(token);
  await conectado(c);
  const r = await emitir(c, 'sala:unirse', { salaId });
  expect(r.ok).toBe(true);
  return c;
}

function recolectar(c: ClienteSocket, evento: string) {
  const recibidos: unknown[] = [];
  c.on(evento, (d) => recibidos.push(d));
  return recibidos;
}

const pausa = (ms = 150) => new Promise((ok) => setTimeout(ok, ms));

describe('TS-03 · Señalización WebRTC dirigida entre participantes', () => {
  it('reenvía webrtc:oferta solo al destinatario en la misma sala', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const sofi = await entrar('token-sofi', 'SALAAAA2');

    const ofertasAna = recolectar(ana, 'webrtc:oferta');
    const ofertasLuis = recolectar(luis, 'webrtc:oferta');
    const ofertasSofi = recolectar(sofi, 'webrtc:oferta');

    const r = await emitir(ana, 'webrtc:oferta', {
      salaId: 'salaaaa2',
      para: luis.id,
      sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n',
    });
    await pausa();

    expect(r).toEqual({ ok: true });
    expect(ofertasLuis).toEqual([
      {
        salaId: 'SALAAAA2',
        de: ana.id,
        sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n',
      },
    ]);
    expect(ofertasAna).toEqual([]);
    expect(ofertasSofi).toEqual([]);
  });

  it('reenvía webrtc:respuesta solo al destinatario en la misma sala', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const sofi = await entrar('token-sofi', 'SALAAAA2');

    const respuestasAna = recolectar(ana, 'webrtc:respuesta');
    const respuestasLuis = recolectar(luis, 'webrtc:respuesta');
    const respuestasSofi = recolectar(sofi, 'webrtc:respuesta');

    const r = await emitir(luis, 'webrtc:respuesta', {
      salaId: 'SALAAAA2',
      para: ana.id,
      sdp: 'v=0\r\no=- 456 2 IN IP4 127.0.0.1\r\n',
    });
    await pausa();

    expect(r).toEqual({ ok: true });
    expect(respuestasAna).toEqual([
      {
        salaId: 'SALAAAA2',
        de: luis.id,
        sdp: 'v=0\r\no=- 456 2 IN IP4 127.0.0.1\r\n',
      },
    ]);
    expect(respuestasLuis).toEqual([]);
    expect(respuestasSofi).toEqual([]);
  });

  it('reenvía webrtc:candidato solo al destinatario en la misma sala', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const sofi = await entrar('token-sofi', 'SALAAAA2');

    const candAna = recolectar(ana, 'webrtc:candidato');
    const candLuis = recolectar(luis, 'webrtc:candidato');
    const candSofi = recolectar(sofi, 'webrtc:candidato');

    const candidato = {
      candidate: 'candidate:1 1 UDP 2122252543 192.0.2.1 54321 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    };

    const r = await emitir(ana, 'webrtc:candidato', {
      salaId: 'SALAAAA2',
      para: luis.id,
      candidato,
    });
    await pausa();

    expect(r).toEqual({ ok: true });
    expect(candLuis).toEqual([
      {
        salaId: 'SALAAAA2',
        de: ana.id,
        candidato,
      },
    ]);
    expect(candAna).toEqual([]);
    expect(candSofi).toEqual([]);
  });

  it('acepta candidato vacío de fin de candidatos ICE', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const candLuis = recolectar(luis, 'webrtc:candidato');

    const candidato = { candidate: '', sdpMid: null, sdpMLineIndex: null };
    const r = await emitir(ana, 'webrtc:candidato', {
      salaId: 'SALAAAA2',
      para: luis.id,
      candidato,
    });
    await pausa();

    expect(r).toEqual({ ok: true });
    expect(candLuis).toEqual([{ salaId: 'SALAAAA2', de: ana.id, candidato }]);
  });

  it('reenvía solo los 4 campos estándar de webrtc:candidato y descarta campos extra', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const candLuis = recolectar(luis, 'webrtc:candidato');

    const r = await emitir(ana, 'webrtc:candidato', {
      salaId: 'SALAAAA2',
      para: luis.id,
      candidato: {
        candidate: 'candidate:1 1 UDP 2122252543 192.0.2.1 54321 typ host',
        sdpMid: '0',
        sdpMLineIndex: 0,
        usernameFragment: 'ufrag1',
        extra: 'no-debe-pasar',
        cargaOculta: 'x'.repeat(5000),
      },
    });
    await pausa();

    expect(r).toEqual({ ok: true });
    expect(candLuis).toEqual([
      {
        salaId: 'SALAAAA2',
        de: ana.id,
        candidato: {
          candidate: 'candidate:1 1 UDP 2122252543 192.0.2.1 54321 typ host',
          sdpMid: '0',
          sdpMLineIndex: 0,
          usernameFragment: 'ufrag1',
        },
      },
    ]);
  });
});

describe('TS-03 · Validación de sala, destino y carga útil', () => {
  it('responde DESTINO_NO_ESTA si el destinatario está en otra sala o no existe', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const sofi = await entrar('token-sofi', 'SALABBB3');
    const ofertasSofi = recolectar(sofi, 'webrtc:oferta');

    const otraSala = await emitir(ana, 'webrtc:oferta', {
      salaId: 'SALAAAA2',
      para: sofi.id,
      sdp: 'v=0\r\n',
    });
    const inexistente = await emitir(ana, 'webrtc:candidato', {
      salaId: 'SALAAAA2',
      para: 'socket-inexistente',
      candidato: { candidate: 'candidate:1 1 UDP 1 127.0.0.1 9999 typ host' },
    });
    await pausa();

    expect(otraSala).toEqual({
      ok: false,
      codigo: 'DESTINO_NO_ESTA',
      error: 'Esa persona ya no está en la sala.',
    });
    expect(inexistente).toEqual({
      ok: false,
      codigo: 'DESTINO_NO_ESTA',
      error: 'Esa persona ya no está en la sala.',
    });
    expect(ofertasSofi).toEqual([]);
  });

  it('responde NO_ESTAS_EN_SALA si quien envía no ha entrado a esa sala', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const sofi = await entrar('token-sofi', 'SALABBB3');

    const sinEntrar = await emitir(sofi, 'webrtc:oferta', {
      salaId: 'SALAAAA2',
      para: ana.id,
      sdp: 'v=0\r\n',
    });
    const salaInvalida = await emitir(ana, 'webrtc:respuesta', {
      salaId: 'INVALIDA!',
      para: sofi.id,
      sdp: 'v=0\r\n',
    });

    expect(sinEntrar.codigo).toBe('NO_ESTAS_EN_SALA');
    expect(salaInvalida.codigo).toBe('NO_ESTAS_EN_SALA');
  });

  it.each([
    ['sdp vacío', 'webrtc:oferta', { sdp: '' }],
    ['sdp solo espacios', 'webrtc:oferta', { sdp: '   ' }],
    ['sdp no es texto', 'webrtc:respuesta', { sdp: 123 }],
    ['sdp excede el máximo', 'webrtc:oferta', { sdp: 'x'.repeat(LARGO_MAXIMO_SDP + 1) }],
    ['candidato nulo', 'webrtc:candidato', { candidato: null }],
    ['candidato arreglo', 'webrtc:candidato', { candidato: [] }],
    ['candidate faltante', 'webrtc:candidato', { candidato: { sdpMid: '0' } }],
    [
      'candidate excede el máximo',
      'webrtc:candidato',
      { candidato: { candidate: 'x'.repeat(LARGO_MAXIMO_CANDIDATO + 1) } },
    ],
    [
      'sdpMid inválido',
      'webrtc:candidato',
      { candidato: { candidate: 'cand', sdpMid: 0 } },
    ],
    [
      'sdpMLineIndex inválido',
      'webrtc:candidato',
      { candidato: { candidate: 'cand', sdpMLineIndex: '0' } },
    ],
    [
      'sdpMLineIndex booleano',
      'webrtc:candidato',
      { candidato: { candidate: 'cand', sdpMLineIndex: true } },
    ],
    [
      'usernameFragment inválido',
      'webrtc:candidato',
      { candidato: { candidate: 'cand', usernameFragment: 123 } },
    ],
  ])('rechaza carga inválida (%s) con DATOS_INVALIDOS', async (_caso, evento, extra) => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');

    const r = await emitir(ana, evento, {
      salaId: 'SALAAAA2',
      para: luis.id,
      ...extra,
    });

    expect(r.codigo).toBe('DATOS_INVALIDOS');
  });

  it.each([
    ['para vacío', ''],
    ['para espacios', '   '],
    ['para numérico', 42],
  ])('rechaza destinatario inválido (%s) con DATOS_INVALIDOS', async (_caso, para) => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const r = await emitir(ana, 'webrtc:oferta', {
      salaId: 'SALAAAA2',
      para,
      sdp: 'v=0\r\n',
    });
    expect(r.codigo).toBe('DATOS_INVALIDOS');
  });

  it('rechaza enviarse señalización a uno mismo con DATOS_INVALIDOS', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const r = await emitir(ana, 'webrtc:oferta', {
      salaId: 'SALAAAA2',
      para: ana.id,
      sdp: 'v=0\r\n',
    });
    expect(r.codigo).toBe('DATOS_INVALIDOS');
  });

  it('maneja errores inesperados sin registrar SDP ni candidatos en el log', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Presencia.prototype, 'listar').mockImplementationOnce(() => {
      throw new Error('fallo interno');
    });

    const sdpSecreto = 'v=0\r\no=sdp-confidencial-123\r\n';
    const r = await emitir(ana, 'webrtc:oferta', {
      salaId: 'SALAAAA2',
      para: luis.id,
      sdp: sdpSecreto,
    });

    expect(r.codigo).toBe('ERROR_SERVIDOR');
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0]?.[0]).not.toContain(sdpSecreto);
    expect(String(errorLog.mock.calls[0]?.[0])).toContain('webrtc:oferta');
  });
});

describe('TS-03 · Limpieza al salir de la sala o desconectarse', () => {
  it('avisa sala:participante-salio con socketId al salir con sala:salir y rechaza señales posteriores', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const luisId = luis.id;
    const salidas = recolectar(ana, 'sala:participante-salio');

    const salida = await emitir(luis, 'sala:salir', { salaId: 'SALAAAA2' });
    await pausa();

    expect(salida).toEqual({ ok: true });
    expect(salidas).toEqual([
      expect.objectContaining({ salaId: 'SALAAAA2', socketId: luisId, uid: 'uid-luis' }),
    ]);

    const despues = await emitir(ana, 'webrtc:oferta', {
      salaId: 'SALAAAA2',
      para: luisId,
      sdp: 'v=0\r\n',
    });
    expect(despues).toEqual({
      ok: false,
      codigo: 'DESTINO_NO_ESTA',
      error: 'Esa persona ya no está en la sala.',
    });
  });

  it('avisa sala:participante-salio con socketId al desconectarse y rechaza señales posteriores', async () => {
    const ana = await entrar('token-ana', 'SALAAAA2');
    const luis = await entrar('token-luis', 'SALAAAA2');
    const luisId = luis.id;
    const salidas = recolectar(ana, 'sala:participante-salio');

    luis.disconnect();
    await pausa();

    expect(salidas).toEqual([
      expect.objectContaining({ salaId: 'SALAAAA2', socketId: luisId, uid: 'uid-luis' }),
    ]);

    const despues = await emitir(ana, 'webrtc:candidato', {
      salaId: 'SALAAAA2',
      para: luisId,
      candidato: { candidate: 'candidate:1 1 UDP 1 127.0.0.1 9999 typ host' },
    });
    expect(despues).toEqual({
      ok: false,
      codigo: 'DESTINO_NO_ESTA',
      error: 'Esa persona ya no está en la sala.',
    });
  });
});
