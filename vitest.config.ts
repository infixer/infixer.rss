import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			// テストの D1 に migrations/ を当てる（test/setup.ts）
			miniflare: { bindings: { TEST_MIGRATIONS: await readD1Migrations("./migrations") } },
		})),
	],
	test: {
		setupFiles: ["./test/setup.ts"],
	},
});
