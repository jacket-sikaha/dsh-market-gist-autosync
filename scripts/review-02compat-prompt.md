你是外部评审人，任务是审查一段"0.2-pinned host-compat 联调测试"工作的证据链，找出过度声明、证据薄弱和潜在缺陷。请只依据你实际读到的文件内容下结论；读不到的文件要在报告里明说。

## 背景
插件仓库 D:\study\dsh-market-gist-autosync（DSH 插件 dsh-market-gist-autosync，当前版本 0.3.0）。插件声明 peer 兼容范围 ">=0.2.1-rc.1 <0.4.0-0"。开发依赖已升到 0.3 栈（cordis 4.2.1、dsh-host-webserver 0.3.0-rc.4 等）。为验证 0.2.x 下限不是"只声明没测试"，我添加了一个固定在 0.2 宿主栈上的真联调测试：

- fixture 目录 scripts/host-compat-0.2/：package.json 固定依赖 cordis@4.1.0、@deepseek-ai/dsh-host-webserver@0.2.2-rc.1、@deepseek-ai/dsh-storage@0.2.2-rc.5、@deepseek-ai/dsh-storage-domain@0.2.2-rc.5（.gitignore 排除 node_modules/、package-lock.json、plugin/）。
- scripts/host-compat-suite.mjs：共享测试套件（32 项检查），0.3 和 0.2 两个入口共用。
- scripts/itest-host-compat.mjs：0.3 入口（开发依赖栈 + authorize 放行 fixture + StorageStub）。
- scripts/itest-host-compat-0.2.mjs：0.2 入口（按需 npm install fixture；复制 ../lib/index.js 到 fixture/plugin/ 使裸导入解析到 0.2 node_modules；挂真 dsh-storage hub + 内存 kv backend 'json' + 真 dsh-storage-domain 0.2.2-rc.5 {backend:'json'}；不注册 authorize —— 0.2 无认证是 0.2/0.3 行为差异；afterMount 轮询 40×250ms 断言 openedUnits 里有 name==='gist_autosync' 的描述符，证明插件真的在 0.2 存储栈上打开了 domain）。33 项检查通过。

## 待评审声明（逐条判断证据是否充分）
1. 插件 bundle 在 0.2 宿主栈（cordis 4.1.0 + webserver 0.2.2-rc.1 + storage 0.2.2-rc.5 + storage-domain 0.2.2-rc.5）上可以加载并注册路由，HTTP 请求返回预期状态码（无 authorize、直接 200）。
2. 插件通过真实 dsh-storage → backend.kv.open(descriptorOf(spec)) → DomainFacility.open 打开了 gist_autosync domain（openedUnits 断言），不是静默回退到 config.json。
3. 32 项共享检查（配置信封/legacy-key 丢弃、previewBackup、restoreProgress 6 段状态机、失败恢复形态、跨源 403、GET 405+allow、dispose 解绑）在 0.2 栈上同样通过。
4. fixture 选择 0.2.2-rc.5 而非 rc.1 的理由：rc.1 拉入 zod 4.4.3（GHSA-mrhx-c7xc-m3w5，HIGH），rc.5 已是 zod 4.6.6 —— "这是当前 0.2.x 宿主实际会装到的版本"。
5. README/CHANGELOG 的更新如实描述了覆盖与剩余局限（0.2 kv backend 是内存实现而非真实 json 文件后端；dsh-settings 两条线都没挂载，插件 inject 只有 webServer）。

## 请读这些文件（相对 D:\study\dsh-market-gist-autosync）
- scripts/itest-host-compat-0.2.mjs
- scripts/host-compat-suite.mjs
- scripts/itest-host-compat.mjs
- scripts/host-compat-0.2/package.json
- src/index.ts（重点：inject 声明 ~L106、路由注册 ~L627、storageDomain 获取与重试 ~L415-426）
- src/storage.ts（defineDomain/domainTable 用法）
- README.md（兼容性段落 ~L43、测试表 ~L240）
- CHANGELOG.md（0.3.0 段）
- 如需宿主契约对照：scripts/host-compat-0.2/node_modules/@deepseek-ai/dsh-storage/src/*.ts 与 dsh-storage-domain/src/index.ts

## 请重点检查并标记
- 证据薄弱或过度声明之处（尤其"真 0.2 存储栈"的说法）
- afterMount 40×250ms 轮询在慢机器上的鲁棒性；断言失败的失败模式
- 内存 kv backend 替身与真实 json 文件 backend 的差异面（持久化、backupRecord、版本兼容检查）是否被测试掩盖
- fixture 供应链/可复现性（无 lockfile、gitignore 了什么、npm install 时机）
- 文档是否夸大
- 任何你发现的其它问题

输出格式：每条声明给 ACCEPT / ACCEPT-WITH-CAVEATS / REJECT + 一句理由；然后列出 MEDIUM/HIGH 问题（如有）；最后一段总评（2-3 句）。
