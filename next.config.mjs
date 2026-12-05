/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false, // the game loop owns a canvas; avoid double-mount in dev
};
export default nextConfig;
