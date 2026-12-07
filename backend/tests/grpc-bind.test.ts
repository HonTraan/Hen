import grpc from '@grpc/grpc-js';
import { expect, it, vi } from 'vitest';
import type { SessionService } from '../src/auth/sessionService.js';
import type { ChatService } from '../src/chat/chatService.js';
import { loadConfig } from '../src/config/env.js';
import { AppMetrics } from '../src/config/logger.js';
import { startGrpcServer } from '../src/grpc/chatGrpc.js';

it('binds native gRPC to the loopback interface used by Envoy', async () => {
  const config = loadConfig({ GRPC_PORT: '19090' });
  const bind = vi.spyOn(grpc.Server.prototype, 'bindAsync')
    .mockImplementation((_address, _credentials, callback) => callback(null, config.grpcPort));

  try {
    const { server } = await startGrpcServer({
      config,
      sessionService: {} as SessionService,
      chatService: {} as ChatService,
      metrics: new AppMetrics(),
    });
    expect(bind.mock.calls[0][0]).toBe('127.0.0.1:19090');
    server.forceShutdown();
  } finally {
    bind.mockRestore();
  }
});
