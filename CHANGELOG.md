# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.3.6] - 2026-12-31

### 修复

- **修复插件热重载后 RPC 路由重复注册导致插件加载失败**：`apply()` 调用 `ctx.webServer.register({...})` 后没有保留返回的注销函数，HMR 重载或同进程重新应用插件时旧路由仍留在宿主 webserver，新实例再次注册 `/dsh-market-gist-autosync/rpc` 就抛 `Error: webserver: duplicate exact route "/dsh-market-gist-autosync/rpc"`，宿主随后报 `1 entry did not activate` / `plugin.failed`。现在把 `register()` 放进 `ctx.effect(() => ctx.webServer.register({...}))`，路由随插件 fiber 销毁自动注销，重载后可正常重新注册。更新 gist 插件自身，或更新其他插件时宿主连带重载 gist 插件，都不再遗留旧路由。
- 仅改路由生命周期绑定，RPC handler、备份/更新/恢复逻辑、备份格式与存储均未改。

### 测试

- 新增 `scripts/itest-route-remount.mjs`：验证首次挂载路由可用、fiber dispose 后路由被移除、重新 import 的新模块实例可再次挂载且无重复路由（4/4）。
- 真实 DSH NEXT `2.0.29-next`（宿主 `0.3.0-rc.3`）隔离测试 profile：0.3.5 上复现 `duplicate exact route` 与 `config reload failed`；换成本修复构建后同一热重载流程成功（模块重新求值、无重复路由/插件失败/配置重载失败）。
- 真实 GitHub Gist 云端端到端：新建私有测试 Gist → 首次备份 → 更新同一 Gist → 回读校验 → 恢复进另一个隔离 profile（6 个文件、keep 合并清单、零 boot error）→ 重启恢复后的 profile → 删除测试 Gist（204/404），32/32 断言通过。
- `tsc --noEmit` 通过；21 个 `itest-*.mjs` 全部 exit 0；`gist-hardening-test.mjs` 18/18。

## [0.3.5] - 2026-12-25

### 变更

- **备份建议卡片的插件清单改用类别 Tab + 固定高度列表**：展开后与恢复弹窗共用同一套 `PluginPanel`（`mode="backup"`），按 全部 / 记下版本 / 改记旧版本 / 不带 / 随 DSH 提供 / 需要留意 六类切换（带数量，只显示有内容的类别，←/→/Home/End 可切换，切 Tab 回顶）；清单固定高度 236px（≤720px 窄屏 `clamp(150px, 26vh, 210px)`），只滚清单本身。备份卡片最宽由 460px 调到 600px，与恢复弹窗同宽。
- **备份口径的徽标与版本**：记下版本 / 改记旧版本（`1.2.0 → 1.0.0`）/ 不带（原版本划线）/ 随 DSH 提供（不显示版本）/ 需要留意（琥珀色，取包里的说明）；备份脚注、主按钮与「展开看看这 N 个插件」文案不变。
- 仅改 `client/client.js` 的界面层，未改宿主逻辑与 RPC；恢复弹窗与主页面状态条行为不变。

### 测试

- `node --check client/client.js` 通过；`node scripts/build.mjs` 通过，`lib/` 产物无变化。
- headless Chrome harness `bk-suggest`：桌面 900×760（视口 882×664）与窄屏（视口 504×684，命中 ≤720px 断点）各 54 PASS / 0 FAIL / 0 errors；恢复弹窗与状态条回归 dlg-suggest / dlg-working / dlg-done / dlg-failed / dlg-cancelled / strip-all 全部 0 FAIL。

## [0.3.4] - 2026-12-25

### 新增

- **恢复流程收进单个弹窗**：`RestoreDialog` 在原地切换建议 / 已取消 / 进行中 / 已完成 / 未完成五种状态。上方显示阶段标题、已用时间、进度条（安装阶段按 `N/M` 确定进度，其余为不确定进度）与阶段流程条，下方是插件清单；完成态直接在弹窗里提示「需要重启 DSH 才会生效」，不再另弹重启窗口。
- **主页面恢复状态条**：`RestoreStatusStrip` 只占一行，显示状态与 `N/M · 已用 …`（完成后是用时与摘要），未完成时底部带进度轨；右侧「查看详情 ›」可重开恢复弹窗。刷新页面后仍能接回宿主保存的进度。
- **恢复清单类别 Tab 与固定高度**：`PluginPanel` 按 全部 / 原样恢复 / 换版本 / 先跳过 / 随 DSH 提供 / 需要留意 / 其他 分类（只显示有内容的类别，带数量，支持 ←/→/Home/End），清单固定高度 `clamp(180px, 32vh, 260px)`（弹窗内约 236px），只滚清单本身；切 Tab 或类别变化时回顶，仅状态更新保留滚动位置。恢复开始后每项显示自己的状态（待处理 / 安装中 / 已恢复 / 失败 / 已跳过 / 已存在 / 待核对 / 未执行 / 已装但禁用）。
- **note 三选一移入恢复弹窗**：存在「需要留意」的插件时，在建议态直接提供「装好但先禁用」（默认）/「先跳过不装」/「照原样启用」；切换后重新取计划，期间选项与主按钮锁住并提示正在重新核对。

### 变更

- **失败态细分文案**：恢复失败留在弹窗内、不弹 toast，按 `restore_in_progress` / `client_network` / 已回滚 / 未写入任何文件 / 未回滚区分说明；未装数量计入结果。
- **无障碍与键盘**：模态锁背景滚动、焦点移入并在弹窗内循环；Esc 在建议态等同取消，已取消后再按 Esc 收起，进行中不关窗，关闭后焦点还给触发按钮；日志按钮带 `aria-expanded` / `aria-controls`，stderr 自动滚底；阶段变化用 `role="status"` 播报。
- 移除旧的 `RestoreProgressCard` 与 `RestartDialog`；备份端继续使用 `AdvisorCard` 的展开式明细。

### 测试

- 视觉 harness 30 份新鲜输出 515 PASS / 0 FAIL（17 张截图，覆盖五种状态、Tab、固定高度与滚动、长文案等）。
- 真机 DSH NEXT 复验：建议态 Tab 全部 30 / 原样恢复 16 / 随 DSH 提供 8 / 需要留意 6，note 默认选中「装好但先禁用」，清单 `clientHeight 236` / `scrollHeight 2008`，`window.scrollY` 保持 0，Esc 进入已取消态，收起无残留；未点确认、未改真实 profile。
- `node scripts/build.mjs` 通过；20 个 `itest-*.mjs` 全部通过；清掉 `DSH_GITHUB_TOKEN` 后 `smoke-apply.mjs` 通过；独立 review 通过（仅备份卡里旧的恢复死分支留待后续清理）。

## [0.3.3] - 2026-12-24

### 新增

- **note（需要留意）插件恢复改为三选一**：恢复卡片对需要留意的插件提供「先跳过不装」「装好但先禁用（默认，最保守）」「照原样启用」三种处理，默认装好但不启用。选择进入 `restorePlanFingerprint`（新增 `notePolicy` 字段），改了选择后旧计划不再被接受，卡片上的选择和实际执行的计划一致。
- **`src/plugin-disable.ts`（新）**：装完后按安装包的 `dsh.bundle.patch` 取 row id（与 dsh-plugin-manager 的 `declaredRows` 同款：`composeEntries` / `flatten`，只保留 `id`、`name` 为字符串且 `group !== true` 的行），再用 YAML 文档 API 往 profile 的 `cordis.patch.yml` 写官方同形的纯开关行 `{ id, disabled: true }`；已有同 id 的纯开关行只把 `disabled` 置 `true`，重复执行不叠加。取不到 row id、包没有 `dsh.bundle`、或命中管理类 bundle（`PROTECTED_PLUGINS` / management-required）时不硬写，降级为只从 `dsh.profile.bundles` 移除并保留依赖，在恢复结果里逐个说明原因。
- **恢复进度带逐插件清单**：`RestoreProgressEvent` 新增 `planned` 阶段下发插件列表与类别，安装阶段逐项更新状态；`RestoreSummary` 新增 `disabled` 计数。
- 新增导出 `DEFAULT_NOTE_POLICY`、`isNotePolicy`、`bundleRowIds`、`disableNotePlugins` 与 `NotePolicy` / `DisableOutcome` / `DisableOptions` 类型；`resolvePackageDir`（`src/analyze.ts`）改为导出供复用。

### 变更

- **恢复卡片 UX**：恢复进度区拆成「类别 Tab（全部 / 原样恢复 / 换版本 / 先跳过 / 随 DSH 提供 / 需要留意 / 其他，带数量）+ 固定高度的插件清单（`height: clamp(180px, 32vh, 260px)`，只滚清单本身，整张卡片不跟着滚）」，每项显示自己的状态（待装 / 安装中 / 已装好 / 已跳过 / 已装但禁用等）；Tab 支持左右方向键切换。
- `applyRestoreAdvice(files, advice, notePolicy?)`：`notePolicy === 'skip'` 时 note 行按 skip 处理（删依赖 + 从 bundles 移除）；`disable` / `enable` 保留清单，由装完后的禁用步骤或原样启用处理。
- `planRestore` 的 `AdviceOptions.notePolicy` 会回显到 `Advice.notePolicy`；恢复结果文案把「安装但先禁用 N 个（名单）」计入已处理插件，并逐个列出降级或跳过的原因。

### 测试

- 新增 `scripts/itest-note-policy.mjs`（80 项断言）：三选一与计划指纹、row id 提取、纯开关行的写入 / 幂等 / 已有行、降级路径、管理类保护、`applyRestoreAdvice` 各策略。
- 全部 20 个 `itest-*.mjs` 通过；`smoke-apply.mjs` 在清掉 `DSH_GITHUB_TOKEN` 的 shell 里通过（该脚本假设未配置 token）；真实 profile 副本上验证禁用 → 在插件页重新启用可逐字节还原，真实 `~/.dsh/profiles/desktop/cordis.patch.yml` 未被改动。

## [0.3.2] - 2026-12-22

### 新增

- **备份信封给被剥离的本地依赖留档（`stripped` 段）**：`link:` / `file:` 绝对路径依赖在备份端被剥离（0.1.4 起的行为），此前只在备份结果里报一条消息，对端恢复后这些插件直接消失，没有任何地方记得它们存在。现在信封带一个 `stripped` 数组，每项记 `name`（包名）、`spec`（原始依赖写法）、`reason`（剥离原因）和 `bundles`（被连带移除的 bundle 记录）。恢复端读取这个清单。
- **`missing.json`：未恢复插件清单持久化**（`src/missing.ts`，新文件）。恢复时有插件没能来到这台机器，写进 `$DSH_HOME/gist-autosync/missing.json`：来源是信封 `stripped` 段（备份端就剥离了的本地依赖）加上恢复期安装失败的依赖（404 / 网络 / 无兼容版本）。插件随恢复记下原始 spec 和失败原因，跨重启留存。`mergeMissing` 按包名去重，同一插件再失败时只刷新原因，不堆条目。
- **`installMissing` RPC 与「未恢复插件」卡片**：设置页在上传记录下方显示未恢复插件（带原因），逐个「装回」或「一键全部装回」。装回逻辑：查 registry `dist-tags.latest`，按与恢复同一套 host 兼容预检（`hostCompatibility`）判断——latest 适配就装 latest（精确钉版），不适配就找最新显式兼容版本装上并说明「最新版不适配本机 DSH，已选最新兼容版 X」，一个兼容版都没有或包根本不在 registry 上就留在清单里并标明原因（「未发布：registry 里没有这个包」，只能手动发版或拷贝源码）。装回前对 profile 的 `package.json` 做快照，中途出异常恢复原样，失败不落痕；每一项独立，一个失败不挡其余。
- **`getConfig` 捎带 `missing` 字段**，前端展示用；另有只读的 `clearMissing` RPC（单条或全部），对应卡片上的「忽略」。

### 变更

- 恢复安装阶段（`installRestoredDeps`）带出 `pruneDetail`：每个被剔除的依赖记一条失败原因（本地路径不存在 / registry 里找不到 / pnpm 安装失败），取代此前只报名字的 `prunedNames`。这份明细是 `missing.json` 的第二来源。
- `buildBackupEnvelope` 增加可选 `stripped` 参数（备份端传入，只在非空时写入信封）。

### 性能

- `src/semver.ts` 与 `src/advisor.ts` 加解析缓存与判定缓存：`parseCache`（上限 8192）复用版本号解析结果，`compareParsed` 拿缓存里的解析结果直接比较，`verdictCache`（上限 16384）按 (manifest, hostVersion) 记兼容判定，`factsOf` / `sortedPublished` 用 WeakMap 记 manifest 事实与已排序发布列表，已排序视图让 `resolveSpec` / `newestCompatible` 从 O(n) 重排序降为 O(1) 查询。
- 同一份 profile 的基准（详见 `.arena/perf-100x/report.md`）：`newestCompatible` 2.4ms → 0.060ms（约 40 倍），`hostCompatibility` 2.03ms → 0.031ms（约 65 倍），`resolveSpec` 3.4ms → 0.288ms（约 12 倍），`planBackup` 31.8ms → 13.1ms（约 2.4 倍），`planRestore` 20.8ms → 1.4ms（约 15 倍）。差异测试 4600 项判定结果与旧实现零不符。

### 测试

- 新增 `scripts/itest-missing.mjs`（16 项断言）：信封 `stripped` 段写入与缺省（`version` 保持 0.2，旧信封读作空清单）、`missingFromRestore` 双源去重、`missing.json` 读写 / 合并 / 清除轮回、`installMissing` 用注入 fetcher 与 PATH 里假 pnpm 验证三态（已发布且适配装 latest、registry 404 标未发布、网络不通标稍后重试）与空清单短路。
- 全部 19 个 `itest-*.mjs` 脚本、`smoke-apply.mjs`、`gist-hardening-test.mjs` 与 `cross-verify.cjs`（16/16，备份与 dshmarket 双向互恢复）通过。
- 实机验证：隔离 DSH home 下 web profile 与 test profile（34 个插件的真实清单）分别起 `dsh web`，验证 `getConfig` 捎带 `missing`、信封 `stripped` 段、`installMissing` 真查 npm registry 装回本插件 0.3.1、未发布包标因、`clearMissing` 单条与全部、空清单短路。隔离环境验证，真实 `~/.dsh` 未动。

## [0.3.1] - 2026-12-19

### 性能

- `src/semver.ts` 与 `src/advisor.ts` 加解析缓存与判定缓存：`parseCache`（上限 8192）复用版本号解析结果，`compareParsed` 拿缓存里的解析结果直接比较，`verdictCache`（上限 16384）按 (manifest, hostVersion) 记兼容判定，`factsOf` / `sortedPublished` 用 WeakMap 记 manifest 事实与已排序发布列表，已排序视图让 `resolveSpec` / `newestCompatible` 从 O(n) 重排序降为 O(1) 查询。
- 同一份 profile 的基准（详见 `.arena/perf-100x/report.md`）：`newestCompatible` 2.4ms → 0.060ms（约 40 倍），`hostCompatibility` 2.03ms → 0.031ms（约 65 倍），`resolveSpec` 3.4ms → 0.288ms（约 12 倍），`planBackup` 31.8ms → 13.1ms（约 2.4 倍），`planRestore` 20.8ms → 1.4ms（约 15 倍）。差异测试 4600 项判定结果与旧实现零不符。

## [0.3.0] - 2026-12-19

### 新增

- **版本建议：备份与恢复共用一套规则，以当前正在运行的 DSH 版本为目标挑插件版本**（`src/advisor.ts` + `src/semver.ts`）。判定照市场的读法：`engines.dsh`（顶层优先，其次 `dsh.engines.dsh`）一票决定，否则所有 `@deepseek-ai/dsh*` peer / 依赖全部满足才算适配；只有「显式适配」才会被替换，「没说明」永远不会导致插件被换掉或剔除。semver 代码抄自 `dsh-market/src/check.ts`，与市场对范围、预发布、caret/tilde 上界的判断一致（peer 不取市场的隐式上延）。
- **备份按建议改记版本**（只在备份副本里改，本机 `node_modules` 与 profile 的 `package.json` 不动）：
  - 本机已装且适配的，备份记下当前安装的确切版本（换台机器照着装，不漂移）；仅限普通仓库版本范围，`npm:` 别名 / `github:` / `git+…` / 本地路径照原样保留并标注，不改成裸版本号；
  - 本机已装但不适配的，改记声明适配当前 DSH 的最新已发布版本；一个都没有就这份备份先不带它（依赖与 `bundles` 一并去掉）；
  - 没说明适配范围或读不到本机安装的，原样保留范围并标注；连不上 npm 官方源时没查到的照原样，状态标为离线，其余照常给建议。
  - 定时备份静默按建议处理；手动备份先出建议卡确认。
- **DSH 自带的插件不算可换版本**：在 `dependencies` 里没有版本号的宿主自带插件，建议项标 `host: true`，明细里单列「随 DSH 提供」：不记版本、不安装，也不计入「几个插件能恢复 / 几个要记版本」的数量。整份清单只有宿主插件时，备份与恢复都只说「随 DSH 提供」并只处理配置文件，不再说「记下版本」或「恢复 N 个插件」。
- **恢复按建议选版本**：先解析备份里的依赖写法（`^`、`~`、精确版本、dist-tag）实际会装的版本，再分情况处理。适配的原样恢复；不适配的换成最新显式兼容版本（写精确依赖），一个都没有就从备份副本的依赖与 `bundles` 跳过（本机原来已装的同名插件不会被卸载）；没说明的原样并标注；不是仓库版本号、找不到、认不出 DSH 版本或连不上仓库的不猜，照原样恢复（离线时整条建议不给替换项，要用户确认）。
- **「换成旧版本」会真的落到已装插件上**：`installRestoredDeps` 新增 `repin` 参数；建议里标为 `switch` 的依赖即使 `node_modules` 里已有别的版本，也会被 pnpm 换成钉住的版本（快路径 `pnpm install`；慢路径 `pnpm add … --save-exact` 不让 pin 被改回 `^` 范围）。未被建议换版本的已装插件照旧不动。`doRestore` 从建议里挑出 `switch` 名单交给安装阶段。
- **设置页新 UI（纸 · 墨 · 朱）**：整页换成纸面主题，浅色 / 深色跟随系统或页面，根标题和印章用宋体、版本号等宽、朱砂主按钮，微动效并尊重 `prefers-reduced-motion`。点「立即备份」或「恢复」不再往表单下塞卡片，而是盖一张浮动建议弹窗（固定遮罩、最宽 460px）：一句结论 + 主按钮 + 取消；「展开看看这 N 个插件」才看逐插件分组明细（换成旧版本：旧版本划线，旁边给朱砂色新版本；先跳过；原样恢复；需要留意：琥珀色标注）；进行中主按钮禁用并显示「正在备份… / 正在恢复…」；完成盖章「已备份 / 已恢复」，取消盖灰章「已取消」并写明没有任何上传或改动，可「重新看看」或「收起」。取消恢复不再用 `window.confirm`，改由弹窗的「取消」承担。
- **建议弹窗的排版与交互**：标题/正文改用 13px 级的无衬线正文体系（结论 15px 半粗、明细 13/12px、按钮 13px 高与插件按钮一致），不再用海报式大标题；弹窗打开锁背景滚动、焦点移入、Tab / Shift+Tab 循环、关闭时焦点还给触发按钮（按钮查询期间会先变禁用，所以记点击那一刻的元素）；Esc 等于取消或收起，进行中按 Esc 被弹窗吃掉；恢复成功的重启提示合并进完成态，点击「知道了」或 Esc 一次收起并清掉重启记录，不再出现上下两层弹窗。
- **RPC**：新增只读 `planBackup` 返回 `{ok, advice, planId, expiresAt}`，`planRestore`（`gist`）返回 `{ok, gistId, advice, planId, expiresAt}`（与真正恢复同一套 token / 解析 / 下载 / 严格校验 / `.npmrc` 拒收门禁，不写任何文件）；`backupNow` 与 `restore` 新增可选 `compat: true`，不传即旧行为；配合 `compat: true` 还可传 `planId`，确认的就是界面上看到的那一份建议（见下方「加固」）。`lib/index.js` 新导出 `planRestoreFromGist`、`planBackupNow`、`planBackup`、`planRestore`、`applyBackupAdvice`、`applyRestoreAdvice`、`PACKUMENT_NOT_FOUND`、`pendingPlans`、`PlanStore`、`backupPlanFingerprint`、`restorePlanFingerprint`、`manifestFacts`、`hostCompatibility`、`createNpmFetcher`、`publishedVersions`、`resolveSpec`、`newestCompatible`、`detectHostVersion`、`DEFAULT_REGISTRY`。

### 加固

- **确认后执行的是用户看到的那一份建议**（`src/plans.ts` + `src/operations.ts`）：以前点「按建议备份 / 恢复」后，后端只凭 `compat` 标志当场重算，等待期间仓库从离线变可达或插件清单被改动，实际处理的可能不是卡片上写的那份。现在 `planBackup` / `planRestore` 把算好的建议放进内存里的待确认表并返回 `planId`；`backupNow` / `restore` 凭 `planId` 取回原建议并核对指纹（备份：宿主版本 + 当前 `package.json`；恢复：宿主版本 + 原始 Gist 内容），核对通过才执行，且一张建议只能用一次。有效期 5 分钟、最多同时保留 16 张、进程重启即清空（没有卡片在屏幕上时不需要兑现旧建议）。过期、已用、模式不符或指纹变了都返回 `code: "plan_stale"`，不写文件也不上传。
- **建议作废时自动重核，不把报错甩给用户**：真实设置页收到 `plan_stale` 后清掉进行中/完成态与旧的恢复进度，提示「情况有变化，请再看一眼」，立即重新请求建议并让用户重新确认；第二次确认携带新的 `planId`。备份不再误报成功，恢复不会留下进度卡或重启提示。
- **仓库明确没有（404）与连不上分开**：`fetchPackument` 对 HTTP 404 返回 `PACKUMENT_NOT_FOUND`，其他失败（断网、超时、5xx 等）仍返回 `null`。备份时已装但不适配、仓库又明确查不到的插件标「仓库里找不到（可能没公开或还没发布）」并先不带，其余照常；恢复时只标注「仓库里找不到」并保留原样尝试安装，不再让一个私有/未发布插件把整张恢复卡变成离线。混合情况下，已经确定的 404 结论保留，只有没查成的才标「未核对」。离线或未应用建议时，完成文案只说「备份按原样恢复」，不再声称处理了多少插件。
- **确认请求传递 `planId`**：真实前端在 `planBackup` / `planRestore` 回包后记住 `planId`，`backupNow` / `restore` 携带它；不传时后端保持旧行为按当前情况现算（定时备份走这条路径）。

### 测试

- 新增 `scripts/itest-advisor.mjs`（115 项断言：含宿主自带插件的单独计数、全宿主清单文案与不改写清单，以及 404 与离线的区分、备份剔除与恢复保留、混合情况保留已确定的 404 结论）、`scripts/itest-plans.mjs`（34 项断言：取回原建议对象、一次性、模式不符不消耗、指纹变化作废并丢弃、过期清理、容量淘汰、指纹只随相关输入变化）与 `scripts/itest-repin.mjs`（21 项断言，PATH 里放假 pnpm 垫片，验证快慢两条安装路径都会把已装副本换成 pin 且不改无关插件、不联网）。全量 `scripts/itest-*.mjs`、`gist-hardening-test.mjs`（18/18）与 `build.mjs` 在升级后的开发依赖（`cordis` 4.2.1 / 三个宿主包 0.3.0-rc.4）上通过；`itest-compat.mjs` 因本机未安装 dshmarket 照旧 SKIP；`diff-gists.mjs` 是需要两个 Gist 参数的手动工具。`tsc --noEmit` 零错误。
- `itest-host-compat.mjs` 跟上 0.3 宿主契约：`dsh-host-webserver` 0.3 的命名路由默认需要已登录的 `Peer`，没有 `webserver/authorize` 准入决定时同步返回 503 `authentication unavailable`。夹具注册 `webserver/authorize` 监听并放行一个测试 Peer（真实应用里由连接 / 登录服务提供），插件的 Origin / 方法检查仍照常跑；32 项全过。
- 真实客户端脚本用无头 Chrome + React 18 在测试夹具（mock RPC）里跑过交互 / 布局检查：浅色与深色令牌、桌面 1320 与移动 390 无横向溢出、备份与恢复的完整链路（建议、展开、接受、进行中、完成、收起）与取消后重新看看，离线场景主按钮为「照原样恢复」且 `compat:false`；还检查了弹窗居中与 460px 宽、对话框语义、背景滚动锁、焦点移入与关闭后归还、Tab / Shift+Tab 循环、进行中 Esc 不关窗、已取消后 Esc 收起、恢复完成只有一张弹窗且「知道了」一次清干净。**真实宿主只点过修正前的备份建议卡**：在临时 DSH home 的 `advice-live` profile 里点「立即备份」，宿主当时加载的是早先的构建，卡上把 DSH 自带插件也算进「这 4 个插件都适配……备份会记下它们现在的版本」；由此发现并修了上面的宿主插件计数 / 文案，修正后的构建只重新跑过断言与无头夹具，尚未在实机重开确认。
- 无头夹具另覆盖了 `planId` 透传与 `plan_stale`：备份第一次确认发送 `pb-1`，作废后回到新建议、只重核一次、不显示原始错误、不上传，第二次发送 `pb-2` 才到「已备份」；恢复同理（第一次 `pr-1` 作废，重核后带 `pr-2` 完成），作废后不残留进度文字或重启提示。以上仍是 mock RPC，不代表真实宿主上的网络与安装路径已复验。

### 说明

- **版本与开发依赖基线**：`package.json` 的发布版本从 `0.2.1` 升到 `0.3.0`。对外的 peer / `engines.dsh` 范围保持不动（仍从 `0.2.1-rc.1` 起、支持到 `0.3.x`，不照搬只面向 0.3 的新插件）；`devDependencies` 对齐当前主流插件在用的 0.3 开发栈：`@deepseek-ai/cordis` 4.1.0 升到 4.2.1、`dsh-host-webserver` / `dsh-settings` / `dsh-storage-domain` 0.2.2-rc.1 升到 0.3.0-rc.4、`@deepseek-ai/schemastery` ^3.18.5 升到 ^3.20.1；`@types/node` / `esbuild` / `typescript` / `vite` / `zod` 的现有范围已覆盖当前版本，未改。已重新安装并刷新 `pnpm-lock.yaml`，在 0.3.0-rc.4 宿主契约上重新构建、类型检查与跑全量测试。
- **宿主兼容声明放宽到 `0.3.x`**：三个 DSH 宿主包的 peer 从 `^0.2.1-rc.1` 改为 `>=0.2.1-rc.1 <0.4.0-0`，并声明同范围的顶层 `engines.dsh`（未申请任何版本豁免）。本机 DSH NEXT 2.0.29-next（内置 dsh 0.3.0-rc.3）上经官方插件管理器 link 本地仓库目录后安装成功，插件条目 `enabled: true`、`fiberPhase: active`。后端加载与激活已实机确认；真实设置页只点过修正前构建的「立即备份」出建议卡（只读 `planBackup`，没有确认上传），完整备份 / 恢复流程与修正后的构建尚未在实机验证。
- 检查建议只依据插件 manifest 的声明。旧版 DSH（0.2 线）没有运行时兼容守卫，声明与实际行为不符时仍要等启动后才暴露；恢复后的安装、启动预检与回滚照旧。
- **0.2.x 下限现在有真宿主联调覆盖**：`scripts/itest-host-compat.mjs` 重构为共用套件 `scripts/host-compat-suite.mjs`（0.3 入口）+ 新入口 `scripts/itest-host-compat-0.2.mjs`。0.2 入口钉在 `scripts/host-compat-0.2/` 夹具（`cordis` 4.1.0、`dsh-host-webserver` 0.2.2-rc.1、`dsh-storage` / `dsh-storage-domain` 0.2.2-rc.5，`package-lock.json` 随仓库提交、首次运行按需 `npm ci`，Windows 上经 `cmd.exe /c npm` 调用），并挂**真 storage 栈**（真 `dsh-storage` hub + 顶替 json backend 位置的内存 kv backend + 真 domain 层），断言插件真通过 0.2 domain 层打开 `gist_autosync` 域，且在 backend 预置一条合法记录经 domain `loadAll` + zod 解析后由插件 `getConfig` 返回，闭环证明 open 完整成功且 store 被真实使用，而非 `kv.open` 被调用后静默回落 config.json（35 项全过；预置记录写法源于跨厂商复审指出的断言薄点，openedUnits 只证明 open 被调用，不证明 open 成功）。夹具选 0.2 线最终版 rc.5 而非 rc.1 的原因：0.2 线早期版本传递依赖拉到带 HIGH 告警 GHSA-mrhx-c7xc-m3w5（zod 内存耗尽）的 zod，rc.5 起装 zod 4.6.6，即现在的 0.2.x 宿主实际会装到的组合。同时验证了 0.2 与 0.3 宿主行为差（0.2 无认证准入、命名路由直接 200）。剩余未覆盖：0.2 线 kv backend 是内存替身（真宿主为 json 文件 backend 的持久化语义，以及 `invalidRecords: 'backup-and-skip'` 坏记录路径，夹具表内只有合法记录）；`dsh-settings` 两线均未挂载（插件 `inject` 只有 `webServer`，不依赖它）。
- **已知未修（独立复审发现，尚未实机验证）**：`switch` 降级后若随后回滚，只回滚配置文件，不回滚 `node_modules` 里已换掉的版本；建议规则比宿主安装闸门读得宽（还看 `dsh.engines.dsh` 与 `@deepseek-ai/dsh-*` dependencies），标注「适配」不等于宿主一定放行；建议卡不再承诺恢复前快照已装插件，只有配置文件写入失败或依赖全部装不上且一个都没装成时才回滚文件。

## [0.2.1] - 2026-11-06

这一版加了图标与兼容范围调整，并吸收了 dshmarket 上游的两笔备份/恢复安全修补（`21259c1`、`d915bd1`）。`restore`、`restoreProgress` 的契约与备份格式都没变，0.2.0 的备份与它互认；但含 `.npmrc` 或 pnpmfile 的备份现在会被拒收，见下方「安全修补」。

### 安全修补（吸收自 dshmarket 上游）

- **`*.tmp` 残片不再进备份**（`d915bd1`）：遍历规则从只跳过 `*.bak` 扩为 `/\.(?:bak|tmp)\b/i`，原子写（临时文件 + rename）崩溃后留下的 `context-trim-calibration.json.tmp-30356`、`pnpm-lock.yaml.<hash>.tmp`、`draft.tmp.json` 都不再被打包上传；大小写不敏感，带词边界，`templates.tmpl` 这类正常配置不会被误伤。预览与真正备份走同一条收集路径，看到的数字就是上传的数字。
- **合并恢复不再采纳备份里的安装脚本**（`21259c1`）：`mergeManifests` 合并 `package.json` 时，`scripts`（`preinstall` / `postinstall` 等）只保留本机现有的；本机没有就不写这个字段，备份里的一律不进。依赖仍以备份为准覆盖冲突项，`bundles` 仍取并集。
- **合并恢复不再采纳备份里的构建许可**（`21259c1`）：`pnpm.onlyBuiltDependencies`、`pnpm.allowBuilds`、`pnpm.hooks` 只认本机的；合并时先取备份里除这三个以外的普通 pnpm 设置，再用本机的整块覆盖，本机已有的普通设置也不会丢；结果为空就删掉 `pnpm` 字段，不留下空对象。
- **pnpmfile 在校验阶段被拒绝**（`21259c1`）：`validateBackupStrict` 遇到 `.pnpmfile.cjs` / `.mjs` / `.js` / `.ts`（带不带点、根目录或子目录、大小写变体）直接返回错误并点名文件，说明它会在安装依赖时自动运行、请从 profile 移除后重新备份；`my.pnpmfile.cjs`、`pnpmfile.json` 这类同名近似文件不受影响。
- **Gist 恢复拒收带 `.npmrc` 的备份**（`21259c1`）：新增 `isNpmrcPath`（大小写不敏感，兼容 Windows 反斜杠）与 `remoteRestoreRefusal` 两个纯函数；`doRestore` 在校验通过后、写入任何文件之前调用，备份里只要有一份 `.npmrc`（根目录、子目录或大小写变体）就整份拒绝，返回 `restore_refused`，报错列出全部涉事路径，并说明原因（`.npmrc` 决定 pnpm 从哪个源下载、用哪份凭据）与下一步（从 profile 移除后重新备份，本机需要的下载源或凭据手动配置）。
- **没有照搬的部分**：dshmarket 在合并 pnpm 设置时会丢掉本机的普通键、并在 `skipProtectedPackageManagerFiles` 时跳过 `pnpm-workspace.yaml`；这两点不在本次四条修补范围内，本插件保持原有行为（本机普通 pnpm 键保留，`pnpm-workspace.yaml` 照常写回）。
- **兼容性说明**：导出侧仍与上游遍历规则对齐，隐藏文件 `.npmrc` 与 pnpmfile 照常打进备份，所以 profile 里有这两类文件的机器能备份、但这份备份在 Gist 恢复时会被整份拒收 —— 这是故意的，避免远程备份改写本机的下载源、凭据或安装期可执行代码。结构校验本身仍接受格式正确的 `.npmrc` 条目（与上游 `validatedBackup` 对齐），拒绝发生在 Gist 恢复入口。
- **测试**：新增 `scripts/itest-security-hardening.mjs`（69 项检查：`*.tmp`/`*.bak` 跳过与 `*.tmpl` 不误伤、预览一致、`scripts` 与三类 pnpm 许可键的采纳/保留/删除/普通键合并、依赖与 bundles 回归、11 种 pnpmfile 写法被拒与 5 种近似名放行、`.npmrc` 路径判定与拒收报错三要素、拒收前不落盘）。全量回归 17 个脚本：新增脚本 69/69、其余 13 个 `itest-*.mjs` 与 `gist-hardening-test.mjs`（18/18）全绿，`itest-compat.mjs` 因本机未安装 dshmarket 照旧 SKIP。

### 新增

- **插件图标**：`package.json` 顶层新增 `"icon": "assets/logo.svg"`，并把 `assets/logo.svg` 加进 `files`。DSH ≥ 0.1.7 在「设置 → 插件」里读这个字段作为已安装行的图标；字段缺失、文件没打进 npm 包、超过 256 KB 或扩展名不在白名单里时，那一行显示的是 `meta.error` 而不是退回占位图。图标本身是 64×64 的方形徽标：白描边同步环 + 文档，蓝渐变底，24 px 下仍可辨认。

### 变更

- **peer 范围收敛为 `^0.2.1-rc.1`**：三个宿主包（`dsh-host-webserver` / `dsh-settings` / `dsh-storage-domain`）不再声明 `0.1.5-rc.1`–`0.1.7-rc.2` 那几条老线，只支持 `0.2.1-rc.1` 及之后的 `0.2.x`。宿主的兼容性闸门用 `includePrerelease: true` 判定，所以这一条同样覆盖 `0.2.2-rc.1`。
- **devDependencies 对齐 0.2.2-rc.1**：三个宿主包与 `cordis`（4.1.0）都换成精确版本，回归跑在新宿主上：`tsc --noEmit` 零错误，17 个测试脚本全绿（含用真宿主 + 真 HTTP 的 `itest-host-compat` 与新增的 `itest-security-hardening`）。
- **删除 `dsh.engines.dsh`**：宿主闸门只读**顶层** `engines.dsh`，写在 `dsh` 子块里的这一条从未被读取，属于假约束，去掉以免误导。

- **packageManager 升到 pnpm 12.18.0**：开发与 CI 统一用 pnpm 12。12 会在 `pnpm-lock.yaml` 顶部多写一个 YAML 文档，记录 pnpm 自己的平台包（`packageManagerDependencies` + `@pnpm/exe.*`），项目依赖那段原样不动；全新项目里也是同样的形态，不是文件损坏。`pnpm install --frozen-lockfile`、`tsc --noEmit`、构建与 17 个测试脚本在 12.18.0 下全部通过。

## [0.2.0] - 2026-10-26

这一版是小版本号而不是补丁号：`restoreProgress` 的返回结构从「文本行数组」换成了阶段状态机，属于对 RPC 契约的不兼容变更（`restore` 回包保留 `progressLines` 以兼容旧调用方）。备份格式没有变，与 dshmarket 仍然互认。

### 新增

- **恢复阶段视图**：恢复不再是「一行灰字加干等」。宿主维护一份阶段状态机（读取备份 → 格式校验 → 写入文件 → 依赖比对 → 安装依赖 → 启动自检），每段带状态、耗时与一句明细，`restoreProgress` 返回的是它而不是纯文本行。
- **进度的真实数字**：下载完报字节数、校验完报文件数、写回报个数与跳过项、依赖比对报缺失插件清单；装依赖阶段解析 pnpm 的 `resolved / reused / added` 计数并流式上报，界面显示「已解析 N 个包（新增 M 个）」。
- **`InstallOutcome` 带出 pnpm 报错尾部**（`stderrTail`）：恢复失败时界面能看到真正原因，而不是只有「安装失败」。
- **恢复完成后的重启提示弹窗**：说明「已恢复 N 个文件到 profile「X」，安装 M 个插件，用时 T」，并提示需要重启 DSH 才生效。

### 变更

- `installRestoredDeps` 快路径改用 `--reporter=append-only`，`spawnCmd` 新增可选 `hooks` 参数把 stdout/stderr 按行喂给 `onStderrLine`；计数上报节流 200ms，安装结束那行总是上报。
- 进度条不做百分比：`missing.length` 是插件数、pnpm 的 `resolved` 是包数，混算刻度会乱跳，所以用「不确定进度条 + 具体计数」。
- 完成态与进行态区分：完成后收敛成一行汇总，细节收进「查看详情」，不再与 toast 重复。

### 修复

- 恢复失败时归因到**当时正在运行的那一段**，而不是整张卡片飘红；之后还没开始的阶段保持灰色，不会被误标成已完成。
- 恢复过程中抛异常也会收尾进度状态（否则 `active` 永远为真，409「恢复进行中」再也解不开）。
- 刷新页面后进度自动接回：挂载时查一次 `restoreProgress`，`active` 就继续轮询。
- 同一插件的安装行原地替换，日志框自动滚到底 —— 慢路径恢复 30+ 插件时不再是几十行往下堆。

## [0.1.13] - 2026-10-25

### 变更

- **备份跳过整个隐藏目录，不再按文件挑日志**：遍历 profile 时所有以 `.` 开头的目录都跳过 —— `.plugin-manager`（宿主的 pnpm 安装日志与进程记录）、`.dsh-market` 缓存、`.git` 等。隐藏**文件**（`.env`、`.npmrc`）照旧备份，它们是真正的配置。规则与 dshmarket 1.70.1+ 的 `profileFiles` 完全一致（上游为 issue #972 改成跳过隐藏目录），所以两边产出的备份仍然互认。
- **移除 `includePluginLogs` 开关**：既然隐藏目录整体不收，就没有"要不要带日志"这个选项了，配置项、RPC 入参、UI 开关一并删除。旧 `config.json` 里残留的 `includePluginLogs` 与 `includeLock` 会在读取时丢弃，不随每次保存继续流传。
- 收集侧不再需要 `.plugin-manager` 的专项分支：`SESSION_LOCAL_DIR` / `SESSION_LOCAL_LOGS` 删除，只保留 `SESSION_LOCAL_RECORD`（`run.json`，恢复旧备份时仍要跳过它）。
- `collectProfileBackup()` / `previewProfileBackup()` 不再接受参数，返回值去掉 `pluginLogBytes`、预览条目去掉 `pluginLog` 标记：备份内容现在没有任何可配置项。
- 超限报错改为始终点名占用最大的几个文件（之前优先说"其中多少是日志"）。

### 界面

- 「查看备份内容」弹窗改名为**「备份内容展示」**：标题、正文说明一并更新，去掉日志标签与"开关"相关文案；底部改为「共 N 个文件 · 合计 X / 上限 Y · 余量 Z」。
- 弹窗把「次要」分组换成**「备份插件列表」**：左边插件名、右边 `package.json` 声明的版本约束（`^1.70.1` 原样显示，恢复时 `pnpm install` 解析的就是它）。插件集合取 `dsh.profile.bundles`，宿主自带的 bundle 没有依赖行，版本显示 `—`；非 bundle 的依赖不列出。真正的非主要配置存在时，「次要」分组仍会出现。
- 设置页删掉「备份里附带插件安装日志」开关及其两段说明，说明文字只留一行：`不含 node_modules、pnpm-lock.yaml、*.bak、符号链接与隐藏目录`，右侧是「查看备份内容」按钮。
- 「保存设置」不再涉及备份内容（已无可配项），仍一次带全 Token、Gist ID、设备名与定时设置。

### 新增

- `scripts/itest-hidden-dirs.mjs`（26 项）：隐藏目录（`.plugin-manager` / 缓存 / `.dsh-market`）整体不收、隐藏文件 `.env` 保留、`*.bak` 与 `pnpm-lock.yaml`、`node_modules` 跳过；预览与收集完全一致；旧 `config.json` 的 `includePluginLogs` / `includeLock` 被丢弃；恢复仍接受带日志的旧备份、写入日志但跳过 `run.json`。

### 修复

- **恢复时的依赖安装不再被 pnpm 的 frozen-lockfile 挡住**：备份从不包含 `pnpm-lock.yaml`（按设计跳过），恢复写下的 `package.json` 描述的是一套新的依赖，profile 里旧 lockfile 必然对不上；宿主又用 `CI=true` 启动子进程，pnpm 在 CI 下默认 `--frozen-lockfile`，于是 `pnpm install` 在装任何东西之前就报 `ERR_PNPM_OUTDATED_LOCKFILE` 失败。现在快路径显式带 `--no-frozen-lockfile`（同一 profile 实测：不加 flag 立刻失败，加了 2.4 s 完成），不再退化到逐个 `pnpm add`。
- 备份侧不再可能生成"对端会静默丢弃一半内容"的备份：dshmarket 1.70.1+ 的 `validatedBackup` 会 `continue` 掉任何含隐藏目录段的条目，旧的"打开日志开关"备份在它那边恢复会显示成功却丢掉日志。

## [0.1.12] - 2026-10-22

### 变更

- **新增 `includePluginLogs` 开关（默认关）：备份默认不再带 DSH 宿主的插件安装日志**。`.plugin-manager/logs/operation-*/pnpm.log` 是宿主为每次包操作写的 `pnpm` 完整输出（无上限落盘，界面只取最后 16 KB），宿主自己从不清理。实测一台装了二十来个插件的机器：141 份日志共 792.6 KB，而同一份 profile 的配置本身只有 46.4 KB —— 备份被日志撑大 19 倍，887 KB 距 Gist 单文件 1 MB 上限只剩 137 KB。默认排除后备份回到 46.4 KB。
- 开关语义是**只管收集、不管恢复**：恢复按备份里实际有什么写（备份可能来自另一台机器，那边的开关与这边无关），所以带日志的备份照常恢复。`run.json` 例外 —— 永不收集、永不写回，它记的是写备份那台机器的 pnpm 进程号，写回来会让本机下次装插件报「process N is still running」；跳过项会在恢复结果里列出。
- `PROFILE_SKIP` **没有**加入 `.plugin-manager`：它同时决定恢复端拒收什么，而 dshmarket 的备份里带着这些日志，加进去就会拒收本来能正常恢复的备份。

### 修复

- **超限报错说不出原因**：备份超过 1 MB 时只报「超过 GitHub Gist 1 MB 限制」。现在会点名最大贡献者（打开日志开关时直接说「其中 X KB 是安装日志，关掉就能去掉」），并解释为什么必须拦住 —— GitHub 读取时会截断超过 1 MB 的文件，恢复端只能拿到半份 JSON。
- **被截断的备份报成「JSON 无效」**：`readGistBackupContent` 现在检查 GitHub 的 `truncated` 标记；超 1 MB 的文件只返回前一部分，那种情况直接报「备份过大」，而不是让人以为备份坏了。

### 新增

- `scripts/itest-plugin-logs.mjs`（18 项）：默认不收 `logs/`、打开后收日志但不收 `run.json`、`pluginLogBytes` 计量、严格校验放行带日志的备份（dshmarket 会写这种）、恢复按备份内容写回并跳过 `run.json`、无日志的备份不创建 `.plugin-manager`。

### 界面

- 「备份变量设置」改名为「备份设置」，正文说明压到一行；新增「备份里附带插件安装日志」开关（默认关），灰字按开关当前状态给一句标价。
- 新增「查看备份内容」按钮与预览弹窗：按 **主要**（`package.json`、`cordis.patch.yml`、`cordis.yml`、`pnpm-workspace.yaml` —— 决定装哪些插件、怎么加载）与 **次要**（其余配置，写回不改变行为）分组，逐个列出文件体积，底部显示合计 / 1 MB 上限 / 余量，日志条目带「日志」标签。走的是与真正备份同一条收集路径（`previewProfileBackup`），所以显示的就是上传时的体积。
- 删掉独立的「保存 Token」按钮：Token、Gist ID、备份内容、定时设置统一由底部一个「保存设置」保存。因为 `saveConfig` 是部分合并，这个请求现在把需要落盘的字段一次带全（Token、Gist ID、设备名、定时、日志开关）。
- 「测试连接」和「查看备份内容」都按**界面上当前的值**工作，而不是上次保存的值：刚粘贴的 Token 不必先保存就能测；刚打开日志开关、还没保存时预览也能看到日志。

## [0.1.11] - 2026-10-19

### 变更

- **适配 DSH 0.2.1-rc.2**：三个宿主包的 peerDependencies 各追加 `^0.2.1-rc.1`（`0.2.0-rc` 线保留），开发依赖升到 `@deepseek-ai/cordis` ^4.0.5、`@deepseek-ai/dsh-host-webserver` / `dsh-settings` / `dsh-storage-domain` ^0.2.1-rc.2、`@deepseek-ai/schemastery` ^3.18.5、`zod` ^4.6.7、`@types/node` ^26.6.5。注意 `^0.2.0-rc.1` 匹配不到 `0.2.1-rc.2` —— semver 要求预发布段的 `major.minor.patch` 与比较器完全一致，所以这一条必须单独写出来。
- **本地类型声明保留，理由已更新**：`dsh-storage-domain` 0.2.1-rc.2 确实发布了 `lib/types/`，但直接用它的 `domainTable<ZodType<V>>` 签名会让 zod schema 触发 `TS2589`（类型实例化过深），因此仍用 `src/types/` 里的结构式重声明，运行时用真包。注释从「该包不发布 .d.ts」更正为这个实际原因。

### 新增

- **`scripts/itest-host-compat.mjs`（真宿主联调）**：真 `cordis` Context + 真 `dsh-host-webserver`（0.2.1-rc.2，`port: 0` 由系统分配端口），把插件按 DSH 的方式 `ctx.plugin()` 挂上去，再用真实 HTTP 打自己的 RPC 路由：POST `getConfig` 应答 200、跨源 `Origin` 403、GET 405 且带 `allow: POST`、dispose 后端口释放。此前只有 `smoke-apply.mjs` 的 handler 级替身，宿主契约变动要等用户装上才发现。

### 说明

- 0.2.0-rc.2 → 0.2.1-rc.2 的契约比对：`dsh-storage-domain/lib/types/spec.d.ts` 与 `dsh-client-ui-settings` 的 `slots.d.ts` **逐字节相同**；`dsh-host-webserver` 的 d.ts 只有新增（`TlsConfig`、`getOrigin()`、`isWildcardHost` / `isLoopbackHost` / `normalizeBindAddress` / `bindUrlHost`，以及 `Config.host` 由字面量联合放宽为 `string`），`register` 与 `WebRoute` 未变。因此功能代码零改动 —— 这次只动依赖范围与验证手段。
- 全部 15 个测试脚本通过（含新增的 host-compat），`tsc --noEmit` 通过，产物重建。

## [0.1.10] - 2026-10-19

### 变更

- **排除清单与 dshmarket 对齐，不再备份 `pnpm-lock.yaml`**：`PROFILE_SKIP` 加入 `pnpm-lock.yaml`，与上游 `SKIP_NAMES` 逐项一致。此前 `includeLock: true` 产出的备份含该文件，上游 `validatedBackup` 会判为 `excluded backup path` 直接拒收 —— 那份备份能从这里上传，却无法在插件市场恢复。lockfile 钉死的是某一台机器解析出的依赖树，恢复时 `pnpm install` 会按 `package.json` 重新生成，搬过去只会和安装过程打架。
- **移除 `includeLock` 开关**：`GistBackupConfig` 删掉该字段，`collectProfileBackup()` 不再收参数，host 端 `saveConfig` 不再归一化它；旧 `config.json` 里的残留字段在读取时丢弃，不会随每次保存继续流传。
- **旧备份的报错改成可操作**：恢复一份带 `pnpm-lock.yaml` 的历史备份时，校验失败信息从「含被排除的路径」改为说明哪些名字不参与备份、并要求用新版重新备份 —— 否则用户只会看到一个莫名的路径名。

### 修复

- **校验放过了「不是本插件的备份」**：`validateBackupStrict` 此前只要求 `format` 是非空字符串，任何格式名都能通过，既不比对 `version`、也不要求含 `package.json`、也不限总大小。现在与 dshmarket 的 `validatedBackup` 逐条对齐：`format` 必须是 `dsh-profile-backup`、`version` 必须是 `0.2`、必须有一份 `package.json`（只有它用 `json`，其余文件必须给 `lines`）、总大小上限 2 MB。其中影响最大的是「没有 package.json 也能恢复」—— 恢复要靠它决定装哪些插件，缺这一项会变成「恢复成功，但插件一个都没回来」，而用户看不出哪里不对。
- **恢复会穿过符号链接写到 profile 之外**（严重）：此前建父目录用 `mkdirSync(dirname, { recursive: true })`，路径上的中间层一概不检查。备份里一条 `dsh/plugins/x.json`，只要 `dsh` 是指向 profile 外部的链接，文件就落到外部去了。现在按 dshmarket 的 `ensureSafeParent` 方式逐段建目录，每段都必须是真实目录；另外补了一条 `realpathSync.native` 的真实路径比对 —— Windows 目录联接（junction）的 `lstat` 会报「普通目录、非符号链接」，只照抄上游那套 `lstat` 检查在本机实测仍被穿过（文件确实写到了 profile 外），只有解析真实路径才拦得住。
- **新增 `scripts/itest-restore-safety.mjs`**：覆盖链接父目录被拒、`..` 逃逸被拒、目录挡在文件位被拒、正常嵌套路径仍能建目录写入。`itest-strict-validation.mjs` 同步扩到 19 个用例（格式名、版本、缺 package.json、2 MB 上限等），其旧用例的 `format: 'x'` 夹具在新契约下会先被格式门槛拦下，已改为合法信封再逐条断言各条规则。
- **下载断流要等 30 秒才报错**：`gistHttp` 的响应只挂了 `end`，响应中途断流（连接重置、body 传一半、或我们自己 `destroy`）根本不会发 `end`，Promise 只能干等那个 30 秒硬顶 —— 明明早就失败了，用户还在看转圈。现在补 `res.once('error')`（与 dshmarket 的 `gistRequest` 一致），当场以 `netError` 结算。
- **超限响应报的是一句英文**：顺着上一条把 `destroy` 的原因从 `GitHub response is too large` 改成「GitHub 返回的内容超过备份大小上限，已中止读取」—— 这句话会原样显示在界面上。
- **不再按 `dsh-config-backup.json` 这个文件名猜**：`readGistBackupContent` 曾为这个上游从来不写的名字留一档兜底。认一个我们从不产出的名字，只会多一条读到错文件的路径。现在只认自己的文件名，或内容自称是 dsh 备份的那个文件 —— 手工建的 gist 照样能读（互通本来就靠内容识别覆盖），`cross-verify.cjs` 场景 4 改为断言「名字不被认、内容才被认」。

### 界面

- 「备份变量设置」里的「同时备份 pnpm-lock.yaml（约 115KB）」开关移除，改为一行灰字列出备份内容与完整的排除清单。开关没了，用户仍能一眼看到备份里有什么、为什么不含 lockfile。

## [0.1.9] - 2026-10-05

### 变更

- **兼容 DSH 0.2.0-rc.2**：三个宿主包的 peerDependencies 各追加 `^0.2.0-rc.1`（dsh-host-webserver / dsh-settings / dsh-storage-domain，沿用 dshmarket 的 range 写法），保持向后兼容旧版本（0.1.5-rc.1+）。功能代码零改动——已对 0.2.0-rc.2 逐一核实插件用到的全部宿主契约：`webServer.register({kind:'exact'})` 路由注册、`storageDomain` 服务（`defineDomain` / `domainTable` / `invalidRecords: 'backup-and-skip'` / `table.put/delete/keys()/entries()` 迭代器 / `domain.close()`）、客户端 `window.__ModuleLoader__` 加载格式、`schemastery` 3.18.4、`zod` 4.4.3、`cordis` 4.0.4，全部保持不变。
- devDependencies 对齐：`dsh-storage-domain` 升到 `^0.2.0-rc.1`，类型检查对着新版 API 跑。

## [0.1.8] - 2026-09-28

### 修复

- **定时备份失败静默丢失**（严重）：定时备份失败此前只 `console.error`，UI 上看起来一切正常，「上次备份」时间悄悄停在几周前——备份链早断了用户却毫无察觉。现在失败也写一条 `status: 'failed'` 的上传记录进 storage domain（含错误原因），UI 上以红色「失败」徽章展示，鼠标悬停显示错误详情；「上次备份」只统计成功记录，全部失败时显示「上次成功备份：无」。
- **config.json 非原子写 → token/gistId 静默丢失**：`writeBackupConfig` 此前用裸 `writeFileSync`，崩溃中途截断会让 `readBackupConfig` 静默回默认值，token 和 gistId 全丢。改为调用同文件已有的 `writeFileAtomic`（临时文件 + rename），崩溃不会截断。
- **存储层一条脏记录 = 全表丢失**（严重）：`uploadDomainSpec` 未声明 `invalidRecords: 'backup-and-skip'`，一条不合规记录（未来 schema 演进、手编辑、写损坏）会让 `open()` 抛错 → 静默降级 config.json → 迁移已清空 → UI 历史归零。现在脏记录会被 `backupRecord` 移走并记日志，其余记录照常加载。
- **同毫秒两次备份静默覆盖**：storage domain 的 key 此前用纯 `uploadedAt`（ISO 毫秒），定时器重叠或手动+定时并发时同毫秒写入会让第二条覆盖第一条。key 改为 `uploadedAt + "-" + randomBytes(4)`，ISO 前缀保证排序仍按时间。

### 变更

- **备份加互斥锁**：复用 restore 的并发保护模式，新增 `backupInFlight` 标志。定时 tick 撞上正在跑的备份时跳过本次（不记失败、不污染历史）；手动备份撞上时返回 `backup_in_progress` 让 UI toast 提示。消除并发空 gistId 场景下建双 gist + 孤儿 + config 竞态覆盖的路径。
- **UI 新增定时备份警告**：开启定时备份后，执行区域出现黄色警告条「⚠ 定时备份仅在 DSH 运行期间执行。DSH 关闭、退出或电脑休眠时不会备份，也不会补跑错过的周期。」——明确「进程内 setInterval」的语义边界，避免用户误以为这是系统级 cron。
- **上传记录失败行渲染**：表格支持 `failed` 状态行——红色徽章「失败」、大小列显示「-」、悬停 tooltip 显示错误原因。

## [0.1.6] - 2026-09-27

### 修复

- **兼容 schemastery 3.18.4 的声明生成**（构建修复）：3.18.4 把 `Schema` 从 2 个泛型参数改为 3 个（新增 `SchemaMode`），且 `Schema` 类型别名不再从模块导出（改为默认导出的同名合并），导致 `tsc --emitDeclarationOnly` 报 TS2883（推断类型不可移植）。`Config` 改为显式注解 `z<{ gistApiHost: string }>`（与官方 dsh 包 `schema: z<T>` 写法一致），声明文件不再引用不可移植类型。

### 变更

- **兼容 DSH 0.1.7-rc.2**：peerDependencies 追加 0.1.7-rc.2（dsh-host-webserver / dsh-settings / dsh-storage-domain），保持向后兼容旧版本（0.1.5-rc.1+）。
- devDependencies 对齐：dsh-storage-domain 0.1.7-rc.2、schemastery ^3.18.4。

## [0.1.5] - 2026-09-25

### 变更

- **兼容 DSH 0.1.7-rc.1**：peerDependencies 追加 0.1.7-rc.1（dsh-host-webserver / dsh-settings / dsh-storage-domain），保持向后兼容旧版本（0.1.5-rc.1+）。经源码核对 storageDomain / webServer API 在 0.1.7-rc.1 未变。

## [0.1.4] - 2026-09-24

### 修复

- **启动预检漏判「能解析但启动不了」的 bundle**（严重）：0.1.3 的预检只确认包目录存在，而加载器在解析成功后还要读取该包的 `dsh.bundle.patch` 并解析它指名的文件，以下三种情况同样让**整个 profile** 启动失败：未声明 `dsh.bundle.patch`、声明的补丁文件不存在、补丁不是合法的顶层条目数组。这类 bundle 此前会通过预检、留在清单里，用户仍然在下一次重启时进恢复模式 —— 正是预检本该消除的场景。现在三种情况都会判定为致命并移除。
- **恢复提示自相矛盾**：被 `install.ts` 剔除的本地依赖，又被 `operations.ts` 报成「需在插件市场手动重装」—— 同一个依赖先被告知「已剔除」、再被告知「去装它」。现在报告改为读取**安装完成之后**的清单，已剔除的依赖不会再出现在警告里；仍然保留的本地依赖也会如实说明「本机可用，换机器后路径不存在」，而不是让用户去重装一个正常工作的插件。
- 无法自动安装依赖（pnpm 不可用）时，已剔除的本地依赖现在也会在摘要里说明，不再只报告需要重装的插件。
- **GitHub 请求防卡死**（对齐 dshmarket 的 `gistRequest`）：此前 `gistHttp` 用 `req.setTimeout` 单层超时，且 GET 响应不预判 `content-length`。现在每次请求带 `AbortSignal.any([调用方 signal, 30s 硬上限])` 双保险 —— 路由级 signal 优先触发就先终止、30s 兜底保证永不挂起；响应在 `content-length` 头预判 + 流式字节累计双重把关下限制在 1MB+16KB，防止超大响应撑爆内存。`createGist` / `updateGist` / `verifyToken` / `readGistBackupContent` 新增可选 `signal` 参数，调用方暂未传也不影响（走 30s 硬上限）。

### 变更

- **机器本地依赖改为在备份端剥离**（治本，取代此前的恢复端破坏性清理）：`link:C:/Users/...` 这类依赖描述的是某一台机器的磁盘布局，而一个 Gist 会被多台机器读取。此前把它留在备份里，对端恢复时只能剔除该依赖并连带删掉 bundle 记录 —— 把一台机器的局部限制写进共享状态，再被下一次备份带回来。现在上传前就剥离（`stripMachineLocalDeps`），连同引用它们的 bundle 记录；Gist 始终只是「可移植插件组合」的描述。只影响备份副本，**不改写本机 profile**，本机继续正常使用这些本地插件。恢复端保留剔除逻辑，作为对旧版本 / 其它工具写下的备份的兜底。
- 判定范围与 dshmarket 的 `unportableDeps` 一致；`file:./vendor/x` 这类相对路径可移植，保留。

### 新增

- **补丁预检**：按加载器的方言解析补丁（js-yaml 的 JSON schema + `!!js` 标量标签）。社区补丁确实在用 `!!js`（`dsh-better-sidebar`、`@tt-a1i/archify-dsh`），用普通 YAML/JSON 解析器会把它们误判为损坏并**删除**，因此解析器不可用时按**未知**处理、绝不判为致命。
- 备份结果新增 `strippedDeps` / `strippedBundles` 字段并在界面说明被排除的内容，不会静默消失。
- **错误分类**（对齐 dshmarket 的 `GistError` / `GistErrorCode`）：此前失败统一返回粗粒度 `{ok,code,error}`，`code` 只有 `invalid_gist` / `rate_limit` / `network` / `other` 几个，「请求超时」混在 `network` / `other` 里分不清。现在 `classify()` 把 HTTP 状态细分为 `auth`(401) / `not_found`(404) / `rate_limit`(403) / `invalid`(422) / `other`，并新增 `classifyNetError()` 把请求级失败分成 `timeout`（AbortError/TimeoutError）/ `network`（ECONNRESET 等一组码）/ `other`，`failNet()` 据此返回带正确 code + 本地化文案的 `Result`。前端可按 code 精确映射文案，区分「token 失效」「Gist 不存在」「限流」「超时」「网络不可达」。
  - **注意**：旧的 `invalid_gist` code 现拆成 `not_found`(404) + `invalid`(422)；前端若有按 code 匹配文案的硬编码需补这两条分支。

### 测试

- `itest-boot-check.mjs`：新增第 6 组覆盖「能解析但补丁有问题」的四种形态与 `!!js` 对照；夹具改为构造**真实**的 bundle（此前只放一个 `package.json`，而加载器本来就会拒绝这种包，夹具与真实契约不符）。
- 新增 `itest-backup-strip.mjs`（25 项）与 `itest-restore-report.mjs`（9 项）。
- 新增 `gist-hardening-test.mjs`（16 项）：用本地 http server 模拟，验证错误分类（`classify` / `classifyNetError` / `failNet`）、`AbortSignal` 触发 `timeout` code、`content-length` 预判拒绝超大响应、正常响应不受影响。

## [0.1.3] - 2026-09-23

### 修复

- **恢复后不再进恢复模式**（严重）：启动加载器读取 `dsh.profile.bundles` 时，遇到**第一个无法解析的包名就会整个 profile 启动失败**，而且是在**下一次重启**才暴露，错误信息与导致它的恢复操作毫无关联。此前若 Gist 里含有本机装不上的 bundle（典型情况：`link:` 依赖指向另一台机器的路径），恢复会「成功」，重启却直接进恢复模式。现在恢复流程结束前会做启动预检，把仍然无法解析的 bundle 从 profile 移除并明确报告。

### 新增

- **启动预检**（`src/analyze.ts`）：按 dsh 启动加载器的真实解析顺序判定每个 bundle 能否解析 —— 先查 DSH 安装侧（in-box bundle 由 DSH 安装提供，profile 里没有是正常的），再按 Node 的模块查找路径从 profile 目录向上找（覆盖 pnpm workspace 提升）。恢复时报告 `bootErrors`。
- **不可移植依赖的自动剔除**：`link:` / `file:` 依赖若指向本机不存在的路径，恢复时直接从 `package.json` 剔除。这类依赖任何情况下都无法安装，留在清单里只会让引用它的 bundle 无法解析。
- 恢复结果新增 `bootErrors` 字段；设置页恢复提示会说明被移除的 bundle 名称及原因。

### 说明

- 探测失败（锚点不可读）与「包确实不存在」被严格区分：前者按**未知**处理，绝不参与删除。把「我看不到」当成「它不存在」会误判所有 bundle 缺失并全部删除。
- 版本 0.1.2 引入的 `unportableDeps` 检测只**报告**不可移植依赖；本版本进一步**处理**它们。

## [0.1.2] - 2026-09-23

### 新增

- **不可移植依赖检测**（`unportableDeps`，对齐 dshmarket #205）：识别 `link:` / `file:` 形式的本地路径依赖（绝对路径、Windows 盘符路径、UNC 路径），恢复时在 UI 明确警告 —— 这类依赖换一台机器后无法安装，需在插件市场手动重装或移除。

## [0.1.1] - 2026-09-23

### 修复

- **上传记录读写路径分裂**：上传记录改存 dsh-storage 域后，读取路径与写入路径不一致，导致「第一次上传备份没有记录」。修复方式为等待 `storageDomain` 就绪（异步 provision 竞态）+ 双向合并读取。
- **domain 表 schema**：改用 zod 定义，并展开 `keys()` / `entries()` 迭代器。
- **重建 lib 产物**：修复此前 storage 修复未进入构建产物、导致从 GitHub / npm 安装的均为旧版的问题。

### 新增

- **上传记录轮询刷新**：后台定时备份完成后无需重启 DSH 即可看到新记录（5 秒轮询）。

## [0.1.0] - 2026-09-23

### 新增

- 首个版本：把当前 profile 的配置备份到私有 GitHub Gist，支持手动 / 定时备份与合并恢复。
- 备份格式与插件市场（dshmarket）完全兼容，可互相恢复（`dsh-profile-backup` / `version: 0.2`）。
- 合并恢复语义：`package.json` 与现有插件合并（不删除已装插件），其他配置文件覆盖。
- 恢复后自动 `pnpm install` 缺失依赖，带实时进度；依赖全部安装失败时回滚文件写入。
- 多 profile 自动识别（desktopProfiles / `--profile` / `DSH_PROFILE` / 兜底 desktop）。
- 严格备份结构校验（格式、路径安全、无重复路径），上限 256 文件 / 1MB。
- 设置页 UI：Token 独立保存、测试连接、立即备份、恢复进度、上传记录（最近 20 条）、浮动 toast 提示。

[0.3.0]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.2.1...v0.3.0
[0.3.2]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.3.0...v0.3.1
[0.2.1]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.13...v0.2.0
[0.1.13]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.8...v0.1.9
[0.1.3]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/jacket-sikaha/dsh-market-gist-autosync/releases/tag/v0.1.0
