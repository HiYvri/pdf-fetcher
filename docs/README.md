# pdf-fetcher 开发指南

本指南对应 0.6.1。安装和使用见[项目首页](../README.md)。接手开发时，先跑通本地测试，再按要修改的行为查找入口。

| 要做的事 | 从这里开始 |
| --- | --- |
| 配置环境、生成安装包 | 本页下方的本地构建 |
| 修改菜单、自动获取、待查标签或附件导入 | [架构与获取流程](architecture.md) |
| 修改登录、请求参数、任务匹配或错误提示 | [聚联接口与登录](jlyl.md) |
| 复现问题、选择回归用例、核对发布包 | [测试与发布](testing.md) |

## 本地构建

在仓库根目录执行。可参考本次核对环境 Windows、Node.js 24.15.0、npm 11.15.0。[package.json](../package.json) 未声明最低 Node 版本。单测和构建无需聚联账号。

```sh
node -v
npm -v
npm ci
npm run test:unit
npm run build
```

首次安装或锁文件变化时使用 `npm ci`，它会重建 `node_modules`。日常修改可直接从单测开始。只检查类型可运行 `npx tsc --noEmit`。

1. 单测应以零失败结束。测试文件见 [auto-fetch.test.mjs](../tests/auto-fetch.test.mjs)。
2. 构建先打包，再执行 TypeScript 检查。即使已有 XPI，也要确认整条命令成功。重新构建会刷新 `.scaffold/build/`，需要留存的验收包请提前另存。
3. 在独立 Zotero 测试配置中，选择「工具 → 插件 → 从文件安装插件」，打开 `.scaffold/build/pdf-fetcher.xpi`。确认设置页和文献右键菜单都能打开。自动获取请用 Zotero 10.x 测试。

## 仓库地图

| 路径 | 用途 |
| --- | --- |
| [package.json](../package.json)、[package-lock.json](../package-lock.json) | 版本、插件标识、脚本和依赖锁定 |
| [zotero-plugin.config.ts](../zotero-plugin.config.ts) | 复制 addon 资源、替换模板变量、打包 TypeScript 入口、生成更新清单 |
| [addon](../addon) | Zotero 加载入口、安装清单、默认设置、设置页、登录窗口脚本和图标 |
| [src](../src) | 插件生命周期、业务模块与共用工具 |
| [typings](../typings)、[tsconfig.json](../tsconfig.json) | 全局类型、偏好类型与编译检查范围 |
| [tests](../tests) | Node 模拟测试 |
| `.scaffold/` | 本机构建和试验产物，Git 忽略。修改源码后重新生成 |

## 历史资料

- [0.6.0 登录升级方案](login-upgrade-0.6.0.md) 记录改动动机。[验收结果](login-upgrade-0.6.0-test-results.md) 区分了早期测试包和最终设置页折叠后的构建。报告里的本机路径可能不随仓库提供。
- [接口分析记录](network-analysis.md) 包含历史候选接口。维护当前请求时以 [JlylClient.ts](../src/modules/JlylClient.ts) 为准。

变更用户操作时同步更新项目首页。变更触发条件、接口或恢复策略时更新对应开发页和测试。历史验收记录保留当时的版本与结论。
