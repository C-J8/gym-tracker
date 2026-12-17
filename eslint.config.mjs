import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    "backend/**",
    "supabase/functions/**",
    ".tools/**",
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-daily/**",
    ".next-gym/**",
    ".next-gym-test/**",
    ".planner/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "local_backups/**",
  ]),
]);

export default eslintConfig;
