# 架构与获取流程

[返回开发指南](README.md) · [登录与接口](jlyl.md) · [回归用例](testing.md)

## 启动和退出

[bootstrap.js](../addon/bootstrap.js) 注册资源路径、加载打包脚本并注册设置页。[index.ts](../src/index.ts) 和 [addon.ts](../src/addon.ts) 建立插件实例。运行时入口为 `Zotero.pdfFetcher`。

[hooks.ts](../src/hooks.ts) 等待 Zotero 初始化、解锁和界面就绪，再启动自动获取并处理已有主窗口。每个主窗口分别注册 [Common](../src/modules/Common.ts) 菜单和标识符监听。启动完成可检查 `Zotero.pdfFetcher.data.initialized`。

关窗时解除对应窗口的监听和菜单。停用插件时先置 `alive = false`，再关闭登录、停止自动获取、清理菜单和工具包并移除实例。增加异步回调时要考虑回调返回前窗口已关闭或插件已停用的情况。

## 三个入口如何汇合

| 入口 | 进入获取流程的条件 |
| --- | --- |
| 右键菜单 | `Common` 将选中条目交给 `PdfFetcher.submitSelectedItems`，筛选普通文献，逐条调用 `fetchItem` |
| 通过标识符添加 | `AutoFetch.registerWindow` 观察 `Zotero_Lookup.addItemsFromIdentifier`。只处理非子条目且输入全部为 DOI 或 PMID 的调用，等原方法返回条目后再筛选 |
| 浏览器 Connector | `AutoFetch.registerConnector` 记录 `SaveSession.saveItems` 返回的顶层文献，按保存会话和 Connector 条目标识对应原条目，再看附件解析结果 |

[AutoFetch.ts](../src/modules/AutoFetch.ts) 仅在 Zotero 10.x 且偏好监听接口可用时启动。开关默认关闭。没有扫描全库的定时器，导入文件、同步和手动新建不会触发自动获取。

### Connector 的判定依据

保存条目成功时原生附件流程可能仍在运行。以下结果来自 Zotero 内部端点，升级 Zotero 后如出现漏触发，先核对端点签名、会话映射和返回三元组。

| 端点 | 状态、类型和正文 | 行为 |
| --- | --- | --- |
| `hasAttachmentResolvers` | 200、`application/json`、`true` | 等待后续保存结果 |
| `hasAttachmentResolvers` | 200、`application/json`、`false` | 进入自动筛选 |
| `saveAttachmentFromResolver` | 500、`text/plain`、`Failed to save an attachment` | 进入自动筛选 |
| `saveAttachmentFromResolver` | 201 | 原生保存成功，跳过 |

接口缺失、结果未知、会话不匹配或跟踪满 10 分钟均不推断获取失败。保留手动入口。10 分钟只用于清理会话。

## 单条文献的状态

[item.ts](../src/utils/item.ts) 用 `id + libraryID + key` 重新定位条目，要求未删除、普通顶层文献、库和文件均可编辑。只要已有 PDF 附件记录，即使文件尚未同步也跳过。

[PdfFetcher.ts](../src/modules/PdfFetcher.ts) 是手动和自动共用的执行入口。自动队列按条目 ID 去重并串行处理，手动与自动还共享 `processing` 锁。不同条目即使 DOI 相同也不共享这把锁。

| 当前情况 | 处理及后续 |
| --- | --- |
| 尚未提交 | 选择查询词，提交成功后写入自动标签 `fetching PDF`（类型 1），等待 7 秒，查一次列表 |
| 已有待查标签 | 普通自动任务跳过。右键或已提交任务的登录恢复直接查列表，跳过提交和等待 |
| 服务已确认，标签尚未保存 | `unmarkedSubmissions` 在内存中先标记待查，标签保存成功后移除该标记 |
| 提交阶段发生非认证错误 | `uncertainSubmissions` 阻止会话内自动重提。手动操作仍可能再次提交，先到官网核实 |
| 未匹配、未完成、查询或下载失败 | 保留待查状态，等待手动检查。没有周期轮询 |
| 下载地址已取得 | 再查条目和 PDF 状态，通过 [PdfImporter](../src/modules/PdfImporter.ts) 调用 `Zotero.Attachments.importFromURL`，指定父条目及库 |
| 导入成功或执行中发现已有 PDF | 若插件仍运行且条目可写，尝试清除待查标记。最终释放处理锁 |

**开关与重启**。切换开关会清空自动队列和 Connector 跟踪，使旧回调失效。已发出的请求可能完成，已确认的提交仍会尝试保存标签。重新开启不会恢复旧队列。重启后只有成功写入条目的标签能用于待查识别，登录暂停队列、锁和未确认提交集合都不会恢复。
