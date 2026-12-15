import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const CLIENT_HTML_REL = "src/client/index.html";
const CLIENT_HTML_ABS = resolve(__dirname, CLIENT_HTML_REL);

/**
 * Serves `src/client/index.html` at `/` and `/index.html` during `vite dev`
 * while letting `/api/*`, `/s/*`, and `/og/*` pass directly to the Worker.
 */
function clientHtmlDevPlugin(): Plugin {
  return {
    name: "calibrate-client-html-dev",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? "/";
        const pathname = rawUrl.split("?")[0];
        if (pathname === "/" || pathname === "/index.html") {
          try {
            const template = readFileSync(CLIENT_HTML_ABS, "utf-8");
            const html = await server.transformIndexHtml(rawUrl, template);
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(html);
            return;
          } catch (err) {
            next(err);
            return;
          }
        }
        next();
      });
    },
  };
}

/**
 * Ensures the built HTML entry lands at `dist/client/index.html` (the root of
 * `assets.directory`) rather than `dist/client/src/client/index.html`.
 */
function clientHtmlBuildPlugin(): Plugin {
  return {
    name: "calibrate-client-html-build",
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const key of Object.keys(bundle)) {
        const normalized = key.replace(/\\/g, "/");
        if (normalized === CLIENT_HTML_REL) {
          const entry = bundle[key];
          if (entry && entry.type === "asset") {
            entry.fileName = "index.html";
            bundle["index.html"] = entry;
            delete bundle[key];
          }
        }
      }
    },
    closeBundle() {
      const nestedHtml = resolve(__dirname, "dist/client/src/client/index.html");
      const rootHtml = resolve(__dirname, "dist/client/index.html");
      if (existsSync(nestedHtml)) {
        renameSync(nestedHtml, rootHtml);
        rmSync(resolve(__dirname, "dist/client/src"), {
          recursive: true,
          force: true,
        });
      }
    },
  };
}

export default defineConfig({
  plugins: [clientHtmlDevPlugin(), cloudflare(), clientHtmlBuildPlugin()],
  esbuild: {
    jsx: "automatic",
    jsxImportSource: "preact",
  },
  environments: {
    client: {
      build: {
        outDir: "dist/client",
        rollupOptions: {
          input: CLIENT_HTML_ABS,
        },
      },
    },
  },
});
