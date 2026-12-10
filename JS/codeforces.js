// ==UserScript==
// @name         Codeforces Rating & Problems
// @namespace    http://tampermonkey.net/
// @version      2.2
// @description  显示 Rating 并展示个性化 / 团队训练推荐题目列表（支持本地记忆题单、防剧透标签隐藏）
// @author       cf-recommender
// @match        https://codeforces.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      127.0.0.1
// @connect      localhost
// @connect      codeforces.com
// ==/UserScript==

(function () {
    'use strict';

    const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8010';
    const STORAGE_KEY_BACKEND = 'cf_like_backend_url';
    const STORAGE_KEY_LAST_DATA = 'cf_like_last_recommendations_v1';
    const STORAGE_KEY_SETTINGS = 'cf_like_panel_settings_v1';

    GM_addStyle(`
        #ratingButton {
            position: fixed;
            top: 10px;
            right: 20px;
            z-index: 9999;
            padding: 8px 16px;
            background: #4CAF50;
            color: white;
            border: none;
            border-radius: 6px;
            cursor: pointer;
            font-size: 14px;
            font-weight: 500;
            box-shadow: 0 2px 6px rgba(0,0,0,0.18);
            transition: background 0.2s;
        }
        #ratingButton:hover {
            background: #43a047;
        }
        .rating-status {
            position: fixed;
            top: 48px;
            right: 20px;
            z-index: 9999;
            font-size: 12px;
            max-width: 280px;
            padding: 4px 8px;
            border-radius: 4px;
            background: rgba(255,255,255,0.94);
            box-shadow: 0 1px 4px rgba(0,0,0,0.12);
            text-align: right;
            transition: opacity 0.4s;
            display: none;
        }
        .problem-panel {
            position: fixed;
            top: 76px;
            right: 20px;
            width: 400px;
            max-height: 76vh;
            background: #ffffff;
            box-shadow: 0 6px 20px rgba(0,0,0,0.18);
            border-radius: 10px;
            padding: 14px;
            z-index: 9998;
            overflow-y: auto;
            display: none;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            color: #222;
        }
        .cf-like-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 10px;
            padding-bottom: 8px;
            border-bottom: 1px solid #eee;
        }
        .cf-like-header-title {
            font-size: 13px;
            font-weight: 600;
            color: #333;
        }
        .cf-like-header-meta {
            font-size: 11px;
            color: #888;
            margin-left: 6px;
            font-weight: 400;
        }
        .cf-like-close {
            background: transparent;
            border: none;
            font-size: 18px;
            line-height: 1;
            color: #888;
            cursor: pointer;
            padding: 0 4px;
        }
        .cf-like-close:hover {
            color: #222;
        }
        .cf-like-controls {
            display: flex;
            flex-direction: column;
            gap: 8px;
            padding-bottom: 10px;
            margin-bottom: 10px;
            border-bottom: 1px solid #eee;
            font-size: 12px;
        }
        .cf-like-row {
            display: flex;
            gap: 6px;
            align-items: center;
        }
        .cf-like-row input[type="text"], .cf-like-row select {
            flex: 1;
            padding: 4px 6px;
            border: 1px solid #d0d7de;
            border-radius: 4px;
            font-size: 12px;
        }
        .cf-like-toggle {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            font-size: 12px;
            color: #444;
            cursor: pointer;
            user-select: none;
            white-space: nowrap;
        }
        .cf-like-refresh {
            padding: 5px 12px;
            background: #1976D2;
            color: #fff;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 12px;
            white-space: nowrap;
        }
        .cf-like-refresh:hover {
            background: #1565C0;
        }
        .problem-item {
            padding: 10px 12px;
            margin: 8px 0;
            background: #f8f9fa;
            border-radius: 6px;
            border: 1px solid #eceff1;
            transition: transform 0.15s, box-shadow 0.15s;
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            gap: 10px;
        }
        .problem-item:hover {
            transform: translateX(3px);
            box-shadow: 0 2px 8px rgba(0,0,0,0.08);
        }
        .problem-title {
            font-weight: 600;
            font-size: 13px;
            margin-bottom: 4px;
        }
        .problem-meta {
            font-size: 12px;
            display: flex;
            flex-wrap: wrap;
            gap: 10px;
            margin-bottom: 6px;
        }
        .problem-tags {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 4px;
        }
        .problem-reason {
            font-size: 11px;
            color: #455a64;
            background: #eef6ff;
            border-left: 3px solid #1976D2;
            padding: 3px 6px;
            margin-bottom: 6px;
            border-radius: 0 4px 4px 0;
        }
        .tag-badge {
            font-size: 11px;
            padding: 1px 6px;
            border-radius: 10px;
            background: #e3f2fd;
            color: #1565c0;
        }
        .tag-badge.analyzed {
            background: #f3e5f5;
            color: #7b1fa2;
        }
        .reveal-tag-btn {
            font-size: 11px;
            padding: 1px 7px;
            border-radius: 10px;
            border: 1px dashed #90a4ae;
            background: #fff;
            color: #607d8b;
            cursor: pointer;
        }
        .reveal-tag-btn:hover {
            border-color: #1976D2;
            color: #1976D2;
        }
        .jump-button {
            padding: 6px 10px;
            background: #2196F3;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 12px;
            white-space: nowrap;
        }
        .jump-button:hover {
            background: #1976D2;
        }
    `);

    let problemPanel = null;
    let problemListContainer = null;
    let headerMetaSpan = null;
    let statusDiv = null;
    let statusTimer = null;
    let cachedResult = null;
    // 记录在“防剧透模式”下单题临时展开查看标签的 problem.id
    const revealedProblemIds = new Set();

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getBackendUrl() {
        return (localStorage.getItem(STORAGE_KEY_BACKEND) || DEFAULT_BACKEND_URL).replace(/\/+$/, '');
    }

    function loadSavedSettings() {
        try {
            return JSON.parse(localStorage.getItem(STORAGE_KEY_SETTINGS) || '{}');
        } catch (_) {
            return {};
        }
    }

    function isSpoilerEnabled() {
        if (!problemPanel) return false;
        const cb = problemPanel.querySelector('#cfLikeSpoilerToggle');
        return cb ? cb.checked : false;
    }

    function saveSettings() {
        if (!problemPanel) return;
        const settings = {
            mode: problemPanel.querySelector('#cfLikeMode').value,
            difficultyMode: problemPanel.querySelector('#cfLikeDiffMode').value,
            count: problemPanel.querySelector('#cfLikeCount').value,
            handles: problemPanel.querySelector('#cfLikeHandles').value,
            tags: problemPanel.querySelector('#cfLikeTags').value,
            showSpoilers: isSpoilerEnabled()
        };
        try {
            localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
        } catch (_) {}
    }

    function loadCachedResult() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_LAST_DATA);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && parsed.data && Array.isArray(parsed.data.feedList) && parsed.data.feedList.length > 0) {
                return parsed;
            }
        } catch (_) {}
        return null;
    }

    function saveCachedResult(data, rating) {
        const entry = {
            data,
            rating,
            updatedAt: Date.now()
        };
        cachedResult = entry;
        revealedProblemIds.clear();
        try {
            localStorage.setItem(STORAGE_KEY_LAST_DATA, JSON.stringify(entry));
        } catch (_) {}
        updateHeaderMeta();
    }

    function formatTime(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function updateHeaderMeta() {
        if (!headerMetaSpan) return;
        if (cachedResult && cachedResult.updatedAt) {
            headerMetaSpan.textContent = `上次更新 ${formatTime(cachedResult.updatedAt)}`;
        } else {
            headerMetaSpan.textContent = '';
        }
    }

    // 防剧透模式下，过滤掉推荐理由里直接暴露算法名称的片段（保留攻克率、近年好题、相似题等非剧透信息）
    function sanitizeReasonForSpoilerFree(reason) {
        if (!reason) return '';
        const parts = String(reason).split(' | ').map((part) => {
            if (part.includes('估算能力')) {
                const m = part.match(/匹配\s*\d+%\s*攻克率/);
                return m ? `薄弱项${m[0]}` : '薄弱项能力匹配';
            }
            if (part.includes('前置基础巩固')) {
                return '前置基础巩固';
            }
            return part;
        });
        return parts.join(' | ');
    }

    function getRatingColor(rating) {
        if (rating >= 2400) return '#ff0000';
        if (rating >= 2100) return '#ff8c00';
        if (rating >= 1900) return '#aa00aa';
        if (rating >= 1600) return '#0000ff';
        if (rating >= 1400) return '#03a89e';
        if (rating >= 1200) return '#008000';
        return '#808080';
    }

    function updateStatus(message, color = '#333') {
        if (!statusDiv) return;
        if (statusTimer) clearTimeout(statusTimer);
        statusDiv.textContent = message;
        statusDiv.style.color = color;
        statusDiv.style.display = 'block';
        statusDiv.style.opacity = '1';
        statusTimer = setTimeout(() => {
            statusDiv.style.opacity = '0';
            setTimeout(() => {
                statusDiv.style.display = 'none';
            }, 400);
        }, 3500);
    }

    function getLoggedInUsername() {
        const profileLink = document.querySelector('a[href^="/profile/"]');
        if (!profileLink) {
            return '';
        }
        return profileLink.textContent.trim();
    }

    function createUI() {
        const saved = loadSavedSettings();
        const btn = document.createElement('button');
        btn.id = 'ratingButton';
        btn.textContent = '题目推荐';

        statusDiv = document.createElement('div');
        statusDiv.className = 'rating-status';

        problemPanel = document.createElement('div');
        problemPanel.className = 'problem-panel';
        problemPanel.innerHTML = `
            <div class="cf-like-header">
                <div class="cf-like-header-title">
                    训练推荐题单<span id="cfLikeHeaderMeta" class="cf-like-header-meta"></span>
                </div>
                <button id="cfLikeCloseBtn" class="cf-like-close" title="收起（保留当前题单）">&times;</button>
            </div>
            <div class="cf-like-controls">
                <div class="cf-like-row">
                    <select id="cfLikeMode">
                        <option value="personal">个人推荐</option>
                        <option value="team">团队训练 (TeamFeed)</option>
                    </select>
                    <select id="cfLikeDiffMode">
                        <option value="moderate">上分档 (~55%)</option>
                        <option value="easy">热身档 (~75%)</option>
                        <option value="hard">突破档 (~30%)</option>
                    </select>
                    <select id="cfLikeCount">
                        <option value="4">4 题</option>
                        <option value="6">6 题</option>
                        <option value="8">8 题</option>
                    </select>
                </div>
                <div class="cf-like-row" id="cfLikeTeamRow" style="display:none;">
                    <input id="cfLikeHandles" type="text" placeholder="队员 handles，逗号分隔（如 alice,bob）" />
                </div>
                <div class="cf-like-row">
                    <input id="cfLikeTags" type="text" placeholder="指定 tag（可选，逗号分隔，如 dp,graphs）" />
                    <button id="cfLikeRefreshBtn" class="cf-like-refresh">换一批</button>
                </div>
                <div class="cf-like-row">
                    <label class="cf-like-toggle" title="关闭后隐藏算法标签与标签剧透提示，模拟真实赛场">
                        <input id="cfLikeSpoilerToggle" type="checkbox" />
                        剧透模式（显示算法标签）
                    </label>
                    <input id="cfLikeBackend" type="text" placeholder="后端地址" value="${escapeHtml(getBackendUrl())}" />
                </div>
            </div>
            <div id="cfLikeProblemList"></div>
        `;

        document.body.appendChild(btn);
        document.body.appendChild(statusDiv);
        document.body.appendChild(problemPanel);

        problemListContainer = problemPanel.querySelector('#cfLikeProblemList');
        headerMetaSpan = problemPanel.querySelector('#cfLikeHeaderMeta');

        const modeSelect = problemPanel.querySelector('#cfLikeMode');
        const diffSelect = problemPanel.querySelector('#cfLikeDiffMode');
        const countSelect = problemPanel.querySelector('#cfLikeCount');
        const handlesInput = problemPanel.querySelector('#cfLikeHandles');
        const tagsInput = problemPanel.querySelector('#cfLikeTags');
        const spoilerToggle = problemPanel.querySelector('#cfLikeSpoilerToggle');
        const teamRow = problemPanel.querySelector('#cfLikeTeamRow');

        // 恢复上次筛选设置（默认关闭剧透模式，保护做题思考体验）
        if (saved.mode) modeSelect.value = saved.mode;
        if (saved.difficultyMode) diffSelect.value = saved.difficultyMode;
        if (saved.count) countSelect.value = saved.count;
        if (saved.handles) handlesInput.value = saved.handles;
        if (saved.tags) tagsInput.value = saved.tags;
        spoilerToggle.checked = Boolean(saved.showSpoilers);
        teamRow.style.display = modeSelect.value === 'team' ? 'flex' : 'none';

        modeSelect.addEventListener('change', () => {
            teamRow.style.display = modeSelect.value === 'team' ? 'flex' : 'none';
            saveSettings();
        });
        diffSelect.addEventListener('change', saveSettings);
        countSelect.addEventListener('change', saveSettings);
        handlesInput.addEventListener('change', saveSettings);
        tagsInput.addEventListener('change', saveSettings);
        spoilerToggle.addEventListener('change', () => {
            saveSettings();
            if (cachedResult) {
                renderProblems(cachedResult.data);
            }
        });

        const backendInput = problemPanel.querySelector('#cfLikeBackend');
        backendInput.addEventListener('change', () => {
            const val = backendInput.value.trim();
            if (val) {
                localStorage.setItem(STORAGE_KEY_BACKEND, val);
                updateStatus('已保存后端地址', '#4CAF50');
            }
        });

        problemPanel.querySelector('#cfLikeCloseBtn').addEventListener('click', (e) => {
            e.stopPropagation();
            problemPanel.style.display = 'none';
        });

        problemPanel.querySelector('#cfLikeRefreshBtn').addEventListener('click', (e) => {
            e.stopPropagation();
            saveSettings();
            fetchAndDisplayRecommendations();
        });

        // 预加载上次缓存的题单（跨页面跳转/刷新也不丢失）
        cachedResult = loadCachedResult();
        if (cachedResult) {
            renderProblems(cachedResult.data);
            updateHeaderMeta();
        }

        return btn;
    }

    function renderProblems(data) {
        const list = data.feedList || [];
        if (list.length === 0) {
            problemListContainer.innerHTML = '<div style="text-align:center;color:#888;padding:16px;">暂无符合条件的推荐题目</div>';
            return;
        }

        const globalSpoiler = isSpoilerEnabled();

        problemListContainer.innerHTML = list.map((problem) => {
            const pid = String(problem.id || '');
            const showTags = globalSpoiler || revealedProblemIds.has(pid);

            const officialTags = (problem.tag || []).map(
                (t) => `<span class="tag-badge">${escapeHtml(t)}</span>`
            );
            const analyzedTags = (problem.analyzed_tag || [])
                .filter((t) => !(problem.tag || []).includes(t))
                .map((t) => `<span class="tag-badge analyzed" title="分析标签">${escapeHtml(t)}</span>`);
            const allBadgesHtml = officialTags.concat(analyzedTags).join('');

            let tagsSectionHtml = '';
            if (showTags) {
                const hideBtn = !globalSpoiler
                    ? `<button class="reveal-tag-btn" data-toggle-pid="${escapeHtml(pid)}">隐藏标签</button>`
                    : '';
                tagsSectionHtml = `<div class="problem-tags">${allBadgesHtml || '<span style="font-size:11px;color:#999;">无官方标签</span>'}${hideBtn}</div>`;
            } else {
                const totalTagCnt = (problem.tag || []).length +
                    (problem.analyzed_tag || []).filter((t) => !(problem.tag || []).includes(t)).length;
                const label = totalTagCnt > 0 ? `偷看标签 (${totalTagCnt})` : '无标签';
                tagsSectionHtml = totalTagCnt > 0
                    ? `<div class="problem-tags"><button class="reveal-tag-btn" data-toggle-pid="${escapeHtml(pid)}">${label}</button></div>`
                    : '';
            }

            const probPct = typeof problem.solve_prob === 'number' && problem.solve_prob > 0
                ? `<span style="color:#00897b;font-weight:600;">预计攻克率: ${Math.round(problem.solve_prob * 100)}%</span>`
                : '';
            const displayReason = showTags
                ? problem.reason
                : sanitizeReasonForSpoilerFree(problem.reason);
            const reasonHtml = displayReason
                ? `<div class="problem-reason">${escapeHtml(displayReason)}</div>`
                : '';

            return `
                <div class="problem-item">
                    <div style="flex: 1; min-width: 0;">
                        <div class="problem-title">${escapeHtml(pid)} · ${escapeHtml(problem.title)}</div>
                        <div class="problem-meta">
                            <span style="color:${getRatingColor(problem.rating)};font-weight:600;">Rating: ${escapeHtml(problem.rating)}</span>
                            <span style="color:#666;">AC: ${escapeHtml(problem.solved)}</span>
                            ${probPct}
                        </div>
                        ${reasonHtml}
                        ${tagsSectionHtml}
                    </div>
                    <button class="jump-button" data-url="${escapeHtml(problem.url)}">查看</button>
                </div>
            `;
        }).join('');

        problemListContainer.querySelectorAll('.jump-button').forEach((btn) => {
            btn.addEventListener('click', () => {
                const url = btn.getAttribute('data-url');
                if (url) window.open(url, '_blank', 'noopener');
            });
        });

        problemListContainer.querySelectorAll('.reveal-tag-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const pid = btn.getAttribute('data-toggle-pid');
                if (!pid) return;
                if (revealedProblemIds.has(pid)) {
                    revealedProblemIds.delete(pid);
                } else {
                    revealedProblemIds.add(pid);
                }
                if (cachedResult) {
                    renderProblems(cachedResult.data);
                }
            });
        });
    }

    function fetchUserRating(username) {
        if (!username) return Promise.resolve(1100);
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://codeforces.com/api/user.info?handles=${encodeURIComponent(username)}`,
                onload: function (response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        if (data.status === 'OK' && data.result && data.result[0] && data.result[0].rating) {
                            resolve(Number(data.result[0].rating));
                            return;
                        }
                    } catch (_) {}
                    resolve(1100);
                },
                onerror: function () {
                    resolve(1100);
                }
            });
        });
    }

    async function fetchAndDisplayRecommendations() {
        updateStatus('正在获取推荐...', '#2196F3');
        const username = getLoggedInUsername();
        const rating = await fetchUserRating(username);

        const mode = problemPanel.querySelector('#cfLikeMode').value;
        const difficultyMode = problemPanel.querySelector('#cfLikeDiffMode').value;
        const count = Number(problemPanel.querySelector('#cfLikeCount').value) || 4;
        const rawTags = problemPanel.querySelector('#cfLikeTags').value.trim();
        const tags = rawTags ? rawTags.split(',').map((s) => s.trim()).filter(Boolean) : [];
        const rawHandles = problemPanel.querySelector('#cfLikeHandles').value.trim();
        const handles = rawHandles ? rawHandles.split(',').map((s) => s.trim()).filter(Boolean) : [];

        const endpoint = mode === 'team' ? '/HttpService/TeamFeed' : '/HttpService/Echo';
        const payload = {
            username,
            rating,
            count,
            difficulty_mode: difficultyMode,
            tags,
            use_analyzed_tags: true,
            exclude_special: true
        };
        if (mode === 'team') {
            payload.handles = handles;
        }

        GM_xmlhttpRequest({
            method: 'POST',
            url: `${getBackendUrl()}${endpoint}`,
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify(payload),
            onload: function (response) {
                try {
                    const data = JSON.parse(response.responseText);
                    if (response.status === 200) {
                        updateStatus(`当前 Rating: ${rating} · 推荐已更新`, '#4CAF50');
                        saveCachedResult(data, rating);
                        renderProblems(data);
                    } else {
                        updateStatus(`服务错误: HTTP ${response.status}`, 'red');
                    }
                } catch (error) {
                    updateStatus('响应数据解析失败', 'red');
                }
            },
            onerror: function () {
                updateStatus('连接后端失败，请检查服务地址', 'red');
            }
        });
    }

    function init() {
        const btn = createUI();
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = problemPanel.style.display === 'block';
            if (isOpen) {
                problemPanel.style.display = 'none';
            } else {
                problemPanel.style.display = 'block';
                // 若已有缓存题单则直接展示，不再自动刷新覆盖；仅首次无缓存时拉取
                if (!cachedResult) {
                    fetchAndDisplayRecommendations();
                }
            }
        });

        // 点击面板外部只收起，不清空已推荐的题单
        document.addEventListener('click', (e) => {
            if (!problemPanel.contains(e.target) && e.target.id !== 'ratingButton') {
                problemPanel.style.display = 'none';
            }
        });
    }

    window.addEventListener('load', init, false);
})();
