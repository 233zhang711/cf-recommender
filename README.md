# cf-recommender

面向算法竞赛选手的高性能 **Codeforces 个性化与团队训练推题系统**，集 **C++17/bRPC 在线推荐微服务**、**离线多标签分类器 & 相似题挖掘管线** 与 **浏览器油猴插件** 于一体。

---

## 核心特性

- **全内存多级索引与高并发服务**：基于 `Bazel + bRPC + Protobuf` 构建，将全站 **10,845 道题目**与 **10,223 题 Top-20 相似倒排表**常驻内存（冷启动加载 54ms，常驻内存 ~61MB），构建 `Rating 有序表 + 官方/分析双标签倒排 + ProblemID 哈希映射`，彻底消除在线磁盘 IO。
- **四阶段解耦流水线（Strategy + Context）**：`Recall → Filter → Sort → Response → Metric` 清晰解耦，便于独立扩展召回通道与重排策略。
- **对齐 Codeforces 官方 Rasch/Elo 的 MAP-IRT 分 Tag 能力建模**：
  - 使用官方精确攻克概率公式 $P(\theta, b) = \frac{1}{1 + 10^{(b - \theta)/400}}$；
  - 综合用户各标签下已 AC（正观测）、尝试未过（负观测）、软上界伪负观测与高斯先验，通过**一维牛顿法 MAP 最大后验估计**求解分 Tag 独立能力值 $\theta_{u,t}$；
  - 支持 **热身（`easy` ~75%） / 上分（`moderate` ~55%） / 突破（`hard` ~30%）** 三档目标攻克率，并内置 20 类算法**前置知识图谱**，对高频卡壳知识点自动回退巩固基础；
  - 每道推荐题均返回可解释的中文 `reason` 与预计攻克率 `solve_prob`。
- **双路召回 + 团队模拟赛组单（`TeamFeed`）**：融合 `Rating/Tag 索引召回` 与 `近期 AC 种子相似题召回`；`TeamFeed` 支持传入多名队员 handle，自动过滤全队已 AC 题目并按模拟赛难度梯度递增组单。
- **零 LLM 本地多标签分类器补标**：针对 ICPC 区域赛镜像缺失官方 tag 的痛点，基于 9,048 道带标 CF 题面提取 5 万维词/字级 TF-IDF + 竞赛约束特征，训练 `OvR LogisticRegression + OOF 逐标签阈值调优` 分类器，5 折交叉验证达 **Hit@3 90.47% / Hit@1 67.46% / Micro-F1 0.521**。
- **高可用无损热更新与容错**：自研分层时间轮（锁外回调 + 条件变量优雅退出），配合“异步拉取 → 合并 `analyzed_tags` → 临时文件原子 `rename` 写盘 → 互斥指针安全切换”保证热更新不丢数据；用户画像走线程安全 TTL 缓存，上游 API 异常时自动降级。

---

## 目录结构

```text
cf-recommender/
├── BUILD.bazel / WORKSPACE / brpc_workspace.bzl   # Bazel 构建与 bRPC 依赖
├── config.json                                    # 运行时配置（缓存路径、刷新周期、TTL 等）
├── proto/                                         # Protobuf 接口与 Feed 定义
├── src/
│   ├── main.cpp                                   # 服务入口（Echo / TeamFeed / CORS / TimeWheel）
│   ├── handler/                                   # SuggestServer 流水线编排
│   ├── com/                                       # Context 上下文与 BaseStrategy 抽象
│   ├── client/                                    # CfClient（含通道初始化保护与懒初始化）
│   ├── data/                                      # CfProblems 索引、ItemSimilarityTable、UserProfileCache & MAP-IRT
│   ├── strategy/
│   │   ├── recall/                                # 双路召回（Rating/Tag 索引 + 相似题召回）与 bvar 指标
│   │   ├── filter/                                # 分 Tag MAP 建模、卡壳/前置图谱、已 AC 与脏题过滤
│   │   ├── sort/                                  # IRT 评分、热度分层、多样性与无 tag 区域赛配额重排
│   │   └── response/                              # Feed 响应组装（含 reason 与 solve_prob）
│   └── util/                                      # Config、TimeWheel、原子文件读写、JSON 工具
├── scripts/
│   ├── train_tag_classifier.py                    # 零 LLM 多标签算法分类器（5 折 CV + 推理写回）
│   ├── build_item_sim.py                          # 离线相似题表生成（content / itemcf / hybrid + 标签传播）
│   ├── tag_untagged_via_cf.py                     # 直连 CF 题面补全无标签题（支持英文规则或 LLM API）
│   └── analyzeProblems.js / lgClient.js           # 洛谷题解关键词打标工具（Cookie 通过环境变量注入）
└── JS/
    └── codeforces.js                              # Tampermonkey 浏览器插件（个人/团队模式、攻克率与理由展示）
```

---

## 快速开始

### 1. 环境依赖
- Linux (x86_64) + GCC/Clang (C++17) + `libssl-dev`
- Bazel 6.5.0
- Python 3.10+（运行离线脚本需 `numpy`, `scipy`, `scikit-learn`）

### 2. 编译与启动

```bash
# Release 模式编译
bazel build -c opt //:cf-recommender

# 启动服务（默认监听 8010 端口，自动加载 config.json、题库缓存与相似表）
./bazel-bin/cf-recommender --port=8010
```

### 3. API 调用示例

**个人个性化推荐（`POST /HttpService/Echo`）**：
```bash
curl -s -X POST http://127.0.0.1:8010/HttpService/Echo \
  -H 'Content-Type: application/json' \
  -d '{
    "username": "your_cf_handle",
    "rating": 1600,
    "count": 4,
    "difficulty_mode": "moderate",
    "tags": ["dp"]
  }'
```

**团队模拟赛梯度推荐（`POST /HttpService/TeamFeed`）**：
```bash
curl -s -X POST http://127.0.0.1:8010/HttpService/TeamFeed \
  -H 'Content-Type: application/json' \
  -d '{
    "handles": ["member1", "member2", "member3"],
    "rating": 1600,
    "count": 6
  }'
```

### 4. 离线数据管线

```bash
# 1) 训练本地零 LLM 多标签分类器（5 折 CV）并为无 tag 题补标
python3 scripts/train_tag_classifier.py --corpus /path/to/cf_problems_corpus.csv --write-cache

# 2) 生成离线相似题表（content 零用户冷启动，或 itemcf/hybrid 协同过滤）
python3 scripts/build_item_sim.py --mode content
# 若需拉取 CF 公开活跃用户跑混合协同过滤：
# python3 scripts/build_item_sim.py --fetch-cf-users 2000 --mode hybrid
```

### 5. 前端浏览器插件
将 `JS/codeforces.js` 导入 Tampermonkey，打开 `https://codeforces.com/` 后即可在右上角面板切换个人/团队模式、三档难度、指定标签并查看预计攻克率与推荐理由（可在面板中直接修改后端地址）。

---

## 基准压测与离线评测数据

> 环境：16 核 Linux，Bazel `-c opt` Release 编译，HTTP Keep-Alive，全量 10,845 题库 + 10,223 题相似表。

| 测试项 | 并发数 | QPS | 平均延迟 | P50 | P99 | 错误数 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `Echo`（双路召回 + MAP-IRT + 知识图谱） | 1 | 470 | 2.13ms | 2.08ms | 2.65ms | 0 |
| `Echo`（双路召回 + MAP-IRT + 知识图谱） | 32 | **5,360** | 5.97ms | 5.61ms | 12.72ms | 0 |
| `Echo`（指定 `tags=["dp"]` 倒排 + MAP-IRT） | 32 | **10,070** | 3.18ms | 2.69ms | 6.17ms | 0 |
| `TeamFeed`（6 题难度梯度组单） | 32 | **6,095** | 5.25ms | 4.99ms | 9.79ms | 0 |

- **零 LLM 多标签分类器 5 折交叉验证（9,048 题，34 类标签）**：**Hit@3 = 90.47%**、**Hit@1 = 67.46%**、**Micro-F1 = 0.5209**（`interactive` 0.990 / `games` 0.776 / `trees` 0.744 / `probabilities` 0.685 / `strings` 0.659 / `geometry` 0.655）。
