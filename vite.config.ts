import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Pages that live in a folder of their own, addressed by folder name. */
const PAGE_DIRECTORIES = ['admin', 'live', 'view'];

/**
 * Make `/admin` the operator page rather than a near-miss.
 *
 * Vite's html fallback only recognises a path that ends in a slash or a file
 * name, so a bare `/admin` fell through to the root index — the requested URL
 * quietly serving a different view, which is the one failure mode a page split
 * must not have. This rewrites a known page folder to its index before the
 * fallback sees it, in `vite dev` and `vite preview` alike.
 */
function directoryPages(names: readonly string[]): Plugin {
  const middleware = (
    req: { url?: string },
    _res: unknown,
    next: () => void,
  ): void => {
    const [path, query] = (req.url ?? '/').split('?');
    if (names.includes(path.replace(/^\/|\/$/g, ''))) {
      req.url = `/${path.replace(/^\/|\/$/g, '')}/index.html${query ? `?${query}` : ''}`;
    }
    next();
  };

  return {
    name: 'retroid:directory-pages',
    configureServer: (server) => { server.middlewares.use(middleware); },
    configurePreviewServer: (server) => { server.middlewares.use(middleware); },
  };
}

/**
 * The DeepSeek key is read here, in the dev server, and injected into proxied
 * requests. It is deliberately named without a `VITE_` prefix so Vite will not
 * inline it into the client bundle — the browser calls `/api/deepseek/...` with
 * no credential of its own. This also avoids CORS, which would block a direct
 * browser call to api.deepseek.com regardless of the key.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const deepSeekKey = env.DEEPSEEK_API_KEY ?? '';

  return {
    plugins: [directoryPages(PAGE_DIRECTORIES)],
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/api/deepseek': {
          target: 'https://api.deepseek.com',
          changeOrigin: true,
          rewrite: (path: string) => path.replace(/^\/api\/deepseek/, ''),
          configure: (proxy: {
            on: (event: string, handler: (...args: never[]) => void) => void;
          }) => {
            proxy.on('proxyReq', ((proxyReq: { setHeader: (k: string, v: string) => void }) => {
              if (deepSeekKey) proxyReq.setHeader('Authorization', `Bearer ${deepSeekKey}`);
            }) as never);
          },
        },
      },
    },
    build: {
      target: 'es2022',
      sourcemap: true,
      rollupOptions: {
        /*
         * One page per view. Both entries pull in the same simulation, so the
         * shared code is hoisted into a common chunk and the second page costs
         * only its own presentation profile.
         */
        input: {
          broadcast: here('./index.html'),
          admin: here('./admin/index.html'),
          live: here('./live/index.html'),
          view: here('./view/index.html'),
        },
        output: {
          manualChunks: { pixi: ['pixi.js'] },
        },
      },
    },
  };
});
