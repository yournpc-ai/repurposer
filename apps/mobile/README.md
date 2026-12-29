# Rookie Mobile (`apps/mobile`)

自用安卓 / iOS 伴侣端（Expo SDK 58 · React Native + TypeScript · affectUI Clean 暗色设计语言），专为外出 5G 场景与双账号运营打造：

- **手机发帖**：拉取云端导出成片 → 切换账号 1（Rookie 剪辑对比） / 账号 2（四维人格：星座×MBTI×依恋×性格色彩）→ 禁词护栏实时拦截 → 一键存相册、复制文案并直达目标 App 上传页。
  - **独立 APK 原生包名直跳**（`modules/rookie-direct-share`）：通过 Android 原生 `Intent.ACTION_SEND` + `setPackage(...)` + 独立 `FileProvider`（零无障碍权限、零风控），**跳过底部选应用弹窗直接带 MP4 飞进小红书 / Instagram / 抖音 / TikTok / YouTube / X 发布页**（YouTube / X 自动带入标题与正文）；
  - **Expo Go 预览兼容**：自动平滑回落至 `expo-sharing` 系统分享菜单，零崩溃。
- **贴镜头 `fixed` 提词开拍**：原生 `expo-camera` 硬件录制，提词框紧贴安卓挖孔前置摄像头正下方，支持从云端资料库拉稿、调速/字号/底透、3-2-1 倒计时，录完直传 Rookie 云端资产库并归档逐字稿文档。
- **资料库与心法**：与电脑 `/assets`、`/ops` 实时同步的个人 Markdown 运营心法与选题库，一键「送入提词器开拍」。

## 1. 开发调试（Expo Go）

```bash
cd apps/mobile
npm install
npx expo start --lan
```

## 2. 打出独立安卓 `.apk`（解锁免弹窗包名直跳）

### 方式 A：EAS 云端构建（无需本地装 Android SDK / Java，最省事）
```bash
cd apps/mobile
npx eas login
npm run build:apk:eas
```
构建完扫码即可直接下载 `.apk` 安装到你的三星手机。

### 方式 B：本机构建（需要本地已装 Android Studio & JDK 17）
```bash
cd apps/mobile
npm run prebuild:android
cd android && ./gradlew assembleRelease
# 产物：android/app/build/outputs/apk/release/app-release.apk
```
