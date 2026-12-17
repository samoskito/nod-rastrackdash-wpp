import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const sharedSourceDir = path.resolve(appDir, "../../packages/shared/src");

/** @type {import("next").NextConfig} */
const nextConfig = {
  transpilePackages: ["@wpptrack/shared"],
  /**
   * Link público de relatório (`/r/<token>`): precisa abrir dentro de um
   * iframe do GoHighLevel ou de qualquer site do cliente. Só essas páginas
   * recebem `frame-ancestors *`. O token nunca vai em Referer, o buscador não
   * indexa e nada fica em cache. O app logado mantém os padrões.
   */
  async headers() {
    return [
      {
        source: "/r/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors *" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
    ];
  },
  webpack(config) {
    config.resolve ??= {};
    config.resolve.alias ??= {};
    config.resolve.alias["@wpptrack/shared"] = sharedSourceDir;

    return config;
  }
};

export default nextConfig;
