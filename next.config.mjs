/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    serverActions: { bodySizeLimit: '10mb' },
    // Next 14 用 experimental.serverComponentsExternalPackages（Next 15 才改名为顶层
    // serverExternalPackages）。transformers.js 会动态加载 onnxruntime 的 .wasm，
    // 交给 Node 运行时直接 require，不让 webpack 去打包解析 WASM 路径。
    serverComponentsExternalPackages: [
      '@huggingface/transformers',
      'onnxruntime-node',
      'onnxruntime-web',
    ],
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '**' },
    ],
  },
  eslint: { ignoreDuringBuilds: false },
  typescript: { ignoreBuildErrors: false },
};

export default nextConfig;
