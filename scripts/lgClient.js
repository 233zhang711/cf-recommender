const request = require('request');

const problemId = process.argv[2] || 'CF433D';
const cookie = process.env.LUOGU_COOKIE || '';

if (!cookie) {
    console.error('请通过环境变量 LUOGU_COOKIE 提供洛谷 Cookie，例如：');
    console.error('  LUOGU_COOKIE="__client_id=...; _uid=..." node scripts/lgClient.js CF433D');
    process.exit(1);
}

const url = `https://www.luogu.com.cn/problem/solution/${encodeURIComponent(problemId)}`;
const options = {
    url,
    headers: {
        'Cookie': cookie,
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Referer': 'https://www.luogu.com.cn/'
    },
    timeout: 10000
};

request(options, (error, response, body) => {
    if (error || !response || response.statusCode !== 200) {
        console.error('请求失败:', error ? error.message : `HTTP ${response ? response.statusCode : 'N/A'}`);
        process.exit(1);
    }

    const jsonMatch = body.match(/<script id="lentille-context" type="application\/json">(.*?)<\/script>/s);
    if (!jsonMatch) {
        console.log('未找到题解 JSON 数据');
        return;
    }

    try {
        const jsonData = JSON.parse(jsonMatch[1]);
        const solutions = (jsonData && jsonData.data && jsonData.data.solutions && jsonData.data.solutions.result) || [];
        console.log(`共获取到 ${solutions.length} 篇题解 (${problemId})`);
        solutions.forEach((solution, index) => {
            console.log(`\n=== 题解 ${index + 1}: ${solution.title} (by ${solution.author ? solution.author.name : 'unknown'}) ===`);
            console.log(solution.content);
        });
    } catch (e) {
        console.error('JSON 解析失败:', e.message);
    }
});
