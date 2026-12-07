import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(backendRoot, '.env') });

const devMediaSigningSecret = 'dev_only_change_this_media_secret_at_least_32_chars';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  GRPC_PORT: z.coerce.number().int().min(1).max(65535).default(9090),
  PUBLIC_ORIGIN: z.string().url().default('http://localhost:5173'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5173,https://localhost:8443'),
  DATABASE_URL: z.string().default('postgresql://hen:hen_dev_password@localhost:5432/hen_chat'),
  DATABASE_ENGINE: z.enum(['postgres', 'sqlserver']).default('postgres'),
  SQLSERVER_CONNECTION_STRING: z.string().optional().default(''),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  SESSION_SECRET: z.string().min(16).default('dev_only_change_this_session_secret_at_least_32_chars'),
  MEDIA_SIGNING_SECRET: z.string().min(16).default(devMediaSigningSecret),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 90).default(168),
  MEDIA_URL_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  MEDIA_STORAGE_DIR: z.string().default(path.join(backendRoot, 'storage', 'media')),
  FIREBASE_PROJECT_ID: z.string().optional().default(''),
  FIREBASE_CLIENT_EMAIL: z.string().optional().default(''),
  FIREBASE_PRIVATE_KEY: z.string().optional().default(''),
  DEV_AUTH_BYPASS: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  LIVEKIT_URL: z.string().default('wss://localhost:7880'),
  LIVEKIT_API_KEY: z.string().optional().default(''),
  LIVEKIT_API_SECRET: z.string().optional().default(''),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  grpcPort: number;
  publicOrigin: string;
  allowedOrigins: Set<string>;
  databaseUrl: string;
  databaseEngine: 'postgres' | 'sqlserver';
  sqlServerConnectionString: string;
  redisUrl: string;
  sessionSecret: string;
  mediaSigningSecret: string;
  sessionTtlHours: number;
  mediaUrlTtlSeconds: number;
  cookieSecure: boolean;
  mediaStorageDir: string;
  firebaseProjectId: string;
  firebaseClientEmail: string;
  firebasePrivateKey: string;
  devAuthBypass: boolean;
  livekitUrl: string;
  livekitApiKey: string;
  livekitApiSecret: string;
  backendRoot: string;
}

export function loadConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AppConfig {
  const parsed = EnvSchema.parse({ ...process.env, ...overrides });
  if (parsed.NODE_ENV === 'production' && (
    parsed.MEDIA_SIGNING_SECRET === devMediaSigningSecret || parsed.MEDIA_SIGNING_SECRET.trim().length < 32
  )) {
    throw new Error('Set a unique MEDIA_SIGNING_SECRET of at least 32 characters in production.');
  }
  if (parsed.NODE_ENV === 'production' && parsed.DEV_AUTH_BYPASS) {
    throw new Error('DEV_AUTH_BYPASS không được phép bật trong môi trường production.');
  }
  const origins = parsed.ALLOWED_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  origins.push(parsed.PUBLIC_ORIGIN);

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    grpcPort: parsed.GRPC_PORT,
    publicOrigin: parsed.PUBLIC_ORIGIN,
    allowedOrigins: new Set(origins),
    databaseUrl: parsed.DATABASE_URL,
    databaseEngine: parsed.DATABASE_ENGINE,
    sqlServerConnectionString: parsed.SQLSERVER_CONNECTION_STRING,
    redisUrl: parsed.REDIS_URL,
    sessionSecret: parsed.SESSION_SECRET,
    mediaSigningSecret: parsed.MEDIA_SIGNING_SECRET,
    sessionTtlHours: parsed.SESSION_TTL_HOURS,
    mediaUrlTtlSeconds: parsed.MEDIA_URL_TTL_SECONDS,
    cookieSecure: parsed.NODE_ENV === 'production' ? true : Boolean(parsed.COOKIE_SECURE),
    mediaStorageDir: path.isAbsolute(parsed.MEDIA_STORAGE_DIR)
      ? parsed.MEDIA_STORAGE_DIR
      : path.resolve(backendRoot, parsed.MEDIA_STORAGE_DIR),
    firebaseProjectId: parsed.FIREBASE_PROJECT_ID,
    firebaseClientEmail: parsed.FIREBASE_CLIENT_EMAIL,
    firebasePrivateKey: parsed.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    devAuthBypass: Boolean(parsed.DEV_AUTH_BYPASS),
    livekitUrl: parsed.LIVEKIT_URL,
    livekitApiKey: parsed.LIVEKIT_API_KEY,
    livekitApiSecret: parsed.LIVEKIT_API_SECRET,
    backendRoot,
  };
}
