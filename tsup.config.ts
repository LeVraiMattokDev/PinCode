import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/cli.tsx"],
  format: ["esm"],
  dts: true,
  clean: true,
  shims: true,
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __pincodeCreateRequire } from 'node:module';\nconst require = __pincodeCreateRequire(import.meta.url);" },
  external: ["keytar", "react-devtools-core", "opencode-ai"],
  noExternal: ["ink", "ink-text-input", "open", "react", "react/jsx-runtime", "zod", /^@modelcontextprotocol\/sdk/],
});
