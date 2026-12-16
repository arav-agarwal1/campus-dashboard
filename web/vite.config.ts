import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig(({ mode }) => {
  // School-specific links and graduation dates come from the project's .env (see .env.example), read at build time.
  const env = { ...loadEnv(mode, resolve(__dirname, ".."), ""), ...process.env };
  const value = (key: string, fallback = "") => (env[key] ?? "").trim() || fallback;
  return {
    root: resolve(__dirname),
    plugins: [react()],
    define: {
      __SITE__: JSON.stringify({
        canvasUrl: value("CANVAS_BASE_URL", "https://canvas.example.edu").replace(/\/$/, ""),
        handshakeUrl: value("HANDSHAKE_URL", "https://app.joinhandshake.com").replace(/\/$/, ""),
        careerUrl: value("CAREER_SITE_URL"),
        careerLabel: value("CAREER_SITE_LABEL", "Career center"),
        schoolMailUrl: value("SCHOOL_MAIL_URL", "https://outlook.office.com/mail/"),
        homeLabel: value("HOME_AREA_LABEL", "Home area"),
        homeCities: value("HOME_AREA_CITIES").split(",").map((city) => city.trim()).filter(Boolean),
      }),
      "process.env.GRADUATION_DATE": JSON.stringify(value("GRADUATION_DATE")),
      "process.env.GRADUATION_ALTERNATIVES": JSON.stringify(value("GRADUATION_ALTERNATIVES")),
    },
    build: { outDir: resolve(__dirname, "../dist"), emptyOutDir: true },
    server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4321" } },
  };
});
