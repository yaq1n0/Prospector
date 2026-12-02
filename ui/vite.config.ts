import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { ledgerApi } from "./api";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), ledgerApi()],
  server: { host: "127.0.0.1" },
});
