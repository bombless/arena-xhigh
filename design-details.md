# Harmonic Mean Arena — Dynamic Pool Design Details

> 本文是 Harmonic Mean Arena 动态视频池与按需生成的详细设计补充。与主设计文档 `harmonic-mean-arena-design.md` 一起使用。原有 TypeScript、`better-sqlite3`、React/Vite、Fastify、VPS、GitHub Pages 等技术选择继续有效。本文补充模型发现、视频库存、采样、异步生成和运维规则。

## 1. 目标与核心原则

将 Arena 设计为**由访问和投票需求驱动的动态视频池**：

1. 用户请求 Battle 时，从现有 ready 视频池抽取两个不同模型的视频。
2. Battle 创建后，后台异步安排新视频生成任务，逐步扩充或更新视频池。
3. 参赛模型必须同时出现在 API 供应商目录和配置的 Kaggle 候选榜单中。
4. 采样策略保障合格模型逐步获得曝光，避免早期入池或视频数量较多的模型垄断流量。
5. 视频生成、渲染和投票解耦；浏览器只请求 Battle、播放视频和提交投票。
6. 来源快照、生成任务、采样决策和投票可追溯；Kaggle 排名不混入 Arena Elo。

必须遵守：
- API 可调用性与 Kaggle 榜单候选资格取交集。
- 模型资格与 Arena 排名分离：Kaggle 只决定候选资格；Arena 排名只由 Arena 投票计算。
- 公平性按模型参与 Battle 的次数衡量，而不是按模型拥有的视频数衡量。
- 视频被抽中后仍留在池中，可被后续 Battle 复用。
- 生成和渲染必须异步执行，不能让浏览器请求同步等待。
- Prompt、模型 ID、生成参数、HyperFrames 版本和渲染规格必须版本化。
- 渲染失败重试复用已保存源代码，不再次调用 LLM。
- 前端响应、视频 URL、文件名、metadata 和公开日志不得泄露模型身份。

## 2. 端到端流程

### 2.1 初始启动

1. 执行模型目录同步。
2. 从 API Catalog 与 Kaggle Candidate Sources 计算 eligible 集合。
3. 通过 canonical ID 和别名映射进行匹配；不确定的名称进入人工审核，不自动猜测。
4. 对合格模型进行轻量代码生成能力检查，排除纯图像、Embedding 等不适合生成 HyperFrames 代码的模型。
5. 初始生成 10 个视频，尽量来自 10 个不同模型。若合格模型不足 10 个，才允许同一模型贡献多个不同 generation run。
6. LLM 生成源代码后，由 HyperFrames CLI lint / render，生成统一规格 MP4。
7. 只有渲染成功并通过媒体校验的视频才能进入 ready 池。
8. 初始池未达到 10 个 ready 视频时，页面显示明确等待状态，不得用假视频冒充真实参赛结果。

### 2.2 用户请求 Battle

1. 前端调用 `POST /api/battles`。
2. 后端在数据库事务中选择两个可用视频，且属于不同模型。
3. 创建 Battle，固定两个视频 ID、模型 ID（仅服务端可见）和 A/B 映射。
4. 随机决定哪个视频显示为 A，哪个显示为 B。
5. 事务中更新 assigned-use 计数，避免并发请求导致计数偏差。
6. 在同一事务中插入一个补充生成 job（outbox 风格），由 worker 后续领取。
7. 立即返回 Battle 和视频 URL，不等待生成任务。
8. 用户投票后保存 vote，并按既有规则更新 Elo。

刷新页面必须恢复同一 Battle，不得重新抽样。生成任务触发点是成功创建 Battle，而不是普通页面 GET 请求；这样可以避免刷新、爬虫和预加载无意义地消耗额度。

### 2.3 后台生成流水线

状态：`queued → generating → rendering → ready`。失败进入 `failed`，记录阶段、错误类别、错误摘要、重试次数和时间。

1. 调度器选择一个 eligible model。
2. TypeScript Provider Adapter 调用明确的模型 ID。
3. 保存模型原始输出及规范化 HyperFrames 源文件。
4. 执行格式、资源引用、文件访问和输出大小检查。
5. 使用固定版本 HyperFrames CLI 执行 lint。
6. 使用统一 render profile 渲染 MP4。
7. 使用 ffprobe 或等价工具验证时长、分辨率、帧率和编码。
8. 计算源代码和视频 SHA-256。
9. 数据库事务中将 Generation / Video 标记为 ready 并加入池子。
10. 记录 token、费用（供应商提供时）、耗时、错误和渲染环境版本。

**渲染失败重试必须复用已保存源代码；不得重新调用模型 API。** 只有模型生成本身失败，或明确创建新的 generation run，才重新调用模型。

## 3. 模型目录与资格计算

### 3.1 来源适配器

定义 TypeScript `ModelSourceAdapter` 接口，至少包括：
- `ApiCatalogAdapter`：获取 API 供应商当前模型目录。
- `KaggleLeaderboardAdapter`：获取配置的 Kaggle 榜单候选模型。
- `ModelAliasRegistry`：将来源名称映射到 canonical model ID。

不要把某个 Kaggle 页面 DOM 结构写死在业务逻辑中。优先使用官方 API、可下载数据或稳定公开格式。若榜单没有稳定接口：
- 抓取逻辑封装在独立 adapter；
- 保存抓取时间、榜单 URL、标题和原始快照哈希；
- 抓取失败时保留上一次成功快照并标记 stale；
- 不得把一次抓取失败解释为榜单模型全部下架；
- 提供管理员导入文件或人工审核流程。

具体 Kaggle 榜单来源必须配置化。首期优先选择与代码生成 / Code2Video 能力相关的榜单，不能假定所有 Kaggle 榜单都代表同一种能力。

### 3.2 API 模型目录

保存 provider model ID、展示名称、provider、可调用状态、输入输出模态、上下文长度、定价/免费层信息（如有）、同步时间和原始数据。

调用必须使用明确、稳定的模型 ID。不要用随机路由别名（例如会在多个模型间随机分发的 free router）代表一个具体参赛模型，否则无法确认实际参赛者。

“出现在 API 目录”不等于“可成功调用”。能力检查状态建议为：
- `unchecked`
- `passed`
- `failed`
- `temporarily_unavailable`

使用短小低成本的代码生成测试。临时限流不得永久判定为不兼容。

### 3.3 Canonical ID 与别名

内部使用稳定 `canonical_model_id`。别名表保存来源类型、来源模型 ID / 榜单展示名称、canonical ID、匹配方式（`manual` / `exact` / `normalized`）、审核状态和备注。

匹配优先级：
1. 已审核人工映射；
2. 稳定 ID 完全匹配；
3. 安全规范化后的精确匹配；
4. 其他情况进入人工审核。

不要仅凭模糊字符串相似度自动合并模型。不同模型版本应分别记录。若将推理档位作为独立参赛配置，必须使用独立 entrant/config ID，并在方法说明中标注。

### 3.4 Eligible 规则

```ts
eligible =
  apiCatalogModelExists &&
  kaggleCandidateExists &&
  aliasMappingApproved &&
  codeGenerationCapability === "passed" &&
  !manuallyExcluded;
```

每次同步保存 eligibility snapshot：`sync_run_id`、canonical ID、API 来源记录、Kaggle 来源记录、匹配规则、能力检查、eligible 状态/原因和时间戳。

模型不再符合资格时：
- 停止为其创建新的 generation jobs；
- 保留已有视频、Battle、votes 和 rating history；
- 不抹除历史参赛记录；
- 可标记为 `retired` / `no longer eligible`。

建议每日同步，可配置。来源暂时不可用时使用最近一次成功快照继续运行，但管理页显示 stale warning。新模型须通过来源匹配、别名审核和能力检查后才能进入 eligible 集合。

## 4. 动态视频池

### 4.1 定义

视频池是所有 `ready` 且属于当前 Prompt / 渲染规格版本的可用视频集合。抽中不会移出池子。

每个视频至少关联：canonical model / entrant、generation run、prompt version、生成参数/seed、源代码路径与哈希、MP4 路径与哈希、HyperFrames 版本、render profile、状态、创建时间、assigned Battle 次数、completed Battle 次数。

只有 `ready` 视频可以抽样。`failed`、`rendering`、`generating` 不得进入池子。

### 4.2 初始参数

以下参数必须可配置，不要散落硬编码：

| 参数 | 初始值 | 说明 |
|---|---:|---|
| `initial_pool_size` | 10 | 初始 ready 视频目标 |
| `target_pool_size` | 20 | 正常运行期目标库存 |
| `soft_pool_cap` | 30 | 软上限；公平覆盖不足时允许例外 |
| `new_videos_per_battle` | 1 | 每场新 Battle 最多触发一个补充 job |
| `global_render_concurrency` | 1 | VPS 初始渲染并发 |
| `per_model_generation_concurrency` | 1 | 同一模型并发生成上限 |
| `max_generation_retries` | 2 | 自动重试上限 |
| `max_pending_jobs` | 10 | 队列积压保护 |
| `minimum_model_battles` | 5 | 初期最低有效曝光目标 |

若 eligible 模型少于 10 个，可用不同 generation run 补足；不能把同一模型的多个视频当成多个模型。若 eligible 模型多于 10 个，初始池无法一次覆盖全部模型，应按公平队列逐步覆盖，并优先确保每个模型尽快有至少一个视频。

### 4.3 库存维护

- 视频抽中后仍留在池中。
- 跟踪每模型 ready 视频数、待生成数、参与 Battle 数、近期参与 Battle 数。
- 仅在库存低于目标、新模型加入或公平覆盖缺口较大时安排生成。
- 达到软上限后，优先补充没有视频或曝光不足的模型。
- 不自动删除历史视频；未来如需释放磁盘，采用归档策略并保留历史引用。
- 池子不足两个不同模型的 ready 视频时，返回明确 `pool_not_ready` / 503，不得用同一模型两个视频伪装成跨模型比较。

## 5. 采样策略

### 5.1 目标

每场 Battle 抽取两个不同模型，兼顾：
1. 覆盖公平：新模型和低曝光模型有机会。
2. 组合覆盖：避免反复比较同一对模型。
3. 统计价值：逐步增加 Elo 接近或排名不确定模型间的比较。
4. 视频公平：模型内部优先选择曝光较少的视频。
5. 随机性：相近权重下随机抽样，避免固定顺序偏差。

不要只按 Elo 排名抽样，也不要按模型拥有的视频数量抽样。

### 5.2 曝光计数

分别记录：
- `assigned_battles`：分配到已创建 Battle 的次数；
- `completed_battles`：收到有效投票的次数；
- `skipped_battles`；
- `abandoned_battles`；
- `recent_completed_battles`：滚动窗口有效投票数。

公平性主要使用 `completed_battles`，并用 `assigned_battles` 做辅助约束，防止大量创建但不投票。A win、B win、tie、both_bad 都计入有效曝光；skip / abandon 不计入 completed exposure。

一场 Battle 对两个模型各贡献一次曝光。不要把播放量或视频库存数当成模型曝光。

### 5.3 模型抽样权重

设最低目标曝光 `target_battles`，模型 i 的有效曝光数为 `c_i`：

```ts
deficit = Math.max(0, targetBattles - completedBattles);
coverageWeight = 1 + Math.min(deficit, targetBattles) / targetBattles;
newcomerWeight = isNewcomer ? 1.5 : 1;
uncertaintyWeight = 1 + 1 / Math.sqrt(1 + completedBattles);

modelWeight =
  coverageWeight *
  newcomerWeight *
  uncertaintyWeight;
```

这是首期简单、可解释的启发式权重，不是统计真理。参数可配置，必须用模拟测试验证覆盖效果，并记录 `sampling_policy_version`。

达到最低曝光目标后 coverage 权重下降，但不归零。新模型在入选后的前若干场曝光中获得 newcomer bonus。后续可将 uncertainty 替换为 Elo 置信区间或 Bradley–Terry 标准误，但不要过早复杂化。

### 5.4 两模型抽取

1. 从至少有一个 ready 视频且当前 eligible 的模型中构建候选集。
2. 按 `modelWeight` 加权随机抽取模型 A。
3. 排除 A，再抽取模型 B。
4. 对模型对计算重复比较惩罚；从未比较过的组合获得探索奖励。
5. Elo 接近或不确定性高的组合可获得适度奖励，但不能压过覆盖公平。
6. 库存/约束不可用时有限次数重抽，最后走安全 fallback。
7. 从 A、B 各自 ready 视频中选择使用次数较少的视频。
8. 随机交换 A/B 展示顺序。
9. 在事务中固定 Battle 视频 ID、服务端模型 ID、展示映射和采样元数据。

首期组合惩罚：

```ts
pairWeight = 1 / Math.sqrt(1 + pairCompletedBattles);
eloExploration = 1 + Math.exp(-Math.abs(eloA - eloB) / eloScale);
```

组合权重可乘以 `pairWeight` 和有上限的 `eloExploration`。每个因子都必须有上限，防止单一因素主导采样。

### 5.5 视频选择与审计

同一模型的 ready 视频中：
- 优先选 `completed_battle_uses` 最少者；
- 次优先选 `assigned_battle_uses` 最少者；
- 同权重随机。

每场 Battle 保存 policy version、模型权重、pair 重复次数、选中原因（coverage / newcomer / uncertainty / exploration）、A/B 映射，以及可复现 PRNG 的 seed（若实现）。公开导出可去除敏感 provider 信息，但保留复现统计所需的采样元数据。

## 6. Battle 创建与并发一致性

SQLite 使用 `better-sqlite3`，启用 WAL、外键和合理 `busy_timeout`。

- 选择视频、创建 Battle、增加 assigned-use 计数必须在一个短事务中完成。
- 事务内不得调用网络、模型 API、HyperFrames CLI 或 `await`。
- 使用 prepared statements。
- Battle 创建支持 idempotency key，避免双击/重试重复创建。
- 计数使用原子 SQL 更新。
- 并发竞争时事务失败可重新选择并有限重试。
- 在同一事务中插入 generation job（outbox 风格），由 worker 轮询领取；不要只依赖内存 Promise，否则进程崩溃会丢失补充任务。

## 7. 异步生成调度器

### 7.1 触发规则

每创建一场新 Battle 后评估是否补充视频。默认每场最多安排一个 job，但不代表每次都必须生成。

不生成的情况：
- ready 池达到软上限且没有未覆盖新模型；
- pending jobs 达到上限；
- 达到 API 预算/日额度；
- 没有合格且能力检查通过的模型；
- 当前队列过长，需要保护 VPS。

生成优先级：
1. eligible 但没有 ready 视频的模型；
2. 新晋 eligible 模型；
3. `completed_battles / target_battles` 比例最低的模型；
4. ready 视频库存最低的模型；
5. 最近生成次数较少的模型；
6. 随机打破平局。

API 临时故障模型应指数退避并设置 `next_retry_at`，退避期内跳过，避免长期占据队首。

### 7.2 Job 幂等与字段

`generation_jobs` 至少包含：
- `job_id`、`request_key`；
- `canonical_model_id`；
- `prompt_version`、`generation_profile_id`、seed；
- status、attempt_count、next_retry_at；
- lease owner / expiry；
- last error；
- created / updated timestamps。

用唯一约束避免相同待执行工作重复排队。同一模型可以有多个不同 generation run，不要将 `(model_id, prompt_version)` 永久设为唯一。应使用明确的 request key 或 active-job key 防止并发重复。

### 7.3 Worker

- worker 通过数据库轮询领取任务。
- 领取时用短事务设置 lease。
- worker 崩溃后，lease 到期任务可重新领取。
- 外部 API 和 CLI 在事务之外执行。
- 限制模型调用并发和渲染并发。
- 每个阶段写入状态和心跳。
- 子进程设置超时、最大输出大小和安全工作目录。
- 对 429 / 5xx 使用指数退避 + jitter；无效模型 ID、认证失败等永久错误不无限重试。
- 达到最大重试次数后进入 failed，管理员可手动 retry。

## 8. HyperFrames 生成与渲染

LLM 负责生成 HyperFrames 源代码；HyperFrames CLI 负责 lint / preview / render。两者不可混淆。

流水线：
1. Provider Adapter 调用模型，要求输出约定格式的 HyperFrames 项目文件。
2. 解析模型输出，拒绝无法解析或不完整响应。
3. 保存到每个 generation 独立的工作目录。
4. 检查资源引用、文件访问和输出大小。
5. 固定版本 HyperFrames CLI lint。
6. 使用统一 render profile 渲染。
7. 使用 ffprobe 或等价工具验证媒体。
8. 保存哈希和元数据。

统一渲染规格沿用主设计文档：16:9、1920×1080、30 fps、H.264 MP4、约 12–18 秒、统一字体和资源、固定 HyperFrames / Chromium / FFmpeg 版本。若规格改变，创建新的 `render_profile_version`，不要不加标记地混排。

### 8.1 不可信代码隔离

LLM 生成的 HTML/JS 是不可信代码，不得在 API 服务器主进程中执行。渲染应在独立容器/低权限用户下：
- 禁止访问宿主机敏感目录和数据库；
- 默认禁止外网，或仅允许明确白名单；
- 限制 CPU、内存、进程数、磁盘和执行时间；
- 每个 generation 使用独立工作目录；
- 不向渲染容器注入 API key；
- 不允许读取其他 generation 文件；
- 限制代码和资源大小；
- 完成后清理临时浏览器进程。

优先使用自包含 HTML/CSS/JS 和项目提供的静态素材，避免外部资源造成不可复现或隐私风险。

## 9. 投票、Elo 与统计

沿用既有选项：A wins、B wins、tie、both_bad、skip。

- A/B 胜负和平局计入模型曝光。
- both_bad 计入曝光，但不更新 Elo。
- skip / abandoned 不更新 Elo，也不计入 completed exposure。
- 同一 Battle 只能提交一次有效投票。
- Battle 创建时固定模型和视频映射。
- Elo 只根据 Arena 有效胜负/平局更新。
- Kaggle 排名、API 价格、模型热度和采样权重不得混入 Elo。
- 排行榜显示 Battle 数或低样本提示，不把早期 Elo 包装成稳定结论。

## 10. 数据库设计补充

先检查原有 schema 并做向前兼容 migration，不删除已有数据、不重建数据库。

建议新增：

| 表 | 用途 |
|---|---|
| `model_sources` | OpenRouter/API、Kaggle 等来源配置 |
| `model_sync_runs` | 每次同步运行记录 |
| `source_model_snapshots` | 来源原始模型记录及快照 |
| `model_aliases` | 来源名称到 canonical ID 的映射 |
| `model_catalog` | 规范模型目录和能力状态 |
| `model_eligibility_snapshots` | 每次同步的资格结果 |
| `video_pool` | ready 视频库存、哈希、规格和使用次数 |
| `generation_jobs` | 可恢复任务队列 |
| `sampling_decisions` | 每场 Battle 的采样审计 |
| `model_exposure_stats` | 可重建的曝光聚合缓存 |

建议字段：

- `model_sources`: `id`, `source_type`, `name`, `config_json`, `enabled`, `created_at`。
- `model_sync_runs`: `id`, `started_at`, `completed_at`, `status`, `error_summary`。
- `source_model_snapshots`: `id`, `sync_run_id`, `source_id`, `external_model_id`, `display_name`, `raw_json`, `observed_at`。
- `model_aliases`: `id`, `source_id`, `external_model_id`, `canonical_model_id`, `match_method`, `review_status`, `notes`。对 `(source_id, external_model_id)` 唯一。
- `model_catalog`: `canonical_model_id`, `display_name`, `provider`, `api_model_id`, `capability_status`, `capability_checked_at`, `is_manually_excluded`, timestamps。
- `model_eligibility_snapshots`: `id`, `sync_run_id`, `canonical_model_id`, `is_eligible`, `reason_json`, `created_at`。
- `video_pool`: `id`, `generation_id`, `canonical_model_id`, `prompt_version`, `render_profile_version`, `status`, `source_hash`, `video_hash`, `file_path`, `duration_ms`, `width`, `height`, `fps`, `assigned_battle_uses`, `completed_battle_uses`, `created_at`。
- `generation_jobs`: `id`, `request_key`, `canonical_model_id`, `prompt_version`, `generation_profile_id`, `status`, `attempt_count`, `next_retry_at`, `lease_owner`, `lease_expires_at`, `last_error`, timestamps。
- `sampling_decisions`: `id`, `battle_id`, `policy_version`, `model_a_weight`, `model_b_weight`, `pair_repeat_count`, `decision_json`, `created_at`。

扩展原有表：
- `models`：关联 canonical model ID / entrant config，保留历史身份。
- `generations`：provider model ID、generation params、prompt version、source hash、token usage、cost estimate、error stage、render profile version、HyperFrames version。
- `videos`：render profile、视频哈希、校验状态、存储路径。
- `battles`：固定 A/B video IDs、服务端模型 IDs、采样策略版本、幂等键。
- `votes`：每 Battle 最多一条有效投票、时间和必要防滥用信息。

索引/约束至少包括：
- `generation_jobs(status, next_retry_at)`；
- `generation_jobs(lease_expires_at)`；
- `video_pool(status, canonical_model_id)`；
- `battles(created_at)`；
- `votes(battle_id)` 唯一；
- `model_aliases(source_id, external_model_id)` 唯一；
- `generation_jobs(request_key)` 唯一；
- `battles(idempotency_key)` 唯一（若启用）。

外键启用，历史数据优先 RESTRICT，避免级联删除投票和排名。所有 schema 改动使用版本化 migrations。

## 11. API 草案

### 公共 API

`POST /api/battles`：可带 `idempotencyKey`。成功响应示例：

```json
{
  "battleId": "opaque-id",
  "status": "ready",
  "videos": {
    "A": { "videoUrl": "/media/opaque-video-a.mp4" },
    "B": { "videoUrl": "/media/opaque-video-b.mp4" }
  }
}
```

池子不足时返回 503：

```json
{
  "error": "pool_not_ready",
  "message": "A new battle is not available yet.",
  "retryAfterSeconds": 15
}
```

公共响应绝不能出现模型 ID、名称、provider、generation ID、源代码路径或可推断身份的文件名。

- `GET /api/battles/:id`：取回固定 Battle；同一 ID 始终返回相同 A/B 映射。
- `POST /api/battles/:id/vote`：提交 A/B/tie/both_bad/skip；服务端验证 Battle、投票状态和选项。

管理 API（必须认证）：
- `GET /api/admin/models`
- `POST /api/admin/model-sync`
- `GET /api/admin/generation-jobs`
- `POST /api/admin/generation-jobs/:id/retry`
- `GET /api/admin/pool`
- `GET /api/admin/sampling`

管理 API 不得暴露给 GitHub Pages 匿名用户。

## 12. 前端体验与盲测

- 点击开始投票后立即进入 Battle 页面。
- 已有 ready 视频直接播放。
- 池子暂时不足时显示精致的等待/稍后重试状态，不显示空白或伪造视频。
- 播放器不得展示文件名、模型元数据或源代码。
- 桌面 A/B 并排，移动端上下排列。
- 设计 loading、播放失败、投票成功、已投票和网络错误状态。
- 刷新恢复同一 Battle。
- 视觉必须精致、专业、有数学实验室气质；视频区域是页面视觉中心。深色优先并支持浅色，不要做成默认管理后台模板。

## 13. 运维、预算与保护

动态生成会消耗 API 额度和 VPS CPU/内存，必须提供：
- 每日 API 花费上限；
- 每日生成任务上限；
- 每模型调用频率限制；
- 全局 pending job 上限；
- 全局渲染并发限制；
- 429 / 5xx 退避；
- 管理员暂停生成开关；
- 额度不足时停止新任务，但继续提供已有 ready 视频；
- 磁盘空间低水位告警；
- SQLite WAL 检查点和备份；
- 视频与源代码定期备份；
- worker 重启后恢复过期 lease；
- 管理操作和任务状态变更审计。

每场 Battle 最多触发一个补充 job，但受库存、预算、队列和公平性策略约束。不要因为用户刷新页面重复生成。

## 14. 测试要求

### 模型目录
- API 与 Kaggle 两边都出现且映射审核通过的模型进入 eligible。
- 只在一边出现的模型不进入 eligible。
- 别名未审核不自动进入 eligible。
- 来源暂时失败保留最后成功快照并标记 stale。
- 下架模型不再生成新视频，但历史数据保留。

### 视频池
- 只有 ready 视频可抽取。
- 一场 Battle 两个视频必须属于不同模型。
- 抽取不删除视频。
- 池子不足时返回 pool_not_ready。
- 新模型无视频时调度器优先生成其视频。

### 采样
- 模拟大量 Battle 时，低曝光模型早期获得更高曝光概率。
- 达到最低曝光后权重下降但不归零。
- 同一模型的视频使用次数趋于均衡。
- 模型对重复比较越多，组合权重越低。
- A/B 位置近似均衡。
- 固定 PRNG seed 时可重现（若实现可复现 PRNG）。

### 任务队列
- 重复请求不会创建重复 Battle/job。
- worker 崩溃后过期 lease 可重新领取。
- 渲染重试不会再次调用 LLM。
- LLM 失败按退避策略重试。
- 达到预算/并发上限时不会继续排队。
- 并发请求不会损坏库存或重复计数。

### 隐私
- 公共 API 不返回模型身份。
- 视频路径使用不透明 ID。
- MP4 metadata 不含模型名/provider。
- HTML title、注释和可见内容不包含模型身份。
- 错误响应不泄露 API key 或内部路径。

## 15. 实施顺序

### Phase A — 仓库审查
阅读主设计文档和当前仓库；盘点 schema、API、生成脚本和 UI；输出差异清单与迁移计划；不覆盖已有工作、不删除数据。

### Phase B — 模型目录
定义 TypeScript source adapter；实现 API catalog 与 Kaggle source adapter；实现 canonical ID、别名审核、能力检查和 eligibility snapshots；提供管理员查看/同步能力。

### Phase C — 视频池与采样
实现 video pool schema、采样器和采样审计；实现 Battle 创建事务、幂等和不同模型约束；写模拟测试验证公平性。

### Phase D — 异步生成队列
实现 jobs、lease、worker、重试和退避；解耦 LLM Provider Adapter 与 HyperFrames CLI；加入预算、并发和暂停开关；验证渲染重试不会再次调用 LLM。

### Phase E — 前端 Battle
接入 Battle API、播放、投票和刷新恢复；实现池子不足、加载、错误、已投票状态；保持模型身份隐藏；遵循主设计文档的高品质视觉要求。

### Phase F — 运维与公开数据
实现管理页、来源同步状态、任务队列、库存与曝光统计；备份恢复和额度告警；导出去标识化的来源快照、采样决策、Battle 和投票数据；公开方法说明和小样本限制。

## 16. 给编程代理的执行指令

1. 先检查仓库和已有设计文档，再提出实施计划；不要假设项目是空仓库。
2. 全栈 TypeScript；持久化必须使用 `better-sqlite3`。
3. 保留既有数据，数据库改动使用 migrations。
4. 模型来源通过 adapter 抽象；Kaggle 来源不得散落在业务代码。
5. 模型目录按 API Catalog 与配置的 Kaggle Candidate Sources 交集计算；别名不确定时进入审核，不要猜测。
6. Battle 从 ready 池抽取两个不同模型的视频；被抽中的视频保留在池中。
7. 每次创建 Battle 后，根据库存、公平性、预算和队列状况异步触发最多一个新视频生成任务。
8. 生成任务必须可恢复、幂等、有 lease、退避和并发限制。
9. LLM 生成源代码与 HyperFrames CLI 渲染分离；渲染失败不得再次调用 LLM。
10. 采样策略保障低曝光模型机会，并保存每场 Battle 的采样审计。
11. Kaggle 排名不得混入 Arena Elo。
12. 前端不得暴露模型身份；不得在用户投票时同步生成视频。
13. 页面必须美观、精致、专业，遵循主设计文档视觉要求。
14. 每阶段运行测试、类型检查和构建，并汇报实际结果；不得声称未执行的测试已通过。
15. 对外部 API、Kaggle 榜单结构、模型目录字段和 HyperFrames CLI 参数，先核对当前官方文档/实际版本，不凭记忆臆造。

**先完成 Phase A 的仓库审查和差异清单，再开始实施。**
