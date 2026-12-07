import http from 'node:http';
import path from 'node:path';
import { createApp } from './app.js';
import { FirebaseAdminVerifier } from './auth/firebaseAuth.js';
import { SdkLiveKitGateway } from './calls/callService.js';
import { loadConfig } from './config/env.js';
import { AppMetrics, logger } from './config/logger.js';
import { runMigrations, runSeed } from './db/migrate.js';
import { createDatabase } from './db/createDatabase.js';
import { startGrpcServer } from './grpc/chatGrpc.js';
import { RedisEventAndRateBus } from './redis/bus.js';

async function main() {
  const config = loadConfig();
  const metrics = new AppMetrics();
  const db = createDatabase(config);
  const migrationsDir = path.join(config.backendRoot, 'migrations');

  const applied = await runMigrations(db, migrationsDir);
  if (applied.length > 0) logger.info('db_migrations_applied', { applied });
  if (config.nodeEnv !== 'production' && config.databaseEngine === 'postgres') {
    await runSeed(db, migrationsDir);
  }

  const bus = new RedisEventAndRateBus(config.redisUrl);
  await bus.connect();

  const verifier = new FirebaseAdminVerifier(config);
  const livekit = new SdkLiveKitGateway(config);

  const { app, services } = await createApp({ config, db, bus, verifier, livekit, metrics });
  await services.sseHub.start();
  services.callService.startExpiryMonitor();

  const { server: grpcServer } = await startGrpcServer({
    config,
    sessionService: services.sessionService,
    chatService: services.chatService,
    metrics,
  });

  const httpServer = http.createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(config.port, '0.0.0.0', () => resolve()));

  logger.info('http_server_started', {
    port: config.port,
    grpcPort: config.grpcPort,
    nodeEnv: config.nodeEnv,
  });

  const shutdown = async () => {
    logger.info('shutting_down');
    services.callService.stop();
    await services.sseHub.stop();
    grpcServer.tryShutdown(() => {});
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await bus.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Lỗi khởi động máy chủ Hẹn:', err);
  process.exit(1);
});
