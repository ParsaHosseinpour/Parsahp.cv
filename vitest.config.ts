import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsPath = join(__dirname, "migrations");

export default defineConfig(async () => {
  const migrations = await readD1Migrations(migrationsPath);

  return {
    test: {
      projects: [
        {
          test: {
            name: "unit",
            include: ["test/geometry.test.ts", "test/certificate.test.ts"],
            environment: "node",
          },
        },
        {
          plugins: [
            cloudflareTest({
              wrangler: { configPath: "./wrangler.jsonc" },
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                },
              },
            }),
          ],
          test: {
            name: "worker",
            include: ["test/worker.test.ts"],
          },
        },
      ],
    },
  };
});
