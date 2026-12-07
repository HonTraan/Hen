import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const cert = process.env.HEN_HTTPS_CERT;
const key = process.env.HEN_HTTPS_KEY;
if (Boolean(cert) !== Boolean(key)) {
  throw new Error('Set both HEN_HTTPS_CERT and HEN_HTTPS_KEY to enable HTTPS.');
}

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    https: cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
      '/hen.chat.v1.ChatService': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
});
