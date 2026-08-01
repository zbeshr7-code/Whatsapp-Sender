import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { GatewayConfig } from './config.js';
import type { WhatsAppSessionManager } from './baileys/session.js';

function requireGatewaySecret(config: GatewayConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.header('x-gateway-secret');
    if (!header || header !== config.GATEWAY_SHARED_SECRET) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  };
}

const sendSchema = z.object({
  to: z.string().min(8).max(32),
  text: z.string().min(1).max(4096),
  createdBy: z.string().uuid().nullable().optional(),
});

export function createServer(config: GatewayConfig, manager: WhatsAppSessionManager) {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/health', (_req, res) => {
    const status = manager.getStatus();
    res.json({
      ok: true,
      connected: status.connected,
      sessionStatus: status.session?.status ?? 'unknown',
    });
  });

  const authed = requireGatewaySecret(config);

  app.post('/connect', authed, async (_req, res) => {
    try {
      await manager.requestConnect();
      res.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post('/logout', authed, async (_req, res) => {
    try {
      await manager.logout();
      res.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post('/send', authed, async (req, res) => {
    const parsed = sendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body', details: parsed.error.flatten() });
      return;
    }
    try {
      const result = await manager.sendText({
        to: parsed.data.to,
        text: parsed.data.text,
        createdBy: parsed.data.createdBy ?? null,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: message });
    }
  });

  return app;
}
