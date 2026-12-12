(function () {
    'use strict';

    const STORAGE = {
        TOKEN: 'cfrec_web_cloud_token_v1',
        HANDLE: 'cfrec_web_handle_v1',
        TEAM: 'cfrec_web_team_v1',
        BOOKMARKS: 'cfrec_web_bookmarks_v1',
        SKIPS: 'cfrec_web_skips_v1',
        ACTIVE_ROOM: 'cfrec_web_active_room_v1',
        HIDE_TAGS: 'cfrec_web_hide_tags_v1',
        THEME: 'cfrec_web_theme_v2',
    };

    const POPULAR_TAGS = [
        'dp', 'greedy', 'graphs', 'trees', 'data structures',
        'binary search', 'math', 'constructive algorithms',
        'number theory', 'strings', 'implementation', 'two pointers',
    ];

    const RADAR_AXES = [
        { tag: 'dp', label: 'DP' },
        { tag: 'greedy', label: '贪心' },
        { tag: 'graphs', label: '图论' },
        { tag: 'trees', label: '树' },
        { tag: 'data structures', label: '数据结构' },
        { tag: 'binary search', label: '二分' },
        { tag: 'math', label: '数学' },
        { tag: 'constructive algorithms', label: '构造' },
    ];

    const VIEW_META = {
        personal: { title: '个人智能推题', badge: 'MAP-IRT' },
        upsolve: { title: '赛后补题推荐', badge: 'UPSOLVE' },
        team: { title: '团队模拟赛', badge: 'REDIS ROOM' },
        profile: { title: '分标签能力诊断', badge: '8-AXIS RADAR' },
        similar: { title: '相似题搜索', badge: 'ITEM-CF' },
        bookmarks: { title: '云端补题本', badge: 'POSTGRESQL' },
    };

    const state = {
        tab: 'personal',
        theme: localStorage.getItem(STORAGE.THEME) || 'dark',
        token: localStorage.getItem(STORAGE.TOKEN) || '',
        account: {
            account_id: '',
            cf_handle: '',
            verified_handle: '',
            is_verified: false,
            device_count: 1,
            bookmark_count: 0,
        },
        handleInput: localStorage.getItem(STORAGE.HANDLE) || '',
        diffMode: 'moderate',
        count: 6,
        teamCount: 6,
        excludeInteractive: false,
        hideTags: localStorage.getItem(STORAGE.HIDE_TAGS) === '1',
        tagsDrawerOpen: false,
        selectedTags: new Set(),
        revealedIds: new Set(),
        bmFilter: 'all',
        bmQuery: '',
        bookmarks: loadJson(STORAGE.BOOKMARKS, []),
        skips: loadJson(STORAGE.SKIPS, []),
        teamMembers: loadJson(STORAGE.TEAM, []),
        activeRoom: loadJson(STORAGE.ACTIVE_ROOM, null),
        roomStandings: {},
        personalItems: [],
        personalRating: 1100,
        upsolveItems: [],
        teamItems: [],
        similarItems: [],
        profileData: null,
        solvedSet: new Set(),
        attemptedSet: new Set(),
        cfInfoCache: new Map(),
        cfStatusCache: new Map(),
        challenge: null,
        challengeTimer: null,
        roomTimer: null,
    };

    const $ = (id) => document.getElementById(id);

    function loadJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) {
            return fallback;
        }
    }

    function saveJson(key, val) {
        try {
            localStorage.setItem(key, JSON.stringify(val));
        } catch (_) {}
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function showToast(msg, type = 'info') {
        const stack = $('toastStack');
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.textContent = msg;
        stack.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            el.style.transition = 'opacity 0.2s';
            setTimeout(() => el.remove(), 220);
        }, 3200);
    }

    // 深色与浅色模式各自调优的 Codeforces 官方段位色
    function getRatingStyle(rating) {
        const r = Number(rating) || 0;
        const dark = state.theme === 'dark';
        if (r <= 0) {
            return dark
                ? { color: '#94a3b8', bg: 'rgba(148,163,184,0.12)', border: 'rgba(148,163,184,0.22)' }
                : { color: '#64748b', bg: '#f1f5f9', border: '#e2e8f0' };
        }
        if (r < 1200) {
            return dark
                ? { color: '#cbd5e1', bg: 'rgba(148,163,184,0.14)', border: 'rgba(148,163,184,0.26)' }
                : { color: '#6b7280', bg: '#f3f4f6', border: '#d1d5db' };
        }
        if (r < 1400) {
            return dark
                ? { color: '#4ade80', bg: 'rgba(34,197,94,0.14)', border: 'rgba(74,222,128,0.28)' }
                : { color: '#15803d', bg: '#dcfce7', border: '#86efac' };
        }
        if (r < 1600) {
            return dark
                ? { color: '#22d3ee', bg: 'rgba(6,182,212,0.14)', border: 'rgba(34,211,238,0.28)' }
                : { color: '#0369a1', bg: '#e0f2fe', border: '#7dd3fc' };
        }
        if (r < 1900) {
            return dark
                ? { color: '#60a5fa', bg: 'rgba(59,130,246,0.16)', border: 'rgba(96,165,250,0.32)' }
                : { color: '#1d4ed8', bg: '#dbeafe', border: '#93c5fd' };
        }
        if (r < 2100) {
            return dark
                ? { color: '#c084fc', bg: 'rgba(168,85,247,0.16)', border: 'rgba(192,132,252,0.32)' }
                : { color: '#7e22ce', bg: '#f3e8ff', border: '#d8b4fe' };
        }
        if (r < 2400) {
            return dark
                ? { color: '#fb923c', bg: 'rgba(249,115,22,0.16)', border: 'rgba(251,146,60,0.34)' }
                : { color: '#c2410c', bg: '#ffedd5', border: '#fdba74' };
        }
        return dark
            ? { color: '#f87171', bg: 'rgba(239,68,68,0.16)', border: 'rgba(248,113,113,0.34)' }
            : { color: '#b91c1c', bg: '#fee2e2', border: '#fca5a5' };
    }

    function getProbColor(prob) {
        if (prob >= 0.65) return '#10b981';
        if (prob >= 0.42) return '#3b82f6';
        if (prob >= 0.25) return '#f59e0b';
        return '#f87171';
    }

    function normalizeAvatar(url) {
        if (!url) return 'https://userpic.codeforces.org/no-title.jpg';
        if (url.startsWith('//')) return 'https:' + url;
        return url;
    }

    function parseHandleOrRating(raw) {
        const val = String(raw || '').trim();
        if (!val) return { username: '', manualRating: 1100 };
        if (/^\d{3,4}$/.test(val)) {
            return { username: '', manualRating: Math.min(3500, Math.max(800, Number(val))) };
        }
        return { username: val, manualRating: null };
    }

    function normalizeExactTitle(title) {
        return String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    function normalizeBaseTitle(title) {
        let s = normalizeExactTitle(title);
        if (s.endsWith(')')) {
            const idx = s.lastIndexOf('(');
            if (idx > 0) {
                const inside = s.slice(idx + 1, -1);
                if (
                    inside.includes('version') ||
                    ['easy', 'medium', 'hard', 'extreme', 'simplified'].includes(inside) ||
                    inside.includes('div.') ||
                    inside.includes('part ')
                ) {
                    s = s.slice(0, idx).replace(/[\s:-]+$/, '');
                }
            }
        }
        return s;
    }

    function renderSkeletonCards(container, count = 4) {
        container.innerHTML = Array.from({ length: count }).map(() => `
            <div class="skel-card">
                <div class="skel-line" style="width:68%;height:16px"></div>
                <div class="skel-line" style="width:94%;height:11px"></div>
                <div class="skel-line" style="width:48%;height:11px"></div>
                <div class="skel-line" style="width:100%;height:26px;margin-top:4px"></div>
            </div>
        `).join('');
    }

    // ==================== 主题切换 ====================
    function applyTheme(theme) {
        state.theme = theme === 'light' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', state.theme);
        localStorage.setItem(STORAGE.THEME, state.theme);
        $('themeIcon').textContent = state.theme === 'dark' ? '☀' : '☾';
        $('themeLabel').textContent = state.theme === 'dark' ? '切换浅色模式' : '切换深色极客风';
        rerenderActiveList();
        if (state.profileData && state.tab === 'profile') renderProfileData(state.profileData);
    }

    // ==================== Codeforces 公共 API（前端卸载 + 容错） ====================
    async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const resp = await fetch(url, { ...options, signal: ctrl.signal });
            const text = await resp.text();
            let data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (_) {}
            return { ok: resp.ok, status: resp.status, data };
        } catch (err) {
            return { ok: false, status: 0, data: { detail: err.name === 'AbortError' ? '请求超时' : '网络请求失败' } };
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchCfUserInfo(handle) {
        const clean = String(handle || '').trim();
        if (!clean) return null;
        const key = clean.toLowerCase();
        const cached = state.cfInfoCache.get(key);
        if (cached && Date.now() - cached.ts < 5 * 60 * 1000) return cached.data;
        const res = await fetchJsonWithTimeout(
            `https://codeforces.com/api/user.info?handles=${encodeURIComponent(clean)}`,
            {},
            7000
        );
        if (res.ok && res.data && res.data.status === 'OK' && Array.isArray(res.data.result) && res.data.result[0]) {
            const u = res.data.result[0];
            const profile = {
                handle: u.handle || clean,
                rating: Number(u.rating) || 0,
                maxRating: Number(u.maxRating) || 0,
                rank: u.rank || 'unrated',
                avatar: normalizeAvatar(u.titlePhoto || u.avatar),
            };
            state.cfInfoCache.set(key, { data: profile, ts: Date.now() });
            return profile;
        }
        return null;
    }

    function buildClientProfile(handle, subs) {
        const solvedIds = new Set();
        const attemptedIds = new Set();
        const participatedContests = new Set();
        const solvedExactTitles = new Set();
        const solvedBaseTitleMaxRating = {};
        const recentSolvedIds = [];
        const solvedTagCounts = {};
        const attemptedTagSets = {};
        const failedOnlyTagSets = {};
        const recentTagCounts = {};
        const tagSolvedObs = {};
        const tagFailedObs = {};

        const nowSec = Math.floor(Date.now() / 1000);
        const solvedMeta = new Map();
        const failedMeta = new Map();

        for (const sub of subs) {
            if (!sub || !sub.problem || !sub.problem.contestId || !sub.problem.index) continue;
            const cid = Number(sub.problem.contestId);
            const pid = `${cid}${sub.problem.index}`;
            const rating = Number(sub.problem.rating) || 0;
            const tags = Array.isArray(sub.problem.tags) ? sub.problem.tags : [];
            const ts = Number(sub.creationTimeSeconds) || nowSec;
            const author = sub.author || {};
            if (cid > 0 && cid < 100000 && ['CONTESTANT', 'OUT_OF_COMPETITION', 'VIRTUAL'].includes(author.participantType)) {
                participatedContests.add(cid);
            }

            if (sub.verdict === 'OK') {
                if (!solvedIds.has(pid)) {
                    solvedIds.add(pid);
                    if (recentSolvedIds.length < 15) recentSolvedIds.push(pid);
                    if (sub.problem.name) {
                        solvedExactTitles.add(normalizeExactTitle(sub.problem.name));
                        const base = normalizeBaseTitle(sub.problem.name);
                        if (base) solvedBaseTitleMaxRating[base] = Math.max(solvedBaseTitleMaxRating[base] || 0, rating);
                    }
                    solvedMeta.set(pid, { rating, tags, ts });
                }
            } else if (sub.verdict && sub.verdict !== 'COMPILATION_ERROR') {
                attemptedIds.add(pid);
                if (!failedMeta.has(pid)) failedMeta.set(pid, { rating, tags, ts });
            }
        }

        for (const pid of solvedIds) attemptedIds.delete(pid);

        const decayWeight = (ts) => {
            const days = Math.max(0, (nowSec - ts) / 86400);
            return Math.max(0.2, Math.round(Math.exp(-days / 240) * 1000) / 1000);
        };

        for (const [pid, meta] of solvedMeta.entries()) {
            const w = decayWeight(meta.ts);
            const isRecent = (nowSec - meta.ts) <= 30 * 86400;
            for (const tag of meta.tags) {
                solvedTagCounts[tag] = (solvedTagCounts[tag] || 0) + 1;
                if (!attemptedTagSets[tag]) attemptedTagSets[tag] = new Set();
                attemptedTagSets[tag].add(pid);
                if (isRecent) recentTagCounts[tag] = (recentTagCounts[tag] || 0) + 1;
                if (meta.rating > 0) {
                    if (!tagSolvedObs[tag]) tagSolvedObs[tag] = [];
                    tagSolvedObs[tag].push([meta.rating, w]);
                }
            }
        }

        for (const [pid, meta] of failedMeta.entries()) {
            if (solvedIds.has(pid)) continue;
            const w = decayWeight(meta.ts);
            for (const tag of meta.tags) {
                if (!attemptedTagSets[tag]) attemptedTagSets[tag] = new Set();
                attemptedTagSets[tag].add(pid);
                if (!failedOnlyTagSets[tag]) failedOnlyTagSets[tag] = new Set();
                failedOnlyTagSets[tag].add(pid);
                if (meta.rating > 0) {
                    if (!tagFailedObs[tag]) tagFailedObs[tag] = [];
                    tagFailedObs[tag].push([meta.rating, w]);
                }
            }
        }

        const attemptedTagCounts = {};
        for (const [t, s] of Object.entries(attemptedTagSets)) attemptedTagCounts[t] = s.size;
        const failedOnlyTagCounts = {};
        for (const [t, s] of Object.entries(failedOnlyTagSets)) failedOnlyTagCounts[t] = s.size;

        return {
            profile: {
                handle,
                solved_ids: Array.from(solvedIds),
                attempted_ids: Array.from(attemptedIds),
                participated_contests: Array.from(participatedContests),
                solved_exact_titles: Array.from(solvedExactTitles),
                solved_base_title_max_rating: solvedBaseTitleMaxRating,
                recent_solved_ids: recentSolvedIds,
                solved_tag_counts: solvedTagCounts,
                attempted_tag_counts: attemptedTagCounts,
                failed_only_tag_counts: failedOnlyTagCounts,
                recent_tag_counts: recentTagCounts,
                tag_solved_obs: tagSolvedObs,
                tag_failed_obs: tagFailedObs,
            },
            solvedSet: solvedIds,
            attemptedSet: attemptedIds,
        };
    }

    async function fetchCfClientProfile(handle, forceRefresh = false) {
        const clean = String(handle || '').trim();
        if (!clean) return null;
        const key = clean.toLowerCase();
        const cached = state.cfStatusCache.get(key);
        if (!forceRefresh && cached && Date.now() - cached.ts < 3 * 60 * 1000) return cached;
        const res = await fetchJsonWithTimeout(
            `https://codeforces.com/api/user.status?handle=${encodeURIComponent(clean)}&from=1&count=2500`,
            {},
            8000
        );
        if (res.ok && res.data && res.data.status === 'OK' && Array.isArray(res.data.result)) {
            const built = buildClientProfile(clean, res.data.result);
            const entry = { subs: res.data.result, ...built, ts: Date.now() };
            state.cfStatusCache.set(key, entry);
            return entry;
        }
        return null;
    }

    // ==================== 后端 API ====================
    async function apiRecommend(endpoint, payload) {
        return fetchJsonWithTimeout(
            `/HttpService/${endpoint}`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
            16000
        );
    }

    async function apiCloud(method, path, body = null, useAuth = true) {
        const headers = { 'Content-Type': 'application/json' };
        if (useAuth && state.token) headers.Authorization = `Bearer ${state.token}`;
        return fetchJsonWithTimeout(
            `/api/v1${path}`,
            { method, headers, body: body ? JSON.stringify(body) : undefined },
            14000
        );
    }

    async function ensureCloudSession() {
        const res = await apiCloud('POST', '/auth/init', {
            cf_handle: state.handleInput.trim(),
            device_label: 'web',
        }, Boolean(state.token));
        if (res.ok && res.data && res.data.token) {
            state.token = res.data.token;
            localStorage.setItem(STORAGE.TOKEN, state.token);
            state.account = {
                ...state.account,
                account_id: res.data.account_id || '',
                cf_handle: res.data.cf_handle || '',
                verified_handle: res.data.verified_handle || '',
                is_verified: Boolean(res.data.is_verified),
            };
            if (state.account.verified_handle && !state.handleInput) {
                state.handleInput = state.account.verified_handle;
                localStorage.setItem(STORAGE.HANDLE, state.handleInput);
                syncHandleInputs();
            }
            renderAuthUI();
            return true;
        }
        return false;
    }

    async function refreshCloudData() {
        if (!state.token) {
            const ok = await ensureCloudSession();
            if (!ok) return;
        }
        const [meRes, bmRes, skipRes] = await Promise.all([
            apiCloud('GET', '/auth/me'),
            apiCloud('GET', '/bookmarks'),
            apiCloud('GET', '/skips'),
        ]);
        if (meRes.ok && meRes.data) {
            state.account = meRes.data;
            if (state.account.verified_handle && !state.handleInput) {
                state.handleInput = state.account.verified_handle;
                localStorage.setItem(STORAGE.HANDLE, state.handleInput);
                syncHandleInputs();
            }
        }
        if (bmRes.ok && bmRes.data && Array.isArray(bmRes.data.bookmarks)) {
            state.bookmarks = bmRes.data.bookmarks;
            saveJson(STORAGE.BOOKMARKS, state.bookmarks);
        }
        if (skipRes.ok && skipRes.data && Array.isArray(skipRes.data.problem_ids)) {
            state.skips = Array.from(new Set([...state.skips, ...skipRes.data.problem_ids]));
            saveJson(STORAGE.SKIPS, state.skips);
        }
        renderAuthUI();
        renderBookmarkCounts();
        if (state.tab === 'bookmarks') renderBookmarksView();
    }

    // ==================== 导航与身份渲染 ====================
    function closeMobileSidebar() {
        $('sidebar').classList.remove('open');
        $('sidebarOverlay').hidden = true;
    }

    function switchTab(tabName) {
        state.tab = tabName;
        closeMobileSidebar();

        document.querySelectorAll('#mainNav .nav-item').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.tab === tabName);
        });

        const meta = VIEW_META[tabName] || VIEW_META.personal;
        $('topViewTitle').textContent = meta.title;
        $('topViewBadge').textContent = meta.badge;

        const showPersonal = tabName === 'personal' || tabName === 'upsolve';
        $('personalSection').hidden = !showPersonal;
        $('teamSection').hidden = tabName !== 'team';
        $('similarSection').hidden = tabName !== 'similar';
        $('profileSection').hidden = tabName !== 'profile';
        $('bookmarksSection').hidden = tabName !== 'bookmarks';

        if (showPersonal) {
            $('personalHeading').textContent = tabName === 'upsolve' ? '赛后补题推荐' : '个人智能推题';
            $('personalSub').textContent = tabName === 'upsolve'
                ? '扫描你近期参加过的比赛，智能挑选未 AC 且曾尝试或攻克率最贴合的赛后补题'
                : '基于分标签 MAP-IRT 能力模型与遗忘曲线，实时匹配最适合你的冲分题单';
            $('eraFieldWrap').hidden = tabName === 'upsolve';
            renderPersonalList();
        } else if (tabName === 'team') {
            renderTeamView();
        } else if (tabName === 'bookmarks') {
            renderBookmarksView();
        } else if (tabName === 'profile' && !state.profileData) {
            renderProfileEmpty();
        } else if (tabName === 'similar' && !state.similarItems.length) {
            renderSimilarEmpty();
        }
    }

    function syncHandleInputs() {
        const val = state.handleInput || '';
        $('personalHandleInput').value = val;
        if (!$('similarHandleInput').value) $('similarHandleInput').value = val;
        if (!$('profileHandleInput').value) $('profileHandleInput').value = val;
    }

    async function renderAuthUI() {
        const topBtn = $('authHeaderBtn');
        const topTxt = $('authHeaderText');
        const sideName = $('sideAccountName');
        const sideSub = $('sideAccountSub');
        const sideDot = $('sideStatusDot');
        const avatarWrap = $('sideAvatarWrap');

        if (state.account && state.account.is_verified && state.account.verified_handle) {
            const h = state.account.verified_handle;
            topBtn.classList.add('verified');
            topTxt.textContent = h;
            sideName.textContent = h;
            sideSub.textContent = `✓ 已认证 · ${state.account.device_count || 1} 台设备互通`;
            sideDot.classList.add('verified');
            const info = await fetchCfUserInfo(h);
            if (info) {
                avatarWrap.innerHTML = `<img src="${escapeHtml(info.avatar)}" alt="">`;
            }
        } else {
            topBtn.classList.remove('verified');
            topTxt.textContent = 'CF 登录';
            sideName.textContent = '未绑定 CF 账号';
            sideSub.textContent = '交一发 CE 无密码登录';
            sideDot.classList.remove('verified');
            avatarWrap.innerHTML = `<span class="side-avatar-fallback">CF</span>`;
        }
    }

    function renderBookmarkCounts() {
        $('navBmCount').textContent = String(state.bookmarks.length);
        $('skipCountBadge').textContent = String(state.skips.length);
    }

    function isBookmarked(pid) {
        return state.bookmarks.some((b) => String(b.id) === String(pid));
    }

    function renderTagChips() {
        const wrap = $('personalTagChips');
        wrap.innerHTML = POPULAR_TAGS.map((t) => {
            const active = state.selectedTags.has(t) ? ' active' : '';
            return `<button class="tag-chip${active}" data-tag="${escapeHtml(t)}" type="button">${escapeHtml(t)}</button>`;
        }).join('');
        wrap.querySelectorAll('.tag-chip').forEach((btn) => {
            btn.addEventListener('click', () => {
                const tag = btn.dataset.tag;
                if (state.selectedTags.has(tag)) state.selectedTags.delete(tag);
                else state.selectedTags.add(tag);
                renderTagChips();
            });
        });
        const cnt = state.selectedTags.size;
        const badge = $('selectedTagsCount');
        badge.hidden = cnt === 0;
        badge.textContent = String(cnt);
        $('btnToggleTagsDrawer').classList.toggle('active', state.tagsDrawerOpen || cnt > 0);
    }

    // ==================== 高质感题目卡片渲染 ====================
    function renderProblemCard(prob, opts = {}) {
        const pid = String(prob.id || '');
        const url = prob.url || `https://codeforces.com/problemset/problem/${pid.replace(/[A-Za-z].*$/, '')}/${pid.replace(/^\d+/, '')}`;
        const rStyle = getRatingStyle(prob.rating);
        const starred = isBookmarked(pid);
        const isAc = state.solvedSet.has(pid);
        const isAtt = !isAc && state.attemptedSet.has(pid);
        const showTags = !state.hideTags || state.revealedIds.has(pid) || opts.forceShowTags;
        const officialTags = Array.isArray(prob.tag) ? prob.tag : [];
        const analyzedTags = Array.isArray(prob.analyzed_tag) ? prob.analyzed_tag : [];
        const solveProb = Number(prob.solve_prob) || 0;

        const card = document.createElement('article');
        card.className = `prob-card${isAc ? ' is-ac' : isAtt ? ' is-attempted' : ''}`;
        card.style.setProperty('--tier-color', rStyle.color);

        let fbHtml = '';
        if (opts.standing && opts.standing.firstBlood) {
            const fb = opts.standing.firstBlood;
            const others = opts.standing.solvers.filter((s) => s.handle !== fb.handle);
            fbHtml = `
                <div class="fb-ribbon">
                    <span>🏆 首杀</span>
                    <img src="${escapeHtml(normalizeAvatar(fb.avatar))}" alt="">
                    <strong>${escapeHtml(fb.handle)}</strong>
                    ${others.length ? `<span>· 同过：${others.map((o) => escapeHtml(o.handle)).join(', ')}</span>` : ''}
                </div>
            `;
        }

        let meterHtml = '';
        if (solveProb > 0) {
            const pct = Math.min(99, Math.max(5, Math.round(solveProb * 100)));
            const col = getProbColor(solveProb);
            meterHtml = `
                <div class="prob-meter">
                    <span>预计攻克率 <strong class="mono" style="color:${col}">${pct}%</strong></span>
                    <div class="prob-meter-track"><span class="prob-meter-fill" style="width:${pct}%;background:${col}"></span></div>
                </div>
            `;
        }

        let tagsHtml = '';
        if (showTags) {
            const pills = [
                ...officialTags.map((t) => `<span class="ptag">${escapeHtml(t)}</span>`),
                ...analyzedTags.filter((t) => !officialTags.includes(t)).map((t) => `<span class="ptag ai">AI · ${escapeHtml(t)}</span>`),
            ];
            tagsHtml = pills.length ? `<div class="prob-tags">${pills.join('')}</div>` : '';
        } else {
            tagsHtml = `<div class="prob-tags"><button class="act-btn btn-reveal-tags" type="button">👁 防剧透已开启 · 点击揭晓标签</button></div>`;
        }

        const noteHtml = opts.editableNote
            ? `<input class="note-input" type="text" value="${escapeHtml(prob.note || '')}" placeholder="记录题解思路、转移方程或卡点（回车/失焦自动同步云端）">`
            : '';

        card.innerHTML = `
            <div class="prob-top">
                <div class="prob-title-wrap">
                    <a class="prob-title-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">
                        <span class="prob-id-tag">${escapeHtml(pid)}</span>${escapeHtml(prob.title || pid)}
                    </a>
                </div>
                <div class="prob-badges">
                    ${isAc ? '<span class="state-badge ac">✓ AC</span>' : isAtt ? '<span class="state-badge att">Attempted</span>' : ''}
                    <span class="rating-badge" style="color:${rStyle.color};background:${rStyle.bg};border-color:${rStyle.border};">${prob.rating || '—'}</span>
                </div>
            </div>
            ${fbHtml}
            ${meterHtml}
            ${prob.reason ? `<div class="prob-reason">${escapeHtml(prob.reason)}</div>` : ''}
            ${tagsHtml}
            ${noteHtml}
            <div class="prob-foot">
                <span class="mono">${prob.solved ? `${Number(prob.solved).toLocaleString()} solved` : 'Codeforces'}</span>
                <div class="prob-actions">
                    <button class="act-btn btn-find-sim" type="button">相似题</button>
                    <button class="act-btn btn-star${starred ? ' starred' : ''}" type="button">${starred ? '★ 已藏' : '☆ 收藏'}</button>
                    ${opts.allowSkip ? '<button class="act-btn btn-skip" type="button">跳过</button>' : ''}
                    <a class="act-btn" href="${escapeHtml(url)}" target="_blank" rel="noopener">去做题 ↗</a>
                </div>
            </div>
        `;

        const revealBtn = card.querySelector('.btn-reveal-tags');
        if (revealBtn) {
            revealBtn.addEventListener('click', () => {
                state.revealedIds.add(pid);
                rerenderActiveList();
            });
        }

        card.querySelector('.btn-find-sim').addEventListener('click', () => {
            $('similarPidInput').value = pid;
            switchTab('similar');
            fetchSimilarProblems();
        });

        card.querySelector('.btn-star').addEventListener('click', () => toggleBookmark(prob));

        const skipBtn = card.querySelector('.btn-skip');
        if (skipBtn) skipBtn.addEventListener('click', () => skipProblem(pid));

        const noteEl = card.querySelector('.note-input');
        if (noteEl) {
            const commit = () => saveBookmarkNote(pid, noteEl.value);
            noteEl.addEventListener('blur', commit);
            noteEl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); noteEl.blur(); }
            });
        }

        return card;
    }

    // ==================== 个人推题 / 赛后补题 ====================
    async function fetchPersonalOrUpsolve() {
        const isUpsolve = state.tab === 'upsolve';
        const rawInput = $('personalHandleInput').value.trim();
        state.handleInput = rawInput;
        localStorage.setItem(STORAGE.HANDLE, rawInput);
        const { username, manualRating } = parseHandleOrRating(rawInput);

        if (isUpsolve && !username) {
            showToast('赛后补题模式需要输入 Codeforces 用户名', 'error');
            return;
        }

        const btn = $('btnFetchPersonal');
        btn.disabled = true;
        renderSkeletonCards($('personalList'), Math.min(state.count, 6));

        let rating = manualRating || 1100;
        let clientProfile = null;

        if (username) {
            const [uInfo, cfProf] = await Promise.all([
                fetchCfUserInfo(username),
                fetchCfClientProfile(username),
            ]);
            if (uInfo) {
                rating = uInfo.rating > 0 ? uInfo.rating : 1100;
                const pill = $('activeUserPill');
                const rs = getRatingStyle(uInfo.rating);
                pill.hidden = false;
                pill.innerHTML = `<img src="${escapeHtml(uInfo.avatar)}" alt=""><span style="color:${rs.color}">${escapeHtml(uInfo.handle)}</span><span class="mono" style="color:var(--text-2)">${uInfo.rating || 'Unrated'}</span>`;
            }
            if (cfProf) {
                clientProfile = cfProf.profile;
                state.solvedSet = cfProf.solvedSet;
                state.attemptedSet = cfProf.attemptedSet;
            }
        } else {
            $('activeUserPill').hidden = true;
            state.solvedSet = new Set();
            state.attemptedSet = new Set();
        }

        const payload = {
            username,
            rating,
            count: state.count,
            difficulty_mode: state.diffMode,
            min_contest_id: Number($('minContestSelect').value) || 0,
            exclude_interactive: state.excludeInteractive,
            tags: Array.from(state.selectedTags),
            exclude_ids: state.skips.slice(-200),
        };
        if (clientProfile) payload.client_profile = clientProfile;

        const res = await apiRecommend(isUpsolve ? 'Upsolve' : 'Echo', payload);
        btn.disabled = false;

        if (!res.ok || !res.data || !Array.isArray(res.data.feedList)) {
            $('personalList').innerHTML = `<div class="empty-hero"><h3>获取题单失败</h3><p>${escapeHtml((res.data && res.data.detail) || '请稍后重试')}</p></div>`;
            return;
        }

        if (isUpsolve) state.upsolveItems = res.data.feedList;
        else state.personalItems = res.data.feedList;
        state.personalRating = res.data.rating || rating;
        renderPersonalList();
    }

    function renderPersonalList() {
        const listEl = $('personalList');
        const items = state.tab === 'upsolve' ? state.upsolveItems : state.personalItems;
        const acCount = items.filter((p) => state.solvedSet.has(String(p.id))).length;
        const banner = $('personalAcBanner');
        if (acCount > 0) {
            banner.hidden = false;
            $('personalAcBannerText').textContent = `当前题单中已有 ${acCount} 题被你 AC，点右侧按钮一键换新题`;
        } else {
            banner.hidden = true;
        }

        if (!items.length) {
            const isUpsolve = state.tab === 'upsolve';
            listEl.innerHTML = `
                <div class="empty-hero">
                    <h3>${isUpsolve ? '输入你的 CF 用户名，立即扫描近期比赛待补题' : '准备好开始今天的冲分训练了吗？'}</h3>
                    <p>${isUpsolve ? '系统会自动找出你参加过的 Round 里还没 AC 且最值得补的题目' : '在上方输入你的 Codeforces Handle，或者直接点下方预设段位立即体验'}</p>
                    ${!isUpsolve ? `
                    <div class="preset-grid">
                        <button class="preset-btn" data-preset="1200" type="button">1200 · Pupil 基础夯实</button>
                        <button class="preset-btn" data-preset="1600" type="button">1600 · Expert 蓝名冲刺</button>
                        <button class="preset-btn" data-preset="2000" type="button">2000 · CM 紫名突破</button>
                        <button class="preset-btn" data-preset="tourist" type="button">试看 tourist 视角</button>
                    </div>` : ''}
                </div>
            `;
            listEl.querySelectorAll('.preset-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    $('personalHandleInput').value = btn.dataset.preset;
                    fetchPersonalOrUpsolve();
                });
            });
            return;
        }

        listEl.innerHTML = '';
        items.forEach((prob) => listEl.appendChild(renderProblemCard(prob, { allowSkip: true })));
    }

    async function syncLiveAc() {
        const { username } = parseHandleOrRating($('personalHandleInput').value);
        if (!username) {
            showToast('请先输入 Codeforces 用户名', 'info');
            return;
        }
        showToast(`正在同步 ${username} 的最新提交...`, 'info');
        const cfProf = await fetchCfClientProfile(username, true);
        if (!cfProf) {
            showToast('同步 CF 提交失败，请稍后重试', 'error');
            return;
        }
        state.solvedSet = cfProf.solvedSet;
        state.attemptedSet = cfProf.attemptedSet;
        renderPersonalList();
        if (state.tab === 'bookmarks') renderBookmarksView();
        showToast(`同步完成：累计 AC ${state.solvedSet.size} 题`, 'success');
    }

    // ==================== 团队与 6 位模拟赛房间 ====================
    async function addTeamMember() {
        const input = $('teamMemberInput');
        const raw = input.value.trim();
        if (!raw) return;
        const parts = raw.split(/[\s,，]+/).filter(Boolean);
        input.disabled = true;
        let added = 0;
        for (const h of parts) {
            if (state.teamMembers.some((m) => m.handle.toLowerCase() === h.toLowerCase())) continue;
            const info = await fetchCfUserInfo(h);
            if (info) {
                state.teamMembers.push(info);
                added++;
            } else {
                showToast(`未找到 CF 用户 ${h}`, 'error');
            }
        }
        input.disabled = false;
        input.value = '';
        if (added > 0) {
            saveJson(STORAGE.TEAM, state.teamMembers);
            renderTeamView();
            showToast(`已添加 ${added} 位队员`, 'success');
        }
    }

    async function fetchTeamProblems() {
        if (!state.teamMembers.length) {
            showToast('请先添加至少 1 位队员的 CF Handle', 'error');
            return;
        }
        const btn = $('btnFetchTeam');
        btn.disabled = true;
        renderSkeletonCards($('teamList'), Math.min(state.teamCount, 6));

        const clientProfiles = [];
        const profResults = await Promise.all(state.teamMembers.slice(0, 6).map((m) => fetchCfClientProfile(m.handle)));
        profResults.forEach((p) => { if (p && p.profile) clientProfiles.push(p.profile); });

        const manualTeamRating = Number($('teamRatingOverride').value) || 0;
        const payload = {
            handles: state.teamMembers.map((m) => m.handle),
            member_ratings: state.teamMembers.map((m) => (m.rating > 0 ? m.rating : 1100)),
            rating: manualTeamRating,
            count: state.teamCount,
            difficulty_mode: 'moderate',
            exclude_ids: state.skips.slice(-200),
        };
        if (clientProfiles.length) payload.client_profiles = clientProfiles;

        const res = await apiRecommend('TeamFeed', payload);
        btn.disabled = false;

        if (!res.ok || !res.data || !Array.isArray(res.data.feedList)) {
            $('teamList').innerHTML = `<div class="empty-hero"><h3>团队出题失败</h3><p>请稍后重试</p></div>`;
            return;
        }
        state.teamItems = res.data.feedList;
        renderTeamView();
    }

    async function createTeamRoom() {
        if (!state.teamItems.length) {
            showToast('请先点击「生成团队题单」，再创建模拟赛房间', 'error');
            return;
        }
        const res = await apiCloud('POST', '/rooms', {
            title: '团队模拟赛',
            duration_min: 120,
            members: state.teamMembers,
            problems: state.teamItems,
            start_now: false,
        }, false);
        if (!res.ok || !res.data || !res.data.code) {
            showToast((res.data && res.data.detail) || '创建房间失败', 'error');
            return;
        }
        state.activeRoom = res.data;
        state.roomStandings = {};
        saveJson(STORAGE.ACTIVE_ROOM, state.activeRoom);
        updateUrlRoomParam(res.data.code);
        startRoomTimerLoop();
        renderTeamView();
        refreshRoomStandings(true);
        copyText(`${window.location.origin}/?room=${res.data.code}`, `房间 ${res.data.code} 已创建，分享直链已复制！`);
    }

    async function joinTeamRoom(rawCode) {
        const code = String(rawCode || '').trim().toUpperCase();
        if (!code) {
            showToast('请输入 6 位房间码', 'error');
            return;
        }
        const res = await apiCloud('GET', `/rooms/${encodeURIComponent(code)}`, null, false);
        if (!res.ok || !res.data || !res.data.code) {
            showToast((res.data && res.data.detail) || `未找到房间 ${code}`, 'error');
            return;
        }
        state.activeRoom = res.data;
        state.teamItems = res.data.problems || [];
        if (Array.isArray(res.data.members) && res.data.members.length) {
            state.teamMembers = res.data.members;
            saveJson(STORAGE.TEAM, state.teamMembers);
        }
        state.roomStandings = {};
        saveJson(STORAGE.ACTIVE_ROOM, state.activeRoom);
        updateUrlRoomParam(res.data.code);
        startRoomTimerLoop();
        renderTeamView();
        refreshRoomStandings(true);
        showToast(`已加入模拟赛房间 ${res.data.code}（${state.teamItems.length} 题）`, 'success');
    }

    async function startRoomTimer() {
        if (!state.activeRoom || !state.activeRoom.code) return;
        const res = await apiCloud('POST', `/rooms/${encodeURIComponent(state.activeRoom.code)}/start`, {
            duration_min: state.activeRoom.duration_min || 120,
        }, false);
        if (res.ok && res.data) {
            state.activeRoom = res.data;
            saveJson(STORAGE.ACTIVE_ROOM, state.activeRoom);
            startRoomTimerLoop();
            renderTeamView();
            showToast(`房间 ${res.data.code} 2 小时模拟赛正式开打！`, 'success');
        }
    }

    function leaveRoom() {
        state.activeRoom = null;
        state.roomStandings = {};
        localStorage.removeItem(STORAGE.ACTIVE_ROOM);
        updateUrlRoomParam('');
        if (state.roomTimer) clearInterval(state.roomTimer);
        syncTopRoomPill();
        renderTeamView();
        showToast('已退出当前模拟赛房间', 'info');
    }

    function formatRoomCountdown(room) {
        if (!room || !room.started_at) return '未开始计时';
        const endMs = Number(room.started_at) + (Number(room.duration_min) || 120) * 60 * 1000;
        const sec = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
        if (sec === 0) return '00:00:00';
        const h = String(Math.floor(sec / 3600)).padStart(2, '0');
        const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
        const s = String(sec % 60).padStart(2, '0');
        return `${h}:${m}:${s}`;
    }

    function syncTopRoomPill() {
        const pill = $('topActiveRoomPill');
        const dot = $('navRoomDot');
        if (state.activeRoom && state.activeRoom.code) {
            pill.hidden = false;
            dot.hidden = false;
            $('topRoomCode').textContent = state.activeRoom.code;
            const t = formatRoomCountdown(state.activeRoom);
            $('topRoomTimer').textContent = t;
            $('roomTimerText').textContent = t;
        } else {
            pill.hidden = true;
            dot.hidden = true;
        }
    }

    function startRoomTimerLoop() {
        if (state.roomTimer) clearInterval(state.roomTimer);
        syncTopRoomPill();
        if (!state.activeRoom) return;
        state.roomTimer = setInterval(syncTopRoomPill, 1000);
    }

    async function refreshRoomStandings(silent = false) {
        if (!state.activeRoom || !Array.isArray(state.activeRoom.problems)) return;
        const members = (state.activeRoom.members && state.activeRoom.members.length)
            ? state.activeRoom.members
            : state.teamMembers;
        if (!members.length) return;

        const targetIds = new Set(state.activeRoom.problems.map((p) => String(p.id)));
        const standings = {};
        const results = await Promise.all(members.slice(0, 6).map(async (m) => {
            const res = await fetchJsonWithTimeout(
                `https://codeforces.com/api/user.status?handle=${encodeURIComponent(m.handle)}&from=1&count=50`,
                {},
                8000
            );
            const subs = (res.ok && res.data && res.data.status === 'OK' && Array.isArray(res.data.result)) ? res.data.result : [];
            return { member: m, subs };
        }));

        for (const { member, subs } of results) {
            const earliest = new Map();
            for (const sub of subs) {
                if (sub.verdict !== 'OK' || !sub.problem) continue;
                const pid = `${sub.problem.contestId}${sub.problem.index}`;
                if (!targetIds.has(pid)) continue;
                const ts = Number(sub.creationTimeSeconds) || 0;
                if (!earliest.has(pid) || ts < earliest.get(pid)) earliest.set(pid, ts);
            }
            for (const [pid, ts] of earliest.entries()) {
                if (!standings[pid]) standings[pid] = { firstBlood: null, solvers: [] };
                const item = { handle: member.handle, avatar: member.avatar, ts };
                standings[pid].solvers.push(item);
                if (!standings[pid].firstBlood || ts < standings[pid].firstBlood.ts) standings[pid].firstBlood = item;
            }
        }
        state.roomStandings = standings;
        renderTeamView();
        if (!silent) {
            showToast(`全队战况已更新：已 AC ${Object.keys(standings).length} / ${state.activeRoom.problems.length} 题`, 'success');
        }
    }

    function updateUrlRoomParam(code) {
        try {
            const url = new URL(window.location.href);
            if (code) url.searchParams.set('room', code);
            else url.searchParams.delete('room');
            window.history.replaceState({}, '', url.toString());
        } catch (_) {}
    }

    function renderTeamView() {
        syncTopRoomPill();
        const banner = $('activeRoomBanner');
        if (state.activeRoom && state.activeRoom.code) {
            banner.hidden = false;
            $('roomCodeText').textContent = state.activeRoom.code;
            $('roomTimerText').textContent = formatRoomCountdown(state.activeRoom);
            const solvedCnt = Object.keys(state.roomStandings).length;
            const totalCnt = (state.activeRoom.problems || []).length;
            const pct = totalCnt > 0 ? Math.round((solvedCnt / totalCnt) * 100) : 0;
            $('roomMetaText').textContent = `全队 AC 进度 ${solvedCnt} / ${totalCnt} 题 (${pct}%) · 24h 有效`;
            $('roomProgressFill').style.width = `${pct}%`;
            $('btnStartRoomTimer').textContent = state.activeRoom.started_at ? '重新计时' : '开始 2h 计时';
        } else {
            banner.hidden = true;
        }

        const rosterEl = $('teamRosterList');
        if (!state.teamMembers.length) {
            rosterEl.innerHTML = `<span style="font-size:12.5px;color:var(--text-3)">暂未添加队员，在上方输入 CF Handle 添加（自动获取头像与 Rating）</span>`;
        } else {
            rosterEl.innerHTML = state.teamMembers.map((m, idx) => {
                const rs = getRatingStyle(m.rating);
                return `
                    <div class="member-pill" style="--ring:${rs.color}">
                        <img src="${escapeHtml(normalizeAvatar(m.avatar))}" alt="">
                        <div class="member-pill-meta">
                            <a class="member-pill-name" style="color:${rs.color}" href="https://codeforces.com/profile/${encodeURIComponent(m.handle)}" target="_blank" rel="noopener">${escapeHtml(m.handle)}</a>
                            <span class="member-pill-rank mono">${m.rating || 'Unrated'}</span>
                        </div>
                        <button class="member-x" data-idx="${idx}" type="button" title="移除">&times;</button>
                    </div>
                `;
            }).join('');
            rosterEl.querySelectorAll('.member-x').forEach((btn) => {
                btn.addEventListener('click', () => {
                    state.teamMembers.splice(Number(btn.dataset.idx), 1);
                    saveJson(STORAGE.TEAM, state.teamMembers);
                    renderTeamView();
                });
            });
        }

        const listEl = $('teamList');
        const items = (state.activeRoom && Array.isArray(state.activeRoom.problems) && state.activeRoom.problems.length)
            ? state.activeRoom.problems
            : state.teamItems;
        if (!items.length) {
            listEl.innerHTML = `<div class="empty-hero"><h3>组队刷题 &amp; 模拟赛</h3><p>添加 1~6 位队友生成分槽题单并创建 6 位短码房间，或在右上角直接输入房间码加入队友的比赛。</p></div>`;
            return;
        }
        listEl.innerHTML = '';
        items.forEach((prob) => {
            listEl.appendChild(renderProblemCard(prob, { standing: state.roomStandings[String(prob.id)] || null }));
        });
    }

    // ==================== 相似题搜索 ====================
    function renderSimilarEmpty() {
        $('similarList').innerHTML = `
            <div class="empty-hero">
                <h3>以题搜题 · ItemCF 相似度矩阵</h3>
                <p>输入任意 Codeforces 题号或直接粘贴题目链接，快速找到思路与考点最接近的练习题</p>
                <div class="preset-grid">
                    <button class="preset-btn" data-sim="1994C" type="button">试搜 1994C</button>
                    <button class="preset-btn" data-sim="1551C" type="button">试搜 1551C</button>
                    <button class="preset-btn" data-sim="1800E2" type="button">试搜 1800E2</button>
                </div>
            </div>
        `;
        $('similarList').querySelectorAll('.preset-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                $('similarPidInput').value = btn.dataset.sim;
                fetchSimilarProblems();
            });
        });
    }

    function extractProblemId(raw) {
        const s = String(raw || '').trim();
        const urlMatch = s.match(/(?:contest|problemset\/problem)\/(\d+)(?:\/problem)?\/([A-Za-z]\d?)/i);
        if (urlMatch) return `${urlMatch[1]}${urlMatch[2].toUpperCase()}`;
        const m = s.match(/^(\d+)\s*[-/_]?\s*([A-Za-z]\d?)$/);
        if (m) return `${m[1]}${m[2].toUpperCase()}`;
        return s.toUpperCase();
    }

    async function fetchSimilarProblems() {
        const pid = extractProblemId($('similarPidInput').value);
        if (!pid) {
            showToast('请输入有效题号（例如 1994C）', 'error');
            return;
        }
        const handle = ($('similarHandleInput').value || state.handleInput || '').trim();
        const btn = $('btnFetchSimilar');
        btn.disabled = true;
        renderSkeletonCards($('similarList'), 4);

        let rating = 1400;
        let clientProfile = null;
        if (handle && !/^\d+$/.test(handle)) {
            const [uInfo, cfProf] = await Promise.all([fetchCfUserInfo(handle), fetchCfClientProfile(handle)]);
            if (uInfo && uInfo.rating > 0) rating = uInfo.rating;
            if (cfProf) {
                clientProfile = cfProf.profile;
                state.solvedSet = cfProf.solvedSet;
                state.attemptedSet = cfProf.attemptedSet;
            }
        }

        const payload = {
            problem_id: pid,
            username: /^\d+$/.test(handle) ? '' : handle,
            rating,
            count: Number($('similarCountSelect').value) || 8,
            exclude_ids: state.skips.slice(-200),
        };
        if (clientProfile) payload.client_profile = clientProfile;

        const res = await apiRecommend('Similar', payload);
        btn.disabled = false;

        if (!res.ok || !res.data || !Array.isArray(res.data.feedList) || !res.data.feedList.length) {
            $('similarList').innerHTML = `<div class="empty-hero"><h3>未找到与 ${escapeHtml(pid)} 匹配的相似题</h3><p>请确认题号格式如 1994C，且该题在 Codeforces 题库中带有 Rating。</p></div>`;
            return;
        }
        state.similarItems = res.data.feedList;
        const listEl = $('similarList');
        listEl.innerHTML = '';
        state.similarItems.forEach((prob) => listEl.appendChild(renderProblemCard(prob, { forceShowTags: true })));
    }

    // ==================== MAP-IRT 能力诊断与 SVG 雷达图 ====================
    function renderProfileEmpty() {
        $('profileContent').innerHTML = `
            <div class="empty-hero">
                <h3>8 维算法能力雷达 + 薄弱短板透视</h3>
                <p>输入你的 Codeforces 用户名，系统将基于时间衰减 MAP-IRT 模型估算你在每个专题的真实能力 θ</p>
                <div class="preset-grid">
                    <button class="preset-btn" id="btnTryDiagDemo" type="button">试看 tourist 能力诊断</button>
                </div>
            </div>
        `;
        const demo = $('btnTryDiagDemo');
        if (demo) {
            demo.addEventListener('click', () => {
                $('profileHandleInput').value = 'tourist';
                fetchProfileDiagnosis();
            });
        }
    }

    function buildRadarSvg(tags, baseRating) {
        const size = 264;
        const cx = size / 2;
        const cy = size / 2;
        const radius = 88;
        const dark = state.theme === 'dark';
        const gridStroke = dark ? 'rgba(255,255,255,0.1)' : '#e2e8f0';
        const labelFill = dark ? '#94a3b8' : '#475569';
        const baseStroke = dark ? 'rgba(148,163,184,0.55)' : '#94a3b8';

        const map = new Map(tags.map((t) => [t.tag, t]));
        const minR = Math.max(800, baseRating - 450);
        const maxR = Math.min(3500, baseRating + 450);

        const pointAt = (i, ratio) => {
            const angle = (Math.PI * 2 * i) / RADAR_AXES.length - Math.PI / 2;
            return [cx + Math.cos(angle) * radius * ratio, cy + Math.sin(angle) * radius * ratio];
        };

        const rings = [0.33, 0.66, 1.0].map((r) => {
            const pts = RADAR_AXES.map((_, i) => pointAt(i, r).map((v) => v.toFixed(1)).join(',')).join(' ');
            return `<polygon points="${pts}" fill="none" stroke="${gridStroke}" stroke-width="1"/>`;
        }).join('');

        const baseRatio = Math.max(0.15, Math.min(0.95, (baseRating - minR) / Math.max(1, maxR - minR)));
        const basePts = RADAR_AXES.map((_, i) => pointAt(i, baseRatio).map((v) => v.toFixed(1)).join(',')).join(' ');

        const dataCoords = RADAR_AXES.map((axis, i) => {
            const d = map.get(axis.tag);
            const theta = d ? d.theta : baseRating - 100;
            const ratio = Math.max(0.15, Math.min(1.0, (theta - minR) / Math.max(1, maxR - minR)));
            return pointAt(i, ratio);
        });
        const dataPts = dataCoords.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
        const dots = dataCoords.map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="#60a5fa" stroke="#1d4ed8" stroke-width="1.2"/>`).join('');

        const spokes = RADAR_AXES.map((axis, i) => {
            const [x, y] = pointAt(i, 1.0);
            const [lx, ly] = pointAt(i, 1.22);
            return `
                <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${gridStroke}" stroke-width="1"/>
                <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="${labelFill}">${axis.label}</text>
            `;
        }).join('');

        return `
            <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
                ${rings}
                ${spokes}
                <polygon points="${basePts}" fill="none" stroke="${baseStroke}" stroke-dasharray="4 3" stroke-width="1.2"/>
                <polygon points="${dataPts}" fill="rgba(59,130,246,0.22)" stroke="#3b82f6" stroke-width="2"/>
                ${dots}
            </svg>
        `;
    }

    function renderProfileData(data) {
        const container = $('profileContent');
        const rating = data.rating || 1200;
        const weakCount = (data.tags || []).filter((t) => t.struggled || t.delta < -80).length;
        const radarSvg = buildRadarSvg(data.tags || [], rating);

        const cardsHtml = (data.tags || []).slice(0, 24).map((t) => {
            const pct = Math.max(8, Math.min(100, Math.round(((t.theta - 800) / 2200) * 100)));
            const deltaText = t.delta >= 0 ? `+${t.delta}` : `${t.delta}`;
            const barColor = t.struggled ? '#f87171' : t.delta < -80 ? '#f59e0b' : '#3b82f6';
            return `
                <div class="diag-card${t.struggled ? ' struggled' : ''}" data-diag-tag="${escapeHtml(t.tag)}">
                    <div class="diag-top">
                        <strong>${escapeHtml(t.tag)}</strong>
                        <span class="mono" style="color:${barColor};font-weight:750">θ ${t.theta} (${deltaText})</span>
                    </div>
                    <div class="diag-bar"><span style="width:${pct}%;background:${barColor}"></span></div>
                    <div class="diag-meta">
                        <span class="mono">AC ${t.solved} · 失败 ${t.failed_only}</span>
                        <span>${t.struggled ? '⚠ 卡壳短板' : '点此练题 →'}</span>
                    </div>
                </div>
            `;
        }).join('');

        container.innerHTML = `
            <div class="kpi-grid">
                <div class="kpi-card"><div class="kpi-label">诊断对象</div><div class="kpi-value" style="font-size:18px">${escapeHtml(data.username || '—')}</div></div>
                <div class="kpi-card"><div class="kpi-label">当前 Rating</div><div class="kpi-value" style="color:${getRatingStyle(rating).color}">${rating}</div></div>
                <div class="kpi-card"><div class="kpi-label">累计 AC / 参赛</div><div class="kpi-value">${data.total_solved} <span style="font-size:13px;color:var(--text-3)">/ ${data.participated_contests}场</span></div></div>
                <div class="kpi-card"><div class="kpi-label">重点薄弱专题</div><div class="kpi-value" style="color:${weakCount > 0 ? '#f59e0b' : '#10b981'}">${weakCount}</div></div>
            </div>
            <div class="diag-layout">
                <div class="radar-panel">
                    ${radarSvg}
                    <div class="radar-legend">虚线 = 全局 Rating · 蓝色多边形 = 各专题真实 θ</div>
                </div>
                <div class="diag-grid">${cardsHtml}</div>
            </div>
        `;

        container.querySelectorAll('.diag-card').forEach((card) => {
            card.addEventListener('click', () => {
                const tag = card.dataset.diagTag;
                state.selectedTags.clear();
                state.selectedTags.add(tag);
                if (!POPULAR_TAGS.includes(tag)) POPULAR_TAGS.push(tag);
                state.tagsDrawerOpen = true;
                $('tagsDrawer').hidden = false;
                renderTagChips();
                $('personalHandleInput').value = data.username || $('profileHandleInput').value;
                switchTab('personal');
                fetchPersonalOrUpsolve();
            });
        });
    }

    async function fetchProfileDiagnosis() {
        const handle = ($('profileHandleInput').value || state.handleInput || '').trim();
        if (!handle || /^\d+$/.test(handle)) {
            showToast('请输入有效的 Codeforces 用户名', 'error');
            return;
        }
        const btn = $('btnFetchProfile');
        btn.disabled = true;
        $('profileContent').innerHTML = `<div class="problem-grid">${Array.from({ length: 4 }).map(() => `<div class="skel-card"><div class="skel-line" style="width:60%"></div><div class="skel-line" style="width:90%"></div></div>`).join('')}</div>`;

        const [uInfo, cfProf] = await Promise.all([fetchCfUserInfo(handle), fetchCfClientProfile(handle)]);
        const rating = uInfo && uInfo.rating > 0 ? uInfo.rating : 1200;
        const payload = { username: handle, rating };
        if (cfProf) payload.client_profile = cfProf.profile;

        const res = await apiRecommend('Profile', payload);
        btn.disabled = false;

        if (!res.ok || !res.data || !Array.isArray(res.data.tags)) {
            $('profileContent').innerHTML = `<div class="empty-hero"><h3>诊断失败</h3><p>请检查 Codeforces 用户名是否正确</p></div>`;
            return;
        }
        state.profileData = { ...res.data, username: res.data.username || handle, rating: res.data.rating || rating };
        renderProfileData(state.profileData);
    }

    // ==================== 云端补题本 & 跳过 ====================
    async function toggleBookmark(prob) {
        const pid = String(prob.id || '').trim();
        if (!pid) return;
        await ensureCloudSession();

        if (isBookmarked(pid)) {
            state.bookmarks = state.bookmarks.filter((b) => String(b.id) !== pid);
            saveJson(STORAGE.BOOKMARKS, state.bookmarks);
            renderBookmarkCounts();
            rerenderActiveList();
            const res = await apiCloud('DELETE', `/bookmarks/${encodeURIComponent(pid)}`);
            showToast(res.ok ? `已移出云端补题本：${pid}` : `本地已移出：${pid}`, 'info');
            return;
        }

        const entry = {
            id: pid,
            title: String(prob.title || ''),
            url: String(prob.url || ''),
            rating: Number(prob.rating) || 0,
            solved: Number(prob.solved) || 0,
            tag: Array.isArray(prob.tag) ? prob.tag : [],
            note: String(prob.note || ''),
            updated_at: Date.now(),
        };
        state.bookmarks = [entry, ...state.bookmarks];
        saveJson(STORAGE.BOOKMARKS, state.bookmarks);
        renderBookmarkCounts();
        rerenderActiveList();

        const res = await apiCloud('POST', '/bookmarks', {
            problem_id: pid,
            title: entry.title,
            url: entry.url,
            rating: entry.rating,
            solved: entry.solved,
            tags: entry.tag,
            note: entry.note,
        });
        showToast(res.ok ? `★ 已云端收藏 ${pid} 到补题本` : `已本地收藏 ${pid}`, 'success');
    }

    async function saveBookmarkNote(pid, text) {
        const target = state.bookmarks.find((b) => String(b.id) === String(pid));
        if (!target) return;
        const clean = String(text || '').trim();
        if (target.note === clean) return;
        target.note = clean;
        target.updated_at = Date.now();
        saveJson(STORAGE.BOOKMARKS, state.bookmarks);
        await ensureCloudSession();
        const res = await apiCloud('POST', '/bookmarks', {
            problem_id: pid,
            title: target.title || '',
            url: target.url || '',
            rating: Number(target.rating) || 0,
            solved: Number(target.solved) || 0,
            tags: Array.isArray(target.tag) ? target.tag : [],
            note: clean,
        });
        if (res.ok) showToast(`已云端保存 ${pid} 笔记`, 'success');
    }

    async function skipProblem(pid) {
        if (!state.skips.includes(pid)) {
            state.skips.push(pid);
            saveJson(STORAGE.SKIPS, state.skips);
            renderBookmarkCounts();
        }
        state.personalItems = state.personalItems.filter((p) => String(p.id) !== pid);
        state.upsolveItems = state.upsolveItems.filter((p) => String(p.id) !== pid);
        renderPersonalList();
        if (state.token) apiCloud('POST', '/skips', { problem_ids: [pid] });
        showToast(`已跳过 ${pid}（后续推荐自动避开）`, 'info');
    }

    async function clearAllSkips() {
        state.skips = [];
        saveJson(STORAGE.SKIPS, []);
        renderBookmarkCounts();
        if (state.token) await apiCloud('DELETE', '/skips');
        showToast('已清空跳过记录', 'info');
    }

    function renderBookmarksView() {
        const banner = $('bmAuthBanner');
        const bindBtn = $('btnBindFromBm');
        if (state.account && state.account.is_verified && state.account.verified_handle) {
            banner.className = 'bm-banner verified';
            banner.textContent = `✓ 已绑定 CF 账号 ${state.account.verified_handle}（已登录 ${state.account.device_count || 1} 台设备），网页版与油猴插件补题本实时互通。`;
            bindBtn.hidden = true;
        } else {
            banner.className = 'bm-banner';
            banner.textContent = '当前为免登录云端模式：建议点右上角「CF 认证防丢失」交一发 CE 绑定你的 CF 账号，换电脑或清缓存永不丢数据。';
            bindBtn.hidden = false;
        }

        const q = state.bmQuery.trim().toLowerCase();
        const filtered = state.bookmarks.filter((bm) => {
            const isAc = state.solvedSet.has(String(bm.id));
            if (state.bmFilter === 'todo' && isAc) return false;
            if (state.bmFilter === 'ac' && !isAc) return false;
            if (q) {
                const hay = `${bm.id} ${bm.title} ${bm.note} ${(bm.tag || []).join(' ')}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const listEl = $('bookmarksList');
        if (!filtered.length) {
            listEl.innerHTML = `<div class="empty-hero"><h3>${state.bookmarks.length ? '没有匹配的补题本记录' : '补题本还是空的'}</h3><p>${state.bookmarks.length ? '试试切换筛选条件或清空搜索关键词' : '在任意推题列表点击「☆ 收藏」，即可将题目加入云端补题本并记录思路笔记'}</p></div>`;
            return;
        }
        listEl.innerHTML = '';
        filtered.forEach((bm) => listEl.appendChild(renderProblemCard(bm, { editableNote: true, forceShowTags: true })));
    }

    function rerenderActiveList() {
        if (state.tab === 'personal' || state.tab === 'upsolve') renderPersonalList();
        else if (state.tab === 'team') renderTeamView();
        else if (state.tab === 'bookmarks') renderBookmarksView();
        else if (state.tab === 'similar' && state.similarItems.length) {
            const listEl = $('similarList');
            listEl.innerHTML = '';
            state.similarItems.forEach((p) => listEl.appendChild(renderProblemCard(p, { forceShowTags: true })));
        }
    }

    // ==================== CF CE 认证弹窗 ====================
    function openAuthModal(forceChallengeForm = false) {
        $('authModal').hidden = false;
        $('syncKeyInput').value = state.token || '';
        $('authErr1').hidden = true;
        $('authErr2').hidden = true;

        const isVerified = state.account && state.account.is_verified && state.account.verified_handle;
        if (isVerified && !forceChallengeForm) {
            $('authVerifiedBox').hidden = false;
            $('authStep1').hidden = true;
            $('authStep2').hidden = true;
            $('verifiedHandleDisplay').textContent = state.account.verified_handle;
            $('verifiedMetaDisplay').textContent = `账号 ID：${state.account.account_id} · 已认证设备：${state.account.device_count || 1} 台 · 云端收藏：${state.bookmarks.length} 题`;
        } else {
            $('authVerifiedBox').hidden = true;
            $('authStep1').hidden = false;
            $('authStep2').hidden = true;
            const { username } = parseHandleOrRating(state.handleInput);
            $('ceHandleInput').value = username || state.account.verified_handle || '';
        }
    }

    function closeAuthModal() {
        $('authModal').hidden = true;
        if (state.challengeTimer) {
            clearInterval(state.challengeTimer);
            state.challengeTimer = null;
        }
    }

    async function startCfChallenge() {
        const handle = $('ceHandleInput').value.trim();
        const errEl = $('authErr1');
        errEl.hidden = true;
        if (!handle) {
            errEl.textContent = '请先输入你的 Codeforces 用户名';
            errEl.hidden = false;
            return;
        }
        const btn = $('btnStartChallenge');
        btn.disabled = true;
        btn.textContent = '获取中...';

        const res = await apiCloud('POST', '/auth/cf/challenge', { handle }, false);
        btn.disabled = false;
        btn.textContent = '获取验证题';

        if (!res.ok || !res.data || !res.data.challenge_id) {
            errEl.textContent = (res.data && res.data.detail) || '发起认证失败，请检查用户名是否正确';
            errEl.hidden = false;
            return;
        }

        const ch = res.data;
        state.challenge = { ...ch, deadlineMs: Date.now() + (ch.expires_in || 300) * 1000 };
        $('chHandle').textContent = ch.handle;
        $('chProblemLink').textContent = `${ch.problem_id} · ${ch.problem_name}`;
        $('chProblemLink').href = ch.problem_url;
        $('chSubmitBtn').href = ch.submit_url;
        $('chSnippet').textContent = ch.ce_snippet;
        $('authStep1').hidden = true;
        $('authStep2').hidden = false;
        $('authErr2').hidden = true;

        if (state.challengeTimer) clearInterval(state.challengeTimer);
        const tick = () => {
            if (!state.challenge) return;
            const rem = Math.max(0, Math.floor((state.challenge.deadlineMs - Date.now()) / 1000));
            const mm = String(Math.floor(rem / 60)).padStart(2, '0');
            const ss = String(rem % 60).padStart(2, '0');
            $('chTimer').textContent = rem > 0 ? `${mm}:${ss}` : '已过期';
        };
        tick();
        state.challengeTimer = setInterval(tick, 1000);
    }

    async function verifyCfChallenge() {
        if (!state.challenge) return;
        const errEl = $('authErr2');
        errEl.hidden = true;
        const btn = $('btnVerifyChallenge');
        btn.disabled = true;
        btn.textContent = '正在核验...';

        const res = await apiCloud('POST', '/auth/cf/verify', {
            challenge_id: state.challenge.challenge_id,
            device_label: 'web',
        }, Boolean(state.token));

        btn.disabled = false;
        btn.textContent = '我已提交，立即验证';

        if (!res.ok || !res.data || !res.data.ok) {
            errEl.textContent = (res.data && res.data.detail) || '暂未检测到新的 CE 提交，请稍等 3 秒重试';
            errEl.hidden = false;
            return;
        }

        state.token = res.data.token;
        localStorage.setItem(STORAGE.TOKEN, state.token);
        state.handleInput = res.data.verified_handle;
        localStorage.setItem(STORAGE.HANDLE, state.handleInput);
        syncHandleInputs();

        await refreshCloudData();
        closeAuthModal();
        const extra = res.data.merged_from_anon ? '（已自动合并本地临时补题本）' : '';
        showToast(`✓ 认证成功！已登录 CF 账号 ${res.data.verified_handle}${extra}`, 'success');
    }

    async function logoutCurrentDevice() {
        if (state.token) await apiCloud('POST', '/auth/logout', {});
        state.token = '';
        state.account = { account_id: '', cf_handle: '', verified_handle: '', is_verified: false, device_count: 0, bookmark_count: 0 };
        state.bookmarks = [];
        localStorage.removeItem(STORAGE.TOKEN);
        localStorage.removeItem(STORAGE.BOOKMARKS);
        renderAuthUI();
        renderBookmarkCounts();
        closeAuthModal();
        showToast('已退出当前设备登录', 'info');
        if (state.tab === 'bookmarks') renderBookmarksView();
    }

    async function importManualSyncKey() {
        const key = $('syncKeyInput').value.trim();
        if (key.length < 16) {
            showToast('请输入有效的 Sync Key', 'error');
            return;
        }
        state.token = key;
        localStorage.setItem(STORAGE.TOKEN, key);
        await refreshCloudData();
        closeAuthModal();
        showToast('Sync Key 已导入并同步云端数据', 'success');
    }

    function copyText(text, okMsg) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => showToast(okMsg, 'success')).catch(() => showToast('复制失败，请手动复制', 'error'));
        } else {
            showToast('浏览器不支持自动复制，请手动复制', 'info');
        }
    }

    // ==================== 事件绑定 ====================
    function bindSegmented(containerId, onSelect) {
        const wrap = $(containerId);
        if (!wrap) return;
        wrap.querySelectorAll('.seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                wrap.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                onSelect(btn.dataset.val);
            });
        });
    }

    function bindEvents() {
        // 侧边栏导航与移动端抽屉
        document.querySelectorAll('#mainNav .nav-item').forEach((btn) => {
            btn.addEventListener('click', () => switchTab(btn.dataset.tab));
        });
        $('btnOpenSidebar').addEventListener('click', () => {
            $('sidebar').classList.add('open');
            $('sidebarOverlay').hidden = false;
        });
        $('btnCloseSidebar').addEventListener('click', closeMobileSidebar);
        $('sidebarOverlay').addEventListener('click', closeMobileSidebar);
        $('btnToggleTheme').addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'));
        $('topActiveRoomPill').addEventListener('click', () => switchTab('team'));

        // 个人 / 补题控件
        $('btnFetchPersonal').addEventListener('click', fetchPersonalOrUpsolve);
        $('personalHandleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchPersonalOrUpsolve(); });

        bindSegmented('diffModeSeg', (val) => { state.diffMode = val; });
        bindSegmented('countSeg', (val) => { state.count = Number(val) || 6; });
        bindSegmented('teamCountSeg', (val) => { state.teamCount = Number(val) || 6; });
        bindSegmented('bmFilterSeg', (val) => { state.bmFilter = val; renderBookmarksView(); });

        $('btnToggleInteractive').addEventListener('click', () => {
            state.excludeInteractive = !state.excludeInteractive;
            $('btnToggleInteractive').classList.toggle('active', state.excludeInteractive);
        });

        $('btnToggleHideTags').classList.toggle('active', state.hideTags);
        $('btnToggleHideTags').addEventListener('click', () => {
            state.hideTags = !state.hideTags;
            localStorage.setItem(STORAGE.HIDE_TAGS, state.hideTags ? '1' : '0');
            $('btnToggleHideTags').classList.toggle('active', state.hideTags);
            state.revealedIds.clear();
            renderPersonalList();
        });

        $('btnToggleTagsDrawer').addEventListener('click', () => {
            state.tagsDrawerOpen = !state.tagsDrawerOpen;
            $('tagsDrawer').hidden = !state.tagsDrawerOpen;
            renderTagChips();
        });
        $('btnClearTags').addEventListener('click', () => {
            state.selectedTags.clear();
            renderTagChips();
        });

        $('btnSyncAc').addEventListener('click', syncLiveAc);
        $('btnReplaceAc').addEventListener('click', fetchPersonalOrUpsolve);
        $('btnClearSkips').addEventListener('click', clearAllSkips);

        // 团队与房间
        $('btnAddMember').addEventListener('click', addTeamMember);
        $('teamMemberInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addTeamMember(); });
        $('btnFetchTeam').addEventListener('click', fetchTeamProblems);
        $('btnCreateRoom').addEventListener('click', createTeamRoom);
        $('btnJoinRoom').addEventListener('click', () => joinTeamRoom($('joinRoomInput').value));
        $('joinRoomInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinTeamRoom($('joinRoomInput').value); });
        $('btnStartRoomTimer').addEventListener('click', startRoomTimer);
        $('btnRefreshStandings').addEventListener('click', () => refreshRoomStandings(false));
        $('btnCopyRoomLink').addEventListener('click', () => {
            if (state.activeRoom && state.activeRoom.code) {
                copyText(`${window.location.origin}/?room=${state.activeRoom.code}`, '模拟赛直链已复制，发群里队友免插件直接开打！');
            }
        });
        $('btnLeaveRoom').addEventListener('click', leaveRoom);

        // 相似题与诊断
        $('btnFetchSimilar').addEventListener('click', fetchSimilarProblems);
        $('similarPidInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchSimilarProblems(); });
        $('btnFetchProfile').addEventListener('click', fetchProfileDiagnosis);
        $('profileHandleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchProfileDiagnosis(); });

        // 补题本
        $('bmSearchInput').addEventListener('input', (e) => {
            state.bmQuery = e.target.value;
            renderBookmarksView();
        });
        $('btnRefreshBookmarks').addEventListener('click', async () => {
            await refreshCloudData();
            showToast('云端补题本已刷新', 'success');
        });
        $('btnBindFromBm').addEventListener('click', () => openAuthModal(true));

        // 认证弹窗
        $('authHeaderBtn').addEventListener('click', () => openAuthModal(false));
        $('authSidebarBtn').addEventListener('click', () => openAuthModal(false));
        $('btnCloseAuthModal').addEventListener('click', closeAuthModal);
        $('authModal').addEventListener('click', (e) => { if (e.target === $('authModal')) closeAuthModal(); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('authModal').hidden) closeAuthModal(); });
        $('btnStartChallenge').addEventListener('click', startCfChallenge);
        $('ceHandleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') startCfChallenge(); });
        $('btnCopyCeSnippet').addEventListener('click', () => {
            if (state.challenge) copyText(state.challenge.ce_snippet, 'CE 验证代码已复制！');
        });
        $('btnVerifyChallenge').addEventListener('click', verifyCfChallenge);
        $('btnBackStep1').addEventListener('click', () => {
            $('authStep2').hidden = true;
            $('authStep1').hidden = false;
        });
        $('btnReverifyOther').addEventListener('click', () => openAuthModal(true));
        $('btnLogoutDevice').addEventListener('click', logoutCurrentDevice);
        $('btnCopySyncKey').addEventListener('click', () => {
            if (state.token) copyText(state.token, 'Sync Key 已复制');
            else showToast('当前还没有 Sync Key', 'info');
        });
        $('btnImportSyncKey').addEventListener('click', importManualSyncKey);
    }

    async function init() {
        applyTheme(state.theme);
        renderTagChips();
        syncHandleInputs();
        renderAuthUI();
        renderBookmarkCounts();
        renderPersonalList();
        bindEvents();

        const params = new URLSearchParams(window.location.search);
        const roomParam = params.get('room');
        if (roomParam) {
            switchTab('team');
            joinTeamRoom(roomParam);
        } else if (state.activeRoom && state.activeRoom.code) {
            startRoomTimerLoop();
        }

        if (state.token) {
            await refreshCloudData();
        }
    }

    init();
})();
