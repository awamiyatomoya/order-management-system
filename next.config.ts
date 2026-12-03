import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // テスト環境の開発サーバー（scripts/dev-test.mjs）を、ふだんの開発サーバーと同時に動かせるように出力先を分ける。
  distDir: process.env.OMS_DIST_DIR || ".next",
  allowedDevOrigins: ["10.32.1.77", "192.168.1.35", "192.168.1.45"],
  serverExternalPackages: ["pdf-parse", "sharp", "tesseract.js", "@napi-rs/canvas"],
  experimental: {
    proxyClientMaxBodySize: "5mb",
    serverActions: {
      bodySizeLimit: "5mb",
    },
  },
  outputFileTracingIncludes: {
    "/api/parse-pdf": [
      "./node_modules/pdf-parse/dist/**/*",
      "./node_modules/tesseract.js/**/*",
      "./node_modules/tesseract.js-core/**/*",
      "./node_modules/@napi-rs/canvas/**/*",
    ],
    "/api/parse-return-slip": [
      "./node_modules/pdf-parse/dist/**/*",
      "./node_modules/@napi-rs/canvas/**/*",
    ],
  },
};

export default nextConfig;
