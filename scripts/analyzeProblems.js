const fs = require('fs');
const path = require('path');
const request = require('request');

// 配置（敏感 Cookie 通过环境变量 LUOGU_COOKIE 注入，禁止硬编码）
const CONFIG = {
    cacheFile: process.env.CF_CACHE_FILE || path.resolve(__dirname, '..', 'cf_problems_cache.json'),
    luoguBaseUrl: 'https://www.luogu.com.cn/problem/solution/',
    delay: Number(process.env.FETCH_DELAY_MS || 500),
    maxRetries: 3,
    cookie: process.env.LUOGU_COOKIE || '',
    batchSave: 20,
    maxTagsPerProblem: 5
};

// 高精度算法标签规则：
// - strong: 强特征词（命中即得 2 分，基本无歧义）
// - weak: 弱特征词（命中得 1 分，需多次命中或组合出现才达阈值 >= 2）
// - regex: 英文缩写使用单词边界正则，避免子串误匹配
const TAG_RULES = {
    '2-sat': {
        strong: ['2-sat', '2sat', '布尔可满足性']
    },
    'binary search': {
        strong: ['二分查找', '二分答案', '二分搜索', 'binary search'],
        weak: ['二分', '单调性']
    },
    'bitmasks': {
        strong: ['状压', '状态压缩', '位掩码', 'bitmask'],
        weak: ['位运算', '异或', '按位与', '按位或']
    },
    'brute force': {
        strong: ['暴力枚举', 'brute force'],
        weak: ['暴力', '枚举']
    },
    'chinese remainder theorem': {
        strong: ['中国剩余定理', 'excrt'],
        regex: [/\bcrt\b/i]
    },
    'combinatorics': {
        strong: ['组合数学', '组合数', '容斥原理', '二项式', '卡特兰数', 'combinatorics'],
        weak: ['排列组合', '阶乘']
    },
    'constructive algorithms': {
        strong: ['构造算法', '构造题', 'constructive'],
        weak: ['构造']
    },
    'data structures': {
        strong: ['线段树', '树状数组', '平衡树', 'fhq', 'splay', 'st表', '单调栈', '单调队列', '可持久化', '分块'],
        weak: ['数据结构', '优先队列']
    },
    'dfs and similar': {
        strong: ['深度优先搜索', '深度优先', 'dfs序', '记忆化搜索'],
        weak: ['回溯', '爆搜'],
        regex: [/\bdfs\b/i]
    },
    'divide and conquer': {
        strong: ['cdq分治', '点分治', '整体二分', 'divide and conquer'],
        weak: ['分治']
    },
    'dp': {
        strong: ['动态规划', '状态转移', '转移方程', '背包', '区间dp', '数位dp', '树形dp', '状压dp'],
        weak: ['记忆化'],
        regex: [/\bdp\b/i]
    },
    'dsu': {
        strong: ['并查集', 'union find', '带权并查集', '按秩合并'],
        regex: [/\bdsu\b/i]
    },
    'expression parsing': {
        strong: ['表达式解析', '表达式求值', '中缀表达式', '后缀表达式']
    },
    'fft': {
        strong: ['快速傅里叶变换', '快速数论变换', '多项式乘法'],
        regex: [/\bfft\b/i, /\bntt\b/i]
    },
    'flows': {
        strong: ['网络流', '最大流', '最小割', '费用流', 'dinic', 'ek算法', 'isap']
    },
    'games': {
        strong: ['博弈论', 'sg函数', '必胜态', '必败态', 'nim游戏'],
        weak: ['博弈', '先手必胜', '后手必胜']
    },
    'geometry': {
        strong: ['计算几何', '凸包', '线段相交', '叉积', '极角排序', '半平面交']
    },
    'graph matchings': {
        strong: ['二分图匹配', '最大匹配', '匈牙利算法', 'km算法']
    },
    'graphs': {
        strong: ['图论', '拓扑排序', '最小生成树', '强连通分量', 'tarjan', '欧拉路', '二分图'],
        weak: ['建图', '有向图', '无向图'],
        regex: [/\bmst\b/i, /\bscc\b/i]
    },
    'greedy': {
        strong: ['贪心算法', '贪心策略', '局部最优', '反悔贪心', 'greedy'],
        weak: ['贪心']
    },
    'hashing': {
        strong: ['字符串哈希', '双哈希', '滚动哈希', '哈希表'],
        weak: ['哈希', '散列']
    },
    'implementation': {
        strong: ['大模拟', '细节模拟', 'implementation'],
        weak: ['模拟']
    },
    'interactive': {
        strong: ['交互题', '交互式', 'interactive']
    },
    'math': {
        strong: ['推式子', '数学归纳', '鸽巢原理', '抽屉原理', '斐波那契'],
        weak: ['数学']
    },
    'matrices': {
        strong: ['矩阵快速幂', '矩阵乘法', '高斯消元', '线性基']
    },
    'meet-in-the-middle': {
        strong: ['折半搜索', 'meet in the middle', '中途相遇']
    },
    'number theory': {
        strong: ['数论', '欧几里得', '扩展欧几里得', 'exgcd', '质因数分解', '素数筛', '线性筛', '欧拉函数', '逆元', '费马小定理', '莫比乌斯'],
        regex: [/\bgcd\b/i, /\blcm\b/i]
    },
    'probabilities': {
        strong: ['期望dp', '数学期望', '概率论', '全概率'],
        weak: ['概率', '期望']
    },
    'schedules': {
        strong: ['任务调度', '区间调度']
    },
    'shortest paths': {
        strong: ['最短路', 'dijkstra', 'floyd', 'spfa', 'bellman-ford', '01bfs']
    },
    'sortings': {
        strong: ['归并排序', '快速排序', '离散化', '自定义排序'],
        weak: ['排序']
    },
    'string suffix structures': {
        strong: ['后缀数组', '后缀树', '后缀自动机', 'manacher', '回文自动机'],
        regex: [/\bsam\b/i]
    },
    'strings': {
        strong: ['字符串匹配', '字典树', 'ac自动机', 'z函数', '扩展kmp'],
        weak: ['字符串', '回文串'],
        regex: [/\bkmp\b/i, /\btrie\b/i]
    },
    'ternary search': {
        strong: ['三分查找', '三分法', 'ternary search'],
        weak: ['三分']
    },
    'trees': {
        strong: ['树形dp', '最近公共祖先', '树链剖分', '树的直径', '树的重心', '树上差分', '换根dp', '二叉树'],
        weak: ['子树', '根节点', '叶子节点'],
        regex: [/\blca\b/i]
    },
    'two pointers': {
        strong: ['双指针', '尺取法', '滑动窗口', 'two pointers']
    }
};

function loadCache() {
    try {
        const data = fs.readFileSync(CONFIG.cacheFile, 'utf8');
        return JSON.parse(data);
    } catch (error) {
        console.error('读取缓存文件失败:', error.message);
        return null;
    }
}

// 原子写入：先写 .tmp 文件再 rename，防止中断导致 JSON 损坏
function saveCache(data) {
    const tmpFile = `${CONFIG.cacheFile}.tmp`;
    try {
        fs.writeFileSync(tmpFile, JSON.stringify(data));
        fs.renameSync(tmpFile, CONFIG.cacheFile);
        console.log('缓存文件原子保存成功');
        return true;
    } catch (error) {
        console.error('保存缓存文件失败:', error.message);
        try {
            if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        } catch (_) {}
        return false;
    }
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function buildLuoguUrl(problem) {
    return `${CONFIG.luoguBaseUrl}CF${problem.contestId}${problem.index}`;
}

function getProblemId(problem) {
    return `${problem.contestId}${problem.index}`;
}

function fetchSolution(url) {
    return new Promise((resolve, reject) => {
        const options = {
            url,
            headers: {
                'Cookie': CONFIG.cookie,
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
                'Referer': 'https://www.luogu.com.cn/'
            },
            timeout: 10000
        };

        request(options, (error, response, body) => {
            if (error) {
                reject(error);
                return;
            }
            if (response.statusCode !== 200) {
                reject(new Error(`HTTP ${response.statusCode}`));
                return;
            }
            try {
                const jsonMatch = body.match(/<script id="lentille-context" type="application\/json">(.*?)<\/script>/s);
                if (!jsonMatch) {
                    resolve('');
                    return;
                }
                const jsonData = JSON.parse(jsonMatch[1]);
                const solutions = (jsonData && jsonData.data && jsonData.data.solutions && jsonData.data.solutions.result) || [];
                const allContent = solutions
                    .map(s => (s && s.content ? s.content : ''))
                    .filter(Boolean)
                    .join('\n');
                resolve(allContent);
            } catch (parseError) {
                reject(parseError);
            }
        });
    });
}

// 去除代码块，避免代码变量名/头文件导致误判
function stripCodeBlocks(markdown) {
    return markdown
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`\n]+`/g, ' ');
}

function countOccurrences(text, substr) {
    let count = 0;
    let pos = 0;
    while ((pos = text.indexOf(substr, pos)) !== -1) {
        count++;
        pos += substr.length;
    }
    return count;
}

// 基于加权评分提取高置信度算法标签
function analyzeContent(content) {
    if (!content || !content.trim()) {
        return [];
    }

    const prose = stripCodeBlocks(content).toLowerCase();
    const scoredTags = [];

    for (const [tag, rule] of Object.entries(TAG_RULES)) {
        let score = 0;

        if (rule.strong) {
            for (const kw of rule.strong) {
                const hits = countOccurrences(prose, kw.toLowerCase());
                if (hits > 0) {
                    score += 2 + Math.min(3, hits - 1);
                }
            }
        }
        if (rule.weak) {
            for (const kw of rule.weak) {
                const hits = countOccurrences(prose, kw.toLowerCase());
                if (hits > 0) {
                    score += Math.min(2, hits);
                }
            }
        }
        if (rule.regex) {
            for (const re of rule.regex) {
                const globalRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
                const matches = prose.match(globalRe);
                if (matches && matches.length > 0) {
                    score += 2 + Math.min(2, matches.length - 1);
                }
            }
        }

        // 达到阈值 >= 2 才纳入标签，大幅降低偶发词汇误报
        if (score >= 2) {
            scoredTags.push({ tag, score });
        }
    }

    scoredTags.sort((a, b) => b.score - a.score);
    return scoredTags.slice(0, CONFIG.maxTagsPerProblem).map(item => item.tag);
}

async function processProblem(problem, index, total) {
    const problemId = getProblemId(problem);
    console.log(`[${index + 1}/${total}] 处理题目: ${problemId} - ${problem.name}`);

    const url = buildLuoguUrl(problem);
    let retries = 0;

    while (retries < CONFIG.maxRetries) {
        try {
            const content = await fetchSolution(url);
            if (!content || content.trim() === '') {
                console.log('  - 未找到题解，标记为 no_solution');
                return { ...problem, analyzed_tags: [], analyzed_status: 'no_solution' };
            }

            const analyzedTags = analyzeContent(content);
            console.log(`  ✓ 分析完成 (${content.length} 字符)，标签: ${analyzedTags.join(', ') || '无'}`);
            return {
                ...problem,
                analyzed_tags: analyzedTags,
                analyzed_status: 'done'
            };
        } catch (error) {
            retries++;
            console.log(`  ! 错误 (${retries}/${CONFIG.maxRetries}): ${error.message}`);
            if (retries < CONFIG.maxRetries) {
                await delay(CONFIG.delay * retries);
            }
        }
    }

    console.log('  ✗ 处理失败，保持原状以便下次重试');
    return problem;
}

async function main() {
    if (!CONFIG.cookie) {
        console.error('错误：请先通过环境变量 LUOGU_COOKIE 提供洛谷 Cookie，例如：');
        console.error('  LUOGU_COOKIE="__client_id=...; _uid=..." node scripts/analyzeProblems.js');
        process.exit(1);
    }

    const cache = loadCache();
    if (!cache || !Array.isArray(cache.problems)) {
        console.error('无法加载题目缓存');
        process.exit(1);
    }

    console.log(`总共 ${cache.problems.length} 个题目`);

    // 构建 problemId -> 数组下标映射，避免 O(N^2) 查找
    const idToIndex = new Map();
    const problemsToProcess = [];
    for (let i = 0; i < cache.problems.length; i++) {
        const p = cache.problems[i];
        const pid = getProblemId(p);
        idToIndex.set(pid, i);

        const alreadyAnalyzed =
            (Array.isArray(p.analyzed_tags) && p.analyzed_tags.length > 0) ||
            p.analyzed_status === 'done' ||
            p.analyzed_status === 'no_solution';

        if (!alreadyAnalyzed) {
            problemsToProcess.push(p);
        }
    }

    // 按 contestId 从新到旧或从旧到新排序
    problemsToProcess.sort((a, b) => a.contestId - b.contestId);
    console.log(`需要处理 ${problemsToProcess.length} 个题目`);

    if (problemsToProcess.length === 0) {
        console.log('所有题目都已分析完成');
        return;
    }

    const updatedProblems = [...cache.problems];
    let processedCount = 0;
    let successCount = 0;

    for (let i = 0; i < problemsToProcess.length; i++) {
        const problem = problemsToProcess[i];
        const idx = idToIndex.get(getProblemId(problem));
        const updatedProblem = await processProblem(problem, i, problemsToProcess.length);

        updatedProblems[idx] = updatedProblem;
        processedCount++;
        if (updatedProblem.analyzed_tags && updatedProblem.analyzed_tags.length > 0) {
            successCount++;
        }

        if (processedCount % CONFIG.batchSave === 0) {
            console.log(`--- 批量保存进度 (${processedCount}/${problemsToProcess.length}) ---`);
            saveCache({ ...cache, problems: updatedProblems });
        }

        if (i < problemsToProcess.length - 1) {
            await delay(CONFIG.delay);
        }
    }

    console.log(`\n=== 处理完成: ${processedCount} 题, 提取到标签: ${successCount} 题 ===`);
    saveCache({ ...cache, problems: updatedProblems });
}

if (require.main === module) {
    main().catch(err => {
        console.error(err);
        process.exit(1);
    });
}

module.exports = {
    loadCache,
    saveCache,
    buildLuoguUrl,
    fetchSolution,
    analyzeContent,
    stripCodeBlocks,
    processProblem,
    getProblemId
};
