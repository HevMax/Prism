import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// Run the compatibility smoke test in an isolated local runtime. No accounts,
// remote bindings, persistent storage or production credentials are required.
const runtime = new Miniflare(
  convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    modules: true,
    scriptPath: ".wrangler/phase2-test-build/index.js",
    compatibilityDate: "2026-12-27",
    bindings: { PHASE2_ENABLED: "false" },
    durableObjects: { ROOM: { className: "Relay", useSQLite: true } },
    assets: {
      directory: "dist",
      routerConfig: { has_user_worker: true },
      run_worker_first: ["/api/*", "/ws/*"],
    },
    outboundService: () => {
      throw new Error("Smoke tests must not call external services");
    },
    telemetry: { enabled: false },
  }),
);
try {
  const address = await runtime.ready;
  process.env.PRISM_TEST_ORIGIN = address.origin;
  await import("../smoke.mjs");
} finally {
  await runtime.dispose();
}
