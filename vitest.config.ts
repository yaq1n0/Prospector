import { configDefaults, defineConfig } from "vitest/config";

// .claude/skills is a symlink to .agents/skills: without this, skill tests run twice.
export default defineConfig({ test: { exclude: [...configDefaults.exclude, ".claude/**", "**/.local/**"] } });
