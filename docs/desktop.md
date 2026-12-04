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

本机打包：

```bash
npm run dist:mac
```

产物在 `release/`（`.dmg`，只有 arm64）。默认对包做 **ad-hoc 签名**（`identity=null`）：包内部签名自洽，arm64 不会被内核直接 SIGKILL，但**没有公证**，所以**首次运行前必须先执行一次** `xattr -dr com.apple.quarantine /Applications/flying-free.app` 解除隔离，否则 Gatekeeper 会拦「无法验证开发者 / Apple 无法检查是否包含恶意软件」（部分版本连「打开」按钮都不给）。执行一次后即可双击启动；`electron/main.cjs` 启动时会自动清除自身隔离标记（`clearSelfQuarantine()`），之后不必再手动处理——但**首次**仍需这一步（Gatekeeper 拦下时应用还没机会运行）。要彻底消除这一步，只能正式签名 + 公证，见下文「要不要签名」。

## 在 GitHub 上发布，让别人直接下载

`.github/workflows/release.yml` 会在打 tag 时构建 `.dmg` 并挂到 GitHub Release，别人从 Releases 页面下载即可：

```bash
# 1. 改版本号（package.json 里的 version，dmg 文件名用它）
npm version 0.19.0 --no-git-tag-version
git commit -am "chore: release 0.19.0"

# 2. 打 tag 并推送，CI 自动构建并发布
git tag v0.19.0
git push origin main --tags
```

也可以在 Actions 页面手动触发 `Release`（`workflow_dispatch`），只产出 artifact、不建 Release，用来试跑。

流程要点：

- **只构建 arm64**：runner 固定 `macos-15`（Apple Silicon）。`node-pty` 带原生二进制、Electron 也按架构下载，都必须用对应架构的 runner 构建，不能交叉。产物是 `flying-free-<版本>-arm64.dmg`。不再出 x64 包。
- **发布 job 等构建完成**，所以不会出现只挂了一个 dmg 的 Release。
- **构建时禁用 electron-builder 自带发布**：它在 CI/打 tag 时会自动发布，会和 `action-gh-release` 抢同一个 Release，所以显式传 `--publish never`。
- **构建前先跑 `desktop:check`**，Electron 自带 Node 不满足 `engines.node` 时直接失败，而不是打出一个一启动就退出的包。
- **构建后验证 app 能启动**：用 `ELECTRON_RUN_AS_NODE=1` 跑一次内置 Node，并打印 `codesign -dv` 确认包确实被签名（ad-hoc 也算）。正是当初发现 Electron 33 问题的那个检查。

### 要不要签名

**两种模式，CI 自动选：**

- **没有证书 → ad-hoc 签名（免费路径）。** 包内部签名自洽，arm64 能启动、不会闪退，但**不公证**，用户**首次运行前**必须执行一次 `xattr -dr com.apple.quarantine /Applications/flying-free.app` 解除隔离（否则 Gatekeeper 拦「无法验证开发者」，部分版本连「打开」按钮都没有）。这是不花钱能做到的最好状态。
- **配了证书 → Developer ID 正式签名 + 公证（双击即开）。** 需要 Apple Developer Program（99 美元/年）并配好这些 secrets，配置后 CI 自动转成正式签名，用户下载双击即开、无任何提示：

| Secret | 内容 |
|---|---|
| `MAC_CERTIFICATE_P12` | Developer ID Application 证书导出的 `.p12`，base64 编码 |
| `MAC_CERTIFICATE_PASSWORD` | 导出 `.p12` 时设的密码 |
| `APPLE_ID` | 你的 Apple ID |
| `APPLE_APP_SPECIFIC_PASSWORD` | appleid.apple.com 生成的 App 专用密码 |
| `APPLE_TEAM_ID` | Developer 账号的 Team ID |

只配 `MAC_CERTIFICATE_*` 会签名但不公证，用户仍会遇到 Gatekeeper 警告（公证才是消除警告的那一步），所以建议一起配。`package.json` 的 `build.mac` 已开 `hardenedRuntime` 并指向 `electron/entitlements.mac.plist`，两类签名都用它。

## 注意

- **Electron 的 Node 版本必须满足 `engines.node`**：桌面版用 `ELECTRON_RUN_AS_NODE=1` 让 Electron 自带的 Node 跑 `bin/flying-free.js`，而该入口会先检查 Node ≥ 22.19.0。Electron 33 只带 Node 20.18.3，打包出来的 app 一启动就退出，界面上只看到「The local server exited (code 1)」。Electron 36 起才带 Node 22.19.0，因此 `electron` 固定在 38.x。`npm run desktop:check`（已挂在 `dist:mac` / `electron:dev` 前面）会在构建前校验这一点。
- **未签名的 `.dmg`**：macOS Gatekeeper 会拦，右键打开或 `xattr -dr com.apple.quarantine` 或正式签名/公证。`spctl --assess` 对未签名的包会直接拒绝（exit 1），这是预期行为，不代表包坏了。
- **`.next` 运行时会写入，导致签名封印失效**：`next start` 会往 `Resources/app/.next`（route-cache、`prerender-manifest.json` 等）写东西，而 `.next` 在代码签名封印区内，写一次后 `codesign --verify --deep --strict` 会报 `a sealed resource is missing or invalid`、`spctl` 也会拒。这不影响使用（`xattr -dr` 去掉隔离后 arm64 仍能正常启动），但意味着即便将来做了公证，运行一次后签名封印也会失效——要彻底解决需把 `.next` 移出签名封印区（可写到用户数据目录），属于后续工作。当前做法：首次手动放行一次 + 启动时自动清 quarantine。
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
