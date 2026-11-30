# Harmonic Mean Arena --- 项目设计文档

> 版本：MVP 设计稿 v0.1\
> 项目类型：长期运行的人类偏好评测（Human Preference Arena）\
> 核心任务：比较不同语言模型生成的 HyperFrames 数学解释动画\
> 首个主题：调和平均数的几何解释

## 1. 项目概述

Harmonic Mean Arena 是一个小型、公开、可复现的人类偏好评测项目。它借鉴
Code2Video Arena 的任务形式与匿名双视频比较体验，但不隶属于
Kaggle、HeyGen 或其他模型供应商。

项目固定一个数学可视化任务：**用动画解释调和平均数的几何意义**。不同语言模型接收完全相同的提示词和输出规范，生成
HyperFrames
项目，再由统一环境渲染为视频。访问者在不知道模型身份的情况下比较两段视频并投票。系统长期累积投票，计算
Elo 排名，并公开方法、模型版本、原始投票数据与统计结果。

本项目第一阶段是个人实验：投票量可能很小，可能持续数月。设计应优先保证流程简单、数据可追溯、维护成本低，而不是过早追求大规模并发或复杂反作弊。

### 1.1 MVP 目标

-   固定一个 Prompt 版本和一套视频输出规范。
-   手动或半自动调用数个模型生成 HyperFrames 源文件。
-   使用同一版本的 HyperFrames 工具链和渲染环境输出 MP4。
-   建立匿名 A/B 视频对战页面。
-   支持四种投票：A 更好、B 更好、平局、两者都不好。
-   使用 `better-sqlite3` 持久化模型、视频、对战、投票和评分历史。
-   提供排行榜、投票统计、对战历史和方法说明页面。
-   前端静态部署到 GitHub Pages；TypeScript API 与 SQLite 部署到个人
    VPS。
-   预留公开导出 CSV/JSON，以及未来同步到 Hugging Face Dataset 的能力。

### 1.2 非目标（MVP 暂不做）

-   不在访客打开投票页时实时调用 LLM 或实时生成视频。
-   不要求 Kaggle Benchmark 承担投票、数据库或用户管理。
-   不在第一版实现复杂账户系统、社交功能或评论系统。
-   不声称少量个人投票代表普遍人类偏好。
-   不把自动化视频指标或 LLM Judge 作为主要胜负依据。

## 2. 产品体验与页面设计

**页面必须美观、精致、易用。**
视觉质量是项目体验的一部分，不要把它做成默认样式的管理后台或朴素表格集合。参考专业
AI Arena /
设计工具产品的质感：清晰排版、克制的配色、充足留白、精细边框、柔和阴影、统一圆角、细腻
hover/focus 状态和流畅但不过度的动效。

### 2.1 视觉方向

-   整体：现代、简洁、具有实验室 / 数学可视化气质。
-   建议深色优先，同时支持浅色主题；避免大面积高饱和渐变。
-   使用清晰的字体层级和较大的视频展示区域。
-   视频卡片应有一致比例、边距和控制条；移动端改为上下排列。
-   A/B 标签醒目，但模型身份必须隐藏。
-   投票按钮应大、清楚、可键盘操作；投票后提供明确反馈。
-   排行榜突出排名、Elo、投票数与不确定性提示。
-   图表要有 tooltip、图例、空状态和移动端适配。
-   设计 loading、error、empty、offline、已投票等状态。
-   不要用虚假的星级、评分、用户数或活动数据装饰页面。没有真实数据时显示空状态或明确标注示例数据。

### 2.2 页面结构

1.  **首页 / Arena**
    -   项目名称、简短说明、当前 Prompt 版本。
    -   两个匿名视频并排展示。
    -   A 更好 / B 更好 / 平局 / 两者都不好四个选项。
    -   "跳过此对战"操作。
    -   说明本次比较的评价目标。
    -   展示真实累计投票数。
2.  **Leaderboard**
    -   Elo 排名、模型公开名称、投票数、胜率、平局率。
    -   显示排名不确定性或样本量提示。
    -   支持按 Prompt 版本筛选（MVP 可只有一个）。
    -   低样本模型标注"数据不足"，不要制造确定性。
3.  **Statistics**
    -   总投票数、已完成对战数、参与模型数。
    -   A/B 胜负、平局、两者都不好比例。
    -   模型 Elo 随时间变化曲线。
    -   模型对战矩阵（可在后续版本加入）。
    -   所有统计必须来自真实数据库数据。
4.  **Battle History**
    -   最近对战记录、投票结果、发生时间。
    -   是否允许公开展示视频和匿名投票结果由配置决定。
    -   默认不公开 voter 标识或 IP 等个人信息。
5.  **About / Methodology**
    -   项目目的、任务描述、Prompt 版本、输出规格。
    -   盲测和随机左右位置规则。
    -   Elo 算法说明及参数。
    -   模型名称、精确模型 ID、生成日期、API 提供商。
    -   说明本项目样本量小、偏好结果不代表客观质量或总体人群结论。
    -   HyperFrames 开源项目致谢及许可证说明。
6.  **Data**
    -   下载原始投票 CSV / JSON。
    -   下载模型元数据、视频元数据、评分快照。
    -   提供数据字段说明和导出时间。

## 3. 核心评测任务

### 3.1 固定任务

首个任务：**Create an animated geometric explanation of the harmonic
mean.**

要求模型生成一个短动画，通过几何图形、标注、运动和分步骤推导，解释两个正数的调和平均数：

\[ H(a,b)=`\frac{2ab}{a+b}`{=tex} \]

动画应帮助观众理解公式与几何关系，而不是仅仅展示公式。模型必须确保数学表达正确、变量定义清晰、图形关系与文字说明一致。

### 3.2 评测 Prompt 管理

Prompt 必须版本化，不要直接覆盖旧 Prompt。每次修改任务描述都创建新的
`prompt_version`，以免将不同任务产物混入同一排名。

每个 Prompt 版本至少保存： - 完整系统 / 用户提示词。 -
创建时间和变更说明。 - 输出规格。 - 参考数学事实与正确性检查清单。 -
是否为当前默认版本。

### 3.3 统一输出规范

MVP 建议固定： - 画布：1920 × 1080（16:9）。 - 时长：约 15
秒（允许在明确范围内，例如 12--18 秒）。 - 帧率：30 fps。 -
输出：MP4，H.264，统一音频策略（建议无音频，除非任务明确要求）。 -
字体：统一可用字体集合；记录实际字体。 - 渲染：固定 HyperFrames
版本、Node 版本、浏览器与 FFmpeg 版本。 - 所有模型都收到相同规范。 -
视频文件大小、时长、分辨率必须经过检查。

如果模型输出
HTML/JS，先进行静态检查和沙箱渲染；不允许不受信任的生成代码直接在生产
API 进程中执行。渲染工作应在隔离进程或容器中进行。

### 3.4 生成记录

每次生成都应保存： - provider（例如 OpenRouter、Kaggle Model Proxy、官方
API）。 - provider model ID 和显示名称。 - 模型版本 /
snapshot（如果供应商提供）。 - Prompt 版本。 -
生成参数（temperature、max tokens 等，若适用）。 - 原始模型响应和
HyperFrames 源文件。 - 生成时间、状态、错误信息。 -
渲染器版本、渲染参数、最终视频路径。 -
内容哈希（用于确认文件是否变化）。

不要把 API Key、访问令牌或私密请求头写入数据库公开字段或前端。

## 4. 匿名 A/B 投票规则

### 4.1 对战流程

1.  后端从符合条件的视频池选择两个不同模型的视频。
2.  只向前端返回匿名 video ID、视频地址和必要的展示元数据。
3.  随机决定 A/B 左右位置，避免固定位置偏差。
4.  同一场对战的两个视频都应属于同一个 Prompt 版本和相同输出规格。
5.  用户选择 A、B、平局或两者都不好，也可以跳过。
6.  后端保存投票，并更新模型评分。
7.  返回成功状态和下一场对战。

### 4.2 投票结果定义

-   `A_WIN`：A 更好。
-   `B_WIN`：B 更好。
-   `TIE`：两者一样好。
-   `BOTH_BAD`：两者都不好。
-   `SKIP`：跳过，不计入评分；可记录为匿名事件用于分析对战难度，但不应当成投票。

`BOTH_BAD`
不等于平局。它表示两段视频都未达到可接受水平，建议单独统计，不直接作为
Elo 平局更新。`TIE` 才按平局处理。

### 4.3 盲测要求

-   投票 API 不向公开前端暴露模型身份。
-   视频文件名、URL 路径和 HTML metadata 不得泄露模型名称。
-   对战结束后可以在历史 / 管理页面揭示模型身份（如项目选择公开）。
-   A/B 位置必须随机化，并在数据库保留真实映射。
-   同一对视频可限制同一匿名用户重复投票。
-   不要声称这是严格双盲：项目维护者仍可能知道视频来源。

### 4.4 用户识别与反滥用

MVP 不强制注册。可生成随机匿名 voter token，保存在浏览器
localStorage，并以服务端哈希形式存储。不要把 IP 当作公开用户 ID。

可选的轻量保护： - 每个 voter token 对同一 battle 只能投一次。 - API
速率限制。 - 服务端验证 battle 状态和视频映射。 -
对重复请求使用幂等键。 -
记录必要的滥用诊断信息，但尽量少收集个人数据。 -
明确隐私说明与数据保留策略。

匿名 token
不是强身份验证，用户清除浏览器数据或更换设备仍可能再次投票。项目应如实说明，MVP
不保证防止恶意刷票。

## 5. 评分与统计

### 5.1 Elo

MVP 使用 Elo 作为易理解的动态偏好排名。建议初始分数 1000，K 因子先设为
32，并将参数放入配置。

标准预期分数：

\[ E_A=`\frac{1}{1+10^{(R_B-R_A)/400}}`{=tex} \]

实际得分： - A 胜：(S_A=1)，(S_B=0)。 - B 胜：(S_A=0)，(S_B=1)。 -
平局：双方均为 (0.5)。

更新：

\[ R'\_A=R_A+K(S_A-E_A) \]

\[ R'\_B=R_B+K(S_B-E_B) \]

`BOTH_BAD` 不更新 Elo，但单独累计。跳过不写入正式投票或不计分。

注意：Elo
依赖对战分配机制，且低样本时波动大。排行榜必须同时显示投票数，并明确提示样本量不足。

### 5.2 排名与统计建议

MVP 展示： - Elo。 - 已计分对战数。 - 胜 / 负 / 平。 -
胜率（明确分母定义）。 - 两者都不好被选中的次数。 - 最近一次对战时间。 -
Elo 时间序列。

胜率定义应写清楚。可采用
`wins / (wins + losses)`，不把平局放入分母；也可以额外提供含半分平局的
score rate。不要混用。

后续可以增加 Bradley--Terry 模型作为对 Elo 的补充分析，并给出 bootstrap
置信区间。不要在 MVP 中把小样本 Elo 包装成精确的客观能力分数。

### 5.3 对战抽样

简单随机抽样可能导致热门模型被反复比较，而新模型长期没有数据。建议后端逐步支持： -
优先选择对战次数较少的模型。 - 避免近期重复出现相同视频对。 -
让不同模型的对战数尽量平衡。 - 保留随机性，避免用户预测下一场结果。 -
如果模型池只有两个模型，则按可用组合抽取。

## 6. 技术架构

### 6.1 总体架构

``` text
                 ┌─────────────────────────────┐
                 │ GitHub Pages                │
                 │ TypeScript + React + Vite   │
                 │ Arena / Leaderboard / Stats │
                 └──────────────┬──────────────┘
                                │ HTTPS JSON API
                                ▼
                 ┌─────────────────────────────┐
                 │ VPS                         │
                 │ Node.js + TypeScript        │
                 │ Fastify (建议)              │
                 │ Vote API / Elo / Exports    │
                 └──────────────┬──────────────┘
                                │
                                ▼
                 ┌─────────────────────────────┐
                 │ better-sqlite3              │
                 │ SQLite + WAL                │
                 └─────────────────────────────┘

     Video assets: VPS static directory or object storage/CDN
     Optional archive: Hugging Face Dataset (periodic export)
     Model generation: offline scripts / provider adapters
     Rendering: HyperFrames CLI in isolated worker/container
```

### 6.2 技术选型

-   语言：TypeScript，前后端共享类型。
-   前端：React + Vite + TypeScript。
-   样式：Tailwind CSS（或 CSS Modules；选择一种并保持一致）。
-   UI：优先自定义设计系统，避免堆叠默认组件。
-   图表：ECharts 或 Recharts（二选一）。
-   后端：Node.js + TypeScript + Fastify。
-   数据库：SQLite + `better-sqlite3`。
-   数据校验：Zod。
-   API：REST JSON。
-   前端部署：GitHub Pages + GitHub Actions。
-   后端部署：个人 VPS，Nginx/Caddy 反向代理，HTTPS。
-   视频：VPS 静态文件服务或对象存储/CDN。
-   生成 / 渲染：离线脚本，HyperFrames CLI。
-   测试：Vitest；API 集成测试使用临时 SQLite 数据库。

### 6.3 better-sqlite3 注意事项

-   使用 `better-sqlite3`，并安装社区类型：`@types/better-sqlite3`。
-   数据库初始化时设置 `journal_mode = WAL`。
-   设置合理的 `busy_timeout` 和外键约束。
-   使用 prepared statements。
-   多条相关写入放在同步事务中。
-   不要在 `db.transaction()` 回调中使用 `async` /
    `await`，也不要在事务中执行网络请求。
-   数据库文件、`-wal`、`-shm` 文件必须位于持久化磁盘。
-   做定期备份；备份时采用 SQLite
    安全备份方式或短暂停写后复制，不能随意只复制正在写入的主 DB 文件。
-   SQLite
    对单机、小规模写入非常合适；如果未来出现高并发、多实例写入，再评估
    PostgreSQL。

## 7. 数据库初步设计

所有主键建议使用 UUID 或 ULID 字符串。时间统一保存 UTC ISO 8601 字符串或
Unix milliseconds，并在 API 中明确格式。

### 7.1 `prompts`

-   `id`
-   `version`（唯一）
-   `title`
-   `prompt_text`
-   `spec_json`
-   `change_notes`
-   `is_active`
-   `created_at`

### 7.2 `models`

-   `id`
-   `provider`
-   `provider_model_id`
-   `display_name`
-   `model_version`
-   `notes`
-   `created_at`
-   `is_active`

同一个 provider model ID 的不同 snapshot / 版本应能够区分。

### 7.3 `generations`

-   `id`
-   `model_id`
-   `prompt_id`
-   `provider_request_id`（可空）
-   `parameters_json`
-   `raw_output_path`
-   `source_path`
-   `status`（queued / generated / rendered / failed）
-   `error_message`
-   `created_at`
-   `rendered_at`

### 7.4 `videos`

-   `id`
-   `generation_id`
-   `video_path`
-   `duration_ms`
-   `width`
-   `height`
-   `fps`
-   `sha256`
-   `renderer_version`
-   `is_eligible`
-   `created_at`

### 7.5 `battles`

-   `id`
-   `prompt_id`
-   `video_a_id`
-   `video_b_id`
-   `status`（open / voted / skipped / disabled）
-   `created_at`
-   `completed_at`

`video_a_id` / `video_b_id` 是本场对战匿名 A/B
的实际顺序。模型身份映射只保存在后端数据库，不返回给投票页面。

### 7.6 `votes`

-   `id`
-   `battle_id`（唯一，防止同一 battle 多次正式投票）
-   `voter_token_hash`
-   `choice`（A_WIN / B_WIN / TIE / BOTH_BAD）
-   `created_at`

如果未来要支持每位用户对同一 battle 的规则调整，需重新设计唯一约束。MVP
先采用每场 battle 一票。

### 7.7 `rating_events`

保存每次评分变化，确保可审计、可重算： - `id` - `vote_id` - `model_id` -
`rating_before` - `rating_after` - `delta` - `created_at`

模型当前 Elo 可放在 `model_ratings`
快照表，也可从事件重算。建议保存事件并维护快照。

### 7.8 约束与索引

-   `votes.battle_id` UNIQUE。
-   `battles.video_a_id != video_b_id`。
-   两段视频必须属于同一 Prompt 版本。
-   两段视频必须来自不同模型（MVP 规则）。
-   `video_id`、`model_id`、`prompt_id`、`created_at` 建索引。
-   启用 SQLite foreign keys。

## 8. API 草案

所有 API 返回统一 JSON 结构，错误使用正确 HTTP 状态码。API 前缀
`/api/v1`。

### 公开 API

-   `GET /api/v1/battles/next`
    -   获取下一场匿名对战。
    -   返回 battle ID、A/B 视频 URL、时长和展示所需元数据。
    -   不返回模型身份、provider、原始文件名等泄露信息。
-   `POST /api/v1/battles/:id/vote`
    -   Body：`{ choice, voterToken, idempotencyKey }`
    -   校验 battle 状态、投票选项、重复投票和速率限制。
    -   原子保存 vote、rating events 和最新 rating。
    -   返回成功结果和下一步提示。
-   `POST /api/v1/battles/:id/skip`
    -   记录跳过（是否保存 skip event 由配置决定），不更新 Elo。
-   `GET /api/v1/leaderboard`
    -   返回公开模型名、Elo、对战数、胜负平统计、样本量标记。
-   `GET /api/v1/stats/overview`
    -   返回总投票数、对战数、结果分布、模型数等。
-   `GET /api/v1/stats/ratings-history`
    -   返回 Elo 时间序列。
-   `GET /api/v1/history`
    -   返回最近对战记录；是否揭示模型身份由公开策略决定。
-   `GET /api/v1/data/votes.csv`
    -   下载去标识化投票 CSV。
-   `GET /api/v1/data/export.json`
    -   下载数据快照。

### 管理 API（必须鉴权）

-   创建 / 修改模型。
-   导入生成结果和视频元数据。
-   启用 / 禁用视频。
-   创建 Prompt 版本。
-   重建评分。
-   导出完整数据。

管理 API 使用单独管理员 Token；Token 只保存在服务器环境变量，不进入前端
bundle。MVP 可通过命令行导入数据，减少管理 API 的开发量。

## 9. 安全、隐私与可靠性

-   API Key 仅在离线生成脚本或服务器环境变量中使用。
-   永远不要把 Kaggle、OpenRouter 或其他供应商的密钥放进 GitHub Pages。
-   前端只能访问公开 API。
-   对生成的 HTML/JS 进行隔离渲染，不要在 API 主进程中执行。
-   视频和静态资源使用随机 ID 或内容哈希命名，避免从 URL 推断模型身份。
-   API 设置 CORS 白名单、请求体大小限制、速率限制和输入校验。
-   对管理员接口进行鉴权。
-   不收集不必要的个人信息；公开说明匿名 token 的局限。
-   生产环境启用 HTTPS。
-   定期备份 SQLite 和媒体文件。
-   监控磁盘空间，避免视频文件填满 VPS。
-   数据导出不应包含 voter token hash、IP 或其他内部安全字段。

## 10. 仓库结构建议

``` text
harmonic-mean-arena/
├── apps/
│   ├── web/                 # React + Vite 前端
│   └── api/                 # Fastify + TypeScript API
├── packages/
│   └── shared/              # Zod schemas、API types、常量
├── scripts/
│   ├── generate/            # 模型调用与生成记录导入
│   ├── render/              # HyperFrames 渲染与验证
│   ├── import/              # 导入模型、视频、Prompt
│   └── export/              # CSV / JSON / HF Dataset 导出
├── data/
│   └── .gitkeep             # 本地开发数据，不提交生产 DB
├── docs/
│   ├── PROMPT_V1.md
│   ├── METHODOLOGY.md
│   └── DEPLOYMENT.md
├── .github/
│   └── workflows/
│       └── deploy-web.yml
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

可使用 pnpm workspace 管理 monorepo。不要把生产 SQLite 数据库或大体积
MP4 提交到 Git 仓库。

## 11. 部署方案

### 11.1 GitHub Pages

-   只部署 `apps/web` 构建出的静态文件。
-   使用 GitHub Actions 自动构建和发布。
-   Vite `base` 路径必须适配 GitHub Pages
    的仓库子路径；使用自定义域名时再调整。
-   前端 API Base URL 通过构建环境变量配置。
-   CORS 仅允许正式站点域名和本地开发域名。
-   视频使用 VPS / 对象存储 URL，不要把大量 MP4 放入 Pages 构建产物。

### 11.2 VPS

-   部署 Node.js API。
-   使用 systemd 或 Docker Compose 保持进程运行。
-   Nginx / Caddy 负责 HTTPS 和反向代理。
-   SQLite 放在持久化目录，例如
    `/var/lib/harmonic-mean-arena/arena.sqlite`。
-   视频放在独立媒体目录，定期备份。
-   API 与静态视频可使用同一域名不同路径或不同子域名。

### 11.3 Hugging Face Dataset（可选）

后续可以定期将去标识化的公开投票记录导出为 CSV / Parquet 并推送到
Hugging Face Dataset，作为公开数据档案。不要让 HF Dataset
成为实时投票数据库；SQLite 是唯一权威数据源。同步过程必须使用稳定的 vote
ID 做去重，避免重复追加。HF Token 只保存在 VPS Secret 中。

## 12. 开发里程碑

### Phase 0：项目骨架

-   初始化 TypeScript monorepo。
-   建立 React/Vite 前端和 Fastify API。
-   配置共享类型、lint、format、测试。
-   配置 better-sqlite3 和数据库迁移。

### Phase 1：静态数据与漂亮的 Arena UI

-   导入至少 4 个模型、8--12
    个视频（如果暂时没有真实素材，用明确标注的本地占位视频）。
-   完成首页、视频播放器、四种投票按钮的视觉与交互。
-   完成排行榜、统计、About 页面。
-   确保移动端可用。

### Phase 2：真实投票闭环

-   实现 next battle API。
-   实现投票、跳过、匿名 token。
-   实现事务写入和 Elo 更新。
-   实现重复投票保护和速率限制。
-   编写 Elo 单元测试和 API 集成测试。

### Phase 3：管理与数据导入

-   编写 CLI 导入模型、Prompt、生成结果和视频。
-   自动验证视频规格和哈希。
-   添加数据导出 CSV/JSON。
-   添加评分重算命令。

### Phase 4：部署

-   GitHub Pages 部署前端。
-   VPS 部署 API、SQLite 和视频资源。
-   配置 HTTPS、CORS、备份和日志。
-   用真实手机和桌面浏览器测试视频播放与投票。

### Phase 5：公开实验

-   发布方法说明和 Prompt。
-   发布模型版本、生成日期与视频源文件（如许可允许）。
-   允许社区提交反馈。
-   定期导出公开数据集。
-   有足够数据后再评估 Bradley--Terry、置信区间和更公平的对战抽样。

## 13. 验收标准（MVP Definition of Done）

-   [ ] 同一个 Prompt 版本的不同模型视频可以被导入。
-   [ ] 页面能匿名、随机展示两个不同模型的视频。
-   [ ] 页面不会泄露 A/B 的模型身份。
-   [ ] 四种正式投票结果都能提交。
-   [ ] 刷新页面后投票仍然保存在 SQLite。
-   [ ] 同一 battle 重复提交不会重复计分。
-   [ ] Elo 更新正确，并有单元测试覆盖胜、负、平。
-   [ ] `BOTH_BAD` 不错误地作为平局更新 Elo。
-   [ ] 排行榜和统计由真实 API 数据驱动。
-   [ ] 原始投票可导出 CSV / JSON。
-   [ ] GitHub Pages 可访问，VPS API 使用 HTTPS。
-   [ ] API 密钥不出现在前端构建产物或 Git 历史中。
-   [ ] 页面视觉精致，桌面和移动端布局完整。
-   [ ] 空状态、加载状态、错误状态和投票成功状态均已设计。
-   [ ] 方法说明明确披露样本量小、个人偏好和匿名投票限制。

## 14. 给实现代理 / 新上下文的执行指令

请把本文件作为项目的产品与技术基线。开始时先检查当前工作目录和已有代码，不要未经确认覆盖用户文件。

推荐按里程碑实现，不要一次性生成所有功能。第一步先建立 TypeScript
monorepo、共享类型、数据库 schema/migrations
和有真实设计质量的前端页面骨架；然后再逐步完成投票
API、Elo、导入和部署。

特别要求： 1. 全项目使用 TypeScript；不要把主业务逻辑写成 Python。Python
可以作为可选的离线分析工具，但不是核心运行时。 2. 数据持久化必须使用
`better-sqlite3`，不要擅自换成 Prisma/Postgres/云数据库。 3.
页面必须美观、有完整设计系统和响应式布局；不要交付只有默认组件和表格的粗糙后台。
4. HyperFrames
用于生成与渲染视频；投票网站不需要在浏览器中运行模型生成代码。 5.
所有模型生成在离线脚本或受控 worker 中完成，投票 API
只负责展示、投票和统计。 6. 先保证单机 VPS + SQLite
的可靠闭环，再考虑扩展。 7. 任何示例数据必须显式标记为
demo，不可混入真实排行榜。 8. 不要声称与 Kaggle Code2Video Arena
有官方关系；项目应有自己的名称、UI 和品牌。 9. 遵守 HyperFrames 仓库的
Apache-2.0 许可证及相关 NOTICE / attribution
要求；复用其源码或资产时检查具体文件的许可。 10.
每个阶段完成后运行测试并汇报变更、运行方式和未完成事项。

## 15. 参考链接

-   HyperFrames GitHub：https://github.com/heygen-com/hyperframes
-   HyperFrames 文档：https://hyperframes.heygen.com/introduction
-   GitHub Pages 文档：https://docs.github.com/en/pages
-   better-sqlite3：https://github.com/WiseLibs/better-sqlite3
-   Fastify：https://fastify.dev/
-   Hugging Face Datasets：https://huggingface.co/docs/datasets/
-   Hugging Face Hub：https://huggingface.co/docs/hub/
