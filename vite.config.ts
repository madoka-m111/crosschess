import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  // B站 Toy 把作品挂在 /toy/<slug>/ 子路径下，必须用相对路径，否则整页白屏
  base: './',
  build: {
    // 两个产物分开：dist 给自建服务器，dist-toy 给纯静态托管
    outDir: mode === 'toy' ? 'dist-toy' : 'dist',
    emptyOutDir: true,
  },
  // 本机沙箱会拦截 Vite 在 Windows 上探测网络驱动器所用的 net use 子进程，
  // 关掉符号链接解析即可绕过这段路径探测；node_modules 采用 hoisted 布局，不受影响。
  resolve: { preserveSymlinks: true },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      // 开发时把 /ws 转发到房间服务器
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
}));
