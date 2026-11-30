import { buildApp } from './app.js';

async function main() {
  const { app, config } = await buildApp();

  const shutdown = async (signal: string) => {
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await app.listen({ port: config.port, host: config.host });
    console.log(
      `Harmonic Mean Arena API listening at http://${config.host}:${config.port} (DB: ${config.databasePath})`,
    );
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

void main();
