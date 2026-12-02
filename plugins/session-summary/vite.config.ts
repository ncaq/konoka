import { defineConfig } from "vite";

/**
 * Vite設定。
 * テスト(vitest)とCLIエントリのバンドルの両方をViteで行います。
 * Node.jsターゲットなので`build.ssr`を有効にし、
 * 依存はすべて`ssr.noExternal`でバンドルに含めます。
 */
export default defineConfig({
  build: {
    ssr: true,
    target: "node24",
    outDir: "dist/bin",
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      input: {
        "session-summary-prepare": "src/bin/session-summary-prepare.ts",
        "session-summary-write": "src/bin/session-summary-write.ts",
      },
      output: {
        format: "esm",
        entryFileNames: "[name].js",
        chunkFileNames: "[name].js",
      },
    },
  },
  ssr: {
    // 全依存をバンドルに含めます(デフォルトは external のため明示)。
    noExternal: true,
  },
});
