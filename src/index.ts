import pino from 'pino';
import { loadConfig } from './config.js';
import { createServer } from './server.js';
import { createSupabase } from './supabase.js';
import { WhatsAppSessionManager } from './baileys/session.js';

async function main() {
  const config = loadConfig();
  const logger = pino({
    level: config.LOG_LEVEL,
    transport:
      process.env.NODE_ENV === 'production'
        ? undefined
        : { target: 'pino-pretty', options: { colorize: true } },
  });

  const client = createSupabase(config);
  const manager = new WhatsAppSessionManager(client, config, logger);
  await manager.start();

  const app = createServer(config, manager);
  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'WhatsApp gateway listening');
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close();
    await manager.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
