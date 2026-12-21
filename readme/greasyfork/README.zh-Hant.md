# Kemono Downloader

一個現代化的Pawchive/Kemono下載器使用者腳本，提供美觀的UI介面、多種下載器和高度自訂功能。

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![Vue 3](https://img.shields.io/badge/Vue-3-42b883?logo=vue.js)](https://vuejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-7.1-646cff?logo=vite)](https://vitejs.dev/)

> 如遇錯誤或有功能建議，歡迎 [提出issue](https://github.com/PYUDNG/Kemono-Downloader/issues) 共同討論解決

## ✨ 功能特性

### 🎨 現代化介面
- 基於PrimeVue和Tailwind CSS的現代化UI設計
- 響應式佈局，支援桌面和行動端
- 深色/淺色主題支援
- 多語言支援

### 📥 下載功能
- 多站點支援：Pawchive、Kemono
- 批次下載支援
- 多種下載器選擇：瀏覽器內建下載器、File System API、Aria2
- 瀏覽器內建下載器支援將一次下載打包成一個 zip 檔案（保留自訂目錄結構，適合手機等無法直接建立目錄的裝置）
- 可按檔案類型篩選要下載的內容：點「自訂下載」後按類型多選或按副檔名細調；可在設定中開關是否記住上次的選項
- 智慧檔案名稱處理
- 下載進度顯示
- 下載任務管理

### ⚙️ 自訂設定
- 不同的下載器自訂
- 自訂檔案名稱（支援建立目錄結構）

### 🔧 技術特性
- 模組化架構設計
- 類型安全的TypeScript開發
- 現代化的Vue 3 Composition API
- 單元測試（Vitest）與程式碼品質檢查（ESLint）
- GitHub Actions 自動建置與發佈
- 自動化的建置流程
- 開發伺服器支援HTTPS

## 截圖



![](https://p.sda1.dev/34/3bf374557ca96efcc763a05c9dbf8972/%E7%B9%81%E4%B8%AD-PostsSelector_v3.jpg)
![](https://p.sda1.dev/34/b3570a8ebcbe34629ee19d92077dd765/%E7%B9%81%E4%B8%AD-Manager_v3.jpg)
![](https://p.sda1.dev/34/1a5f57d5bd623cc3f891a3860b527bf7/%E7%B9%81%E4%B8%AD-Settings_v3.jpg)






## 📄 授權條款

本專案採用 [GPL-3.0](https://spdx.org/licenses/GPL-3.0-or-later.html) 授權條款。

## 🙏 致謝

- [vite-plugin-monkey](https://github.com/lisonge/vite-plugin-monkey) - 用於建置使用者腳本的Vite外掛
- [Pixiv Downloader](https://github.com/drunkg00se/Pixiv-Downloader/) - 適用於包括Pixiv在內的多站點的下載器
- [Vue.js](https://vuejs.org/) - 漸進式JavaScript框架
- [PrimeVue](https://primevue.org/) - 新世代Vue UI元件庫
- [Tailwind CSS](https://tailwindcss.com/) - 實用優先的CSS框架
- [Vite](https://vitejs.dev/) - 新世代前端建置工具
- [Tampermonkey](https://www.tampermonkey.net/) - 熱門的使用者腳本管理器
- [Violentmonkey](https://violentmonkey.github.io/) - 開源的使用者腳本管理器


## ✉️ 問題與回饋

歡迎透過以下方式：

- 提交 [GitHub Issue](https://github.com/Kemono-Downloader/issues)
- 提交 [Pull Request](https://github.com/PYUDNG/Kemono-Downloader/pulls)
- 提交 [Greasyfork Discussion](https://greasyfork.org/scripts/570258/feedback)

---

**注意**: 本專案僅供學習和研究使用，請遵守相關網站的使用條款和版權規定。