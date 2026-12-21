# Kemono Downloader

一个现代化的Pawchive/Kemono下载器用户脚本，提供美观的UI界面、多种下载器和高度自定义功能。

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![Vue 3](https://img.shields.io/badge/Vue-3-42b883?logo=vue.js)](https://vuejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-7.1-646cff?logo=vite)](https://vitejs.dev/)

> 如遇错误或有功能建议，欢迎 [提出issue](https://github.com/PYUDNG/Kemono-Downloader/issues) 共同讨论解决

## ✨ 功能特性

### 🎨 现代化界面
- 基于PrimeVue和Tailwind CSS的现代化UI设计
- 响应式布局，支持桌面和移动端
- 深色/浅色主题支持
- 多语言支持

### 📥 下载功能
- 多站点支持：Pawchive、Kemono
- 批量下载支持
- 多种下载器选择：浏览器内置下载器、File System API、Aria2
- 浏览器内置下载器支持把一次下载打包成一个 zip 文件（保留自定义目录结构，适合手机等无法直接建目录的设备）
- 可按文件类型筛选要下载的内容：点「自定义下载」后按类型多选或按扩展名细调；可在设置中开关是否记住上次的选项
- 智能文件名处理
- 下载进度显示
- 下载任务管理

### ⚙️ 自定义设置
- 不同的下载器自定义
- 自定义文件名（支持创建目录结构）

### 🔧 技术特性
- 模块化架构设计
- 类型安全的TypeScript开发
- 现代化的Vue 3 Composition API
- 单元测试（Vitest）与代码质量检查（ESLint）
- GitHub Actions 自动构建与发布
- 自动化的构建流程
- 开发服务器支持HTTPS

## 截图


![](https://p.sda1.dev/34/4aa5ba397b7625bb8af8f32ca9c6943c/%E7%AE%80%E4%B8%AD-PostsSelector_v3.jpg)
![](https://p.sda1.dev/34/2a19ddc6580dc049db5dfb7a2a3082ab/%E7%AE%80%E4%B8%AD-Manager_v3.jpg)
![](https://p.sda1.dev/34/56ad95997aeaed0e6be3522300be0a85/%E7%AE%80%E4%B8%AD-Settings_v3.jpg)








## 📄 许可证

本项目采用 [GPL-3.0](https://spdx.org/licenses/GPL-3.0-or-later.html) 许可证。

## 🙏 致谢

- [vite-plugin-monkey](https://github.com/lisonge/vite-plugin-monkey) - 用于构建用户脚本的Vite插件
- [Pixiv Downloader](https://github.com/drunkg00se/Pixiv-Downloader/) - 适用于包括Pixiv在内的多站点的下载器
- [Vue.js](https://vuejs.org/) - 渐进式JavaScript框架
- [PrimeVue](https://primevue.org/) - 下一代Vue UI组件库
- [Tailwind CSS](https://tailwindcss.com/) - 实用优先的CSS框架
- [Vite](https://vitejs.dev/) - 下一代前端构建工具
- [Tampermonkey](https://www.tampermonkey.net/) - 流行的用户脚本管理器
- [Violentmonkey](https://violentmonkey.github.io/) - 开源的用户脚本管理器


## ✉️ 问题与反馈

欢迎通过以下方式：

- 提交 [GitHub Issue](https://github.com/Kemono-Downloader/issues)
- 提交 [Pull Request](https://github.com/PYUDNG/Kemono-Downloader/pulls)
- 提交 [Greasyfork Discussion](https://greasyfork.org/scripts/570258/feedback)

---

**注意**: 本项目仅供学习和研究使用，请遵守相关网站的使用条款和版权规定。
