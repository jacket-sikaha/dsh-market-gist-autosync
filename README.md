# dsh-market-gist-autosync

[![npm version](https://img.shields.io/npm/v/dsh-market-gist-autosync.svg)](https://www.npmjs.com/package/dsh-market-gist-autosync)
[![npm downloads](https://img.shields.io/npm/dm/dsh-market-gist-autosync.svg)](https://www.npmjs.com/package/dsh-market-gist-autosync)
[![license](https://img.shields.io/npm/l/dsh-market-gist-autosync.svg)](./LICENSE)
[![changelog](https://img.shields.io/badge/changelog-CHANGELOG.md-blue)](./CHANGELOG.md)
[![DSH](https://img.shields.io/badge/dsh-%3E%3D0.2.1--rc.1%20%3C0.4.0--0-4c6ef5)](#兼容的-dsh-版本)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white)](./tsconfig.json)
[![pnpm](https://img.shields.io/badge/pnpm-12.18.0-F69220?logo=pnpm&logoColor=white)](./package.json)
[![tests](https://img.shields.io/badge/tests-20%20suites%20green-2ea44f)](#开发)
[![platform](https://img.shields.io/badge/platform-win%20%7C%20mac%20%7C%20linux-lightgrey)](#安装)

把 DSH 配置备份到 GitHub Gist 的插件：手动 / 定时备份 + 合并恢复。备份格式与插件市场（dshmarket）完全兼容，两边可互相恢复。

![Gist 备份设置页截图：纸墨朱主题，定时备份、合并恢复与建议弹窗](https://raw.githubusercontent.com/jacket-sikaha/dsh-market-gist-autosync/main/src/images/show.png)

## 功能

- **备份**：把当前 profile 的配置打包为私有 Gist（自动识别 desktop / web，见下文「多 profile 支持」）
- **定时备份**：分钟 / 小时粒度，自持调度，随配置保存即时生效。仅在 DSH 运行期间执行：DSH 关闭、退出或电脑休眠时不备份，也不补跑错过的周期（进程内 `setInterval`，非系统级 cron）。失败会写一条 `failed` 记录进上传历史（红色徽章），不再静默丢失
- **备份互斥**：同一进程内定时 tick 与手动备份不会并发。撞上时定时跳过本次、手动 toast 提示，消除并发建双 gist / 孤儿 / config 竞态
- **恢复**：合并语义。`package.json` 与现有插件合并，不删除已装插件；其他配置文件覆盖。恢复后自动 `pnpm install` 缺失依赖并显示实时进度；依赖全部安装失败时自动回滚文件写入
- **未恢复插件清单**：备份端剥离的本地依赖和恢复时装不上的依赖都会记进 `missing.json`（含原因），设置页有「未恢复插件」卡片，一键装回——查 registry，latest 适配装 latest，不适配装最新兼容版，未发布的标明原因
- **版本建议**：备份与恢复共用一套规则，以**当前正在运行的 DSH 版本**为准逐个插件选版本 —— 适配的原样保留（备份里记下确切版本），不适配的换成已发布的最新显式兼容版本或先跳过，没声明适配范围的照原样并标注，断网时不猜；由 DSH 本体提供的插件只是「随 DSH 提供」，不记版本、不安装，也不计入要换版本或能恢复的数量。设置页用「纸 · 墨 · 朱」的弹窗先给结论与主按钮：备份在同一个弹窗里展开逐插件明细，恢复则直接显示类别 Tab 与固定高度的插件清单（见「版本建议（备份与恢复共用）」）
- **启动预检**：恢复结束前按 dsh 启动加载器的真实解析顺序检查每个 bundle 能否解析，把本机装不上的（典型情况：`link:` 依赖来自另一台机器）从 profile 移除并明确报告，避免恢复后重启直接进恢复模式
- **上传记录**：最近 20 条，存 dsh-storage 域（不可用时回退 `config.json`），支持一键清空。记录含 `new` / `update` / `failed` 三种状态，失败行红色徽章，悬停显示错误原因。存储层声明 `invalidRecords: 'backup-and-skip'`，单条脏记录（schema 演进 / 手编辑 / 写损坏）会被移走，整表不丢；key 带 4 字节随机后缀，同毫秒两次写入不会覆盖
- **设置页 UI**：Token 独立保存按钮、测试连接、立即备份、恢复流程在弹窗内实时显示（主页面只留一行状态条）、右上角浮动 toast 提示
- **明确的中文失败原因**：未配置 token / token 无效 / gist id 无效 / 备份超 1MB 等。错误按 `auth`(401) / `not_found`(404) / `rate_limit`(403) / `invalid`(422) / `timeout` / `network` 分类返回，前端可按 code 精确映射文案，区别「GitHub 不可达」与「请求超时」
- **请求防卡死**：每次 GitHub 请求带 `AbortSignal.any([调用方 signal, 30s 硬上限])`，路由级超时优先触发，30s 兜底保证永不挂起。GET 响应在 `content-length` 头预判与流式累计双重把关下限制在 1MB+16KB，防止超大响应撑爆内存
- **Gist id 容错**：支持粘贴 gist URL；gist 主页 URL 会被明确拒绝并提示

## 安装

```bash
dsh plugin --profile desktop add dsh-market-gist-autosync   # 桌面端
dsh plugin --profile web add dsh-market-gist-autosync       # 网页版（dsh web）
```

安装后在「设置 → Gist 备份」中配置。

「设置 → 插件」里的图标来自 `package.json` 顶层的 `icon` 字段（`assets/logo.svg`，64×64 的方形徽标）。DSH ≥ 0.1.7 才会读它；更早的版本忽略这个字段，不影响插件本身。

## 兼容的 DSH 版本

宿主包的 peer 范围是 `>=0.2.1-rc.1 <0.4.0-0`（`dsh-host-webserver` / `dsh-settings` / `dsh-storage-domain` 三处），并声明同范围的顶层 `engines.dsh`：支持 `0.2.1-rc.1` 起的 `0.2.x` 与 `0.3.x`，不再声明 `0.1.5` / `0.1.7` 两条老线。原来的 `^0.2.1-rc.1` 会把 `0.3.0-rc.3` 挡在插件安装闸门外；2026-12-18 放宽后已在本机 DSH NEXT 2.0.29-next（内置 dsh 0.3.0-rc.3）用官方插件管理器把仓库目录 link 进去并激活（`enabled: true`、`fiberPhase: active`）。

发布版本为 0.3.0。开发与联调依赖已对齐主流插件的当前栈 0.3.0-rc.4（`cordis` 4.2.1、三个宿主包均 0.3.0-rc.4、`schemastery` 3.20.1、`zod` 4.6.7），peer 范围仍保持对 0.2.x 的兼容。在 `0.3.0-rc.3` 的临时 DSH home（`advice-live` profile）里点过「立即备份」：真实 RPC 返回了建议；旧构建把 DSH 自带插件也算进「要记版本」的插件（已修）。修正后的构建重跑了断言与无头夹具。真实设置页的完整备份 / 恢复、确认上传与重启后恢复仍没有实机验证。

宿主的兼容性闸门用 `semver.satisfies(运行时版本, 范围, { includePrerelease: true })` 判定，且只检查 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*` 开头的 peer：`cordis`、`schemastery`、`zod` 不参与判定。顶层 `engines.dsh` 与三处 peer 写的是同一个范围，无论闸门读哪一边结论一致。注意 `>=0.2.1-rc.1 <0.4.0-0` 在未开启 `includePrerelease` 的普通范围判定里不包含 `0.3.0-rc.3` 这类预发布版本。安装闸门实测放行；若别的消费方用自己的严格判定，以它的规则为准。

`scripts/itest-host-compat.mjs`（0.3 线）与 `scripts/itest-host-compat-0.2.mjs`（0.2 线）共用 `scripts/host-compat-suite.mjs`，用真宿主各跑一遍：起真 `cordis` Context、真 `dsh-host-webserver`（`port: 0`，端口由系统分配），把插件按 DSH 的方式挂上去，再用真实 HTTP 打自己的 RPC。宿主契约一变，这里先红，不等用户装上去才发现。

两条线的差异就是各自要证的东西。0.3 宿主默认要求每个命名路由有已登录的 `Peer`，测试夹具注册 `webserver/authorize` 监听放行一个测试 Peer，正式运行时由连接 / 登录服务提供；0.2 宿主不要求认证，无准入监听，命名路由直接 200。

0.2 线用真 storage 栈：真 `dsh-storage` 0.2.2-rc.5 hub、内存 kv backend（顶替 dsh-base 的 json backend 位置）、真 `dsh-storage-domain` 0.2.2-rc.5，并断言插件真的通过 domain 层打开了 `gist_autosync` 单元。测试还在 backend 里预置一条合法记录：经 domain 层 `loadAll` 加 zod 解析后，由插件自己的 `getConfig` 返回。这样闭环证明 open 完整成功、store 被真实使用，`kv.open` 被调用后静默回落 config.json 的情况过不了这一关。

夹具钉在 `scripts/host-compat-0.2/`，`package-lock.json` 随仓库提交，首次运行时按需 `npm ci`（Windows 上经 `cmd.exe /c npm`），registry 钉 npmjs.org。选 rc.5 而非 rc.1 的原因：0.2 线早期版本经传递依赖拉到带 HIGH 告警（GHSA-mrhx-c7xc-m3w5，zod 内存耗尽）的 zod，rc.5 是 0.2 线装到 zod 4.6.6 的修复版，也就是现在的 0.2.x 宿主实际会装到的版本。

剩余已知局限：0.2 线的 kv backend 是内存替身（真宿主是 json 文件 backend，持久化语义、`invalidRecords: 'backup-and-skip'` 的坏记录路径未覆盖，夹具表里只有合法记录）；`dsh-settings` 在两条线都未挂载（插件 `inject` 只有 `webServer`，不依赖它）。

## 多 profile 支持

插件自动识别自己运行在哪个 profile（desktop / web），备份内容与恢复目标始终是当前 profile。识别顺序与 dshmarket 一致：

1. DSH Desktop 的 `desktopProfiles` 服务（桌面端权威来源）
2. 启动参数 `--profile <名字>`（`dsh web --profile web`）
3. 环境变量 `DSH_PROFILE`（测试/手动覆盖用，运行时本身不设置）
4. 兜底默认 `desktop`

注意：两个 profile 的插件配置共享同一份 `$DSH_HOME/gist-autosync/config.json`（同一个 token / gistId）。如果桌面端和网页版同时运行且都开了定时备份，两边会按各自的计时器上传到同一个 Gist；备份内容以各自 profile 为准（envelope 里有 `profile` 字段区分来源），上传记录会交错出现。进程内互斥锁只挡同一进程的并发（定时 tick + 手动备份）；跨进程（桌面端 + 网页版同跑）仍会并发上传，两边各自 create/update 同一 gist 时后写者覆盖前写者。不想双份上传的话，只在一端开启定时即可。

## 备份内容

当前 profile 目录下的配置文件，排除三类：

- **隐藏目录**：所有以 `.` 开头的目录都不进备份，包括 `.plugin-manager`（宿主的 pnpm 安装日志与进程记录）、`.dsh-market`（缓存）、`.git`。隐藏文件（`.env`、`.npmrc`）照常备份，它们是真正的配置
- **按名字**：`node_modules`、`pnpm-lock.yaml`
- **按形态**：`*.bak`、`*.tmp`、符号链接。`*.tmp` 是原子写（临时文件 + rename）崩溃后留下的残片；`*.bak` / `*.bak-asm` / `*.tmp-30356` 这类带后缀的形态一并跳过，大小写不敏感。判定带词边界，`templates.tmpl` 这种正常配置不会被误伤

排除清单不可配置：dshmarket 1.70.1+ 的遍历规则就是这样（上游为 issue #972 改成跳过隐藏目录），两边对齐后产出的备份才能互相恢复。

`pnpm-lock.yaml` 不备份：lockfile 钉死的是某一台机器解析出来的依赖树，恢复时 `pnpm install` 会按 `package.json` 重新生成它，把它搬到对端只会和安装过程打架。早期版本有一个「同时备份 lockfile」开关，已随此次对齐移除。

### 为什么不备份 `.plugin-manager`

`logs/operation-*/pnpm.log` 存着一次 `pnpm` 的完整 stdout + stderr（界面只显示最后 16 KB），宿主自己不清理。一台装了二十来个插件的机器实测：141 份日志共 792.6 KB，而配置本身只有 46.4 KB。备份体积被撑到 19 倍：887 KB 的备份距 Gist 单文件 1 MB 上限只剩 137 KB，再加一个插件就撞线。

所以隐藏目录整体不进备份（早期版本有过一个「附带安装日志」开关，已随规则对齐移除）。两条硬规则：

- `run.json` 永不写回：它记的是写备份那台机器上的进程号，写回来会让本机下次装插件报「process N is still running」。现在它连备份都不会进，但恢复旧备份时仍会跳过并报告
- 读侧比写侧宽松：备份里若带着 `.plugin-manager/...`（旧版本或 dshmarket 写的），这边照原样写回，不会拒收。dshmarket 1.70.1+ 的读侧会静默丢弃这类条目，恢复「成功」但日志不落地，也不报错

### 设置页

「备份设置」一屏管住所有可写项，底部一个「保存设置」同时保存 Token、Gist ID 与定时设置。`saveConfig` 是部分合并，所以这个请求会把需要落盘的字段一次带全；少带一个，那一项就只停留在界面上。

「查看备份内容」打开「备份内容展示」弹窗，分三部分：

- **主要**：`package.json`、`cordis.patch.yml`、`cordis.yml`、`pnpm-workspace.yaml` —— 决定装哪些插件、怎么加载；缺一项，恢复出来的 profile 就不是原样
- **备份插件列表**：备份里记着的每个插件，左边插件名、右边 `package.json` 声明的版本约束（如 `^1.70.1`）。插件集合取 `dsh.profile.bundles`，版本取 `dependencies` —— 恢复时 `pnpm install` 解析的就是这个约束，所以显示原文而不转成实际安装版本。宿主自带的 bundle（`@deepseek-ai/dsh-base` 之类）没有依赖行，版本显示 `—`
- **次要**：其余配置，写回也不改变行为。多数 profile 里没有这类文件，此时这一组不渲染

底部给出文件数、合计体积、1 MB 上限与剩余余量。数据来自 `previewProfileBackup()`，与真正备份同一条收集路径，看到的数字就是上传时的数字。

「测试连接」按界面上当前的 Token 工作，不看是否已保存：刚粘贴的 Token 可以直接测。

- `package.json` 以 JSON 对象形式存储，其余文件以行数组形式存储
- 打包为 `dsh-profile-backup.json`（`format: "dsh-profile-backup"`, `version: 0.2`），上传前做与 dshmarket 对齐的严格结构校验
- 上限：256 个文件 / 1MB（GitHub Gist 限制）。上传前会拦住超限备份并点名最大贡献者。读取时还会检查 GitHub 返回的 `truncated` 标记：超过 1 MB 的文件只会拿到前一部分，那种情况直接报「备份过大」，不让人以为 JSON 坏了

### 备份端剥离机器本地依赖

`link:C:/Users/...` 这样的依赖描述的是某一台机器的磁盘布局，而一个 Gist 会被家里、公司等多台机器读取。把它留在备份里，等于让对端恢复出一个「本机永远装不上」的依赖，对端只剩两条路：安装失败，或者剔除该依赖并连带删掉对应的 bundle 记录。无论哪条路，一台机器的局部限制都进了共享状态，还会被下一次备份带回来。

所以剥离发生在备份端（`stripMachineLocalDeps`）：上传前把绝对路径依赖从 `package.json` 里去掉，连同引用它们的 `bundle` 记录（包永远装不上，留着必然让下次启动失败），并在信封的 `stripped` 段留档每个被剥离的插件（包名、原始写法、原因、被移除的 bundle 记录）。Gist 因此始终只是「可移植的插件组合」的描述，而被剥掉的插件有据可查，见下文「未恢复插件」。

- 判定范围与 dshmarket 的 `unportableDeps` 一致：POSIX 绝对路径、Windows 盘符路径、UNC 路径；`file:./vendor/x` 这类**相对**路径可移植，保留
- 只影响备份副本，**不改写本机 profile**：本机继续正常使用这些本地插件
- 剥离内容会在备份结果里明确列出，不会静默消失
- 本机不会因此丢东西：恢复时清单按并集合并（依赖以备份为准覆盖冲突项，`bundles` 取并集），对端上传的「已剥离」备份无法删掉本机仍然声明的依赖或 bundle 记录

对端恢复旧版本（或其它工具）写下的、仍带绝对路径的备份时，恢复端照旧处理：路径在本机不存在就剔除并报告。

### 未恢复插件（missing.json 与一键装回）

恢复结束时，没跟着备份来到这台机器的插件记进 `$DSH_HOME/gist-autosync/missing.json`，每条含原始依赖写法与原因。两个来源：信封 `stripped` 段（备份端剥离的本地依赖，源机器上用 `link:` 装的插件走这条路），以及恢复期 pnpm 装不上的依赖（404、网络失败、无兼容版本）。清单跨重启留存，按包名去重，再失败只刷新原因。

设置页在上传记录上方显示「未恢复插件（N）」卡片：每行插件名、原因、「装回」和「忽略」按钮，底部「一键全部装回」。装回按包名查 npm registry：latest 适配本机 DSH 就装 latest（钉精确版本），不适配就装最新显式兼容版本并注明，包不存在或没有兼容版就留在清单里标明原因。本地 `link:` 开发的插件按包名拉最新生产版装回——前提是包在 npm 发布过；没发布的只能手动发版或拷源码，清单会如实标注。

装回是独立操作，不影响恢复流程本身：轮前对 profile 的 `package.json` 做快照，中途异常恢复原样；每一项独立执行，一个失败不挡其余。`installMissing` RPC 接受可选 `names` 数组装回子集。

### 恢复端的安全边界

备份是别人也能写的共享状态：Gist 可能被别的设备、旧版本或别的工具改写，恢复时还会自动跑 `pnpm install`。下面四条吸收自 dshmarket 的安全修补（上游 `21259c1`、`d915bd1`），保证远程备份改不了本机「装依赖时会执行什么」：

- **不采纳备份里的安装脚本**：合并 `package.json` 时，`scripts`（`preinstall` / `postinstall` 等）只保留本机现有的；本机没有就不写这个字段，备份里的一律不进。`bundles` 取并集、依赖按备份覆盖冲突项的规则不变
- **不采纳备份里的构建许可**：`pnpm.onlyBuiltDependencies`、`pnpm.allowBuilds`、`pnpm.hooks` 同样只认本机的。普通 pnpm 设置（`overrides` 等）照常合并，本机已有的普通设置也不会因为这次合并丢掉
- **可执行配置一律拒收**：备份里出现 `pnpmfile`（`.pnpmfile.cjs` / `.mjs` / `.js` / `.ts`，带不带点、在根目录还是子目录都算）时，校验阶段直接拒绝，并点名是哪个文件。pnpmfile 会在安装依赖时自动执行，远程备份不允许携带
- **Gist 恢复拒收 `.npmrc`**：`.npmrc` 决定 pnpm 从哪个源下载、用哪份凭据，写进本机 profile 可能被用来把安装引到别的源或把令牌发出去。从 Gist 恢复时只要备份里有 `.npmrc`（含子目录、大小写变体），整份备份拒绝恢复，报错会列出是哪些路径，并告诉你下一步怎么做

注意导出侧仍按上游遍历规则把 `.npmrc`、pnpmfile 当作隐藏配置照常打进备份（与 dshmarket 对齐）。profile 里放了这两类文件的机器能备份，但这份备份在 Gist 恢复时会被整份拒收。这是故意的：本机需要的下载源或凭据，请到目标机器上手动配置，不要靠备份搬运。

## 启动预检

恢复流程的最后一步，也是「恢复后能正常重启」的保证。

dsh 启动加载器按 `dsh.profile.bundles` 的顺序加载插件，遇到第一个无法解析的包名就整个 profile 启动失败。此时错误发生在下一次重启，且信息里没有任何线索指向导致它的那次恢复。因此恢复完成前会逐个检查 bundle 的可解析性：

1. **先查 DSH 安装侧**：`@deepseek-ai/dsh-base` / `dsh-web-app` / `dsh-headless` 这类 in-box bundle 由 DSH 安装本身提供，profile 的 `node_modules` 里没有它们是正常的，绝不判为缺失
2. **再按 Node 的模块查找路径**从 profile 目录向上查找，覆盖社区插件与 pnpm 的 workspace 提升（`profiles/node_modules`）
3. **解析成功也不等于能启动**：加载器随后还要读取该包的 `dsh.bundle.patch` 并解析它指名的文件。以下三种情况同样让整个 profile 启动失败：未声明 `dsh.bundle.patch`、声明的补丁文件不存在、补丁不是合法的顶层条目数组。补丁按加载器的方言解析（js-yaml 的 JSON schema 加 `!!js` 标量标签）；社区补丁确实在用 `!!js`，用普通 YAML/JSON 解析器会把它们误判为损坏并删除
4. 判定为致命的 bundle 从 `package.json` 移除，并在界面报告名称

判定严格区分两种情况：「确实不存在」判为致命并移除；「探测失败」（锚点不可读）与「本进程无法解析补丁」（解析器不可用）一律按未知处理，绝不参与移除。把「我看不到」当成「它不存在」会误判所有 bundle 缺失并全部删除。

## 配置

配置持久化在 `$DSH_HOME/gist-autosync/config.json`（原子写：临时文件 + rename，崩溃不截断）；上传记录存 dsh-storage 域，不写入配置文件。

| 字段                    | 默认     | 说明                                                                     |
| ----------------------- | -------- | ------------------------------------------------------------------------ |
| `gistToken`             | `""`     | GitHub token（明文存本地文件）；环境变量 `DSH_GITHUB_TOKEN` 优先于此字段 |
| `gistId`                | `""`     | 已有 Gist id 或 URL；空 = 每次新建 Gist，成功后自动回写                  |
| `deviceName`            | `""`     | 设备名（空则自动探测 `COMPUTERNAME` / `HOSTNAME`）                       |
| `scheduleEnabled`       | `false`  | 是否定时备份（仅 DSH 运行期间执行）                                      |
| `scheduleIntervalValue` | `24`     | 周期间隔数值（≥1）                                                       |
| `scheduleIntervalUnit`  | `"hour"` | 周期单位：`"hour"` / `"minute"`                                          |

备份内容的排除清单不可配置：隐藏目录、`node_modules`、`pnpm-lock.yaml`、`*.bak`、`*.tmp`、符号链接都不进备份。旧版本 `config.json` 里残留的 `includeLock` / `includePluginLogs` 字段会在读取时被丢弃。

## 恢复

设置页「恢复」区输入 Gist id 或 URL（留空用已保存的 gistId）：

1. 下载并严格校验备份结构：`format` 必须是 `dsh-profile-backup`、`version` 必须是 `0.2`、必须含 `package.json`、路径安全（非绝对、无 `..`、不含排除目录、无重复）、不含 pnpmfile、总大小 ≤ 2 MB；另外只要备份带 `.npmrc`，Gist 恢复就直接拒绝（见「恢复端的安全边界」）
2. 原子写回：先写临时文件再替换，任一文件失败则回滚全部。中间目录逐段创建，每段都必须是真实目录；父目录是符号链接/目录联接时拒绝写入，避免文件被引到 profile 之外。备份里若带 `.plugin-manager/logs` 日志会照原样写回，唯独 `run.json` 一律跳过（记的是来源机器的进程号），跳过项会在结果里列出
3. 合并 `package.json` 依赖（保留已装插件；`bundles` 取并集；`scripts` 与 pnpm 的构建许可只认本机，不采纳备份的）。经版本建议确认时，写入前会先在内存里改备份副本：标为「换成旧版本」的依赖钉到确切版本，标为「先跳过」的从依赖与 `bundles` 一起去掉（见下文「版本建议」）
4. 剔除指向本机不存在路径的 `link:` / `file:` 本地依赖（无法安装，留着会连累引用它的 bundle）
5. 自动 `pnpm install` 缺失依赖；全部失败则回滚恢复。安装显式带 `--no-frozen-lockfile`：备份不包含 `pnpm-lock.yaml`，profile 里旧 lockfile 与新 `package.json` 必然对不上，而宿主用 `CI=true` 启动子进程，pnpm 在 CI 下默认冻结 lockfile，不加这个参数会在装任何东西之前就报 `ERR_PNPM_OUTDATED_LOCKFILE`。版本建议标为「换成旧版本」的依赖例外：即使本机已经装着一个别的版本，也会让 pnpm 把它换成钉住的那个（慢路径 `pnpm add` 带 `--save-exact`，不把精确版本改回 `^` 范围）
6. **启动预检**：仍无法解析、或补丁缺失/损坏的 bundle 从 profile 移除并在界面报告
7. 重启 DSH 后生效

恢复流程从头到尾都在同一个弹窗里：上方是阶段流程条、进度条与已用时间，下方是固定高度的插件清单；弹窗在建议、进行中、完成、失败、已取消之间原地切换，不必盯着空白等。六个阶段依次是读取备份、格式校验、写入文件、依赖比对、安装依赖、启动自检，每段带状态、耗时与一句明细（读到多少字节、核对了多少个文件、写回多少、缺哪些插件、pnpm 解析了多少包）。耗时最长的装依赖阶段有确定或不确定进度条和已用时间；清单里的插件状态原地更新，不会一直往下堆；点「运行日志」展开完整日志，pnpm 的报错尾部会自动滚到底。完成后主页面只保留一行状态条（状态、`N/M · 已用 …`，完成后是用时与摘要），点「查看详情」可随时重开弹窗；刷新页面后进度也会自己接回来，进度状态存在宿主，不是浏览器里的临时变量。

没装上的插件在恢复结束后进入「未恢复插件」卡片（见上文），不会静默消失。

> 恢复完成态会在弹窗里直接提示「需要重启 DSH 才会生效」：新装的插件与被覆盖的配置都在下次启动时加载，重启前跑的还是恢复前的代码。不再另弹重启窗口，点「知道了」或按 Esc 收起弹窗。

> 为什么第 1 步要卡这么死：备份来自另一台机器、也可能来自别的工具。少了 `package.json` 的备份能「恢复成功」，但插件一个都装不回来；而不是本插件的 JSON 被当成合法备份写进 profile，问题会拖到重启才以别的形式爆出来。宁可现在报错，也不要把坏数据落到磁盘上。

> 为什么需要第 4、6 步：dsh 启动加载器读取 `dsh.profile.bundles` 时，遇到第一个无法解析的包名就会整个 profile 启动失败，而且要到下一次重启才暴露。错误信息与导致它的恢复操作毫无关联，用户只能进恢复模式自救。备份来自另一台机器时（`link:` 依赖指向对方磁盘路径）这种情况很常见，所以恢复流程必须主动清理，而不是「恢复成功、重启崩溃」。

第 4 步现在只是对旧备份的兜底：新版本写出的备份已在备份端剥离这些依赖（见上文「备份端剥离机器本地依赖」），从源头避免了对端需要做这种破坏性清理。

## 版本建议（备份与恢复共用）

DSH 与插件版本经常错位：DSH 升级后，本机装的插件可能已不适配新宿主；把备份恢复到另一台（或另一个版本的）DSH 上，也要先挑出合适的版本。备份和恢复共用同一个版本建议器（`src/advisor.ts`）：以当前正在运行的 DSH 版本为目标，逐个插件判断「这个确切版本有没有声明支持它」。

### 怎么判定

- 目标版本取自正在运行的宿主包（`@deepseek-ai/dsh` 的 `package.json` 的 `version`），不是猜的、也不用填
- 插件的声明按与市场相同的读法：`engines.dsh`（顶层优先，其次 `dsh.engines.dsh`）一票决定；没有它时检查所有 `@deepseek-ai/dsh*` 的 `peerDependencies` 与 `dependencies`，全部满足才算适配。范围判定与市场共用同一份 semver 代码（`src/semver.ts` 抄自 `dsh-market/src/check.ts`，含预发布版本）。与市场发现层的差别：这里对 peer 范围从严，不做「隐式上界外延」
- 三种结论：适配（显式声明且满足当前 DSH）、不适配（显式声明且不满足）、没说明（没声明任何范围，或范围写法读不懂）
- 只有「显式适配」才会被当成可替换的版本；「没说明」永远不会导致插件被换掉或剔除

### 备份时

| 本机情况                        | 备份的 `package.json` 里记什么                                                                                                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已安装，声明适配                | 依赖写的是普通仓库版本范围时，记下当前安装的确切版本，换台机器照着装，不会漂移到更新的版本；`npm:` 别名、`github:` / `git+…`、本地路径等照原样保留并标注「不是仓库版本号」，不会换成裸版本号改变来源 |
| 已安装，声明不适配              | 到已发布版本里找声明适配当前 DSH 的最新版本，备份里改记它；一个都没有就这份备份先不带它（依赖与 `bundles` 一并去掉）                                                                                 |
| 没说明适配范围 / 读不到本机安装 | 原样保留备份里的版本范围，标注「没说明适配范围」「没核对上」                                                                                                                                         |
| 仓库里明确查不到（HTTP 404）    | 当作「没有可用版本」：这份备份先不带它（依赖与 `bundles` 一并去掉），标注「仓库里找不到」（可能没公开或还没发布）；其余照常给建议，不算离线                                                          |
| 连不上插件仓库（npm 官方源）    | 没查到的照原样记下；其余照常给建议                                                                                                                                                                   |

**只改备份副本**：本机的 `node_modules` 与 profile 的 `package.json` 一个字节都不动，「备份里改记旧版本」不会把你正在用的版本降级。定时备份没有等待人选，静默按建议处理；手动备份先出建议弹窗，点「按建议备份」才上传。

### 恢复时

先按备份里的依赖写法（`^`、`~`、精确版本、dist-tag）解析出它实际会装的版本，再看这个版本：

| 情况                                                                           | 建议                                         | 恢复时实际做的                                                                                                                                                              |
| ------------------------------------------------------------------------------ | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 解析出的版本适配当前 DSH                                                       | 原样恢复                                     | 不动这一条                                                                                                                                                                  |
| 不适配，且已发布版本里有显式适配的                                             | 换成旧版本                                   | 依赖钉在该确切版本；本机已装了别的版本也会在安装阶段被换成它                                                                                                                |
| 不适配，且没有任何已发布版本声明适配                                           | 先跳过                                       | 从备份副本的依赖和 `profiles.bundles` 里去掉，不写进这次恢复。本机原来就装着的同名插件不会被卸载或停用（合并恢复不删已装插件）；它在启动时可能被 DSH 禁用，要清理需另行卸载 |
| 没说明适配范围                                                                 | 需要留意（标注）                             | 默认照备份装好但先禁用（往 profile 的 `cordis.patch.yml` 写官方同形的纯开关行）；恢复弹窗里可改选「先跳过不装」或「照原样启用」                                                                                                    |
| 版本号不是仓库版本（`workspace:` / `file:` / git 地址…）或仓库里没有满足的版本 | 标注「不是仓库版本号」「找不到这个版本」     | 照备份原样尝试安装                                                                                                                                                          |
| 仓库里明确查不到（HTTP 404）                                                   | 标注「仓库里找不到」（可能没公开或还没发布） | 照备份原样尝试安装，不改这一条；其余插件照常给建议，不算离线                                                                                                                |
| 连不上仓库 / 认不出 DSH 版本                                                   | 不给建议                                     | 照备份原样恢复（要你点确认），不会猜一个版本                                                                                                                                |

恢复失败或依赖全部装不上时的回滚、启动预检照旧。注意：在旧版 DSH（没有运行时兼容守卫的 0.2 线）上恢复时，这份建议是唯一的事前把关；若插件声明的范围与它的真实行为不符，仍只能等启动后暴露。

需要留意（`note`）的插件在恢复弹窗里三选一：「装好但先禁用」（默认，最保守）、「先跳过不装」、「照原样启用」；选择会纳入计划指纹，切换后重新核对，期间选项与主按钮会锁住。

### 设置页里的样子

设置页整体换成「纸 · 墨 · 朱」的纸面主题（浅色 / 深色都支持，跟随系统或页面主题）：根标题和印章是宋体、版本号等宽、主按钮朱砂色；表单与各区域的布局不变。

- 点「立即备份」或「恢复」后，设置页上盖一张「纸 · 墨 · 朱」的浮动弹窗（备份与恢复都最宽 600px，正文里不再插入一大块卡片）：一句结论（如「3 个插件能恢复，1 个会换成适配这台 DSH 的旧版本，1 个先跳过。」）、主按钮（按建议备份 / 按建议恢复 / 照常备份 / 照原样恢复）与「取消」；备份时最后一行「展开看看这 N 个插件」才展开明细，展开后和恢复弹窗一样是类别 Tab 与固定高度清单
- 弹窗里的字号和控件与设置页同一档：结论是 15px 无衬线半粗，正文 13px，按钮 13px、圆角 6px（与「保存设置」「恢复」同高），明细名称 13px、说明 12px、脚注 11.5px；只有数字/版本号仍用等宽朱砂色强调
- 备份与恢复的清单都按类别 Tab 展示、只滚清单本身：恢复弹窗是全部 / 原样恢复 / 换版本 / 先跳过 / 随 DSH 提供 / 需要留意 / 其他，备份卡片展开后是全部 / 记下版本 / 改记旧版本 / 不带 / 随 DSH 提供 / 需要留意（只显示有内容的类别，带数量，←/→/Home/End 可切换）；清单固定高度 `clamp(180px, 32vh, 260px)`（弹窗内约 236px，≤720px 窄屏 `clamp(150px, 26vh, 210px)`），整张弹窗不跟着滚，切 Tab 或类别变化时清单回到顶部，仅状态更新保留原滚动位置。每行按结果说明依据：换成旧版本（旧版本划线，旁边给朱砂色新版本）、先跳过、原样恢复 / 跟着 DSH 走、需要留意（琥珀色「没核对」「没说明适配范围」）。恢复建议态若存在「需要留意」的插件，弹窗里还有三选一（默认「装好但先禁用」，可改「先跳过不装」或「照原样启用」），切换后重新核对，期间选项与主按钮锁住。恢复清单每项显示版本与状态徽标：建议态是原样恢复 / 换版本 / 先跳过 / 随 DSH 提供 / 需要留意 / 待核对，开始恢复后是待处理 / 安装中 / 已恢复 / 失败 / 已跳过 / 已存在 / 待核对 / 未执行 / 已装但禁用
- 备份进行中主按钮变成「正在备份…」并禁用、带转圈，完成后右上盖章「已备份」并报出大小，取消盖章「已取消」（灰章）并写明没有上传、也没有改动任何东西，可「重新看看」或「收起」。恢复的进行中 / 完成 / 失败状态都在同一弹窗：进行中标题是「正在<阶段>」并带进度条与阶段流程条，底部提示「恢复进行中，完成前不能关闭」；完成时盖章「已恢复」并报出用时与摘要，底部主按钮「知道了」；取消时盖章「已取消」并写明没有恢复任何东西、本机也没改动，可「收起」或「重新看看」
- 弹窗是模态的：打开时锁住背景滚动、焦点移入弹窗，Tab / Shift+Tab 只在弹窗内可聚焦元素间循环；Esc 在建议态等同「取消」，已取消后再按 Esc 才收起，进行中按 Esc 不会关窗，也不会连带关掉宿主的设置页；关闭后焦点还给打开它的那个按钮。主页面恢复时只显示一行状态条（`aria-haspopup="dialog"`）：状态、`N/M · 已用 …`（完成后是用时 + 摘要），未完成时底部带进度轨，右侧「查看详情 ›」，点击重开恢复弹窗；恢复完成后「需要重启 DSH」的提示就在弹窗完成态里，不再另弹重启窗口
- 备份失败时弹窗回到可重试的建议状态并弹原有 toast；恢复失败则留在弹窗的失败态、不弹 toast，按原因区分「另一个窗口正在恢复」「没收到宿主的回复」「已自动回滚」「还没写入任何文件」「没有自动回滚（已写文件保留）」等说明，底部「关闭」。既有区域（配置表单、备份预览）沿用原布局只换配色，旧的恢复进度卡与重启弹窗已移除
- 点「按建议备份 / 按建议恢复」后，后端执行的是你刚才看到的那一份建议，不会在点击时悄悄重新查一遍。若等待期间插件清单、DSH 版本或 Gist 备份内容变了，旧建议作废（`plan_stale`），不会上传或写入；弹窗回到新算出的建议并提示「情况有变化，请再看一眼」，由你重新决定

### RPC 与程序接口

- `POST /dsh-market-gist-autosync/rpc` 新增两个只读动作：`{action:"planBackup"}` 返回 `{ok,advice,planId,expiresAt}`；`{action:"planRestore",gist}` 返回 `{ok,gistId,advice,planId,expiresAt}`。`planRestore` 走与真正恢复相同的门禁（token、解析 Gist id、下载、严格校验、`.npmrc` 拒收），只读不写
- `backupNow` 与 `restore` 接受 `compat: true`：按建议处理；不传或 `false` 为旧行为（照原样）。定时备份内部等价于 `compat: true`，没有等待人选，按当时情况现算
- `backupNow` 与 `restore` 还接受 `planId`（配合 `compat: true`）：后端用一张只存在内存里的待确认建议表（`PlanStore`，`src/plans.ts`）核对你确认的是不是刚才展示的那一份。每张建议 5 分钟有效、最多同时保留 16 张、只能成功使用一次；执行前比对指纹（备份：宿主版本 + 当前 `package.json` 的依赖清单；恢复：宿主版本 + 原始 Gist 内容 + note 处理方式（notePolicy））。不一致、过期、用过了或模式不对，一律返回 `{ok:false,code:"plan_stale",error:"…"}`，不写文件也不上传，由前端重新出建议。不传 `planId` 时保持旧行为，按当前情况重新计算
- 恢复完成文案只在建议确实生效时报告「已按你确认的建议处理了 N 个插件（换版本 x 个，跳过 y 个）」；离线或认不出 DSH 等未应用建议的情况只说明「备份按原样恢复」
- `advice` 结构：`{mode, status: "ok" | "offline" | "no_host" | "no_plugins", hostVersion, counts: {keep, switch, skip, note}, headline, sub, items: [{name, action: "keep" | "switch" | "skip" | "note", from, to?, title, reason}]}`
- 纯函数与测试接口也导出自 `lib/index.js`：`manifestFacts`、`hostCompatibility`、`publishedVersions`、`resolveSpec`、`newestCompatible`、`planBackup`、`planRestore`、`applyBackupAdvice`、`applyRestoreAdvice`、`PACKUMENT_NOT_FOUND`、`planBackupNow`、`planRestoreFromGist`、`pendingPlans`、`PlanStore`、`backupPlanFingerprint`、`restorePlanFingerprint`。测试可注入 `hostVersion` / `fetcher` / `profileDir`；`fetcher` 对 HTTP 404 返回 `PACKUMENT_NOT_FOUND`（明确「仓库里没有」），对断网 / 超时 / 其他非 2xx 返回 `null`（未核对）。生产只读 `GET https://registry.npmjs.org/<包名>`（每包每次建议最多一次，只在备份时对不适配的插件查、恢复时逐个查）

## 开发

```bash
pnpm build   # Vite 8 (rolldown) 把 host 半打包为单文件 ESM 到 lib/
```

测试脚本（`scripts/`）：

| 脚本                           | 覆盖点                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `smoke-apply.mjs`              | 真实 cordis apply + RPC handler 级端到端验证                                                                                                                                                                                                                                                                                                                                                                         |
| `itest-host-compat.mjs`        | 真宿主联调（当前开发栈，0.3 线）：真 cordis + 真 `dsh-host-webserver` 挂载插件，夹具通过 `webserver/authorize` 放行测试 Peer，真实 HTTP 验证 RPC 姿态（200 / 跨源 403 / GET 405 / dispose 释放端口）                                                                                                                                                                                                                 |
| `itest-host-compat-0.2.mjs`    | 真宿主联调（0.2 线下限）：0.2.2-rc.5 固定夹具栈 + 真 storage 栈（真 hub / 真 domain 层 / 内存 kv backend），断言插件真打开 `gist_autosync` 域、预置记录经 `getConfig` 闭环返回、无认证准入下路由直接 200                                                                                                                                                                                                             |
| `itest-compat.mjs`             | 备份格式与 dshmarket 恢复完全兼容                                                                                                                                                                                                                                                                                                                                                                                    |
| `itest-restore.mjs`            | 合并恢复语义（现有插件被保留）                                                                                                                                                                                                                                                                                                                                                                                       |
| `itest-restore-safety.mjs`     | 恢复不穿过符号链接/目录联接写到 profile 之外；`..` 逃逸、目录占在文件位被拒                                                                                                                                                                                                                                                                                                                                          |
| `itest-install-safety.mjs`     | 恢复后已安装插件不丢失                                                                                                                                                                                                                                                                                                                                                                                               |
| `itest-module-resolution.mjs`  | 打包产物模块解析                                                                                                                                                                                                                                                                                                                                                                                                     |
| `itest-strict-validation.mjs`  | 严格校验拒绝非法备份：格式名、版本、缺 `package.json`、2 MB 上限等 19 个用例                                                                                                                                                                                                                                                                                                                                         |
| `itest-storage.mjs`            | 上传记录 dsh-storage 域读写/迁移                                                                                                                                                                                                                                                                                                                                                                                     |
| `itest-profile-detect.mjs`     | 当前 profile 识别（desktopProfiles / argv / env / 兜底）                                                                                                                                                                                                                                                                                                                                                             |
| `itest-boot-check.mjs`         | 启动预检：无法解析、补丁缺失/损坏的 bundle 被捕获并移除；`!!js` 补丁不被误判；「未知」不被当成「缺失」                                                                                                                                                                                                                                                                                                               |
| `itest-backup-strip.mjs`       | 备份端剥离机器本地依赖；本机 profile 不被改写；并集合并保证本机不丢东西                                                                                                                                                                                                                                                                                                                                              |
| `itest-hidden-dirs.mjs`        | 隐藏目录整体不进备份（`.plugin-manager` / 缓存 / `.git`），隐藏文件（`.env`）保留；`*.bak`、`pnpm-lock.yaml`、`node_modules` 跳过；旧 `config.json` 的 `includePluginLogs` / `includeLock` 被丢弃；恢复仍接受带日志的旧备份、但跳过 `run.json`                                                                                                                                                                       |
| `itest-security-hardening.mjs` | 吸收自 dshmarket 的四条安全修补：`*.tmp` 残片不进备份且不误伤 `*.tmpl`；合并时 `scripts` / `pnpm.onlyBuiltDependencies` / `allowBuilds` / `hooks` 只认本机；校验阶段拒绝各种写法的 pnpmfile；Gist 恢复拒收带 `.npmrc` 的备份并给出可行动的报错（69 项检查）                                                                                                                                                          |
| `itest-advisor.mjs`            | 版本建议器：manifest 读取优先级与适配判定、已发布版本解析、备份 / 恢复两端的 keep / switch / skip / note、宿主自带插件的 `host` 标记与单独计数（全宿主清单只处理配置文件）、非仓库写法（`npm:` 别名 / GitHub / git URL）不被备份改写成裸版本号、离线 / 认不出 DSH / 无插件等边界、`apply*Advice` 不改动入参；404 与断网分开处理（备份跳过并标注、恢复保留原样并标注，混合情况仍保留已确定的 404 结论）（115 项断言） |
| `itest-note-policy.mjs`         | note（需要留意）插件恢复三选一：计划指纹纳入 `notePolicy`；从安装包 `dsh.bundle.patch` 提取 row id 并写 `disabled: true` 纯开关行（幂等、已有行）；取不到 row id / 无 bundle / 管理类 bundle 时降级；`applyRestoreAdvice` 各策略（80 项断言） |
| `itest-plans.mjs`              | 待确认建议表：确认时返回的正是展示过的那一份建议、一次性使用、模式不符不消耗、指纹变化作废、过期清理、容量淘汰；备份 / 恢复指纹只随相关输入（备份：依赖清单 + 宿主版本；恢复：原始 Gist 内容 + 宿主版本 + notePolicy）变化（34 项断言）                                                                                                                                                                                                                       |
| `itest-repin.mjs`              | 「换成旧版本」落到实处：已装的不兼容副本被换成钉住的版本，快路径 `pnpm install` 与慢路径 `pnpm add --save-exact` 都保持精确版本，未被建议换版本的已装插件不动（21 项断言，用 PATH 里的假 pnpm 垫片，不联网）                                                                                                                                                                                                         |
| `itest-restore-report.mjs`     | 恢复报告不自相矛盾（被剔除的依赖不再被要求手动重装）                                                                                                                                                                                                                                                                                                                                                                 |
| `itest-missing.mjs`            | 信封 `stripped` 段写入与缺省（version 保持 0.2）；`missing.json` 读写、按名去重合并、装回后清除；`installMissing` 的三态结果（已发布适配装 latest、registry 404 标未发布、网络不通标稍后重试）与空清单短路（16 项断言，注入 fetcher 与假 pnpm，不联网）                                                                                                                                        |
| `diff-gists.mjs`               | 开发工具：对比两个 Gist 备份的文件树与内容差异                                                                                                                                                                                                                                                                                                                                                                       |

## 安全说明

- Token 明文保存在本地 `config.json`；更推荐设置环境变量 `DSH_GITHUB_TOKEN`（优先于配置文件）
- 备份内容可能包含 `settings.yaml` 等含 API key 的文件。Gist 为私有，但请勿改为公开

## License

[MIT](LICENSE)
