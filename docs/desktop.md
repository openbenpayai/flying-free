# 桌面应用（Electron）

flying-free 本质是一个本地 Web 服务（Next.js，`127.0.0.1:30141`）。桌面版用 Electron 把它包成一个可以双击启动、自带运行时的应用：Electron 主进程启动现有的 `flying-free start` 服务，再开一个窗口指向它。网页应用本身不改，仍然只有一份。

## 结构

- `electron/main.cjs` — 主进程：spawn `flying-free start --no-open -p 30141 -H 127.0.0.1`（用 Electron 自带的 Node，`ELECTRON_RUN_AS_NODE=1`），轮询端口就绪后开窗口；退出时结束子进程。
- `electron/preload.cjs` — 暴露一个最小的 `window.flyingFreeDesktop` 标记，暂无特权桥。
- `package.json` → `build` 段 — electron-builder 配置：`files` 把 `electron/`、`bin/`、`public/`、`.next/` 和 `next.config.ts` 打进 `resources/app`（与 `main.cjs` 的 `appRoot()` 对应），`extraResources` 再把生产依赖装到 `resources/app/node_modules`。

## 开发

首次需要先装桌面依赖（Electron 二进制较大）：

```bash
npm install
```

两种开发方式：

```bash
# 连到你已经在跑的开发服务器（npm run dev），窗口直接加载它，保留 HMR
npm run dev            # 另开一个终端
npm run electron:attach

# 或者：自己构建产物再起窗口（会执行 next build，注意别和 dev server 抢 30141）
npm run electron:dev
```

## 打包 macOS 安装包

```bash
npm run dist:mac
```

产物在 `release/`（`.dmg`）。首次在 mac 上打开未签名的应用需右键「打开」，或做代码签名与公证。

## 注意

- **Electron 的 Node 版本必须满足 `engines.node`**：桌面版用 `ELECTRON_RUN_AS_NODE=1` 让 Electron 自带的 Node 跑 `bin/flying-free.js`，而该入口会先检查 Node ≥ 22.19.0。Electron 33 只带 Node 20.18.3，打包出来的 app 一启动就退出，界面上只看到「The local server exited (code 1)」。Electron 36 起才带 Node 22.19.0，因此 `electron` 固定在 38.x。`npm run desktop:check`（已挂在 `dist:mac` / `electron:dev` 前面）会在构建前校验这一点。
- **未签名的 `.dmg`**：macOS Gatekeeper 会拦，右键打开或 `xattr -dr com.apple.quarantine` 或正式签名/公证。
- **体积**：打包只带生产依赖（`scripts/prepare-desktop-deps.mjs` 用 `npm ci --omit=dev` 生成，约 300MB），并排除 `.next/cache` 与 `.next/dev`，成品 app 约 630MB、dmg 约 200MB。
- **原生模块**：`node-pty` 自带各平台预编译（`prebuilds/`），无需从源码重编（`npmRebuild: false`）。
- **视频导出**：仍需用户机器上有 Chrome 与 `ffmpeg`（与 Web 版一致，不在打包范围内）。
- **Windows**：同一套 Electron 配置可加 `--win`（`build.win` target），需要 Windows 或 CI 上打，mac 不能交叉产出可用的 `.exe`。

## 图标

应用图标在 `electron/icon.icns`，由 `electron/icon-source.png`（1408×1408）生成，`build.mac.icon` 指向它。

换图标时，替换 `electron/icon-source.png` 后重新生成 `.icns`：

```bash
rm -rf /tmp/ff-icon.iconset && mkdir -p /tmp/ff-icon.iconset
for s in 16 32 128 256 512; do
  sips -s format png -z $s $s electron/icon-source.png --out "/tmp/ff-icon.iconset/icon_${s}x${s}.png"
  sips -s format png -z $((s*2)) $((s*2)) electron/icon-source.png --out "/tmp/ff-icon.iconset/icon_${s}x${s}@2x.png"
done
iconutil -c icns /tmp/ff-icon.iconset -o electron/icon.icns
```

网页/PWA 的图标（`public/icons/icon-512.png`、`icon-192.png`、`apple-touch-icon.png`）也来自同一张源图，可用 `sips -s format png -z <尺寸> <尺寸>` 一并更新。Windows 打包需要 `.ico`，可用同一源图经 electron-builder 的 `win.icon` 指定。
