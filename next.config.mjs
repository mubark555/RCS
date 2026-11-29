/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // النظام لا يستخدم next/image: نوقف خدمة تحسين الصور (/_next/image) كلياً،
  // لأن أخطر ثغرات Next.js المتبقية على فرع 14.x (تنفيذ أوامر عن بُعد و DoS) في هذه الخدمة تحديداً.
  images: { unoptimized: true },
  // ws يُحمَّل من node_modules مباشرة في الخادم (تجميعه يكسر إطارات WebSocket)
  serverExternalPackages: ["ws"], // Next 15: كان experimental.serverComponentsExternalPackages
};

export default nextConfig;
