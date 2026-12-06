import 'dotenv/config';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';

const port = Number(process.env.PORT || 5173);
const apiPort = Number(process.env.API_PORT || (port === 3001 ? 3002 : 3001));
const apiTarget = 'http://127.0.0.1:' + apiPort;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port,
    proxy: {
      '/api': apiTarget,
      '/socket.io': { target: apiTarget, ws: true },
    },
    strictPort: true,
    origin: process.env.VITE_ORIGIN || 'http://localhost:' + port,
    allowedHosts: [
      '.devcompiler.t4e.in',
      'localhost',
      '127.0.0.1'
    ],
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        '/home/coder/project-template/node_modules'
      ]
    },
    hmr: {
      clientPort: 8443,
      host: 'team-32-hyperforce-app.devcompiler.t4e.in'
    }
  }
});
