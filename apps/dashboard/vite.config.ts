import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const dataDir = process.env.AGENTMEMORY_DATA_DIR
  ?? join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'AgentMemory');
const apiTarget = `http://127.0.0.1:${process.env.AGENTMEMORY_PORT ?? 4765}`;

/**
 * The browser dev server adds the admin token on the local proxy. The token
 * never reaches the page. The packaged app uses the Rsp proxy instead.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (request) => {
            try {
              const token = readFileSync(join(dataDir, 'admin-token'), 'utf8').trim();
              request.setHeader('authorization', `Bearer ${token}`);
            } catch {
              // No token file: the backend answers 401 and the UI explains it.
            }
            request.removeHeader('origin');
          });
        },
      },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
