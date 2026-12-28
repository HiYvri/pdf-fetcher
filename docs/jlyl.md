# 聚联接口与登录

[开发指南](README.md) · [获取流程](architecture.md) · [测试与发布](testing.md)

本文描述 0.6.1 客户端的请求和判断逻辑。服务端变化时，先对照 [JlylClient.ts](../src/modules/JlylClient.ts) 和脱敏后的响应结构。早期观察见[接口分析](network-analysis.md)。

## 从条目到附件

[item.ts](../src/utils/item.ts) 选取第一个非空值，依次为 DOI、Extra 中以 `PMID:` 标注的数字、标题、URL。一次提交只用一个值。比如同时有 DOI 和标题，查列表时也用 DOI 匹配。若提交后编辑了 DOI，下次右键重新读取的查询词可能无法匹配旧任务。

请求统一向 `https://api.jlss.vip` 发送 JSON POST，在 `token` 请求头传凭证。客户端超时为 60 秒，禁止自动跟随重定向。成功要求 HTTP 2xx 且顶层 `code === 200`。

| 路径 | 请求体要点 | 客户端如何使用响应 |
| --- | --- | --- |
| `/search/trans` | `content` 为查询词 | 成功后进入待查状态，不依赖提交响应中的任务 ID |
| `/task/myHelpList` | `currentPage: 1`、`pageSize: 20`，`data` 中状态和起止时间均为空字符串 | 依次尝试 `data.dataList`、`data.list`、`data.records`。必须为数组，每项有字符串 `taskTitle`。空数组有效 |
| `/task/clickDownload` | 使用匹配行的 `resourceUuid` 和 `uuid` | 还要求 `data.code === 0` 且 `data.data` 有值，后者作为签名地址交给导入模块 |

任务列表的 `code: 200, data: {}` 也可能来自失效凭证。遇到空对象时，使用同一 Token 只读请求 `/yhgl/user/userInfo`，仅在成功且返回非空账号对象后按空列表处理。账号接口返回 501 或 HTTP 401 时要求重新登录，其他异常不作为登录成功的证据。官网窗口关闭前后分别验证，首次遇到过期凭证时等待用户重新登录。

`findMatchingRecord` 取第一条与查询词去除首尾空白、转小写后完全相同的 `taskTitle`。重复标题可能匹配到另一条记录。仅查第一页，未命中时先核对官网记录和条目字段，避免贸然重提。

匹配后将 `taskStatus` 转为字符串。值为 `2` 时请求下载，`3` 或 `6` 时提示失败或异常，其余值按尚未完成处理。

## 内置登录和手动设置

设置界面在 [preferences.xhtml](../addon/content/preferences.xhtml)，事件处理在 [Preferences.ts](../src/modules/Preferences.ts)。[默认偏好](../addon/prefs.js) 与[运行时键名](../src/utils/preferences.ts) 使用 `extensions.zotero.pdfFetcher` 前缀。保留 `.token`（默认空字符串）和 `.autoFetchEnabled`（默认关闭）及现有读写方式，以兼容旧配置。

1. [JlylLogin.open](../src/modules/JlylLogin.ts) 打开官网窗口。重复调用聚焦同一窗口，共用登录结果。
2. 只在本次窗口读取 `https://jlyl.jlss.vip` 的候选 Token。远程页面通过 [loginActor.mjs](../addon/content/loginActor.mjs) 响应指定查询。没有窗口 Actor 时检查页面来源后直接读取。不要扩大到其他窗口或来源。
3. 用候选 Token 调用任务列表。验证通过后关闭窗口，再调用一次。两次均通过才写偏好并通知恢复。首次认证失效时可等待新候选值，取消或复验失败保留旧设置。手动填写 Token 是独立备用入口。

## 认证失败时如何恢复

缺失凭证、HTTP 401 或业务码 501 触发 `JlylLoginRequiredError`。普通 403、网络异常、HTML、非法 JSON 或异常列表结构应分别排查权限、网络和接口格式，不应循环要求登录。

- 手动批量只提供一次登录机会。成功后重试中断条目，再继续其余条目。取消或再次认证失败会结束该批次。
- 自动获取暂停队列。登录成功或写入新的非空 Token 后，恢复前重新核对条目。若认证失败发生在列表或下载地址阶段，利用待查状态继续查询。关闭自动获取会清空队列。

排障记录可包含请求阶段、HTTP 状态、业务码和字段类型。不要附上真实 Token、Cookie、完整请求头、原始响应、签名链接或含链接的异常堆栈。
