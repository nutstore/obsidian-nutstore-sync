# Changelog

本项目的所有重要更改都将记录在此文件中。All notable changes to this project will be documented in this file.

## [1.7.0] - 2026-12-30

- 增强同步安全性：引入远程 ETag 校验与冲突检测，防止覆盖本地最新编辑，并支持 HTTP 412 错误后重新规划任务。 (Enhance sync security: introduce remote ETag verification and conflict detection to prevent overwriting local edits, supporting task replanning on HTTP 412 errors.)
- 新增冲突解决机制：提供交互式冲突解决器，支持按文件类型合并，并保留冲突的库版本。 (Add conflict resolution: introduce an interactive conflict resolver, support merging by file type, and preserve conflicting vault versions.)
- 优化同步性能与逻辑：支持本地文件移动同步为远程 MOVE 操作，改进 WebDAV 遍历与增量恢复，并在检测变更时同时对比文件大小与修改时间。 (Optimize sync performance and logic: sync local moves as remote MOVE operations, improve WebDAV traversal and delta recovery, and compare both file size and mtime for change detection.)
- 增强合并能力：将 Diff3 合并扩展至源码与文档文件，并在 Canvas 合并时保持节点堆叠顺序。 (Enhance merging capabilities: extend Diff3 merging to source and document files, and preserve node stacking order in Canvas merges.)
- 升级聊天会话系统：重构会话存储至 v2 版本，支持文件版本化与旧版数据迁移，并优化了 Chatbox 运行时与消息类型。 (Upgrade chat session system: refactor storage to v2, support file versioning and legacy migration, and optimize Chatbox runtime and message types.)
- 改进 Nutstore AI 体验：新增每月积分领取功能，重新设计模型列表视图，并优化了提供商预设的加载方式。 (Improve Nutstore AI experience: add monthly credit claims, redesign the model list view, and optimize provider preset loading.)
- 提升基础架构安全性：采用 UUID v7 生成 ID，引入设备凭据登录 WebDAV，并加强了 Agent 文件系统的写入与补丁安全性。 (Improve infrastructure security: adopt UUID v7 for IDs, use device credentials for WebDAV sign-in, and harden Agent filesystem writes and patching.)
- 新增系统功能：添加应用诊断工具、每应用权限控制，以及 @nutstore/lsm 线性状态机软件包。 (Add system features: introduce app diagnostics, per-app permissions, and the @nutstore/lsm linear state machine package.)
- 修复与优化：修复了无斜杠 gitignore 模式匹配、UTF-8 BOM 保留、ZIP 文件识别以及同步进度显示等多个问题。 (Fixes and optimizations: resolved issues with slashless gitignore patterns, UTF-8 BOM preservation, ZIP file identification, and sync progress display.)


## [1.7.0] - 2026-12-29

- 保护同步下载计划
后的本地编辑，防止数据覆盖 | Protect local edits made after sync downloads are planned.
- 在合并中保留 UTF-8 BOM，并对二进制文件进行逐字节对比 | Preserve UTF-8 BOMs in merges and compare binary files byte-for-byte.
- 将 Diff3 合并功能扩展至源码及文档文件 | Extend Diff3 merging to source and document files.
- 移除 Agent Bash 中的 zip 和 unzip 命令以精简工具集 | Remove zip and unzip commands from agent Bash.
- 增强同步安全性：在写入下载、上传更新或执行移动操作前严格验证远程 ETag，并在 HTTP 412 冲突时重新规划 | Strengthen sync safety: verify remote ETags before writing downloads, uploads, or moves, and replan on HTTP 412.
- 优化 Canvas 合并：确保插入节点的堆叠顺序正确 | Fix: preserve inserted node stacking order in Canvas merges.
- 新增坚果云 AI 每月额度领取功能 | Add monthly Nutstore AI credit claims.
- 重构聊天会话存储至 v2 版本，支持会话文件版本控制并迁移旧版数据 | Refactor chat sessions to v2 storage with versioning and legacy data migration.
- 引入应用诊断功能及分应用权限管理 | Add app diagnostics and per-app permissions.
- 提升 Agent 文件系统写入、补丁处理及虚拟环境临时文件处理的安全性 | Make agent filesystem writes, patches, and temporary file handling safer.
- 新增交互式冲突解决器，并在同步规划中检测版本冲突 | Add an interactive conflict resolver and detect release conflicts during sync planning.
- 支持按文件类型合并，并保留冲突的库版本 | Support merging by file type and preserve conflicting vault versions.
- 强化 WebDAV 遍历、重试机制及增量恢复能力 | Harden WebDAV traversal, retries, and delta recovery.
- 支持使用设备凭据登录坚果云 WebDAV | Use device credentials for Nutstore WebDAV sign-in.
- 迁移设备设置，并将同步设置保留在本地 | Migrate device settings and keep sync settings local.
- 在库中持久化本地对象与同步基准线 | Persist local objects and sync baselines in the vault.
- 新增 `@nutstore/lsm` 线性状态机软件包 | Add @nutstore/lsm linear state machine package.
- 改进同步检测：比较修改时间的同时对比文件大小 | Compare file size alongside mtime when detecting sync changes.
- 优化 `.gitignore` 匹配逻辑，支持无斜杠模式匹配叶节点 | Match slashless gitignore patterns against leaf segment only.
- 支持将本地文件移动同步为单个远程 MOVE 操作 | Sync local file moves as a single remote MOVE.
- 重新设计坚果云 AI 概览页的模型列表 | Redesign Nutstore AI overview model list.
- 确保后台同步运行时保留手动同步的进度状态 | Preserve manual sync progress during background sync.
- 优化内部架构：引入 UUID v7 ID、延迟加载服务商预设、精简 Chatbox 运行时及消息类型 | Refactor: use UUID v7, load provider presets lazily, and streamline Chatbox runtime/message types.


## [1.6.2] - 2026-11-17

- 修复召回草稿在持久化前未进行同步的问题 | Fix: sync recalled drafts before persistence
- 修复模型提供商选择器与会话选择状态不同步的问题 | Fix: sync provider picker with session selection
- 修复聊天框更新时模型选择器状态未能保持的问题 | Fix: preserve model picker selection across chatbox updates


## [1.6.1] - 2026-11-17

- 新增 App 管理器弹窗，支持应用管理、固定状态切换及工具栏操作 | Added AppManagerModal for managing installed apps, toggling pins, and toolbar actions
- 新增 MCP 服务发现与执行功能，并扩展了服务发现目录 | Added MCP server discovery, execution, and expanded the discovery catalog
- 新增模型提供商统一设置与入门引导，支持从不可用提供商中恢复会话 | Unified provider setup and onboarding; added session recovery for unavailable providers
- 新增基于 CodeMirror 的代码编辑器及上下文补全功能 | Added CodeMirror composer and context completions
- 新增同步进度详情，包括失败原因、扫描摘要及未扫描路径列表 | Added sync progress details with failure reasons, scan summaries, and unscanned paths list
- 新增日志留存策略，实现流式日志压缩存储与增强的保存机制 | Implemented streaming log retention with compressed chunks and enhanced saving mechanism
- 优化同步稳定性，支持保护不可读子树，并在触发远程频率限制时自动暂停 | Improved sync stability by protecting unreadable subtrees and pausing during rate limit cooldowns
- 优化聊天界面体验，支持折叠状态显示推理过程、输入框占位建议及移动端适配 | Enhanced chat UI with reasoning tails in collapsed headers, input placeholders, and mobile optimizations
- 优化智能合并冲突处理，并重构合并引擎架构以支持路径匹配 | Improved intelligent merge conflict handling and refactored merge engines with path-matching
- 修复同步任务日志记录，准确报告构建版本、同步结果及详细错误描述 | Fixed sync logging to accurately report build versions, outcomes, and detailed error descriptions
- 修复 App 运行时安全性与稳定性，保留代码中转义的 script 标签 | Hardened App runtime stability and preserved escaped script tags in App code
- 修复虚拟列表在容器调整大小时的重新测量问题，并共享底层逻辑 | Fixed virtual row remeasuring on resize and shared logic between list components
- 修复多项 UI 样式问题，包括全局动画方向、模态框响应式布局及组件折叠状态样式 | Fixed various UI issues including animation directions, modal responsiveness, and collapsible block styling


## [1.6.0] - 2026-10-27

- 引入沙盒应用工作区、文件系统访问权限、应用创建弹窗及自动打开绑定应用的功能 | Introduced sandboxed App workspaces, filesystem access, App creation modal, and auto-opening of bound Apps.
- 重新设计同步确认弹窗，增加实时远程扫描进度显示及热切换同步/AI 模块的功能 | Redesigned sync confirmation modal, added live remote scan progress, and hot-toggle controls for sync and AI modules.
- 增强模型与供应商管理，新增模型选择弹窗、坚果云 AI 供应商图标及使用情况概览弹窗 | Enhanced model and provider management with a new selection modal, Nutstore AI provider icon, and usage overview modal.
- 升级聊天框体验，支持可编辑的跨会话记忆、多 Agent 持续通信、增强的进度分组显示及布局优化 | Upgraded chatbox experience with editable cross-session memory, durable inter-agent communication, grouped assistant process timeline, and layout optimizations.
- 改进设置界面，支持设置搜索、选项卡切换动画、分组展示及故障排查诊断信息 | Improved settings UI with searchable settings, animated tab transitions, grouped sections, and troubleshooting diagnostics.
- 提升 App 稳定性，允许应用自我卸载或卸载其他应用，并修复了挂载文件系统的相关逻辑 | Improved App stability with self-uninstallation, inter-app uninstallation, and fixed filesystem mounting logic.
- 修复同步与文件系统相关的多项问题，包括虚拟文件系统路径规范化、WebDAV 容错及 Bash 通配符支持 | Fixed sync and filesystem issues including VFS path canonicalization, WebDAV resilience, and Bash glob support.
- 优化移动端适配，修复了下载临时文件重命名、WebView 压缩流兼容性及 UI 层级遮挡问题 | Optimized mobile experience by fixing temp-file renaming, polyfilling DecompressionStream for older WebViews, and resolving z-index issues.
- 强化系统健壮性，自动恢复失败的模块生命周期与 IndexedDB 服务，并优化了上下文压缩的内存限制 | Enhanced robustness with automatic recovery for module lifecycle and IndexedDB failures, and optimized context compression limits.
- 安全性与依赖更新，修补了易受攻击的传递依赖，并更新了 Hono 等核心库版本 | Security and dependency updates, including patches for vulnerable transitive dependencies and updates to core libraries like Hono.


## [1.5.0] - 2026-09-08

- 引入子代理（Subagent）设置、模型选择回退机制及长期记忆归档功能。 | Introduced subagent settings, model selection resolution with fallback, and long-term memory archive injection.
- 在同步决策中集成文件变更检测逻辑，并重构同步进度弹窗与策略描述。 | Added file change detection to sync processes and refactored sync progress modals and policy descriptions.
- 增强任务恢复机制，支持会话重启后深度任务与主任务的延续。 | Enhanced task restoration to support deep and master task continuations after session rehydration.
- 重构 AI 聊天运行时与持久化层，新增历史记录与新会话按钮，并默认折叠文件差异块。 | Restructured AI chat runtime and persistence, adding history/new session buttons and defaulting to collapsed file diffs.
- 优化代理工具至库根文件系统，注入当前日期上下文，并为代理提供虚拟文件系统指导。 | Unified agent tools on vault-root, injected current date context, and added virtual filesystem guidance for agents.
- 更新模型 API 脚本以支持 TypeScript 和多模态输入，并增强工具上下文解析。 | Migrated models API to TypeScript with multimodal support and improved tool context resolution.
- 实现初始库路径检索及云端适配器中的瞬态技能处理。 | Implemented initial vault path retrieval and handled transient skill entries in the cloud adapter.
- 在权限请求中添加用途字段，并为 Bash 写入添加 UTF-8 保留测试及通配符行为说明。 | Added purpose fields to permission requests and UTF-8 preservation tests for Bash operations.
- 修复插件卸载时的冲突行为、递归删除目录及 AI 聊天本地日期处理问题。 | Fixed conflict actions on plugin unload, recursive directory removal, and AI chat local date handling.
- 更新最低应用版本要求至 1.7.2，并升级依赖项以修复安全漏洞。 | Updated minimum app version to 1.7.2 and resolved critical security vulnerabilities in dependencies.
- 重构代理循环状态机，并优化 UnoCSS 配置与构建插件。 | Refactored agent loop state machine and optimized UnoCSS configuration and build plugins.


## [1.4.2] - 2026-08-21

- 修复移动端设备下编辑器样式的过滤问题 | fix: filter editor style in small screen devices
- 移除 `note_neighborhood` 工具及其相关测试用例 | refactor: remove note_neighborhood tool and related tests
- 重构旧版过滤规则迁移函数，移除冗余的类型断言 | refactor: remove unnecessary type assertions in migrateLegacyFilterRules


## [1.4.1] - 2026-08-20

- 在默认忽略规则中添加 `.nomedia` 文件支持。 Add `.nomedia` to default ignore rules.
- 确保文件夹列表遍历失败时立即中止，防止扫描结果不完整。 Ensure traversal aborts on folder listing failures to prevent incomplete scans.
- 在编辑模式下高亮显示冲突的过滤规则。 Highlight conflict filter rules while editing in the editor modal.
- 实现虚拟任务列表，提升大规模任务处理性能。 Implement virtual task list for improved performance.
- 默认排除临时下载分片文件。 Exclude temporary download chunks by default.
- 更新中英文语言包中的故障排除术语。 Update troubleshooting terminology in English and Chinese locales.
- 增加禁用过滤规则的功能，并添加配置目录同步清理警告。 Add ability to disable filter rules and implement config directory sync pruning warnings.
- 重构 `createMount` 函数，移除 `delegateEvents` 选项。 Refactor `createMount` function by removing the `delegateEvents` option.
- 增强同步功能，支持自动同步合并（Coalescing）和手动同步锁定机制。 Enhance sync functionality with auto sync coalescing and manual sync blocking.
- 通过虚拟白名单文件向 AI 暴露插件设置。 Expose plugin settings to AI via a virtual whitelisted file.
- 为 Bash 工具添加用途字段并优化相关的显示逻辑。 Add purpose field to bash tool and implement related display logic.
- 实现 zip/unzip 命令支持以及 gzip/gunzip 功能，并包含 browser zlib shim 测试。 Implement zip/unzip/gzip/gunzip functionality with archive support and browser zlib shim tests.
- 实现基于 gitignore 风格的统一有序过滤规则列表。 Implement gitignore-style filter rules with a unified ordered list.


## [1.4.0] - 2026-08-07

- 增强坚果云同步指南与内置技能结构 | Enhanced Nutstore Sync guide and built-in skills structure.
- 优化插件路径管理，改进临时文件处理逻辑 | Optimized path management and refactored temporary file handling.
- 引入 Yjs 与 diff3 算法实现无冲突合并，移除 Git 风格冲突标记 | Integrated Yjs and diff3 for no-conflict merging, removing Git-style markers.
- 增加网络断开连接的处理机制 | Added handling for network disconnections.
- 实现具有旧版迁移功能和文件持久化的会话存储方案 | Implemented session store with legacy migration and file persistence.
- 引入基于配置目录同步模式和用户过滤规则的远程遍历缓存控制 | Added remote traversal cache control based on sync mode and filter rules.
- 修复 HTML 预览隔离问题并支持旧版运行环境 | Fixed HTML preview isolation and added support for older runtimes.
- 改进推理详情、工具执行状态及系统通知的 UI 布局与样式 | Improved UI layout and styling for reasoning details, tool status, and system notifications.
- 增强 MCP 工具支持，增加 Artifacts 格式化、非阻塞初始化及独立管理弹窗 | Enhanced MCP support with artifact formatting, non-blocking init, and modal-based management.
- 新增 `view_image` 查看工具与 `apply_patch` 文件修补工具 | Added `view_image` tool and `apply_patch` tool for file modifications.
- 新增 OpenAI Responses API 提供商支持 | Added support for OpenAI Responses API provider.
- 重构设置面板：增加标签页导航，合并模型与服务商选择器，优化同步设置 | Redesigned settings: added tab navigation, consolidated AI providers, and improved sync options.
- 支持自动加载库中 `AGENTS.md` 作为聊天机器人的系统提示词补充 | Support auto-loading `AGENTS.md` from vault as system prompt suffix.
- 在上下文压缩摘要中包含最新的待办事项 (TODOs) | Included latest TODOs in context compression summary.
- 迁移至 UnoCSS 编译转换器并使用 `:uno:` 前缀 | Migrated to UnoCSS compile transformer with `:uno:` prefix.
- 新增 AI 驱动的合并冲突解决功能 | Added AI-powered merge conflict resolution.
- 在聊天界面中显示文件差异对比（Diff）与工具执行时长 | Added inline file diffs and real-time tool execution timing in chat UI.
- 导出 Markdown 文件时包含插件版本信息 | Included plugin version in exported markdown files.
- 修复了侧边栏焦点切换时的上下文保留问题及路径处理等稳定性问题 | Fixed context preservation on sidebar focus and other stability issues.


## [1.3.1] - 2026-07-10

- 将超大 Bash 输出重定向至临时文件，并共享临时文件系统 | Redirect oversized bash output to temp file and share scratch FS
- 在决策逻辑中添加文件大小检查，以加强删除操作的保护 | Add file-size guard to remove operations in deciders
- 增强 Bash 工具的 UTF-8 处理能力，并新增十六进制/二进制编码支持 | Enhance UTF-8 handling in bash tools and add hex/binary encoding support
- 新增插件文件自保护检查，防止在同步过程中误删插件文件 | Add self-path check to prevent deletion of plugin files during sync
- 修复全局 CSS 样式泄露至 Obsidian 内置类的问题 | Fix global CSS leakage to Obsidian built-in classes
- 为 AI 聊天工具引入“编辑前阅读”检查机制 | Add read-before-edit gate to AI chat tools
- 为同步子系统添加上下文感知的日志记录 | Add context-aware logging to sync subsystem
- 优化本地路径存在性检查，移除冗余的元数据缓存校验 | Remove redundant metadata-cache checks in existsLocalPath
- 重构决策逻辑，提取并优化记录清理逻辑 | Extract record cleanup logic from deciders
- 修正服务加载顺序，确保国际化（i18n）正确初始化 | Correct service loading order for proper i18n initialization
- 支持在聊天框视图中处理 Markdown 链接点击事件 | Handle markdown link clicks in chatbox view
- 实现“笔记邻域”检索工具 | Implement note neighborhood tool


## [1.3.0] - 2026-06-30

- 增加对 Anthropic AI 提供商的原生支持 | Added native support for Anthropic AI provider.
- 增加坚果云企业版自定义基础 URL 支持及坚果云 LLM 网关集成 | Added support for Nutstore Enterprise custom base URL and integrated Nutstore LLM Gateway.
- 同步策略从 3 种扩展至 5 种模式，增加镜像、仅发送和仅接收变体，并支持冲突检测 | Expanded sync policies from 3 to 5 modes with mirror, send-only, and receive-only variants, including conflict detection.
- 新增 `todowrite` AI 工具用于结构化任务跟踪 | Added `todowrite` AI tool for structured task tracking.
- 支持编辑器选中内容作为对话上下文及文件拖拽输入 | Supported capturing editor selection as chat context and file drag-and-drop.
- 引入上下文压缩模块，支持自动压缩、上下文使用环及确认对话框 | Introduced context compression module with auto-compression, context usage ring, and confirmation dialogs.
- 优化对话界面：自动合并连续的助手/工具消息头，根据模型模态过滤消息内容，并优化工具调用块的复制格式 | Optimized chat UI: collapsed consecutive assistant/tool headers, filtered content by model modalities, and formatted tool call copy text.
- 更新 AI SDK 依赖，重构消息类型以适配 AI SDK 标准 | Updated AI SDK dependencies and refactored chat messages to use AI SDK types.
- 重构国际化系统：将语言文件迁移至 JSON，统一挂载模式并增加显示块 | Overhauled i18n: migrated locales to JSON, unified mount patterns, and added display blocks.
- 重构设置页面：提取 `SettingsService`，将缓存/日志设置合并至故障排除页面，支持同步更改后自动重载 | Refactored settings: extracted `SettingsService`, consolidated troubleshooting settings, and added auto-reload on sync changes.
- 增强同步引擎：支持分块下载、GC 服务、安全删除同步及内存块组装回退 | Enhanced sync engine: added chunked download, GC service, safe deletion sync, and in-memory chunk assembly fallback.
- 改进日志系统：引入结构化日志条目和更完善的错误序列化 | Improved logging with structured entries and better Error serialization.
- 修复对话视图中活动文件处理、上下文页眉高度限制及系统提示词处理问题 | Fixed active file handling, chat header height constraints, and system prompt processing.
- 优化文件系统交互：修复 Vault 元数据缓存缺失时的回退逻辑及过时的插件页签过滤 | Fixed fallback logic for vault metadata cache misses and stale workspace leaf filtering.
- 修复 CI 流程：恢复发布日志中的日期显示，并更新 pnpm 版本 | Fixed CI workflows: restored release dates in changelog and updated pnpm version.


## [1.2.2] - 2026-05-07

- 重构同步机制：将手动与边栏触发统一由 `SyncExecutorService` 管理，并增加并发保护防止重复触发 (Refactor sync mechanism: funnel manual/ribbon triggers through `SyncExecutorService` and add single-flight guard)
- 修复了无法选择和复制消息文本的问题 (#128) (Fix: allow selecting and copying message text (#128))
- 在聊天服务及相关类型中增加对交错消息字段的支持 (Feat: add interleaved message field support in chat service and related types)
- 重构路径访问逻辑：常规路径使用 Vault API，隐藏路径使用 Adapter API (Refactor: use Vault API for regular paths and Adapter API for hidden paths)


## [1.2.1] - 2026-04-29

- 修复未选择会话时的默认模型应用问题 | Fixed default model application for empty unselected sessions.
- 修复对话模型显示名称记录问题，并确保任务运行使用模型 ID | Fixed chat model display name recording and ensured model IDs are used for task runs.
- 修复用户配置目录过滤规则失效的问题 (#123) | Fixed an issue where user configuration directory filter rules were not being respected (#123).
- 重构 AI 配置为基于记录的结构并支持预设功能 | Refactored AI configuration to a record-based structure with support for presets.
- 新增聊天框功能区 (Ribbon) | Added a new ribbon interface for the chatbox.


## [1.2.0] - 2026-04-28

- 新增 AI 助手主流程与 Agent loop，支持多轮任务执行、会话管理、任务状态展示，以及消息删除、重新生成、召回与复制等交互。 / Added the core AI assistant flow and Agent loop, including multi-step task execution, session management, task status views, and message actions such as delete, regenerate, recall, and copy.
- 新增 AI Provider 配置与管理能力，完善模型与提供商设置结构、必填/选填提示、校验与错误处理，并加入权限确认弹窗与可逆操作保护。 / Added AI provider configuration and management, with reworked model/provider settings, required or optional field indicators, stronger validation and error handling, plus a permission modal and safeguards for reversible operations.
- 新增 Vault Bash 执行环境与相关工具增强，改进 Bash 输出处理、文本内容展示，以及 `collectTreeItems` 的深度和数量限制支持。 / Added a Vault Bash execution environment and improved related tools, including better Bash output handling, clearer text rendering, and support for depth and limit parameters in `collectTreeItems`.
- 新增配置目录同步规则与设置，允许更细致地控制 config 目录同步行为，并补充跨平台适配与基于 Adapter API 的文件系统重构。 / Added config directory sync rules and settings for finer control over config synchronization, along with cross-platform fixes and filesystem refactoring based on the Adapter API.
- 优化聊天与命令界面体验，加入可拖拽输入区、命令按钮图标、聊天消息卡片与历史任务面板，提升 AI 交互可用性。 / Improved the chat and command UI with a resizable input pane, command button icons, chat message cards, and session task panels for a better AI experience.
- 改进同步冲突处理与文件操作能力，引入 DiffMatchPatchOrSkip 策略，并增强本地 Vault 文件操作与搜索路径过滤等底层支持。 / Improved conflict resolution and file operations with the new DiffMatchPatchOrSkip strategy, alongside stronger local vault handling and search path filtering support.

## [1.1.3] - 2026-02-14

- 优化了设置访问的稳定性和错误处理。
- 优化账户同步流程：在同步前增加配置校验，引导用户前往设置页面。
- Improved stability and error handling for settings access.
- Enhanced account sync workflow: Added configuration validation before sync and guided users to settings page.


## [1.1.2] - 2026-02-11

- **新增对 traverseWebDAV 缓存清理的支持**
- **Added support for clearing the traverseWebDAV cache**


## [1.1.1] - 2026-02-10

- 修复：增强了 HTML 实体解码支持，提升了对特殊字符的处理能力。
- Fix: Enhanced HTML entity decoding support, improving special character handling.


## [1.1.0] - 2026-02-05

### 新增功能 / Features
- 新增可恢复的 WebDAV 遍历功能，支持大规模目录树的高效扫描。
- 新增失败任务弹窗，集中展示同步错误信息。
- 新增同步准备事件，提供更细致的同步状态反馈。
- 新增删除确认设置，允许在自动同步时控制是否显示删除确认。
- 新增显示相对时间功能，改善时间显示的可读性。
- 新增更多任务图标，丰富任务类型的视觉反馈。
- 新增文件跳过原因显示（文件大小、被忽略项等），提升同步透明度。
- Added resumable WebDAV traversal for efficient large directory tree scanning.
- Added failed tasks modal to centralize sync error information display.
- Added sync preparing event for more detailed sync status feedback.
- Added delete confirmation setting to control confirmation display during auto-sync.
- Added relative time display for improved time readability.
- Added more task icons to enrich visual feedback for task types.
- Added skip reason display (file size, ignored items, etc.) to improve sync transparency.

### 修复 / Fixes
- 修复同步进度弹窗按钮未定义的问题。
- 修复 FilterEditorModal 描述显示问题。
- 修复文件大小限制判断逻辑。
- 修复 traverseWebDAVKV 异步等待问题。
- 修复 delta 增量获取不完整的问题，确保持续检索直到无更多可用数据。
- 修复节点键值的标准化问题。
- 修复取消检测在确认前的问题。
- 修复可恢复遍历的返回值。
- 修复远程目录创建前的文件名有效性检查。
- Fixed undefined button reference in SyncProgressModal.
- Fixed FilterEditorModal description display issue.
- Fixed file size limit logic.
- Fixed traverseWebDAVKV async await issue.
- Fixed incomplete delta retrieval, ensuring continuous retrieval until no more data is available.
- Fixed node key normalization issue.
- Fixed cancel detection before confirmation.
- Fixed resumable traverse return value.
- Fixed filename validity check before remote directory creation.

### 重构与优化 / Refactoring & Improvements
- 重构并增强 glob 匹配逻辑，改进路径标准化。
- 重构 delta 应用逻辑，新增 applyDeltasToStats 工具函数。
- 移除 delta 缓存键值存储，简化架构。
- 改用 Vault API 进行文件操作，提升稳定性。
- 将语言设置从 Obsidian API 获取改为插件设置中配置。
- Refactored and enhanced glob matching logic with improved path normalization.
- Refactored delta application logic and added applyDeltasToStats utility.
- Removed delta cache key-value storage to simplify architecture.
- Switched to Vault API for file operations to improve stability.
- Changed language setting from Obsidian API to plugin settings configuration.


## [1.0.0] - 2025-12-29

- 功能: 分块执行同步任务并新增批量远端操作（批量建目录、递归删除）、覆盖推送与跳过冲突，显著提升大批量同步效率。/ Feature: Execute sync jobs in chunks with new batch remote operations (bulk mkdir, recursive delete), overwrite push, and conflict skipping to speed up large syncs.
- 功能: 扩展 glob 规则和路径判定（Mergeable、Markdown、二进制文件），自动排除 configDir，并支持禁用间隔自动同步，增强策略可控性。/ Feature: Extended glob rules and path detection (mergeable, markdown, binary), auto-exclusion of configDir, and ability to disable interval auto sync for finer control.
- 功能: 新增删除确认弹窗、将同步日志保存到 Vault，并在同步结束时显示 Close 状态，整体提升可用性与反馈。/ Feature: Added delete confirmation modal, saving sync logs to the vault, and showing Close instead of Hidden after sync to improve UX and feedback.
- 修复: 保护忽略文件不被远端删除、修复缓存服务、记录跳过、进度上报与任务分块等问题，保证同步稳定性。/ Fix: Safeguarded ignored files from remote deletion and fixed cache service, record skipping, progress reporting, and chunked task handling to keep sync stable.
- 优化: 使用 `fflate` 压缩缓存、以 SWC 支持 ES5、改进 ArrayBuffer 转换与时长 clamping，提供更快更兼容的运行体验。/ Improvement: Switched to `fflate` caching, compile with SWC for ES5 support, and improved ArrayBuffer conversion plus duration clamping for faster, more compatible runtime.

## [0.8.5] - 2025-12-02

- 功能: 允许跳过初始同步确认。/ Feature: Allow skipping initial sync confirmation.
- 修复: 移除无用的卸载服务进程。/ Fix: Remove useless unload service process.
- 优化: 优化记录更新的防抖性能。/ Refactor: Debounce record updates for performance.


## [0.8.4] - 2025-08-06

* **改进:**  实现了可配置的自动同步间隔。
* **修复:**  删除了孤立的记录。
* **内部优化:**  重构了同步决策架构，并添加了全面的 glob 匹配测试；对 `SyncRecord` 类进行了解耦和重构，提升了代码可维护性；改进了 `StatModel` 的类型安全性和修复了相关的类型问题；使用了 `path-browserify` 提升兼容性。
* **Improvements:** Implemented configurable auto-sync interval.
* **Fixes:** Removed orphaned record.
* **Internal Improvements:** Refactored sync decision architecture and added comprehensive glob matching tests; Decoupled and refactored the `SyncRecord` class for improved maintainability; Improved `StatModel` type safety and fixed related type issues; Used `path-browserify` for better compatibility.


## [0.8.3] - 2025-07-21

* 优化二进制文件检测：通过扩展名检查优化了二进制文件的检测。
* Optimized binary file detection: Improved binary file detection with extension checking.


## [0.8.2] - 2025-06-26

* **改进:** 提升了文件处理的稳定性，修复了 `PullTask` 执行方法中的错误。
* **改进:**  改进了 `deepStringify` 函数的错误处理，使其能够更好地处理 `Error` 对象。
* **Improvements:** Improved file handling stability, fixing errors in the `PullTask` execution method.
* **Improvements:** Improved error handling in the `deepStringify` function to better manage `Error` objects.


## [0.8.1] - 2025-06-25

* **改进与修复:**
    * 更新了文件检索方法，提高了效率和稳定性。
    * 优化了文件夹创建逻辑，减少了潜在错误。
    * 增强了语言获取方法的健壮性，避免了潜在的运行时错误。
* **Improvements and Fixes:**
    * Updated file retrieval method for improved efficiency and stability.
    * Improved folder creation logic to reduce potential errors.
    * Enhanced robustness of language retrieval method to prevent potential runtime errors.


## [0.8.0] - 2025-06-23

* **改进:**
    * 优化同步流程，避免同步进度条被意外清空。
    * 修复开始同步指令逻辑，使其更可靠。
    * 统一英文翻译大小写格式，提升用户体验。
    * 同步数据库时显示进度条，提升用户感知。
* **底层优化:**
    * 使用 Vault API 重构部分代码，提升效率和稳定性。
    * 使用 `Setting` 组件替换 `h2` 元素，统一设置界面样式。
    * 移除未使用的代码，精简代码库。
    * 使用 `window.clearTimeout` 和 `window.setTimeout` 优化计时器管理。
* **Improvements:**
    * Optimized sync process to prevent unexpected clearing of the progress bar.
    * Fixed the logic of the start sync command for better reliability.
    * Unified capitalization in English translations for improved user experience.
    * Added a progress bar during database synchronization for better user feedback.
* **Under the hood:**
    * Refactored parts of the code using the Vault API for improved efficiency and stability.
    * Replaced `h2` elements with the `Setting` component for consistent settings interface styling.
    * Removed unused code to streamline the codebase.
    * Optimized timer management using `window.clearTimeout` and `window.setTimeout`.


## [0.7.0] - 2025-05-14

*   **特性**
    *   增强智能合并策略，提升冲突解决效率。
    *   新增启动后自动同步选项，允许配置同步延迟。
*   **修复**
    *   为 `updateMtimeInRecord` 方法增加错误处理，提高稳定性。
    *   兼容 1.8.x 及更早版本。
---
*   **Features**
    *   Enhanced intelligent merge strategy for more efficient conflict resolution.
    *   Added an option for automatic synchronization after startup, with configurable delay.
*   **Bug Fixes**
    *   Improved stability of the `updateMtimeInRecord` method by adding error handling.
    *   Ensured compatibility with versions 1.8.x and earlier.

## [0.6.1] - 2025-05-13

*   改进 Glob 匹配逻辑和性能 (重构文件系统结构)
*   Improve glob matching logic and performance (Refactored filesystem structure)

## [0.6.0] - 2025-05-09

*   **新功能**
    *   解码文件路径中的 HTML Entity 编码
    *   添加文件名错误任务，处理不支持的特殊字符
    *   自动同步时不显示通知
    *   添加过滤规则设置，支持包含和排除规则

*   **Features**
    *   Decode HTML entities in file paths
    *   Add task for filename errors to handle unsupported special characters
    *   Suppress notifications during automatic synchronization
    *   Add filter rule settings with support for include and exclude rules

## [0.5.1] - 2025-04-30

* 修复：修复了 NutstorePlugin 类型不存在 'logs' 属性的问题。
* Fixed: Resolved an issue where the 'logs' property was missing from the NutstorePlugin type.

* **功能改进:**
    * 实现了实时同步服务，并添加了相应的设置选项。
    * 添加了 BaseSyncDecision 抽象类以支持同步决策逻辑。
* **错误修复:**
    * 更新了过滤器描述，移除了关于 globstar 的描述。
    * 修复了生成的正则表达式标志，移除了默认的全局标志。
    * 将 configDir 添加到过滤器规则中。
* **Features:**
    * Implemented a real-time synchronization service and added corresponding settings.
    * Added a BaseSyncDecision abstract class to support synchronization decision logic.
* **Bug Fixes:**
    * Updated the filter description, removing the description about globstar.
    * Fixed the generated regular expression flags, removing the default global flag.
    * Added configDir to the filter rules.


## [0.4.2] - 2025-04-28

* 修复：优化实时保存同步记录功能，避免同步大量文件中断后需要重新读写。
* 修复：处理空目录或根目录情况。
* 修复：改进了 WebDAV 连接检查功能，现在可以处理 503 错误并提供相应的通知。
* Fixed: Optimized real-time saving of sync records to prevent rereading and rewriting after interruptions during large file synchronizations.
* Fixed: Handled cases with empty or root directories.
* Fixed: Improved WebDAV connection check to handle 503 errors and provide corresponding notifications.


## [0.4.1] - 2025-04-27

* 修复了首次同步时本地数据会覆盖远程数据的问题，现在会进行合并。
* Fixed an issue where local data would overwrite remote data during the initial synchronization. Now, the data will be merged.


## [0.4.0] - 2025-04-25

* 可以配置跳过大文件，避免 OOM；同步进度窗口可以取消同步和隐藏窗口；可选择性清除缓存。
* 串行保存 blob 数据，日志持久化。
* Configure skip large files to avoid OOM; The sync progress window can cancel sync and hide the window; Selectable cache clearing modal.
* Serialize blob saving; Logs are now persistent.


## [0.3.2] - 2025-04-23

* 恢复同步记录后显示同步完成提示。
* 完善了同步记录功能，自动补充缺失文件夹的同步记录。
* 新增内存文件系统。
* 新增同步完成标记功能。
* 新增同步进度弹窗。
* 新增同步和终止命令。
* 优化了同步机制，包括可中断的 503 重试机制和睡眠函数，修复了大量任务并发读取文件时闪退的问题。
* Synchronization complete message is now displayed after synchronization records are restored.
* Enhanced synchronization record functionality by automatically adding missing folder records.
* Implemented an in-memory file system (memfs).
* Added a synchronization completion marker.
* Added a synchronization progress popup.
* Added commands for starting and stopping synchronization.
* Improved synchronization mechanism with interruptible 503 retry and sleep functions, fixing the crash issue when concurrently reading files with a large number of tasks.


## [0.3.1] - 2025-04-21

* 修复：
    * 仅导出当前 vault 的缓存
    * 修复 delta 响应中的类型解析错误
* 功能：
    * 使用标准远程路径处理选择的远程路径，确保路径一致性
    * 添加空操作任务以优化任务执行流程
    * 添加松散同步模式，跳过同名且大小相同的文件
* Bug fixes:
    * Only export the cache of the current vault.
    * Fixed a type parsing error in delta responses.
* Features:
    * Use standardized remote paths to ensure path consistency.
    * Added a no-op task to optimize task execution flow.
    * Added a loose synchronization mode to skip files with the same name and size.


## [0.3.0] - 2025-04-18

* **功能改进:**
    * 实现了 Indexed DB 缓存数据的导入导出功能，并支持保存到坚果云盘。
    * 使用图标代替了选择文件夹的文本。
    * 添加了日志界面。
* **问题修复:**
    * 修复了 stringify 导致的错误。
* **其他改进:**
    * 为生产模式添加了日志记录功能。
    * 将设置模块重构为类。
* **Features:**
    * Implemented import and export of Indexed DB cache data, with support for saving to Nutstore Cloud.
    * Replaced folder selection text with an icon.
    * Added a log interface.
* **Bug Fixes:**
    * Fixed an error caused by stringify.
* **Other Improvements:**
    * Added logging functionality for production mode.
    * Refactored the settings module as a class.


## [0.2.3] - 2025-04-14

* 修复相对路径处理逻辑
* 为过滤器添加 flag

* fix relative path bug
* allow config flag for filter


## [0.2.2] - 2025-04-10

*   修复了部分旧环境下的兼容性问题 (通过 polyfill 数组方法)。
*   修复了导致移动端无法同步的问题。

*   Fixed compatibility issues in some older environments (by polyfilling array methods).
*   Fixed an issue preventing synchronization on mobile devices.


## [0.2.1] - 2025-04-10

*   修正了相对路径的处理。

*   Corrected handling of relative paths. 

## [0.2.0] - 2025-04-09

*   简化了登录流程。
*   增加了自定义过滤功能。
*   支持自定义请求 URL。
*   增加了当同步任务过多时建议使用客户端的提示信息。
*   修复了 iOS 设备上无法通过浏览器进行 SSO 登录的问题。
*   修复了数值可能以科学记数法 (eNotation) 显示的问题。
*   更新了冲突解决策略的描述，增加了备份建议。
*   调整了差异匹配阈值。
*   对路径进行了编码以改善处理。

*   Simplified the login process.
*   Added custom filtering capabilities.
*   Added support for custom request URLs.
*   Added a prompt suggesting client use for numerous sync tasks.
*   Fixed an issue preventing SSO login via browser on iOS devices.
*   Fixed an issue where numbers might display in scientific notation (eNotation).
*   Updated conflict resolution strategy descriptions to include a backup recommendation.
*   Adjusted the match threshold for diffs.
*   Encoded paths for improved handling.

## [0.1.0] - 2025-04-03

*   为冲突解决策略描述添加了备份建议。
*   改进了手动登录帮助链接的结构。
*   禁用了数字显示的科学计数法 (eNotation)。
*   更新了单点登录 (SSO) 组件 (使用 `@nutstore/sso-js`)。

*   Added backup recommendation to conflict resolution strategy descriptions.
*   Improved the structure of the manual login help link.
*   Disabled scientific notation (eNotation) for number display.
*   Updated the Single Sign-On (SSO) component (using `@nutstore/sso-js`).

## [0.0.7] - 2025-03-28

*   新增：执行同步任务前增加确认步骤，通过包含说明文字的新弹窗进行确认。
*   新增：添加 `confirmBeforeSync` 设置项，用于控制是否在同步前进行确认。
*   改进：文件列表（FileList）现在可以同时显示文件和文件夹。
*   改进：为远程目录创建过程中遇到的错误添加了通知提示。
*   优化：优化了同步流程（包括远程目录存在性检查和记录清理）。

*   Added a confirmation step before executing sync tasks, shown in a new modal with instructions.
*   Added a `confirmBeforeSync` setting to control the sync confirmation behavior.
*   Updated FileList to display both files and folders.
*   Added notifications for errors during remote directory creation.
*   Optimized the synchronization process (includes remote directory checks and record cleanup).

## [0.0.6] - 2025-03-25

*   提高了获取目录内容时的可靠性，增加了 API 速率限制和针对临时服务器错误 (503) 的自动重试机制。
*   Improved reliability when fetching directory contents by adding API rate limiting and automatic retries for temporary server errors (503).

## [0.0.5] - 2025-03-21

*   修复：创建新文件夹后自动刷新列表。
*   功能：更新了坚果云单点登录（SSO）支持。

*   Fix: Refresh list automatically after creating a new folder.
*   Feature: Updated Nutstore Single Sign-On (SSO) support.

## [0.0.4] - 2025-03-13

*   更新了单点登录 (SSO) 功能。
*   Updated Single Sign-On (SSO) functionality.

## [0.0.3] - 2025-03-13

*   **同步核心与进度**
    *   新增 同步状态管理、进度百分比显示、完成状态（含失败计数）和同步按钮视觉反馈。
    *   新增 同步取消/停止功能。
    *   新增 SSO（单点登录）用户界面。
    *   新增 同步确认对话框及风险提示。
    *   新增 在本地创建文件夹时，在远端也创建对应文件夹。
    *   新增 同步任务失败时的本地化错误信息。
    *   新增 对二进制文件进行哈希比较。
    *   新增 针对 503 错误的重试机制。
    *   优化 远程基础目录 (`remoteBaseDir`) 回退使用仓库名称。
    *   优化 调整了 API 请求频率限制以提高稳定性。
    *   修复 同步动画旋转方向错误。
    *   修复 从正确的 `remoteBaseDir` 开始遍历文件。
    *   修复 获取目录内容以正确处理服务器基础路径。
*   **冲突处理**
    *   新增 冲突处理策略可选。
    *   新增 冲突标记（支持 Git 风格及自定义），并保留原始内容格式。
    *   新增 跳过空文件冲突。
    *   优化 冲突解决支持可选的本地和远程文件状态信息。
*   **文件处理**
    *   新增 文件属性中包含文件大小。
    *   新增 获取目录内容支持分页。
    *   修复 处理文件系统中的空文件状态。
*   **其他**
    *   新增 插件图标。
    *   新增 中英文文档及同步流程图。
    *   修复 文本自动换行问题。
    *   更新 插件名称。

*   **Sync Core & Progress**
    *   Added sync state management, progress percentage display, completion status (with failed count), and visual feedback for the sync button.
    *   Added sync cancellation/stop functionality.
    *   Added SSO (Single Sign-On) user interface.
    *   Added sync confirmation dialog and risk warning.
    *   Added remote folder creation when a local folder is created.
    *   Added localized error messages for sync task failures.
    *   Added hash comparison for binary files.
    *   Added retry mechanism for 503 errors.
    *   Improved `remoteBaseDir` to use the vault name as a fallback.
    *   Adjusted API rate limiting parameters for better stability.
    *   Fixed sync animation rotation direction.
    *   Fixed walking from the correct `remoteBaseDir`.
    *   Fixed `getDirectoryContents` to handle server base paths correctly.
*   **Conflict Handling**
    *   Added selectable conflict resolution strategies.
    *   Added conflict markers (supporting Git style and customization), preserving original content formatting.
    *   Added skipping of blank file conflicts.
    *   Improved conflict resolution to support optional local and remote file stats.
*   **File Handling**
    *   Added file size to file properties.
    *   Added pagination support for getting directory contents.
    *   Fixed handling of empty file stats in the file system.
*   **Other**
    *   Added plugin icons.
    *   Added English and Chinese documentation, including a sync flowchart.
    *   Fixed automatic word wrapping issues.
    *   Updated plugin name.

## [0.0.2] - 2025-03-07

*   **WebDAV:**
    *   新增 WebDAV 文件浏览器功能。
    *   为 WebDAV 配置添加远程基础目录选择器。
    *   支持通过环境变量配置 WebDAV。
    *   提升 WebDAV 可靠性与性能（改进令牌处理、避免重复创建目录、修复 `nextLink` 解码问题）。
*   **用户界面与体验:**
    *   移除同步模态框（SyncModal）组件。
    *   改进移动端适配。
    *   更新坚果云（Nutstore）设置界面。
    *   统一界面文本的大小写。
*   **其他:**
    *   为中文用户添加了帮助说明。
    *   修复了访问 `configDir` 中配置值的问题。

*   **WebDAV:**
    *   Added a WebDAV file explorer feature.
    *   Added a remote base directory selector for WebDAV configuration.
    *   Enabled WebDAV configuration via environment variables.
    *   Enhanced WebDAV reliability and performance (improved token handling, avoided duplicate mkdir, fixed `nextLink` decoding).
*   **User Interface & Experience:**
    *   Removed the SyncModal component.
    *   Improved mobile adaptability.
    *   Updated the Nutstore Setting Tab UI.
    *   Standardized capitalization in UI text.
*   **Other:**
    *   Added Chinese help documentation (`help` for zh).
    *   Fixed accessing configured value from `configDir`.

## [0.0.1] - 2025-02-26

*   新增 WebDAV 及本地文件同步功能，包括文件和文件夹的遍历、创建、删除（支持递归删除）以及基础的冲突解决机制。
*   改进同步冲突处理：增加解决策略，支持跳过空文件冲突，并在解决后更新记录。
*   增强同步用户体验：
    *   增加同步状态管理、进度百分比显示、加载动画（修复了旋转方向）及完成后的失败任务计数。
    *   增加同步过程中的通知提示和本地化错误信息。
    *   添加取消/停止同步按钮。
    *   优化了同步状态的 UI 显示并添加了图标。
*   引入国际化 (i18n) 支持和语言切换功能。
*   添加 SSO (单点登录) 相关界面（后已隐藏）。
*   优化同步设置：远程目录将回退使用仓库名称。
*   修复了同步中处理服务器基本路径、空文件统计信息等问题。

*   Added basic file synchronization for WebDAV and local vaults, including traversal, creation, deletion (with recursive support), and basic conflict resolution.
*   Improved sync conflict handling: added resolution strategies, support for skipping blank file conflicts, and record updates after resolution.
*   Enhanced sync user experience:
    *   Added sync state management, progress percentage display, loading animation (fixed rotation direction), and failed task count on completion.
    *   Added notifications during sync and localized error messages.
    *   Added a cancel/stop sync button.
    *   Improved the sync status UI and added icons.
*   Introduced internationalization (i18n) support and language switching functionality.
*   Added SSO (Single Sign-On) related UI (later hidden).
*   Improved sync setup: Remote base directory now falls back to using the vault name.
*   Fixed issues related to handling server base paths, empty file stats, etc., during synchronization.
