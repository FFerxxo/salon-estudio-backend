import { Request, Response, Router } from 'express';
import { requireAuth } from '../middleware/auth';

const STUN_POR_DEFECTO = 'stun:stun.l.google.com:19302';

export interface ServidorIce {
  urls: string[];
  username?: string;
  credential?: string;
}

function parsearUrls(valor?: string): string[] {
  if (!valor) return [];
  return valor
    .split(',')
    .map((url) => url.trim())
    .filter((url) => url.length > 0);
}

/**
 * Construye la lista de servidores ICE (STUN por defecto y TURN opcional)
 * a partir de las variables de entorno.
 */
export function construirIceServers(env: NodeJS.ProcessEnv = process.env): ServidorIce[] {
  const stunLeidos = parsearUrls(env.STUN_URLS);
  const stunUrls = stunLeidos.length > 0 ? stunLeidos : [STUN_POR_DEFECTO];
  const iceServers: ServidorIce[] = [{ urls: stunUrls }];

  const turnUrls = parsearUrls(env.TURN_URLS);
  const turnUsername = (env.TURN_USERNAME ?? '').trim();
  const turnCredential = (env.TURN_CREDENTIAL ?? '').trim();

  if (turnUrls.length > 0 && turnUsername.length > 0 && turnCredential.length > 0) {
    iceServers.push({
      urls: turnUrls,
      username: turnUsername,
      credential: turnCredential,
    });
  }

  return iceServers;
}

export const rtcRouter = Router();

/** TS-03: entrega servidores STUN/TURN solo a usuarios autenticados. */
rtcRouter.get('/ice-servers', requireAuth, (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ iceServers: construirIceServers() });
});
