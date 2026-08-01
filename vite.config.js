import { defineConfig } from 'vite';
import { readFileSync, writeFileSync, existsSync } from 'fs';

// dev endpoint: pressing O in-app POSTs the current pose here, which bakes it
// into public/spawns.json — shipped with the build, so fresh visitors get it
const spawnSaver = () => ({
  name: 'spawn-saver',
  configureServer(server) {
    server.middlewares.use('/__save-spawn', (req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try {
          const { id, pos, yaw } = JSON.parse(body);
          const file = 'public/spawns.json';
          const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
          data[id] = { pos, yaw };
          writeFileSync(file, JSON.stringify(data, null, 2));
          console.log(`[spawn-saver] baked ${id}: pos ${pos} yaw ${yaw}`);
          res.end('ok');
        } catch (e) {
          res.statusCode = 400;
          res.end(String(e));
        }
      });
    });
  },
});

export default defineConfig({
  // relative paths so the build runs from itch.io's zip sandbox and any subfolder
  base: './',
  server: { port: 5173 },
  plugins: [spawnSaver()],
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 3000,
  },
});
