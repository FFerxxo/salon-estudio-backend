import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../app';
import { tokenVerifier, UsuarioAutenticado } from '../middleware/auth';

const ana: UsuarioAutenticado = {
  uid: 'uid-ana',
  email: 'ana@correo.com',
  nombre: null,
  foto: null,
  proveedor: 'password',
};

const auth = { Authorization: 'Bearer ok' };
const CLAVES_ICE = ['STUN_URLS', 'TURN_URLS', 'TURN_USERNAME', 'TURN_CREDENTIAL'] as const;

let respaldoEnv: Record<string, string | undefined> = {};

function limpiarEnvIce() {
  for (const clave of CLAVES_ICE) {
    delete process.env[clave];
  }
}

describe('TS-03 · GET /api/rtc/ice-servers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    respaldoEnv = {};
    for (const clave of CLAVES_ICE) {
      respaldoEnv[clave] = process.env[clave];
    }
    limpiarEnvIce();
  });

  afterEach(() => {
    for (const clave of CLAVES_ICE) {
      if (respaldoEnv[clave] === undefined) {
        delete process.env[clave];
      } else {
        process.env[clave] = respaldoEnv[clave];
      }
    }
  });

  it('responde 401 sin encabezado Authorization', async () => {
    const res = await request(app).get('/api/rtc/ice-servers');
    expect(res.status).toBe(401);
  });

  it('responde 401 si el token es inválido', async () => {
    vi.spyOn(tokenVerifier, 'verify').mockRejectedValue(new Error('token invalido'));
    const res = await request(app)
      .get('/api/rtc/ice-servers')
      .set({ Authorization: 'Bearer malo' });
    expect(res.status).toBe(401);
  });

  it('sin variables configuradas devuelve STUN por defecto y omite TURN', async () => {
    vi.spyOn(tokenVerifier, 'verify').mockResolvedValue(ana);

    const res = await request(app).get('/api/rtc/ice-servers').set(auth);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    });
  });

  it('con STUN_URLS vacío tras recortar espacios usa el STUN por defecto', async () => {
    vi.spyOn(tokenVerifier, 'verify').mockResolvedValue(ana);
    process.env.STUN_URLS = '  ,   , ';

    const res = await request(app).get('/api/rtc/ice-servers').set(auth);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    });
  });

  it('con STUN y TURN completos devuelve ambos con valores recortados', async () => {
    vi.spyOn(tokenVerifier, 'verify').mockResolvedValue(ana);
    process.env.STUN_URLS = ' stun:stun1.ejemplo.com:3478 , , stun:stun2.ejemplo.com:3478 ';
    process.env.TURN_URLS = ' turn:turn.ejemplo.com:3478 , turns:turn.ejemplo.com:5349 ';
    process.env.TURN_USERNAME = ' usuario-ejemplo ';
    process.env.TURN_CREDENTIAL = ' clave-ejemplo ';

    const res = await request(app).get('/api/rtc/ice-servers').set(auth);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      iceServers: [
        { urls: ['stun:stun1.ejemplo.com:3478', 'stun:stun2.ejemplo.com:3478'] },
        {
          urls: ['turn:turn.ejemplo.com:3478', 'turns:turn.ejemplo.com:5349'],
          username: 'usuario-ejemplo',
          credential: 'clave-ejemplo',
        },
      ],
    });
  });

  it.each([
    { faltante: 'TURN_URLS', valor: undefined },
    { faltante: 'TURN_URLS', valor: '  ,  ' },
    { faltante: 'TURN_USERNAME', valor: undefined },
    { faltante: 'TURN_USERNAME', valor: '   ' },
    { faltante: 'TURN_CREDENTIAL', valor: undefined },
    { faltante: 'TURN_CREDENTIAL', valor: '   ' },
  ] as const)(
    'omite TURN si falta o está vacío $faltante ($valor)',
    async ({ faltante, valor }) => {
      vi.spyOn(tokenVerifier, 'verify').mockResolvedValue(ana);
      process.env.TURN_URLS = 'turn:turn.ejemplo.com:3478';
      process.env.TURN_USERNAME = 'usuario-ejemplo';
      process.env.TURN_CREDENTIAL = 'clave-ejemplo';

      if (valor === undefined) {
        delete process.env[faltante];
      } else {
        process.env[faltante] = valor;
      }

      const res = await request(app).get('/api/rtc/ice-servers').set(auth);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      });
    }
  );
});

describe('Sprint 4 · Swagger TS-03', () => {
  it('documenta GET /api/rtc/ice-servers y actualiza la versión a 1.3.0', async () => {
    const { swaggerDocument } = await import('../swagger');
    expect(swaggerDocument.info.version).toBe('1.3.0');
    const paths = swaggerDocument.paths as Record<string, Record<string, unknown>>;
    expect(paths['/api/rtc/ice-servers'].get).toBeDefined();
  });
});
