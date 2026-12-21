(function () {
    'use strict';

    const IS_STAGING = window.location.pathname === '/staging' || window.location.pathname.startsWith('/staging/');
    const BASE_PREFIX = IS_STAGING ? '/staging' : '';
    const ENV_KEY_PREFIX = IS_STAGING ? 'stg_' : '';

    const STORAGE = {
        TOKEN: `cfrec_${ENV_KEY_PREFIX}web_cloud_token_v1`,
        HANDLE: `cfrec_${ENV_KEY_PREFIX}web_handle_v1`,
        TEAM: `cfrec_${ENV_KEY_PREFIX}web_team_v1`,
        BOOKMARKS: `cfrec_${ENV_KEY_PREFIX}web_bookmarks_v1`,
        SKIPS: `cfrec_${ENV_KEY_PREFIX}web_skips_v1`,
        ACTIVE_ROOM: `cfrec_${ENV_KEY_PREFIX}web_active_room_v1`,
        HIDE_TAGS: 'cfrec_web_hide_tags_v1',
        THEME: 'cfrec_web_theme_v7',
        SESSION: `cfrec_${ENV_KEY_PREFIX}web_session_v1`,
        BENCHMARKS: 'cfrec_tier_benchmarks_v1',
        EXPLICIT_LOGOUT: `cfrec_${ENV_KEY_PREFIX}web_explicit_logout_v1`,
        TRUSTED_DEVICES: `cfrec_${ENV_KEY_PREFIX}web_trusted_devices_v1`,
        LOGIN_PREFS: `cfrec_${ENV_KEY_PREFIX}web_login_prefs_v1`,
    };

    const ICONS = {
        sun: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="4.9" y1="4.9" x2="7.1" y2="7.1"/><line x1="16.9" y1="16.9" x2="19.1" y2="19.1"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.9" y1="19.1" x2="7.1" y2="16.9"/><line x1="16.9" y1="7.1" x2="19.1" y2="4.9"/></svg>',
        moon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
        star: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M19 21l-7-4.8L5 21V5.2A2.2 2.2 0 0 1 7.2 3h9.6A2.2 2.2 0 0 1 19 5.2V21z"/></svg>',
        starFill: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5"><path d="M19 21l-7-4.8L5 21V5.2A2.2 2.2 0 0 1 7.2 3h9.6A2.2 2.2 0 0 1 19 5.2V21z"/></svg>',
        similar: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="18" cy="5.5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="18.5" r="2.6"/><line x1="8.4" y1="13.3" x2="15.6" y2="17.2"/><line x1="15.6" y1="6.8" x2="8.4" y2="10.7"/></svg>',
        skip: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
        arrow: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/></svg>',
        trophy: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M6 9H4a2 2 0 0 1-2-2V5h4"/><path d="M18 9h2a2 2 0 0 0 2-2V5h-4"/><path d="M6 4h12v6a6 6 0 0 1-12 0V4z"/><line x1="12" y1="16" x2="12" y2="20"/><line x1="8" y1="20" x2="16" y2="20"/></svg>',
        eye: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>',
        eyeOff: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M17.94 17.94A10.1 10.1 0 0 1 12 19c-7 0-11-7-11-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.1 9.1 0 0 1 12 5c7 0 11 7 11 7a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
    };

    const POPULAR_TAGS = [
        'dp', 'greedy', 'graphs', 'trees', 'data structures',
        'binary search', 'math', 'constructive algorithms',
        'number theory', 'strings', 'implementation', 'two pointers',
    ];

    const CF_TIERS = [
        { name: '灰名', short: 'NB', en: 'NEWBIE', low: 800, ceil: 1200, mean: 1000, sigma: 120, color: '#9ca3af' },
        { name: '绿名', short: 'PP', en: 'PUPIL', low: 1200, ceil: 1400, mean: 1300, sigma: 110, color: '#4ade80' },
        { name: '青名', short: 'SP', en: 'SPECIALIST', low: 1400, ceil: 1600, mean: 1500, sigma: 115, color: '#2dd4bf' },
        { name: '蓝名', short: 'EX', en: 'EXPERT', low: 1600, ceil: 1900, mean: 1740, sigma: 130, color: '#60a5fa' },
        { name: '紫名', short: 'CM', en: 'CANDIDATE MASTER', low: 1900, ceil: 2100, mean: 1990, sigma: 125, color: '#c084fc' },
        { name: '黄名', short: 'MS', en: 'MASTER', low: 2100, ceil: 2300, mean: 2190, sigma: 125, color: '#fbbf24' },
        { name: '橙名', short: 'IM', en: 'INTL MASTER', low: 2300, ceil: 2400, mean: 2350, sigma: 115, color: '#fb923c' },
        { name: '红名', short: 'GM', en: 'GRANDMASTER', low: 2400, ceil: 3000, mean: 2650, sigma: 180, color: '#f87171' },
        { name: '黑红', short: 'LGM', en: 'LEGENDARY GM', low: 3000, ceil: 3500, mean: 3320, sigma: 210, color: '#fb7185' },
    ];

    const DONK_AXES = [
        { tag: 'dp', benchKey: 'dp', en: 'DP', zh: '动态规划' },
        { tag: 'graphs', altTag: 'trees', benchKey: '__axis_graphs__', en: 'Graphs', zh: '图论与树' },
        { tag: 'math', benchKey: 'math', en: 'Math', zh: '数学数论' },
        { tag: 'binary search', benchKey: 'binary search', en: 'B-Search', zh: '二分查找' },
        { tag: 'data structures', benchKey: 'data structures', en: 'Data Str', zh: '数据结构' },
        { tag: 'greedy', altTag: 'constructive algorithms', benchKey: '__axis_greedy__', en: 'Greedy', zh: '贪心构造' },
    ];

    const TAG_ZH_MAP = {
        dp: '动态规划',
        greedy: '贪心',
        graphs: '图论',
        trees: '树论',
        'data structures': '数据结构',
        'binary search': '二分查找',
        math: '数学',
        'constructive algorithms': '构造',
        'number theory': '数论',
        strings: '字符串',
        implementation: '模拟实现',
        'two pointers': '双指针',
        sortings: '排序',
        'brute force': '暴力枚举',
        combinatorics: '组合数学',
        'dfs and similar': 'DFS / 搜索',
        'shortest paths': '最短路',
        dsu: '并查集',
        bitmasks: '位运算',
        games: '博弈论',
        probabilities: '概率期望',
        geometry: '计算几何',
        hashing: '哈希',
        'divide and conquer': '分治',
        flows: '网络流',
        interactive: '交互题',
    };

    const VIEW_TITLES = {
        home: '主页',
        personal: '个人推题',
        upsolve: '赛后补题',
        team: '团队模拟赛',
        duel: '好友对战',
        orgs: '集训队 / 组织',
        profile: '能力诊断',
        compare: '实力对比',
        similar: '找相似题',
        bookmarks: '补题本',
    };

    function readActiveToken() {
        try {
            const st = sessionStorage.getItem(STORAGE.TOKEN);
            if (st) return st;
        } catch (_) {}
        return localStorage.getItem(STORAGE.TOKEN) || '';
    }

    function readActiveSessionMode() {
        try {
            if (sessionStorage.getItem(STORAGE.TOKEN)) return 'temp';
        } catch (_) {}
        return 'long';
    }

    function persistActiveToken(token, sessionMode = 'long') {
        const clean = String(token || '').trim();
        state.token = clean;
        state.sessionMode = sessionMode === 'temp' ? 'temp' : 'long';
        if (!clean) {
            try { sessionStorage.removeItem(STORAGE.TOKEN); } catch (_) {}
            localStorage.removeItem(STORAGE.TOKEN);
            return;
        }
        if (state.sessionMode === 'temp') {
            try { sessionStorage.setItem(STORAGE.TOKEN, clean); } catch (_) {}
            localStorage.removeItem(STORAGE.TOKEN);
        } else {
            localStorage.setItem(STORAGE.TOKEN, clean);
            try { sessionStorage.removeItem(STORAGE.TOKEN); } catch (_) {}
        }
    }

    function clearActiveToken() {
        state.token = '';
        state.sessionMode = 'long';
        try { sessionStorage.removeItem(STORAGE.TOKEN); } catch (_) {}
        localStorage.removeItem(STORAGE.TOKEN);
    }

    const _savedLoginPrefs = (() => {
        try {
            const raw = localStorage.getItem(STORAGE.LOGIN_PREFS);
            const p = raw ? JSON.parse(raw) : {};
            return {
                mode: p.mode === 'temp' ? 'temp' : 'long',
                ttlDays: [0, 7, 30, 90].includes(Number(p.ttlDays)) ? Number(p.ttlDays) : 30,
                remember: p.remember !== false,
            };
        } catch (_) {
            return { mode: 'long', ttlDays: 30, remember: true };
        }
    })();

    const state = {
        tab: 'home',
        theme: localStorage.getItem(STORAGE.THEME) || 'dark',
        token: readActiveToken(),
        authHydrated: false,
        sessionMode: readActiveSessionMode(),
        loginMode: _savedLoginPrefs.mode,
        loginTtlDays: _savedLoginPrefs.ttlDays,
        loginRemember: _savedLoginPrefs.remember,
        account: {
            account_id: '',
            cf_handle: '',
            verified_handle: '',
            is_verified: false,
            device_count: 1,
            trusted_device_count: 0,
            bookmark_count: 0,
            api_key: '',
            session_mode: 'long',
            ttl_days: 0,
            expires_at_ms: null,
        },
        handleInput: localStorage.getItem(STORAGE.HANDLE) || '',
        diffMode: 'moderate',
        count: 6,
        teamCount: 6,
        minContestId: '0',
        excludeInteractive: false,
        hideTags: localStorage.getItem(STORAGE.HIDE_TAGS) === '1',
        tagsDrawerOpen: false,
        selectedTags: new Set(),
        revealedIds: new Set(),
        diagFilter: 'core',
        bmFilter: 'all',
        bmQuery: '',
        stuckTagCatalog: ['状态设计', '数据结构维护', '边界写挂', '读错题', '超时卡常', '数学推导', '贪心结论', '图论建模'],
        fsrsActiveCard: null,
        fsrsVariant: null,
        fsrsAlternatives: [],
        fsrsSelectedStuck: [],
        fsrsRevealVariantTags: false,
        trainingPlan: null,
        plannerTierKey: '',
        plannerDurationDays: 0,
        plannerSelectedDay: 0,
        lastRecMeta: { request_id: '', experiment_id: 'rec_v2_dyn_irt_fb', bucket: '' },
        lastAttributedHandle: '',
        lastAttributedTs: 0,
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
        similarPid: '',
        profileData: null,
        profileHandle: '',
        compareData: null,
        compareFilter: 'core',
        inbox: { pending_invites: [], notifications: [], unread_count: 0 },
        myOrgs: [],
        orgsLoading: false,
        activeOrg: null,
        orgPendingInviteCode: '',
        orgPendingInviteToken: '',
        orgSubTab: 'rating',
        orgSelectedTag: 'dp',
        orgVolWindow: '7d',
        orgQualWindow: '7d',
        digestWindow: '1d',
        duelHubTab: 'history',
        duelOverview: null,
        activeDuel: null,
        duelPollTimer: null,
        duelClockTimer: null,
        duelEventSource: null,
        duelPendingAcceptCode: '',
        duelCreateCount: 4,
        duelCreateDur: 45,
        duelCreateDiffMode: 'auto',
        duelOppPreviewTimer: null,
        duelResignArmed: false,
        duelClientSig: { code: '', creator: '', opponent: '', tick: 0 },
        activeUserInfo: null,
        workspaceUpdatedAt: 0,
        workspacePushTimer: null,
        lastCloudSyncMs: 0,
        solvedSet: new Set(),
        attemptedSet: new Set(),
        cfInfoCache: new Map(),
        cfStatusCache: new Map(),
        profileBundleCache: new Map(),
        challenge: null,
        challengeTimer: null,
        roomTimer: null,
        fbCategory: 'bug',
        fbScreenshots: [],
        tierBenchmarks: loadJson(STORAGE.BENCHMARKS, null),
        tierBenchmarksLoadedAt: 0,
        recentApiLogs: [],
        recentErrors: [],
    };

    const $ = (id) => document.getElementById(id);

    function loadJson(key, fallback) {
        try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
    }

    function saveJson(key, val) {
        try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
    }

    function saveSessionState(opts = {}) {
        if (opts.syncCloud) {
            state.workspaceUpdatedAt = Date.now();
        }
        const snapshot = {
            tab: state.tab,
            diffMode: state.diffMode,
            count: state.count,
            teamCount: state.teamCount,
            minContestId: $('minContestSelect') ? String($('minContestSelect').value || '0') : state.minContestId,
            excludeInteractive: state.excludeInteractive,
            selectedTags: Array.from(state.selectedTags),
            personalItems: Array.isArray(state.personalItems) ? state.personalItems : [],
            personalRating: state.personalRating,
            upsolveItems: Array.isArray(state.upsolveItems) ? state.upsolveItems : [],
            teamItems: Array.isArray(state.teamItems) ? state.teamItems : [],
            similarItems: Array.isArray(state.similarItems) ? state.similarItems : [],
            similarPid: state.similarPid || '',
            profileData: state.profileData || null,
            profileHandle: state.profileHandle || '',
            compareData: state.compareData || null,
            activeUserInfo: state.activeUserInfo || null,
            workspaceUpdatedAt: state.workspaceUpdatedAt || 0,
            solvedIds: Array.from(state.solvedSet).slice(0, 4000),
            attemptedIds: Array.from(state.attemptedSet).slice(0, 1000),
        };
        saveJson(STORAGE.SESSION, snapshot);
        if (opts.syncCloud) {
            scheduleWorkspacePush();
        }
    }

    function applySegmentedActive(containerId, val) {
        const wrap = $(containerId);
        if (!wrap) return;
        const target = String(val);
        const opts = Array.from(wrap.querySelectorAll('.seg-opt'));
        if (!opts.some((b) => b.dataset.val === target)) return;
        opts.forEach((b) => b.classList.toggle('active', b.dataset.val === target));
        syncSegSlider(wrap);
    }

    function renderActiveUserPill() {
        const pill = $('activeUserPill');
        if (!pill) return;
        const u = state.activeUserInfo;
        if (u && u.handle) {
            pill.hidden = false;
            pill.innerHTML = `<img src="${escapeHtml(proxyAvatarUrl(u.avatar))}" alt="">${formatCfHandleHtml(u.handle, u.rating)}<span class="num" style="color:var(--ink-3)">${u.rating || '—'}</span>`;
        } else {
            pill.hidden = true;
        }
    }

    function restoreSessionState() {
        const saved = loadJson(STORAGE.SESSION, null);
        if (!saved || typeof saved !== 'object') return;
        if (saved.tab && VIEW_TITLES[saved.tab]) state.tab = saved.tab;
        if (['easy', 'moderate', 'hard'].includes(saved.diffMode)) state.diffMode = saved.diffMode;
        if ([4, 6, 8, 10].includes(Number(saved.count))) state.count = Number(saved.count);
        if ([4, 6, 8, 10].includes(Number(saved.teamCount))) state.teamCount = Number(saved.teamCount);
        if (saved.minContestId != null) {
            state.minContestId = String(saved.minContestId);
            if ($('minContestSelect')) $('minContestSelect').value = state.minContestId;
        }
        state.excludeInteractive = Boolean(saved.excludeInteractive);
        if ($('btnToggleInteractive')) $('btnToggleInteractive').classList.toggle('active', state.excludeInteractive);
        if (Array.isArray(saved.selectedTags)) {
            state.selectedTags = new Set(saved.selectedTags);
            saved.selectedTags.forEach((t) => { if (t && !POPULAR_TAGS.includes(t)) POPULAR_TAGS.push(t); });
        }
        if (Array.isArray(saved.personalItems)) state.personalItems = saved.personalItems;
        if (Number(saved.personalRating) > 0) state.personalRating = Number(saved.personalRating);
        if (Array.isArray(saved.upsolveItems)) state.upsolveItems = saved.upsolveItems;
        if (Array.isArray(saved.teamItems)) state.teamItems = saved.teamItems;
        if (Array.isArray(saved.similarItems)) state.similarItems = saved.similarItems;
        if (typeof saved.similarPid === 'string') {
            state.similarPid = saved.similarPid;
            if ($('similarPidInput') && saved.similarPid) $('similarPidInput').value = saved.similarPid;
        }
        if (saved.profileData && Array.isArray(saved.profileData.tags)) state.profileData = saved.profileData;
        if (typeof saved.profileHandle === 'string') {
            state.profileHandle = saved.profileHandle;
            if ($('profileHandleInput') && saved.profileHandle) $('profileHandleInput').value = saved.profileHandle;
        }
        if (saved.compareData && saved.compareData.a && saved.compareData.b) {
            state.compareData = saved.compareData;
            if ($('compareHandleA')) $('compareHandleA').value = saved.compareData.a.username || '';
            if ($('compareHandleB')) $('compareHandleB').value = saved.compareData.b.username || '';
        }
        if (saved.activeUserInfo && saved.activeUserInfo.handle) state.activeUserInfo = saved.activeUserInfo;
        if (Number(saved.workspaceUpdatedAt) > 0) state.workspaceUpdatedAt = Number(saved.workspaceUpdatedAt);
        if (Array.isArray(saved.solvedIds)) state.solvedSet = new Set(saved.solvedIds);
        if (Array.isArray(saved.attemptedIds)) state.attemptedSet = new Set(saved.attemptedIds);

        applySegmentedActive('diffModeSeg', state.diffMode);
        applySegmentedActive('countSeg', state.count);
        applySegmentedActive('teamCountSeg', state.teamCount);
        renderActiveUserPill();
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function showToast(msg, type = 'info') {
        const stack = $('toastStack');
        const el = document.createElement('div');
        const cls = type === 'success' ? 'ok' : type === 'error' ? 'err' : '';
        el.className = `toast ${cls}`.trim();
        el.textContent = msg;
        stack.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            el.style.transition = 'opacity 0.2s';
            setTimeout(() => el.remove(), 220);
        }, 3000);
    }

    // 柔和低刺眼度但严格忠实于 Codeforces 段位谱系的配色
    function getCfRatingColor(rating) {
        const r = Number(rating) || 0;
        const dark = state.theme === 'dark';
        if (r <= 0) return dark ? '#9aa3ba' : '#6b7280';
        if (r < 1200) return dark ? '#a8b1c6' : '#6b7280';
        if (r < 1400) return dark ? '#6ee7b7' : '#10b981';
        if (r < 1600) return dark ? '#5eead4' : '#0d9488';
        if (r < 1900) return dark ? '#7cb3ff' : '#3b82f6';
        if (r < 2100) return dark ? '#c4a1ff' : '#8b5cf6';
        if (r < 2300) return dark ? '#fcd37b' : '#d97706';
        if (r < 2400) return dark ? '#fba774' : '#ea580c';
        if (r < 3000) return dark ? '#fca5a5' : '#e11d48';
        return dark ? '#fb7185' : '#e11d48';
    }

    function formatCfHandleHtml(handle, rating) {
        const clean = String(handle || '');
        const r = Number(rating) || 0;
        const col = getCfRatingColor(r);
        if (r >= 3000 && clean.length >= 2) {
            return `<span style="display:inline-flex;align-items:baseline;"><span style="color:var(--ink)">${escapeHtml(clean[0])}</span><span style="color:${col}">${escapeHtml(clean.slice(1))}</span></span>`;
        }
        return `<span style="color:${col}">${escapeHtml(clean)}</span>`;
    }

    function animateCount(el, target, duration = 560, formatLocale = false) {
        if (!el) return;
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduced || !Number.isFinite(target)) {
            el.textContent = formatLocale ? Number(target).toLocaleString() : String(target);
            return;
        }
        const start = Math.max(0, Math.round(target * 0.58));
        const t0 = performance.now();
        const step = (now) => {
            const p = Math.min(1, (now - t0) / duration);
            const eased = 1 - Math.pow(1 - p, 3);
            const cur = Math.round(start + (target - start) * eased);
            el.textContent = formatLocale ? cur.toLocaleString() : String(cur);
            if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    }

    function buildProbRingSvg(prob) {
        const pct = Math.max(0, Math.min(1, Number(prob) || 0));
        const r = 7;
        const c = 2 * Math.PI * r;
        const offset = c * (1 - pct);
        const stroke = pct >= 0.65 ? 'var(--ok)' : pct >= 0.4 ? 'var(--accent)' : 'var(--warn)';
        return `
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                <circle cx="9" cy="9" r="${r}" fill="none" stroke="var(--line-strong)" stroke-width="2"/>
                <circle class="prob-ring-arc" cx="9" cy="9" r="${r}" fill="none" stroke="${stroke}" stroke-width="2"
                    stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
                    stroke-linecap="round" transform="rotate(-90 9 9)"/>
            </svg>
        `;
    }

    function normalizeAvatar(url) {
        if (!url) return 'https://userpic.codeforces.org/no-title.jpg';
        if (url.startsWith('//')) return 'https:' + url;
        return url;
    }

    function proxyAvatarUrl(url) {
        const clean = normalizeAvatar(url);
        if (clean.startsWith(`${BASE_PREFIX}/api/v1/cf-avatar`)) return clean;
        try {
            const u = new URL(clean);
            if (u.hostname.toLowerCase() === 'userpic.codeforces.org') {
                return `${BASE_PREFIX}/api/v1/cf-avatar?url=${encodeURIComponent(clean)}`;
            }
        } catch (_) {}
        return clean;
    }

    function isManualRatingInput(raw) {
        const val = String(raw || '').trim();
        if (!/^\d{3,4}$/.test(val)) return false;
        const n = Number(val);
        return n >= 800 && n <= 4000;
    }

    function parseHandleOrRating(raw) {
        const val = String(raw || '').trim();
        if (!val) return { username: '', manualRating: 1100 };
        if (isManualRatingInput(val)) return { username: '', manualRating: Number(val) };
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

    function renderSkeleton(container, count = 5) {
        container.innerHTML = `<div class="sheet">${Array.from({ length: count }).map(() => `
            <div class="skel-item">
                <div class="skel-bar" style="width:42%"></div>
                <div class="skel-bar" style="width:74%;height:9px"></div>
            </div>
        `).join('')}</div>`;
    }

    // ==================== 主题与物理弹簧滑块 ====================
    function applyTheme(theme) {
        state.theme = theme === 'light' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', state.theme);
        document.documentElement.style.backgroundColor = state.theme === 'light' ? '#f3f2ee' : '#1c1c1e';
        localStorage.setItem(STORAGE.THEME, state.theme);
        $('themeIconWrap').innerHTML = state.theme === 'dark' ? ICONS.sun : ICONS.moon;
        $('themeLabel').textContent = state.theme === 'dark' ? '浅色模式' : '深色模式';
        rerenderActiveList();
        if (state.profileData && state.tab === 'profile') renderProfileData(state.profileData, false);
        if (state.compareData && state.tab === 'compare') renderCompareData(state.compareData, false);
        if (state.tab === 'orgs') renderOrgsView();
        if (state.tab === 'duel') {
            if (state.activeDuel) renderDuelRoom();
            else renderDuelHub();
        }
        refreshAllSegSliders();
        syncNavSlider();
    }

    function syncNavSlider() {
        const nav = $('mainNav');
        if (!nav) return;
        let slider = nav.querySelector('.nav-slider');
        if (!slider) {
            slider = document.createElement('span');
            slider.className = 'nav-slider';
            nav.insertBefore(slider, nav.firstChild);
        }
        const active = nav.querySelector('.nav-item.active');
        if (!active || active.offsetHeight === 0) {
            slider.style.opacity = '0';
            return;
        }
        const top = active.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop;
        slider.style.opacity = '1';
        slider.style.height = `${active.offsetHeight}px`;
        slider.style.transform = `translate3d(0, ${top.toFixed(1)}px, 0)`;
    }

    function syncSegSlider(track) {
        if (!track) return;
        let slider = track.querySelector('.seg-slider');
        if (!slider) {
            slider = document.createElement('span');
            slider.className = 'seg-slider';
            track.insertBefore(slider, track.firstChild);
        }
        const active = track.querySelector('.seg-opt.active');
        if (!active || active.offsetWidth === 0) {
            slider.style.opacity = '0';
            return;
        }
        slider.style.opacity = '1';
        slider.style.width = `${active.offsetWidth}px`;
        slider.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
    }

    function refreshAllSegSliders() {
        requestAnimationFrame(() => {
            document.querySelectorAll('.seg-track').forEach(syncSegSlider);
        });
    }

    function initLayoutListeners() {
        const syncTopbarScroll = () => {
            const tb = $('topbar');
            if (tb) tb.classList.toggle('scrolled', window.scrollY > 10);
        };
        window.addEventListener('scroll', syncTopbarScroll, { passive: true });
        syncTopbarScroll();
        window.addEventListener('resize', () => {
            refreshAllSegSliders();
            syncNavSlider();
        }, { passive: true });
    }

    // ==================== Codeforces 公共 API & 诊断日志采集 ====================
    function recordApiLog(method, url, status, durationMs, errMsg = '') {
        try {
            let safePath = String(url || '');
            if (safePath.startsWith('http')) {
                const u = new URL(safePath);
                safePath = `${u.host}${u.pathname}${u.search.slice(0, 80)}`;
            }
            state.recentApiLogs.push({
                ts: new Date().toISOString().slice(11, 19),
                method: String(method || 'GET').toUpperCase(),
                path: safePath,
                status: Number(status) || 0,
                ms: Math.round(durationMs || 0),
                err: errMsg ? String(errMsg).slice(0, 120) : '',
            });
            if (state.recentApiLogs.length > 12) state.recentApiLogs.shift();
        } catch (_) {}
    }

    function initDiagnosticCapture() {
        window.addEventListener('error', (e) => {
            state.recentErrors.push({
                ts: new Date().toISOString().slice(11, 19),
                type: 'error',
                msg: String((e && e.message) || 'Unknown error').slice(0, 200),
                line: e && e.lineno ? `${e.lineno}:${e.colno || 0}` : '',
            });
            if (state.recentErrors.length > 8) state.recentErrors.shift();
        });
        window.addEventListener('unhandledrejection', (e) => {
            const reason = e && e.reason ? (e.reason.message || String(e.reason)) : 'Unhandled rejection';
            state.recentErrors.push({
                ts: new Date().toISOString().slice(11, 19),
                type: 'rejection',
                msg: String(reason).slice(0, 200),
            });
            if (state.recentErrors.length > 8) state.recentErrors.shift();
        });
    }

    async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        const t0 = performance.now();
        const method = (options && options.method) || 'GET';
        try {
            const resp = await fetch(url, { ...options, signal: ctrl.signal });
            const text = await resp.text();
            let data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (_) {}
            const errMsg = !resp.ok ? (data.detail || data.comment || `HTTP ${resp.status}`) : '';
            recordApiLog(method, url, resp.status, performance.now() - t0, errMsg);
            return { ok: resp.ok, status: resp.status, data };
        } catch (err) {
            const errMsg = err.name === 'AbortError' ? '请求超时' : '网络请求失败';
            recordApiLog(method, url, 0, performance.now() - t0, errMsg);
            return { ok: false, status: 0, data: { detail: errMsg } };
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchCfUserInfoDetailed(handle) {
        const clean = String(handle || '').trim();
        if (!clean) return { status: 'not_found', comment: '用户名为空' };
        const key = clean.toLowerCase();
        const cached = state.cfInfoCache.get(key);
        if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
            return { status: 'ok', profile: cached.data };
        }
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
            return { status: 'ok', profile };
        }
        const comment = String((res.data && (res.data.comment || res.data.detail)) || '');
        if (res.status === 400 || (res.data && res.data.status === 'FAILED')) {
            return { status: 'not_found', comment };
        }
        return { status: 'error', comment: comment || '无法连接 Codeforces' };
    }

    async function fetchCfUserInfo(handle) {
        const res = await fetchCfUserInfoDetailed(handle);
        return res.status === 'ok' ? res.profile : null;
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
        const solvedTimestamps = {};

        const nowSec = Math.floor(Date.now() / 1000);
        const probAgg = new Map();

        for (const sub of subs) {
            if (!sub || !sub.problem || !sub.problem.contestId || !sub.problem.index) continue;
            const cid = Number(sub.problem.contestId);
            const pid = `${cid}${sub.problem.index}`;
            const rating = Number(sub.problem.rating) || 0;
            const tags = Array.isArray(sub.problem.tags) ? sub.problem.tags : [];
            const ts = Number(sub.creationTimeSeconds) || nowSec;
            const relSec = Number.isFinite(Number(sub.relativeTimeSeconds)) ? Number(sub.relativeTimeSeconds) : -1;
            const author = sub.author || {};
            const ptype = String(author.participantType || '');
            if (cid > 0 && cid < 100000 && ['CONTESTANT', 'OUT_OF_COMPETITION', 'VIRTUAL'].includes(ptype)) {
                participatedContests.add(cid);
            }
            const isContestSub = ptype === 'CONTESTANT' || ptype === 'VIRTUAL';

            let agg = probAgg.get(pid);
            if (!agg) {
                agg = {
                    rating,
                    name: sub.problem.name || '',
                    tags,
                    solved: false,
                    latestTs: ts,
                    firstAcTs: 0,
                    inContestAc: false,
                    bestContestRelSec: -1,
                    waTotal: 0,
                    nonAcTimes: [],
                };
                probAgg.set(pid, agg);
            } else {
                if (rating > agg.rating) agg.rating = rating;
                if (ts > agg.latestTs) agg.latestTs = ts;
            }

            if (sub.verdict === 'OK') {
                if (!agg.solved) {
                    agg.solved = true;
                    if (recentSolvedIds.length < 15) recentSolvedIds.push(pid);
                }
                if (ts > 0 && (agg.firstAcTs === 0 || ts < agg.firstAcTs)) {
                    agg.firstAcTs = ts;
                }
                if (isContestSub) {
                    agg.inContestAc = true;
                    if (relSec >= 0 && relSec < 100000000 && (agg.bestContestRelSec < 0 || relSec < agg.bestContestRelSec)) {
                        agg.bestContestRelSec = relSec;
                    }
                }
            } else if (sub.verdict && sub.verdict !== 'COMPILATION_ERROR') {
                agg.waTotal += 1;
                if (ts > 0 && agg.nonAcTimes.length < 20) agg.nonAcTimes.push(ts);
            }
        }

        // 与 C++ 后端一致的 90 天半衰期指数衰减 + 做题质量权重（1A 速度加成 / 多发 WA 阻尼）
        const decayWeight = (ts) => {
            if (!ts || ts <= 0) return 0.7;
            const days = Math.max(0, (nowSec - ts) / 86400);
            return Math.max(0.25, Math.exp(-Math.LN2 * days / 90.0));
        };

        let firstAcCount = 0;
        let totalSolvedForQuality = 0;
        let totalWaBeforeAc = 0;

        for (const [pid, agg] of probAgg.entries()) {
            if (agg.solved) {
                solvedIds.add(pid);
                if (agg.firstAcTs > 0) solvedTimestamps[pid.toUpperCase()] = agg.firstAcTs;
                if (agg.name) {
                    solvedExactTitles.add(normalizeExactTitle(agg.name));
                    const base = normalizeBaseTitle(agg.name);
                    if (base) solvedBaseTitleMaxRating[base] = Math.max(solvedBaseTitleMaxRating[base] || 0, agg.rating);
                }
                let waBefore = 0;
                if (agg.firstAcTs > 0 && agg.nonAcTimes.length) {
                    for (const t of agg.nonAcTimes) {
                        if (t <= agg.firstAcTs) waBefore += 1;
                    }
                } else {
                    waBefore = agg.waTotal;
                }
                totalSolvedForQuality += 1;
                totalWaBeforeAc += waBefore;
                if (waBefore === 0) firstAcCount += 1;

                let qMult = 1.0;
                if (waBefore === 0) qMult = 1.12;
                else if (waBefore >= 5) qMult = 0.62;
                else if (waBefore >= 3) qMult = 0.80;
                if (agg.inContestAc && agg.bestContestRelSec >= 0) {
                    if (agg.bestContestRelSec <= 1500) qMult *= 1.14;
                    else if (agg.bestContestRelSec <= 3600) qMult *= 1.07;
                }

                const refTs = agg.firstAcTs > 0 ? agg.firstAcTs : agg.latestTs;
                const w = Math.round(Math.min(1.5, Math.max(0.15, decayWeight(refTs) * qMult)) * 1000) / 1000;
                const isRecent = (nowSec - refTs) <= 30 * 86400;
                for (const tag of agg.tags) {
                    solvedTagCounts[tag] = (solvedTagCounts[tag] || 0) + 1;
                    if (!attemptedTagSets[tag]) attemptedTagSets[tag] = new Set();
                    attemptedTagSets[tag].add(pid);
                    if (isRecent) recentTagCounts[tag] = (recentTagCounts[tag] || 0) + 1;
                    if (agg.rating > 0) {
                        if (!tagSolvedObs[tag]) tagSolvedObs[tag] = [];
                        tagSolvedObs[tag].push([agg.rating, w]);
                    }
                }
            } else {
                attemptedIds.add(pid);
                const struggleMult = Math.min(1.35, 1.0 + 0.12 * Math.max(0, agg.waTotal - 1));
                const w = Math.round(Math.min(1.45, Math.max(0.2, decayWeight(agg.latestTs) * struggleMult)) * 1000) / 1000;
                for (const tag of agg.tags) {
                    if (!attemptedTagSets[tag]) attemptedTagSets[tag] = new Set();
                    attemptedTagSets[tag].add(pid);
                    if (!failedOnlyTagSets[tag]) failedOnlyTagSets[tag] = new Set();
                    failedOnlyTagSets[tag].add(pid);
                    if (agg.rating > 0) {
                        if (!tagFailedObs[tag]) tagFailedObs[tag] = [];
                        tagFailedObs[tag].push([agg.rating, w]);
                    }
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
                first_ac_count: firstAcCount,
                total_solved_for_quality: totalSolvedForQuality,
                total_wa_before_ac: totalWaBeforeAc,
            },
            solvedSet: solvedIds,
            attemptedSet: attemptedIds,
            solvedTimestamps,
        };
    }

    async function fetchCfClientProfile(handle, forceRefresh = false) {
        const clean = String(handle || '').trim();
        if (!clean) return null;
        const key = clean.toLowerCase();
        const cached = state.cfStatusCache.get(key);
        if (!forceRefresh && cached && Date.now() - cached.ts < 3 * 60 * 1000) return cached;
        let res = await fetchJsonWithTimeout(
            `https://codeforces.com/api/user.status?handle=${encodeURIComponent(clean)}`,
            {},
            15000
        );
        if (!res.ok && res.status === 0) {
            res = await fetchJsonWithTimeout(
                `https://codeforces.com/api/user.status?handle=${encodeURIComponent(clean)}&from=1&count=5000`,
                {},
                10000
            );
        }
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
            `${BASE_PREFIX}/HttpService/${endpoint}`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
            20000
        );
    }

    async function apiCloud(method, path, body = null, useAuth = true) {
        const headers = { 'Content-Type': 'application/json' };
        if (useAuth && state.token) headers.Authorization = `Bearer ${state.token}`;
        return fetchJsonWithTimeout(
            `${BASE_PREFIX}/api/v1${path}`,
            { method, headers, body: body ? JSON.stringify(body) : undefined },
            14000
        );
    }

    async function notifyBridgeToken() {
        try {
            // 预发环境使用独立数据库，不与正式版油猴插件互写 token，避免跨环境串号
            if (IS_STAGING) return;
            if (!state.token || !(state.account && state.account.is_verified)) return;
            // 临时登录模式（机房/公共电脑）不同步到油猴插件
            if (state.sessionMode === 'temp' || (state.account && state.account.session_mode === 'temp')) return;
            let bridgeTok = state.token;
            if (window.__cfrecTampermonkeyBridge) {
                const cloned = await apiCloud('POST', '/auth/clone', {
                    device_label: 'tampermonkey-bridge',
                    session_mode: 'long',
                    ttl_days: 0,
                    remember_device: false,
                }, true);
                if (cloned.ok && cloned.data && cloned.data.token) {
                    bridgeTok = cloned.data.token;
                }
            }
            window.dispatchEvent(new CustomEvent('cfrec:web-token-changed', {
                detail: {
                    token: bridgeTok,
                    apiKey: (state.account && state.account.api_key) || '',
                    isVerified: true,
                    verifiedHandle: (state.account && state.account.verified_handle) || '',
                },
            }));
        } catch (_) {}
    }

    function buildWorkspacePayload() {
        return {
            personal_items: state.personalItems.slice(0, 24),
            personal_rating: Number(state.personalRating) || 1100,
            upsolve_items: state.upsolveItems.slice(0, 24),
            team_items: state.teamItems.slice(0, 24),
            team_members: state.teamMembers.slice(0, 10),
            active_room: state.activeRoom && state.activeRoom.code ? state.activeRoom : null,
            prefs: {
                diff_mode: state.diffMode,
                count: state.count,
                team_count: state.teamCount,
                min_contest_id: Number($('minContestSelect') ? $('minContestSelect').value : state.minContestId) || 0,
                exclude_interactive: Boolean(state.excludeInteractive),
                hide_tags: Boolean(state.hideTags),
                tags: Array.from(state.selectedTags),
                handle_input: state.handleInput || '',
            },
            updated_at_ms: state.workspaceUpdatedAt || Date.now(),
        };
    }

    function scheduleWorkspacePush() {
        if (state.workspacePushTimer) clearTimeout(state.workspacePushTimer);
        state.workspacePushTimer = setTimeout(() => {
            state.workspacePushTimer = null;
            pushCloudWorkspace();
        }, 420);
    }

    async function pushCloudWorkspace(force = false) {
        if (!state.token) {
            const ok = await ensureCloudSession();
            if (!ok) return;
        }
        const body = buildWorkspacePayload();
        body.force = Boolean(force);
        const res = await apiCloud('PUT', '/workspace', body);
        if (res.ok && res.data) {
            if (res.data.stale && res.data.workspace) {
                applyCloudWorkspace(res.data.workspace, Number(res.data.updated_at_ms) || 0);
            } else if (Number(res.data.updated_at_ms) > 0) {
                state.workspaceUpdatedAt = Number(res.data.updated_at_ms);
                saveSessionState({ syncCloud: false });
            }
        }
    }

    function applyCloudWorkspace(ws, serverTs) {
        if (!ws || typeof ws !== 'object') return false;
        const localEmpty = !state.personalItems.length && !state.upsolveItems.length && !state.teamItems.length && !state.teamMembers.length;
        if (serverTs <= state.workspaceUpdatedAt && !localEmpty) return false;

        if (Array.isArray(ws.personal_items)) state.personalItems = ws.personal_items;
        if (Number(ws.personal_rating) > 0) state.personalRating = Number(ws.personal_rating);
        if (Array.isArray(ws.upsolve_items)) state.upsolveItems = ws.upsolve_items;
        if (Array.isArray(ws.team_items)) state.teamItems = ws.team_items;
        if (Array.isArray(ws.team_members)) {
            state.teamMembers = ws.team_members;
            saveJson(STORAGE.TEAM, state.teamMembers);
        }
        if (ws.active_room && ws.active_room.code) {
            state.activeRoom = ws.active_room;
            saveJson(STORAGE.ACTIVE_ROOM, state.activeRoom);
            startRoomTimerLoop();
        } else if (ws.active_room === null && state.activeRoom) {
            state.activeRoom = null;
            localStorage.removeItem(STORAGE.ACTIVE_ROOM);
            syncTopRoomPill();
        }

        const prefs = ws.prefs;
        if (prefs && typeof prefs === 'object') {
            if (['easy', 'moderate', 'hard'].includes(prefs.diff_mode)) {
                state.diffMode = prefs.diff_mode;
                applySegmentedActive('diffModeSeg', state.diffMode);
            }
            if ([4, 6, 8, 10].includes(Number(prefs.count))) {
                state.count = Number(prefs.count);
                applySegmentedActive('countSeg', state.count);
            }
            if ([4, 6, 8, 10].includes(Number(prefs.team_count))) {
                state.teamCount = Number(prefs.team_count);
                applySegmentedActive('teamCountSeg', state.teamCount);
            }
            if (prefs.min_contest_id != null && $('minContestSelect')) {
                const v = String(prefs.min_contest_id);
                if (Array.from($('minContestSelect').options).some((o) => o.value === v)) {
                    state.minContestId = v;
                    $('minContestSelect').value = v;
                }
            }
            if (typeof prefs.exclude_interactive === 'boolean') {
                state.excludeInteractive = prefs.exclude_interactive;
                $('btnToggleInteractive').classList.toggle('active', state.excludeInteractive);
            }
            if (typeof prefs.hide_tags === 'boolean') {
                state.hideTags = prefs.hide_tags;
                localStorage.setItem(STORAGE.HIDE_TAGS, state.hideTags ? '1' : '0');
                $('btnToggleHideTags').classList.toggle('active', state.hideTags);
            }
            if (Array.isArray(prefs.tags)) {
                state.selectedTags = new Set(prefs.tags);
                prefs.tags.forEach((t) => { if (t && !POPULAR_TAGS.includes(t)) POPULAR_TAGS.push(t); });
                renderTagChips();
            }
            if (prefs.handle_input && !state.handleInput) {
                state.handleInput = String(prefs.handle_input);
                localStorage.setItem(STORAGE.HANDLE, state.handleInput);
                syncHandleInputs();
            }
        }

        state.workspaceUpdatedAt = serverTs || Date.now();
        saveSessionState({ syncCloud: false });
        rerenderActiveList();
        return true;
    }

    async function ensureCloudSession() {
        const res = await apiCloud('POST', '/auth/init', {
            cf_handle: state.handleInput.trim(),
            device_label: 'web',
        }, Boolean(state.token));
        if (res.ok && res.data && res.data.token) {
            persistActiveToken(res.data.token, 'long');
            state.account = {
                ...state.account,
                account_id: res.data.account_id || '',
                cf_handle: res.data.cf_handle || '',
                verified_handle: res.data.verified_handle || '',
                is_verified: Boolean(res.data.is_verified),
            };
            notifyBridgeToken();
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

    async function refreshCloudData(forcePull = false) {
        const now = Date.now();
        if (!forcePull && now - state.lastCloudSyncMs < 30000) return;
        state.lastCloudSyncMs = now;

        const prevVerified = Boolean(state.account && state.account.is_verified);
        const prevHandle = String((state.account && state.account.verified_handle) || '').toLowerCase();
        const wasHydrated = state.authHydrated;

        if (!state.token) {
            if (localStorage.getItem(STORAGE.EXPLICIT_LOGOUT) === '1') {
                state.authHydrated = true;
                renderAuthUI();
                renderBookmarkCounts();
                if (state.tab === 'orgs' && !state.activeOrg && !state.orgsLoading) renderOrgsView();
                return;
            }
            const ok = await ensureCloudSession();
            if (!ok) {
                state.authHydrated = true;
                if (state.tab === 'orgs' && !state.activeOrg && !state.orgsLoading) renderOrgsView();
                return;
            }
        }
        const [meRes, bmRes, skipRes, wsRes] = await Promise.all([
            apiCloud('GET', '/auth/me'),
            apiCloud('GET', '/bookmarks'),
            apiCloud('GET', '/skips'),
            apiCloud('GET', '/workspace'),
        ]);
        if (meRes.status === 401 && state.token) {
            const wasVerified = Boolean(state.account && state.account.is_verified);
            clearActiveToken();
            state.authHydrated = true;
            state.account = {
                account_id: '', cf_handle: '', verified_handle: '', is_verified: false,
                device_count: 0, trusted_device_count: 0, bookmark_count: 0,
                api_key: '', session_mode: 'long', ttl_days: 0, expires_at_ms: null,
            };
            renderAuthUI();
            if (state.tab === 'orgs' && !state.activeOrg) loadMyOrgs();
            else if (state.tab === 'duel' && !state.activeDuel) loadDuelHub();
            if (wasVerified) {
                const hasTrusted = loadTrustedDevices().length > 0;
                showToast(
                    hasTrusted ? '当前登录已过期或已下线，点右上角可一键重新登录' : '当前登录已过期或已下线，请重新登录',
                    'info'
                );
            }
            return;
        }
        if (meRes.ok && meRes.data) {
            state.account = meRes.data;
            if (meRes.data.session_mode === 'temp' || meRes.data.session_mode === 'long') {
                state.sessionMode = meRes.data.session_mode;
            }
            notifyBridgeToken();
            if (state.account.verified_handle && !state.handleInput) {
                state.handleInput = state.account.verified_handle;
                localStorage.setItem(STORAGE.HANDLE, state.handleInput);
                syncHandleInputs();
            }
            if ($('authModal') && !$('authModal').hidden && state.account.is_verified && !$('authVerifiedBox').hidden) {
                syncVerifiedModalFields();
            }
        }
        state.authHydrated = true;
        if (bmRes.ok && bmRes.data && Array.isArray(bmRes.data.bookmarks)) {
            state.bookmarks = bmRes.data.bookmarks;
            if (Array.isArray(bmRes.data.stuck_tag_catalog) && bmRes.data.stuck_tag_catalog.length) {
                state.stuckTagCatalog = bmRes.data.stuck_tag_catalog;
            }
            saveJson(STORAGE.BOOKMARKS, state.bookmarks);
        }
        if (skipRes.ok && skipRes.data && Array.isArray(skipRes.data.problem_ids)) {
            state.skips = Array.from(new Set([...state.skips, ...skipRes.data.problem_ids]));
            saveJson(STORAGE.SKIPS, state.skips);
        }
        if (wsRes.ok && wsRes.data) {
            const serverTs = Number(wsRes.data.updated_at_ms) || 0;
            if (wsRes.data.workspace && serverTs > 0) {
                applyCloudWorkspace(wsRes.data.workspace, serverTs);
            } else if (state.personalItems.length || state.upsolveItems.length || state.teamItems.length || state.teamMembers.length) {
                pushCloudWorkspace();
            }
        }
        renderAuthUI();
        renderBookmarkCounts();

        const curVerified = Boolean(state.account && state.account.is_verified);
        const curHandle = String((state.account && state.account.verified_handle) || '').toLowerCase();
        const authChanged = (!wasHydrated) || (curVerified !== prevVerified) || (curHandle !== prevHandle);

        if (state.tab === 'bookmarks') {
            renderBookmarksView();
        } else if (state.tab === 'orgs' && authChanged) {
            if (state.activeOrg && state.activeOrg.org && state.activeOrg.org.code) {
                if (curVerified && !prevVerified) {
                    openOrgDetail(state.activeOrg.org.code, state.activeOrg._inviteTokenFromUrl || '', false);
                } else {
                    renderOrgsView();
                }
            } else {
                loadMyOrgs();
            }
        } else if (state.tab === 'duel' && authChanged && !state.activeDuel) {
            loadDuelHub();
        }
    }

    // ==================== 导航与身份 ====================
    function closeMobileSidebar() {
        $('sidebar').classList.remove('open');
        $('sidebarOverlay').hidden = true;
    }

    function switchTab(tabName, opts = {}) {
        if (!VIEW_TITLES[tabName]) tabName = 'home';
        state.tab = tabName;
        closeMobileSidebar();

        document.querySelectorAll('#mainNav .nav-item').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.tab === tabName);
        });
        syncNavSlider();
        $('topViewTitle').textContent = VIEW_TITLES[tabName] || '主页';

        const showPersonal = tabName === 'personal' || tabName === 'upsolve';
        $('homeSection').hidden = tabName !== 'home';
        $('personalSection').hidden = !showPersonal;
        $('teamSection').hidden = tabName !== 'team';
        $('duelSection').hidden = tabName !== 'duel';
        $('orgsSection').hidden = tabName !== 'orgs';
        $('similarSection').hidden = tabName !== 'similar';
        $('profileSection').hidden = tabName !== 'profile';
        $('compareSection').hidden = tabName !== 'compare';
        $('bookmarksSection').hidden = tabName !== 'bookmarks';

        if (tabName !== 'duel') stopDuelTimers();

        const activeSec = showPersonal ? $('personalSection') : $(`${tabName}Section`);
        if (activeSec) {
            activeSec.classList.remove('view-enter');
            void activeSec.offsetWidth;
            activeSec.classList.add('view-enter');
        }
        refreshAllSegSliders();

        if (tabName === 'home') {
            renderHomeView();
        } else if (showPersonal) {
            $('personalHeading').textContent = tabName === 'upsolve' ? '赛后补题' : '个人推题';
            $('personalSub').textContent = tabName === 'upsolve'
                ? '从你最近打过的比赛里，挑出还没过、最值得补的题。'
                : '根据你的做题记录和各专题水平，挑出最适合用来上分的题目。';
            $('eraFieldWrap').hidden = tabName === 'upsolve';
            renderPersonalList();
        } else if (tabName === 'team') {
            renderTeamView();
        } else if (tabName === 'duel') {
            if (state.activeDuel) {
                renderDuelRoom();
                startDuelTimers();
            } else {
                loadDuelHub();
            }
        } else if (tabName === 'orgs') {
            if (state.activeOrg) renderOrgsView();
            else loadMyOrgs();
        } else if (tabName === 'bookmarks') {
            renderBookmarksView();
        } else if (tabName === 'profile') {
            if (state.profileData) renderProfileData(state.profileData, false);
            else renderProfileEmpty();
            loadCurrentTrainingPlan();
        } else if (tabName === 'compare') {
            if (state.compareData) renderCompareData(state.compareData, false);
            else renderCompareEmpty();
        } else if (tabName === 'similar') {
            if (state.similarItems.length) renderProblemSheet($('similarList'), state.similarItems, { forceShowTags: true });
            else renderSimilarEmpty();
        }

        if (!opts.skipSave) saveSessionState();
    }

    function syncHandleInputs() {
        const val = state.handleInput || '';
        $('personalHandleInput').value = val;
        if (!$('similarHandleInput').value) $('similarHandleInput').value = val;
        if (!$('profileHandleInput').value) $('profileHandleInput').value = val;
        if ($('compareHandleA') && !$('compareHandleA').value && val && !isManualRatingInput(val)) $('compareHandleA').value = val;
    }

    async function renderAuthUI() {
        const topBtn = $('authHeaderBtn');
        const topTxt = $('authHeaderText');
        const sideName = $('sideAccountName');
        const sideSub = $('sideAccountSub');
        const sideDot = $('sideStatusDot');
        const avatarWrap = $('sideAvatarWrap');

        const bellBtn = $('btnOpenInbox');
        if (state.account && state.account.is_verified && state.account.verified_handle) {
            const h = state.account.verified_handle;
            const isTemp = state.account.session_mode === 'temp' || state.sessionMode === 'temp';
            topBtn.classList.add('verified');
            topTxt.textContent = isTemp ? `${h} · 临时` : h;
            sideName.textContent = h;
            sideSub.textContent = isTemp
                ? '临时登录 · 关闭页面退出'
                : `已认证 · ${state.account.device_count || 1} 台设备`;
            sideDot.classList.add('verified');
            if (bellBtn) bellBtn.hidden = false;
            const info = await fetchCfUserInfo(h);
            if (info) {
                avatarWrap.innerHTML = `<img src="${escapeHtml(proxyAvatarUrl(info.avatar))}" alt="">`;
            }
            loadInbox();
        } else {
            topBtn.classList.remove('verified');
            topTxt.textContent = '绑定 CF';
            sideName.textContent = '未绑定 CF 账号';
            sideSub.textContent = '点击绑定账号';
            sideDot.classList.remove('verified');
            avatarWrap.textContent = 'CF';
            if (bellBtn) bellBtn.hidden = true;
            state.inbox = { pending_invites: [], notifications: [], unread_count: 0 };
            renderInboxBadges();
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
                saveSessionState({ syncCloud: true });
            });
        });
        const cnt = state.selectedTags.size;
        const badge = $('selectedTagsCount');
        badge.hidden = cnt === 0;
        badge.textContent = String(cnt);
        $('btnToggleTagsDrawer').classList.toggle('active', state.tagsDrawerOpen || cnt > 0);
    }

    function resolveProblemUrl(prob) {
        const raw = String((prob && prob.url) || '').trim();
        if (/^https?:\/\//i.test(raw)) return raw;
        if (raw.startsWith('/')) return `https://codeforces.com${raw}`;
        const pid = String((prob && prob.id) || '').trim();
        const m = pid.match(/^(\d+)([A-Za-z]\d?)$/);
        if (m) return `https://codeforces.com/problemset/problem/${m[1]}/${m[2].toUpperCase()}`;
        return 'https://codeforces.com/problemset';
    }

    // ==================== 题单渲染 ====================
    function renderProblemSheet(container, items, opts = {}) {
        const sheet = document.createElement('div');
        sheet.className = 'sheet';

        const head = document.createElement('div');
        head.className = 'sheet-head';
        head.innerHTML = `
            <span>题号</span>
            <span>题目</span>
            <span style="text-align:right">Rating</span>
            <span style="text-align:right">${opts.col4Label || '预计通过率'}</span>
            <span style="text-align:right">操作</span>
        `;
        sheet.appendChild(head);

        items.forEach((prob, idx) => {
            const pid = String(prob.id || '');
            const url = resolveProblemUrl(prob);
            const rColor = getCfRatingColor(prob.rating);
            const starred = isBookmarked(pid);
            const isAc = state.solvedSet.has(pid);
            const isAtt = !isAc && state.attemptedSet.has(pid);
            const showTags = !state.hideTags || state.revealedIds.has(pid) || opts.forceShowTags;
            const officialTags = Array.isArray(prob.tag) ? prob.tag : [];
            const analyzedTags = Array.isArray(prob.analyzed_tag) ? prob.analyzed_tag : [];
            const solveProb = Number(prob.solve_prob) || 0;
            const standing = opts.standingsMap ? opts.standingsMap[pid] : null;

            const row = document.createElement('div');
            row.className = `p-row${isAc ? ' is-ac' : isAtt ? ' is-att' : ''}`;
            row.dataset.href = url;
            row.style.setProperty('--i', String(Math.min(idx, 8)));

            let fbHtml = '';
            if (standing && standing.firstBlood) {
                const fb = standing.firstBlood;
                const others = standing.solvers.filter((s) => s.handle !== fb.handle);
                fbHtml = `
                    <div class="fb-pill">
                        ${ICONS.trophy}
                        <img src="${escapeHtml(proxyAvatarUrl(fb.avatar))}" alt="">
                        <span>首杀 ${escapeHtml(fb.handle)}${others.length ? ` · 同过 ${others.map((o) => escapeHtml(o.handle)).join(', ')}` : ''}</span>
                    </div>
                `;
            }

            let tagsHtml = '';
            if (showTags) {
                const pills = [
                    ...officialTags.map((t) => `<span class="p-tag">${escapeHtml(t)}</span>`),
                    ...analyzedTags.filter((t) => !officialTags.includes(t)).map((t) => `<span class="p-tag ai">${escapeHtml(t)}</span>`),
                ];
                tagsHtml = pills.length ? `<div class="p-tags">${pills.join('')}</div>` : '';
            } else {
                tagsHtml = `<div class="p-tags"><button class="link-quiet btn-reveal-tags" type="button">点击揭晓算法标签</button></div>`;
            }

            const noteHtml = opts.editableNote
                ? `<input class="note-in" type="text" value="${escapeHtml(prob.note || '')}" placeholder="随手记点思路或卡点，回车自动保存...">`
                : '';

            let fsrsHtml = '';
            if (opts.showFsrsControls) {
                const f = prob.fsrs || { mastery_grade: 'todo', stuck_tags: [], reps: 0, is_due: false, stability: 0 };
                const mg = f.mastery_grade || 'todo';
                let duePill = '<span class="fsrs-badge">未排期</span>';
                if (f.reps > 0) {
                    const rTxt = f.retrievability_pct != null ? `记忆 ${f.retrievability_pct}%` : '';
                    if (f.is_due) {
                        duePill = `<span class="fsrs-badge due">到期复习 · ${rTxt}</span>`;
                    } else if (f.stability >= 14) {
                        duePill = `<span class="fsrs-badge mastered">已稳固 · ${Math.max(1, Math.ceil(f.days_until_due || 1))}天后 · ${rTxt}</span>`;
                    } else {
                        duePill = `<span class="fsrs-badge">${Math.max(1, Math.ceil(f.days_until_due || 1))}天后复习 · ${rTxt}</span>`;
                    }
                }
                const stuckHtml = (f.stuck_tags || []).map((st) => `<span class="stuck-chip">${escapeHtml(st)}</span>`).join('');
                fsrsHtml = `
                    <div class="fsrs-meta-strip">
                        <select class="fsrs-grade-select" title="标注本题当初的掌握方式，自动纳入 FSRS 复习曲线">
                            <option value="todo"${mg === 'todo' ? ' selected' : ''}>状态：待补</option>
                            <option value="editorial_ac"${mg === 'editorial_ac' ? ' selected' : ''}>看题解 AC（1天后验）</option>
                            <option value="hint_ac"${mg === 'hint_ac' ? ' selected' : ''}>看提示 AC（2天后验）</option>
                            <option value="independent_ac"${mg === 'independent_ac' ? ' selected' : ''}>独立 AC（4天后验）</option>
                        </select>
                        ${duePill}
                        ${stuckHtml}
                        <button class="btn btn-primary btn-xs btn-fsrs-variant" type="button" title="用 Item-CF 抽一道同套路未做变式题验收掌握度">抽变式检验题</button>
                    </div>
                `;
            }

            const probCellHtml = solveProb > 0
                ? `${buildProbRingSvg(solveProb)}<span>${Math.round(solveProb * 100)}%</span>`
                : `<span>${prob.solved ? Number(prob.solved).toLocaleString() : '—'}</span>`;

            row.innerHTML = `
                <div class="p-id-cell">
                    <span class="p-led${isAc ? ' ac' : isAtt ? ' att' : ''}" title="${isAc ? '已 AC' : isAtt ? '曾尝试' : '未尝试'}"></span>
                    <span class="p-id">${escapeHtml(pid)}</span>
                </div>
                <div class="p-body">
                    <div class="p-title-line">
                        <a class="p-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(prob.title || pid)}</a>
                        ${prob.solved ? `<span class="p-solved">${Number(prob.solved).toLocaleString()} AC</span>` : ''}
                    </div>
                    ${prob.reason ? `<div class="p-reason">${escapeHtml(prob.reason)}</div>` : ''}
                    ${fbHtml}
                    ${tagsHtml}
                    ${fsrsHtml}
                    ${noteHtml}
                </div>
                <div class="p-rating" style="color:${rColor}">${prob.rating || '—'}</div>
                <div class="p-prob">${probCellHtml}</div>
                <div class="p-acts">
                    <button class="act-ico btn-find-sim" type="button" title="检索同类相似题">${ICONS.similar}</button>
                    <button class="act-ico btn-star${starred ? ' starred' : ''}" type="button" title="${starred ? '移出补题本' : '收藏到补题本'}">${starred ? ICONS.starFill : ICONS.star}</button>
                    ${opts.allowSkip ? `<button class="act-ico btn-skip" type="button" title="跳过此题">${ICONS.skip}</button>` : ''}
                </div>
            `;

            const titleLink = row.querySelector('.p-link');
            if (titleLink && state.tab === 'personal') {
                titleLink.addEventListener('click', () => reportExperimentEvent('click', pid));
            }

            row.addEventListener('click', (e) => {
                if (e.target.closest('a, button, input, textarea, select, .p-acts')) return;
                const sel = window.getSelection ? window.getSelection().toString() : '';
                if (sel) return;
                if (state.tab === 'personal') reportExperimentEvent('click', pid);
                window.open(url, '_blank', 'noopener,noreferrer');
            });

            const gradeSel = row.querySelector('.fsrs-grade-select');
            if (gradeSel) {
                gradeSel.addEventListener('change', () => updateBookmarkMasteryGrade(pid, gradeSel.value));
            }
            const varBtn = row.querySelector('.btn-fsrs-variant');
            if (varBtn) {
                varBtn.addEventListener('click', () => openFsrsReviewModal(prob));
            }

            const revealBtn = row.querySelector('.btn-reveal-tags');
            if (revealBtn) {
                revealBtn.addEventListener('click', () => {
                    state.revealedIds.add(pid);
                    rerenderActiveList();
                });
            }

            row.querySelector('.btn-find-sim').addEventListener('click', () => {
                $('similarPidInput').value = pid;
                switchTab('similar');
                fetchSimilarProblems();
            });

            row.querySelector('.btn-star').addEventListener('click', () => toggleBookmark(prob));

            const skipBtn = row.querySelector('.btn-skip');
            if (skipBtn) skipBtn.addEventListener('click', () => skipProblem(pid));

            const noteEl = row.querySelector('.note-in');
            if (noteEl) {
                const commit = () => saveBookmarkNote(pid, noteEl.value);
                noteEl.addEventListener('blur', commit);
                noteEl.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') { e.preventDefault(); noteEl.blur(); }
                });
            }

            sheet.appendChild(row);
        });

        container.innerHTML = '';
        container.appendChild(sheet);
    }

    // ==================== 个人推题 / 赛后补题 + Bento 首屏启动台 ====================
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
        renderSkeleton($('personalList'), Math.min(state.count, 6));

        let rating = manualRating || 1100;
        let clientProfile = null;

        if (username) {
            const infoRes = await fetchCfUserInfoDetailed(username);
            if (infoRes.status === 'not_found') {
                btn.disabled = false;
                $('personalList').innerHTML = `<div class="empty-card"><h3>未找到 Codeforces 用户「${escapeHtml(username)}」</h3><p>请检查用户名拼写是否正确；如果想直接按难度出题，输入数字分数（如 1600）即可。</p></div>`;
                showToast(`未找到 CF 用户 ${username}`, 'error');
                return;
            }
            const uInfo = infoRes.status === 'ok' ? infoRes.profile : null;
            const cfProf = await fetchCfClientProfile(uInfo ? uInfo.handle : username);
            if (uInfo) {
                rating = uInfo.rating > 0 ? uInfo.rating : 1100;
                state.activeUserInfo = { handle: uInfo.handle, rating: uInfo.rating, avatar: uInfo.avatar };
                renderActiveUserPill();
            }
            if (cfProf) {
                clientProfile = cfProf.profile;
                state.solvedSet = cfProf.solvedSet;
                state.attemptedSet = cfProf.attemptedSet;
                if (cfProf.solvedTimestamps && username) {
                    maybeTriggerDelayedAttribution(username, cfProf.solvedTimestamps);
                }
            }
        } else {
            state.activeUserInfo = null;
            renderActiveUserPill();
            state.solvedSet = new Set();
            state.attemptedSet = new Set();
        }

        const bookmarkIds = Array.isArray(state.bookmarks)
            ? state.bookmarks.map((b) => String((b && b.id) || '')).filter(Boolean).slice(0, 80)
            : [];
        const payload = {
            username,
            rating,
            count: state.count,
            difficulty_mode: state.diffMode,
            min_contest_id: Number($('minContestSelect').value) || 0,
            exclude_interactive: state.excludeInteractive,
            tags: Array.from(state.selectedTags),
            exclude_ids: state.skips.slice(-200),
            skipped_ids: state.skips.slice(-120),
            bookmark_ids: bookmarkIds,
        };
        if (clientProfile) payload.client_profile = clientProfile;

        const res = await apiRecommend(isUpsolve ? 'Upsolve' : 'Echo', payload);
        btn.disabled = false;

        if (!res.ok || !res.data || !Array.isArray(res.data.feedList)) {
            $('personalList').innerHTML = `<div class="empty-card"><h3>获取题单失败</h3><p>${escapeHtml((res.data && res.data.detail) || '请稍后重试')}</p></div>`;
            return;
        }

        if (isUpsolve) {
            state.upsolveItems = res.data.feedList;
        } else {
            state.personalItems = res.data.feedList;
            if (res.data.request_id) {
                state.lastRecMeta = {
                    request_id: String(res.data.request_id || ''),
                    experiment_id: String(res.data.experiment_id || 'rec_v2_dyn_irt_fb'),
                    bucket: String(res.data.experiment_bucket || 'B'),
                };
                updateExpBucketPill();
                reportExperimentImpressions(state.lastRecMeta, username, res.data.feedList);
            }
        }
        state.personalRating = res.data.rating || rating;
        saveSessionState({ syncCloud: true });
        renderPersonalList();
    }

    function renderHomeView() {
        const root = $('homeBentoRoot');
        if (!root) return;

        const who = (state.account && state.account.verified_handle) || (state.activeUserInfo && state.activeUserInfo.handle) || '';
        const greetEl = $('homeGreeting');
        if (greetEl) greetEl.textContent = who ? `欢迎回来，${who}` : '今天想刷点什么？';

        const resumeBtn = $('btnHomeResume');
        if (resumeBtn) {
            const hasSaved = state.personalItems.length > 0;
            resumeBtn.hidden = !hasSaved;
            if (hasSaved) $('homeResumeText').textContent = `继续上次题单（${state.personalItems.length} 题）`;
        }

        const cNewbie = getCfRatingColor(900);
        const cPupil = getCfRatingColor(1200);
        const cSpec = getCfRatingColor(1450);
        const cExpert = getCfRatingColor(1600);
        const cCm = getCfRatingColor(2000);
        const cMaster = getCfRatingColor(2200);
        const cIm = getCfRatingColor(2350);
        const cLgm = getCfRatingColor(3600);

        const specBins = [
            { r: 800, h: 36, c: cNewbie },
            { r: 1000, h: 48, c: cNewbie },
            { r: 1200, h: 66, c: cPupil },
            { r: 1300, h: 74, c: cPupil },
            { r: 1400, h: 84, c: cSpec },
            { r: 1500, h: 90, c: cSpec },
            { r: 1600, h: 96, c: cExpert },
            { r: 1700, h: 92, c: cExpert },
            { r: 1800, h: 86, c: cExpert },
            { r: 1900, h: 78, c: cCm },
            { r: 2000, h: 72, c: cCm },
            { r: 2100, h: 62, c: cMaster },
            { r: 2300, h: 52, c: cIm },
            { r: 2600, h: 44, c: cLgm },
            { r: 3000, h: 36, c: cLgm },
            { r: 3500, h: 28, c: cLgm },
        ];

        const tierRanges = {
            '1200': { from: 2, to: 5, left: '12.5%', width: '25%', col: cPupil, label: '1100 – 1400 · Pupil 区间' },
            '1600': { from: 5, to: 9, left: '31.25%', width: '31.25%', col: cExpert, label: '1500 – 1850 · Expert 区间' },
            '2000': { from: 9, to: 12, left: '56.25%', width: '25%', col: cCm, label: '1900 – 2200 · CM 区间' },
            'jiangly': { from: 13, to: 15, left: '81.25%', width: '18.75%', col: cLgm, label: '3000 – 3800+ · LGM 区间' },
        };

        const defRange = tierRanges['1600'];
        const barsHtml = specBins.map((b, i) => {
            const lit = i >= defRange.from && i <= defRange.to ? ' lit' : '';
            return `<span class="spec-bar${lit}" data-idx="${i}" style="--h:${b.h}%;--c:${b.c}"></span>`;
        }).join('');

        const dark = state.theme === 'dark';
        const miniGrid = dark ? 'rgba(255,255,255,0.1)' : 'rgba(29,29,31,0.1)';
        const miniBase = dark ? 'rgba(255,255,255,0.3)' : 'rgba(29,29,31,0.28)';

        root.innerHTML = `
            <div class="bento-launchpad">
                <div class="bento-card bento-featured" style="--bi:0">
                    <div>
                        <div class="bento-head-row">
                            <span class="bento-ico-well" aria-hidden="true">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.8 5.6L19.5 10.5l-4.9 3.6 1.8 5.9L12 16.5 7.6 20l1.8-5.9-4.9-3.6 5.7-1.9L12 3z"/></svg>
                            </span>
                            <span class="bento-tag">快速开始</span>
                        </div>
                        <h2 class="bento-title">选个分段直接开始刷</h2>
                        <p class="bento-desc">不用登录就能先试一套题；填上你的 CF 用户名后，会自动跳过已经 AC 的题和同题的不同版本。</p>
                    </div>

                    <div class="spectrum-panel">
                        <div class="spectrum-top">
                            <span>CF 题库难度分布</span>
                            <span class="spectrum-readout" id="spectrumReadout" style="color:${defRange.col}">${defRange.label}</span>
                        </div>
                        <div class="spectrum-bars" id="spectrumBars">${barsHtml}</div>
                        <div class="spectrum-ruler">
                            <span class="spectrum-focus" id="spectrumFocus" style="left:${defRange.left};width:${defRange.width};background:${defRange.col}"></span>
                        </div>
                        <div class="spectrum-ticks">
                            <span>800</span><span>1200</span><span>1600</span><span>2000</span><span>2400</span><span>3500+</span>
                        </div>
                    </div>

                    <div class="tier-grid">
                        <button class="tier-tile preset-btn" data-preset="1200" style="--tile-c:${cPupil}" type="button">
                            <span class="tier-tile-left">
                                <span class="tier-dot"></span>
                                <span><span class="tier-name">Pupil 夯实</span><span class="tier-sub">基础思维与实现</span></span>
                            </span>
                            <span class="tier-num">1200</span>
                        </button>
                        <button class="tier-tile preset-btn" data-preset="1600" style="--tile-c:${cExpert}" type="button">
                            <span class="tier-tile-left">
                                <span class="tier-dot"></span>
                                <span><span class="tier-name">Expert 冲刺</span><span class="tier-sub">Div.2 C/D 进阶</span></span>
                            </span>
                            <span class="tier-num">1600</span>
                        </button>
                        <button class="tier-tile preset-btn" data-preset="2000" style="--tile-c:${cCm}" type="button">
                            <span class="tier-tile-left">
                                <span class="tier-dot"></span>
                                <span><span class="tier-name">CM 紫名突破</span><span class="tier-sub">高频 DP / 图论</span></span>
                            </span>
                            <span class="tier-num">2000</span>
                        </button>
                        <button class="tier-tile preset-btn" data-preset="jiangly" style="--tile-c:${cLgm}" type="button">
                            <span class="tier-tile-left">
                                <span class="tier-dot"></span>
                                <span><span class="tier-name">LGM 视角</span><span class="tier-sub">试看 jiangly</span></span>
                            </span>
                            <span class="tier-num">3600+</span>
                        </button>
                    </div>
                </div>

                <div class="bento-card clickable" style="--bi:1" id="bentoGotoProfile">
                    <div>
                        <div class="bento-head-row">
                            <span class="bento-ico-well warm" aria-hidden="true">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2.5 20 7.2 20 16.8 12 21.5 4 16.8 4 7.2 12 2.5"/></svg>
                            </span>
                            <span class="bento-tag">能力诊断</span>
                        </div>
                        <h3 class="bento-title">专题强弱分析</h3>
                        <p class="bento-desc">看看哪些算法专题拖了后腿，点一下薄弱标签就能直接刷。</p>
                    </div>
                    <div class="mini-diag-stage" aria-hidden="true">
                        <svg class="mini-radar-svg" width="74" height="74" viewBox="0 0 84 84">
                            <polygon points="42,10 64.6,19.4 74,42 64.6,64.6 42,74 19.4,64.6 10,42 19.4,19.4" fill="none" stroke="${miniGrid}" stroke-width="1"/>
                            <polygon points="42,22 56.1,27.9 62,42 56.1,56.1 42,62 27.9,56.1 22,42 27.9,27.9" fill="none" stroke="${miniBase}" stroke-dasharray="2.5 2.5" stroke-width="1"/>
                            <polygon class="mini-radar-poly" points="42,14 58,26 67,42 54,59 42,67 25,57 18,42 29,24" fill="${cLgm}" fill-opacity="0.2" stroke="${cLgm}" stroke-width="1.6"/>
                            <circle cx="42" cy="14" r="2" fill="${cLgm}"/>
                            <circle cx="67" cy="42" r="2" fill="${cLgm}"/>
                            <circle cx="42" cy="67" r="2" fill="${cLgm}"/>
                            <circle cx="18" cy="42" r="2" fill="${cLgm}"/>
                        </svg>
                        <div class="mini-dv-list">
                            <div class="mini-dv-item">
                                <span class="mini-dv-name">dp</span>
                                <span class="mini-dv-track"><span class="mini-dv-bar" style="left:50%;width:42%;background:var(--ok)"></span></span>
                                <span class="mini-dv-val" style="color:var(--ok)">+126</span>
                            </div>
                            <div class="mini-dv-item">
                                <span class="mini-dv-name">math</span>
                                <span class="mini-dv-track"><span class="mini-dv-bar" style="left:50%;width:30%;background:var(--ok)"></span></span>
                                <span class="mini-dv-val" style="color:var(--ok)">+87</span>
                            </div>
                            <div class="mini-dv-item">
                                <span class="mini-dv-name">strings</span>
                                <span class="mini-dv-track"><span class="mini-dv-bar" style="left:16%;width:34%;background:${cLgm}"></span></span>
                                <span class="mini-dv-val" style="color:${cLgm}">-219</span>
                            </div>
                            <div class="mini-dv-item">
                                <span class="mini-dv-name">sort</span>
                                <span class="mini-dv-track"><span class="mini-dv-bar" style="left:8%;width:42%;background:${cLgm}"></span></span>
                                <span class="mini-dv-val" style="color:${cLgm}">-337</span>
                            </div>
                        </div>
                    </div>
                    <div class="bento-preview-bar">
                        <span>拿 jiangly 试看一眼</span>
                        <span class="go-ico">${ICONS.arrow}</span>
                    </div>
                </div>

                <div class="bento-card clickable" style="--bi:2" id="bentoGotoTeam">
                    <div>
                        <div class="bento-head-row">
                            <span class="bento-ico-well ok" aria-hidden="true">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="3.5"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/></svg>
                            </span>
                            <span class="bento-tag">团队模拟赛</span>
                        </div>
                        <h3 class="bento-title">和队友开场模拟赛</h3>
                        <p class="bento-desc">按各自水平拼一套题，发个房间链接，队友不用装插件点开就能一起打。</p>
                    </div>
                    <div class="mini-team-stage" aria-hidden="true">
                        <div class="mini-room-bar">
                            <span class="mini-room-id"><span class="mini-live-dot"></span>ROOM #K8M4Q2</span>
                            <span class="mini-room-clock">01:42:18</span>
                        </div>
                        <div class="mini-board-cells">
                            <span class="mini-cell ac" style="--ci:0">A ✓</span>
                            <span class="mini-cell ac" style="--ci:1">B ✓</span>
                            <span class="mini-cell fb" style="--ci:2">C ★</span>
                            <span class="mini-cell ac" style="--ci:3">D ✓</span>
                            <span class="mini-cell att" style="--ci:4">E ·</span>
                            <span class="mini-cell" style="--ci:5">F</span>
                        </div>
                    </div>
                    <div class="bento-preview-bar">
                        <span class="bento-mini-code">2H 模拟赛</span>
                        <span class="go-ico">${ICONS.arrow}</span>
                    </div>
                </div>
            </div>
        `;

        const updateSpectrum = (key) => {
            const cfg = tierRanges[key];
            if (!cfg) return;
            const readout = $('spectrumReadout');
            const focus = $('spectrumFocus');
            if (readout) {
                readout.textContent = cfg.label;
                readout.style.color = cfg.col;
            }
            if (focus) {
                focus.style.left = cfg.left;
                focus.style.width = cfg.width;
                focus.style.background = cfg.col;
            }
            const barsWrap = $('spectrumBars');
            if (barsWrap) {
                barsWrap.querySelectorAll('.spec-bar').forEach((bar) => {
                    const i = Number(bar.dataset.idx);
                    bar.classList.toggle('lit', i >= cfg.from && i <= cfg.to);
                });
            }
        };

        root.querySelectorAll('.preset-btn').forEach((btn) => {
            btn.addEventListener('mouseenter', () => updateSpectrum(btn.dataset.preset));
            btn.addEventListener('focus', () => updateSpectrum(btn.dataset.preset));
            btn.addEventListener('click', () => {
                $('personalHandleInput').value = btn.dataset.preset;
                switchTab('personal');
                fetchPersonalOrUpsolve();
            });
        });
        const goProf = $('bentoGotoProfile');
        if (goProf) {
            goProf.addEventListener('click', () => {
                switchTab('profile');
                $('profileHandleInput').value = 'jiangly';
                fetchProfileDiagnosis();
            });
        }
        const goTeam = $('bentoGotoTeam');
        if (goTeam) goTeam.addEventListener('click', () => switchTab('team'));
    }

    function renderPersonalList() {
        const listEl = $('personalList');
        const items = state.tab === 'upsolve' ? state.upsolveItems : state.personalItems;
        const acCount = items.filter((p) => state.solvedSet.has(String(p.id))).length;
        const banner = $('personalAcBanner');
        if (acCount > 0) {
            banner.hidden = false;
            $('personalAcBannerText').textContent = `当前题单已有 ${acCount} 题通过，可一键换新题。`;
        } else {
            banner.hidden = true;
        }

        if (!items.length) {
            const isUpsolve = state.tab === 'upsolve';
            if (isUpsolve) {
                listEl.innerHTML = `
                    <div class="empty-card">
                        <h3>看看最近比赛还有哪些题值得补</h3>
                        <p>输入你的 Codeforces 用户名，自动挑出近期打过的比赛里还没 AC 的好题。</p>
                    </div>
                `;
                return;
            }

            listEl.innerHTML = `
                <div class="empty-card">
                    <h3>还没有生成题单</h3>
                    <p>在上面输入你的 Codeforces 用户名或目标分数，点「生成题单」就能开始刷题，生成后会自动保存在本地。</p>
                    <div class="preset-strip">
                        <button class="btn btn-glass btn-sm" id="btnQuickPersonal1600" type="button">试试 1600 分段</button>
                        <button class="btn btn-glass btn-sm" id="btnBackHomeLaunch" type="button">回主页选分段</button>
                    </div>
                </div>
            `;
            const q16 = $('btnQuickPersonal1600');
            if (q16) q16.addEventListener('click', () => { $('personalHandleInput').value = '1600'; fetchPersonalOrUpsolve(); });
            const bh = $('btnBackHomeLaunch');
            if (bh) bh.addEventListener('click', () => switchTab('home'));
            return;
        }

        renderProblemSheet(listEl, items, { allowSkip: true });
    }

    async function syncLiveAc() {
        const { username } = parseHandleOrRating($('personalHandleInput').value);
        if (!username) { showToast('请先输入 Codeforces 用户名', 'info'); return; }
        showToast(`正在同步 ${username} 的最新提交...`, 'info');
        const cfProf = await fetchCfClientProfile(username, true);
        if (!cfProf) { showToast('同步 CF 提交失败，请稍后重试', 'error'); return; }
        state.solvedSet = cfProf.solvedSet;
        state.attemptedSet = cfProf.attemptedSet;
        saveSessionState();
        renderPersonalList();
        if (state.tab === 'bookmarks') renderBookmarksView();
        showToast(`同步完成：累计 AC ${state.solvedSet.size} 题`, 'success');
    }

    // ==================== 团队模拟赛 ====================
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
            if (info) { state.teamMembers.push(info); added++; }
            else showToast(`未找到 CF 用户 ${h}`, 'error');
        }
        input.disabled = false;
        input.value = '';
        if (added > 0) {
            saveJson(STORAGE.TEAM, state.teamMembers);
            saveSessionState({ syncCloud: true });
            renderTeamView();
            showToast(`已添加 ${added} 位队员`, 'success');
        }
    }

    async function fetchTeamProblems() {
        if (!state.teamMembers.length) { showToast('请先添加至少 1 位队员', 'error'); return; }
        const btn = $('btnFetchTeam');
        btn.disabled = true;
        renderSkeleton($('teamList'), Math.min(state.teamCount, 6));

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
            $('teamList').innerHTML = `<div class="empty-card"><h3>团队出题失败</h3><p>请稍后重试</p></div>`;
            return;
        }
        state.teamItems = res.data.feedList;
        saveSessionState({ syncCloud: true });
        renderTeamView();
    }

    async function createTeamRoom() {
        if (!state.teamItems.length) { showToast('请先生成团队题单，再创建房间', 'error'); return; }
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
        saveSessionState({ syncCloud: true });
        updateUrlRoomParam(res.data.code);
        startRoomTimerLoop();
        renderTeamView();
        refreshRoomStandings(true);
        copyText(`${window.location.origin}${BASE_PREFIX}/?room=${res.data.code}`, `房间 ${res.data.code} 已建好，链接已复制`);
    }

    async function joinTeamRoom(rawCode) {
        const code = String(rawCode || '').trim().toUpperCase();
        if (!code) { showToast('请输入 6 位房间码', 'error'); return; }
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
        saveSessionState({ syncCloud: true });
        updateUrlRoomParam(res.data.code);
        startRoomTimerLoop();
        renderTeamView();
        refreshRoomStandings(true);
        showToast(`已加入模拟赛房间 ${res.data.code}`, 'success');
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
            showToast(`房间 ${res.data.code} 开始 2h 倒计时`, 'success');
        }
    }

    function leaveRoom() {
        state.activeRoom = null;
        state.roomStandings = {};
        localStorage.removeItem(STORAGE.ACTIVE_ROOM);
        saveSessionState({ syncCloud: true });
        updateUrlRoomParam('');
        if (state.roomTimer) clearInterval(state.roomTimer);
        syncTopRoomPill();
        renderTeamView();
        showToast('已退出模拟赛房间', 'info');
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
        if (!silent) showToast(`全队 AC ${Object.keys(standings).length} / ${state.activeRoom.problems.length} 题`, 'success');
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
            $('roomMetaText').textContent = `AC ${solvedCnt} / ${totalCnt} · 24h 有效`;
            $('roomProgressFill').style.width = `${pct}%`;
            $('btnStartRoomTimer').textContent = state.activeRoom.started_at ? '重新计时' : '开始 2h 计时';
        } else {
            banner.hidden = true;
        }

        const rosterEl = $('teamRosterList');
        if (!state.teamMembers.length) {
            rosterEl.innerHTML = `<span style="font-size:12.5px;color:var(--ink-3)">暂未添加队员，在上方输入 CF Handle 回车添加。</span>`;
        } else {
            rosterEl.innerHTML = state.teamMembers.map((m, idx) => `
                <div class="mate-chip">
                    <img src="${escapeHtml(proxyAvatarUrl(m.avatar))}" alt="">
                    <a class="mate-name" href="https://codeforces.com/profile/${encodeURIComponent(m.handle)}" target="_blank" rel="noopener">${formatCfHandleHtml(m.handle, m.rating)}</a>
                    <span class="mate-rating num">${m.rating || '—'}</span>
                    <button class="mate-rm" data-idx="${idx}" type="button" aria-label="移除">&times;</button>
                </div>
            `).join('');
            rosterEl.querySelectorAll('.mate-rm').forEach((btn) => {
                btn.addEventListener('click', () => {
                    state.teamMembers.splice(Number(btn.dataset.idx), 1);
                    saveJson(STORAGE.TEAM, state.teamMembers);
                    saveSessionState({ syncCloud: true });
                    renderTeamView();
                });
            });
        }

        const listEl = $('teamList');
        const items = (state.activeRoom && Array.isArray(state.activeRoom.problems) && state.activeRoom.problems.length)
            ? state.activeRoom.problems
            : state.teamItems;
        if (!items.length) {
            listEl.innerHTML = `<div class="empty-card"><h3>拉上队友开一场模拟赛</h3><p>先在上面添加队友，生成一套题单后就可以创建房间分享给队友。</p></div>`;
            return;
        }
        renderProblemSheet(listEl, items, { standingsMap: state.roomStandings });
    }

    // ==================== 相似题检索 ====================
    function renderSimilarEmpty() {
        $('similarList').innerHTML = `
            <div class="empty-card">
                <h3>以题找题</h3>
                <p>刚做完一道好题想趁热打铁？输入题号或链接，帮你找出思路相近的题。</p>
                <div class="preset-strip">
                    <button class="btn btn-glass btn-sm preset-btn" data-sim="1994C" type="button">1994C</button>
                    <button class="btn btn-glass btn-sm preset-btn" data-sim="1551C" type="button">1551C</button>
                    <button class="btn btn-glass btn-sm preset-btn" data-sim="1800E2" type="button">1800E2</button>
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
        if (!pid) { showToast('请输入有效题号（如 1994C）', 'error'); return; }
        const handle = ($('similarHandleInput').value || state.handleInput || '').trim();
        const btn = $('btnFetchSimilar');
        btn.disabled = true;
        renderSkeleton($('similarList'), 5);

        let rating = 1400;
        let clientProfile = null;
        if (handle && !isManualRatingInput(handle)) {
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
            username: isManualRatingInput(handle) ? '' : handle,
            rating,
            count: Number($('similarCountSelect').value) || 8,
            exclude_ids: state.skips.slice(-200),
        };
        if (clientProfile) payload.client_profile = clientProfile;

        const res = await apiRecommend('Similar', payload);
        btn.disabled = false;

        if (!res.ok || !res.data || !Array.isArray(res.data.feedList) || !res.data.feedList.length) {
            $('similarList').innerHTML = `<div class="empty-card"><h3>未找到与 ${escapeHtml(pid)} 匹配的相似题</h3><p>请确认题号格式如 1994C，且该题在 Codeforces 题库中带有 Rating。</p></div>`;
            return;
        }
        state.similarPid = pid;
        state.similarItems = res.data.feedList;
        saveSessionState();
        renderProblemSheet($('similarList'), state.similarItems, { forceShowTags: true });
    }

    // ==================== 能力诊断（V3 魔童 Donk 黑金破框雷达 + 同色段位分位表） ====================
    function getCfTier(rating) {
        const r = Number(rating) || 1200;
        for (let i = CF_TIERS.length - 1; i >= 0; i--) {
            if (r >= CF_TIERS[i].low) return CF_TIERS[i];
        }
        return CF_TIERS[0];
    }

    function getRatingColor(rating) {
        const r = Number(rating) || 0;
        if (r <= 0) return 'var(--ink-3)';
        return getCfTier(r).color;
    }

    function normalCdf(z) {
        const t = 1 / (1 + 0.2316419 * Math.abs(z));
        const d = 0.3989423 * Math.exp((-z * z) / 2);
        const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
        return z > 0 ? 1 - p : p;
    }

    function computeTierPercentile(theta, tier, benchKey = '') {
        const tiers = state.tierBenchmarks && state.tierBenchmarks.tiers;
        const tierEntry = tiers && tiers[tier.short];
        const tagMap = tierEntry && tierEntry.tags;
        const bench = tagMap && (tagMap[benchKey] || tagMap['__overall__']);
        if (bench && bench.n >= 8) {
            const knots = [
                [bench.p10 - 160, 1],
                [bench.p10, 10],
                [bench.p25, 25],
                [bench.p50, 50],
                [bench.p75, 75],
                [bench.p90, 90],
                [bench.p95, 95],
                [bench.p99, 99],
                [bench.p99 + 160, 99.6],
            ];
            let pct = 50;
            if (theta <= knots[0][0]) pct = 1;
            else if (theta >= knots[knots.length - 1][0]) pct = 99.6;
            else {
                for (let i = 0; i < knots.length - 1; i++) {
                    const [x0, y0] = knots[i];
                    const [x1, y1] = knots[i + 1];
                    if (theta <= x1) {
                        pct = x1 <= x0 ? y1 : y0 + ((theta - x0) / (x1 - x0)) * (y1 - y0);
                        break;
                    }
                }
            }
            return { pct: Math.max(1, Math.min(99.6, pct)), bench, empirical: true, tierSamples: tierEntry.sample_count || bench.n };
        }
        const pct = Math.max(1, Math.min(99.6, normalCdf((theta - tier.mean) / tier.sigma) * 100));
        return { pct, bench: null, empirical: false, tierSamples: 0 };
    }

    function pctToRadarRatio(pct) {
        const p = Math.max(1, Math.min(99.6, Number(pct) || 50));
        if (p <= 10) return 0.18 + (p / 10) * 0.06;
        if (p <= 25) return 0.24 + ((p - 10) / 15) * 0.20;
        if (p <= 50) return 0.44 + ((p - 25) / 25) * 0.20;
        if (p <= 75) return 0.64 + ((p - 50) / 25) * 0.18;
        if (p <= 90) return 0.82 + ((p - 75) / 15) * 0.18;
        if (p <= 95) return 1.00 + ((p - 90) / 5) * 0.16;
        if (p <= 99) return 1.16 + ((p - 95) / 4) * 0.18;
        return Math.min(1.42, 1.34 + ((p - 99) / 0.6) * 0.08);
    }

    async function loadTierBenchmarks(force = false) {
        if (!force && state.tierBenchmarksLoadedAt && Date.now() - state.tierBenchmarksLoadedAt < 5 * 60 * 1000) {
            return state.tierBenchmarks;
        }
        const res = await apiCloud('GET', '/tier-benchmarks', null, false);
        if (res.ok && res.data && res.data.source === 'empirical' && res.data.tiers) {
            state.tierBenchmarks = res.data;
            state.tierBenchmarksLoadedAt = Date.now();
            saveJson(STORAGE.BENCHMARKS, res.data);
            if (state.tab === 'profile' && state.profileData) {
                renderProfileData(state.profileData, false);
            }
        }
        return state.tierBenchmarks;
    }

    function renderProfileEmpty() {
        $('profileContent').innerHTML = `
            <div class="empty-card">
                <h3>查一下各专题水平</h3>
                <p>输入 CF 用户名，看六维雷达图和各专题在同段位里的位置。</p>
                <div class="preset-strip">
                    <button class="btn btn-glass btn-sm" id="btnTryDiagDemo" type="button">看看 jiangly</button>
                    <button class="btn btn-glass btn-sm" id="btnTryDiagTourist" type="button">看看 tourist</button>
                </div>
            </div>
        `;
        const d1 = $('btnTryDiagDemo');
        if (d1) d1.addEventListener('click', () => { $('profileHandleInput').value = 'jiangly'; fetchProfileDiagnosis(); });
        const d2 = $('btnTryDiagTourist');
        if (d2) d2.addEventListener('click', () => { $('profileHandleInput').value = 'tourist'; fetchProfileDiagnosis(); });
    }

    function extractDonkAxes(tags, baseRating) {
        const map = new Map((tags || []).map((t) => [t.tag, t]));
        return DONK_AXES.map((a) => {
            const primary = map.get(a.tag);
            const alt = a.altTag ? map.get(a.altTag) : null;
            let theta = baseRating - 100;
            let ac = 0;
            if (primary && alt) {
                const w1 = Math.max(1, primary.solved || 0);
                const w2 = Math.max(1, alt.solved || 0);
                theta = Math.round((primary.theta * w1 + alt.theta * w2) / (w1 + w2));
                ac = (primary.solved || 0) + (alt.solved || 0);
            } else if (primary) {
                theta = Math.round(primary.theta || baseRating - 100);
                ac = primary.solved || 0;
            } else if (alt) {
                theta = Math.round(alt.theta || baseRating - 100);
                ac = alt.solved || 0;
            }
            return { tag: a.tag, benchKey: a.benchKey || a.tag, en: a.en, zh: a.zh, theta, ac };
        });
    }

    function buildDonkRadarSvg(axes, tier, animate = true) {
        const W = 590;
        const H = 436;
        const cx = W / 2;
        const cy = H / 2 + 8;
        const R = 112;
        const N = axes.length;

        const isLight = state.theme === 'light';
        const ringSpecs = isLight ? [
            { r: 0.24, stroke: '#b8a074', op: 0.36, w: 1 },
            { r: 0.44, stroke: '#b09662', op: 0.46, w: 1 },
            { r: 0.64, stroke: '#a6894f', op: 0.56, w: 1.1 },
            { r: 0.82, stroke: '#d46262', op: 0.72, w: 1.25 },
            { r: 1.00, stroke: '#b58931', op: 0.78, w: 1.35 },
        ] : [
            { r: 0.24, stroke: '#9f8f6e', op: 0.36, w: 1 },
            { r: 0.44, stroke: '#b3a078', op: 0.46, w: 1 },
            { r: 0.64, stroke: '#c4af82', op: 0.56, w: 1.1 },
            { r: 0.82, stroke: '#df7878', op: 0.74, w: 1.25 },
            { r: 1.00, stroke: '#d8c28d', op: 0.80, w: 1.35 },
        ];
        const wmStroke = isLight ? 'rgba(168,124,40,0.085)' : 'rgba(240,224,180,0.065)';
        const wmStroke2 = isLight ? 'rgba(168,124,40,0.07)' : 'rgba(240,224,180,0.055)';
        const zhFill = isLight ? '#1c1917' : '#f4f1ea';
        const tagFill = isLight ? '#78716c' : '#9c927d';
        const valFill = isLight ? '#44403c' : '#e5dec9';
        const subFill = isLight ? '#78716c' : '#a89f8d';
        const polyStroke = isLight ? '#b88218' : '#f7e7b4';

        const pt = (i, ratio) => {
            const ang = (Math.PI * 2 * i) / N - Math.PI / 2;
            return [cx + Math.cos(ang) * R * ratio, cy + Math.sin(ang) * R * ratio];
        };

        const yearText = String(new Date().getFullYear());
        const watermark = `
            <text x="${cx}" y="${cy - 44}" text-anchor="middle" font-size="112" font-weight="900" fill="none" stroke="${wmStroke}" stroke-width="2" font-family="ui-sans-serif,system-ui,sans-serif">${yearText}</text>
            <text x="${cx}" y="${cy + 78}" text-anchor="middle" font-size="126" font-weight="900" fill="none" stroke="${wmStroke2}" stroke-width="2" font-family="ui-sans-serif,system-ui,sans-serif">${escapeHtml(tier.short)}</text>
        `;

        const ringsHtml = ringSpecs.map((s) => {
            const pts = axes.map((_, i) => pt(i, s.r).map((v) => v.toFixed(1)).join(',')).join(' ');
            return `<polygon points="${pts}" fill="none" stroke="${s.stroke}" stroke-opacity="${s.op}" stroke-width="${s.w}"/>`;
        }).join('');

        const coords = axes.map((a, i) => {
            const stat = computeTierPercentile(a.theta, tier, a.benchKey || a.tag);
            const ratio = stat.empirical
                ? pctToRadarRatio(stat.pct)
                : Math.max(0.22, Math.min(1.44, (a.theta - Math.max(800, tier.low - 380)) / Math.max(240, tier.ceil - Math.max(800, tier.low - 380))));
            const [x, y] = pt(i, ratio);
            const isBest = stat.empirical
                ? stat.pct >= 95
                : (stat.pct >= 95 || a.theta >= tier.ceil + 150);
            return { x, y, ratio, pct: stat.pct, bench: stat.bench, empirical: stat.empirical, tierSamples: stat.tierSamples, isBest, a };
        });

        if (!coords.some((c) => c.isBest)) {
            const top = coords.reduce((m, c) => (c.pct > m.pct ? c : m), coords[0]);
            if (top && top.pct >= 90) top.isBest = true;
        }

        const polyPts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');

        const labelPositions = [
            { x: cx, y: 32, anchor: 'middle' },
            { x: W - 16, y: cy - 72, anchor: 'end' },
            { x: W - 16, y: cy + 56, anchor: 'end' },
            { x: cx, y: H - 24, anchor: 'middle' },
            { x: 16, y: cy + 56, anchor: 'start' },
            { x: 16, y: cy - 72, anchor: 'start' },
        ];

        const labelsHtml = coords.map((c, i) => {
            const pos = labelPositions[i];
            const a = c.a;
            const tip = c.bench
                ? `点此直接刷 ${escapeHtml(a.tag)}（同段位中位 ${Math.round(c.bench.p50)} · P90 ${Math.round(c.bench.p90)} · 超越 ${Math.round(c.pct)}%）`
                : `点此直接刷 ${escapeHtml(a.tag)}（同段位超越 ${Math.round(c.pct)}%）`;
            if (c.isBest) {
                if (pos.anchor === 'middle') {
                    const topY = i === 0 ? pos.y : pos.y - 16;
                    return `
                        <g class="donk-axis-hit" data-diag-tag="${escapeHtml(a.tag)}"><title>${tip}</title>
                            <text x="${pos.x - 14}" y="${topY}" text-anchor="end" font-size="16" font-weight="700" fill="${zhFill}">${escapeHtml(a.zh)}</text>
                            <text x="${pos.x - 14}" y="${topY + 17}" text-anchor="end" font-size="11.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" fill="${tagFill}">${escapeHtml(a.tag)}</text>
                            <text x="${pos.x - 4}" y="${topY + 4}" text-anchor="start" font-size="28" font-weight="900" font-style="italic" font-family="Georgia,'Times New Roman',serif" fill="url(#donkGoldText)" filter="url(#donkGoldGlow)">${a.theta}</text>
                            <text x="${pos.x + 2}" y="${topY + 28}" text-anchor="start" font-size="23" font-weight="900" font-style="italic" font-family="Georgia,'Times New Roman',serif" fill="url(#donkGoldText)" filter="url(#donkGoldGlow)">best</text>
                        </g>
                    `;
                }
                if (pos.anchor === 'start') {
                    return `
                        <g class="donk-axis-hit" data-diag-tag="${escapeHtml(a.tag)}"><title>${tip}</title>
                            <text x="${pos.x}" y="${pos.y}" text-anchor="start" font-size="16" font-weight="700" fill="${zhFill}">${escapeHtml(a.zh)}</text>
                            <text x="${pos.x}" y="${pos.y + 16}" text-anchor="start" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" fill="${tagFill}">${escapeHtml(a.tag)}</text>
                            <text x="${pos.x}" y="${pos.y + 44}" text-anchor="start" font-size="28" font-weight="900" font-style="italic" font-family="Georgia,'Times New Roman',serif" fill="url(#donkGoldText)" filter="url(#donkGoldGlow)">${a.theta}</text>
                            <text x="${pos.x + 4}" y="${pos.y + 67}" text-anchor="start" font-size="23" font-weight="900" font-style="italic" font-family="Georgia,'Times New Roman',serif" fill="url(#donkGoldText)" filter="url(#donkGoldGlow)">best</text>
                        </g>
                    `;
                }
                return `
                    <g class="donk-axis-hit" data-diag-tag="${escapeHtml(a.tag)}"><title>${tip}</title>
                        <text x="${pos.x}" y="${pos.y}" text-anchor="end" font-size="16" font-weight="700" fill="${zhFill}">${escapeHtml(a.zh)}</text>
                        <text x="${pos.x}" y="${pos.y + 16}" text-anchor="end" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" fill="${tagFill}">${escapeHtml(a.tag)}</text>
                        <text x="${pos.x}" y="${pos.y + 44}" text-anchor="end" font-size="28" font-weight="900" font-style="italic" font-family="Georgia,'Times New Roman',serif" fill="url(#donkGoldText)" filter="url(#donkGoldGlow)">${a.theta}</text>
                        <text x="${pos.x - 4}" y="${pos.y + 67}" text-anchor="end" font-size="23" font-weight="900" font-style="italic" font-family="Georgia,'Times New Roman',serif" fill="url(#donkGoldText)" filter="url(#donkGoldGlow)">best</text>
                    </g>
                `;
            }
            const baseY = pos.anchor === 'middle' ? pos.y : pos.y + 18;
            return `
                <g class="donk-axis-hit" data-diag-tag="${escapeHtml(a.tag)}"><title>${tip}</title>
                    <text x="${pos.x}" y="${baseY}" text-anchor="${pos.anchor}" font-size="16" font-weight="700" fill="${zhFill}">${escapeHtml(a.zh)} <tspan font-size="15" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" fill="${valFill}">${a.theta}</tspan></text>
                    <text x="${pos.x}" y="${baseY + 18}" text-anchor="${pos.anchor}" font-size="11.5" fill="${subFill}"><tspan font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escapeHtml(a.tag)}</tspan> · 超越 ${Math.round(c.pct)}%</text>
                </g>
            `;
        }).join('');

        const svgMarkup = `
            <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="六维能力雷达图">
                <defs>
                    <linearGradient id="donkPolyFill" x1="15%" y1="10%" x2="85%" y2="90%">
                        <stop offset="0%" stop-color="${isLight ? '#d4a02e' : '#f2dc9b'}" stop-opacity="${isLight ? '0.32' : '0.46'}"/>
                        <stop offset="55%" stop-color="${isLight ? '#b88218' : '#b89852'}" stop-opacity="${isLight ? '0.20' : '0.30'}"/>
                        <stop offset="100%" stop-color="${isLight ? '#c99324' : '#e8cc80'}" stop-opacity="${isLight ? '0.28' : '0.40'}"/>
                    </linearGradient>
                    <linearGradient id="donkGoldText" x1="0%" y1="0%" x2="0%" y2="100%">
                        <stop offset="0%" stop-color="${isLight ? '#c48a14' : '#fff8d6'}"/>
                        <stop offset="55%" stop-color="${isLight ? '#96630b' : '#ecd286'}"/>
                        <stop offset="100%" stop-color="${isLight ? '#6e4505' : '#b99649'}"/>
                    </linearGradient>
                    <filter id="donkPolyGlow" x="-20%" y="-20%" width="140%" height="140%">
                        <feGaussianBlur stdDeviation="${isLight ? '1.8' : '3.5'}" result="blur"/>
                        <feMerge>
                            <feMergeNode in="blur"/>
                            <feMergeNode in="SourceGraphic"/>
                        </feMerge>
                    </filter>
                    <filter id="donkGoldGlow" x="-20%" y="-20%" width="140%" height="140%">
                        <feDropShadow dx="0" dy="1.5" stdDeviation="${isLight ? '1.5' : '3'}" flood-color="${isLight ? '#b58014' : '#d4b158'}" flood-opacity="${isLight ? '0.18' : '0.32'}"/>
                    </filter>
                </defs>
                ${watermark}
                ${ringsHtml}
                <polygon class="${animate ? 'donk-poly-anim' : ''}" points="${polyPts}" fill="url(#donkPolyFill)" stroke="${polyStroke}" stroke-width="2.4" stroke-linejoin="miter" filter="url(#donkPolyGlow)"/>
                ${labelsHtml}
            </svg>
        `;

        return {
            svg: svgMarkup,
            bestCount: coords.filter((c) => c.isBest).length,
            avgPct: coords.reduce((s, c) => s + c.pct, 0) / Math.max(1, coords.length),
            empirical: coords.some((c) => c.empirical),
            tierSamples: Math.max(0, ...coords.map((c) => c.tierSamples || 0)),
        };
    }

    function loadCanvasImage(src) {
        return new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = src;
        });
    }

    function drawRoundedRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    async function exportDonkPosterPng(data, tier, radar, topWord, topVal) {
        const isLight = state.theme === 'light';
        const W = 1200;
        const H = 620;
        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = W * scale;
        canvas.height = H * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);

        const bgGrad = ctx.createLinearGradient(0, 0, W, H);
        if (isLight) {
            bgGrad.addColorStop(0, '#fffdf8');
            bgGrad.addColorStop(0.55, '#f8f4eb');
            bgGrad.addColorStop(1, '#fcfaf4');
        } else {
            bgGrad.addColorStop(0, '#0b0b0c');
            bgGrad.addColorStop(0.55, '#131210');
            bgGrad.addColorStop(1, '#09090b');
        }
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        const glowL = ctx.createRadialGradient(210, 340, 10, 210, 340, 340);
        glowL.addColorStop(0, isLight ? 'rgba(202, 152, 46, 0.12)' : 'rgba(226, 194, 118, 0.16)');
        glowL.addColorStop(1, 'rgba(226, 194, 118, 0)');
        ctx.fillStyle = glowL;
        ctx.fillRect(0, 0, W, H);

        const glowR = ctx.createRadialGradient(780, 310, 20, 780, 310, 420);
        glowR.addColorStop(0, isLight ? 'rgba(196, 148, 52, 0.10)' : 'rgba(212, 180, 106, 0.13)');
        glowR.addColorStop(1, 'rgba(212, 180, 106, 0)');
        ctx.fillStyle = glowR;
        ctx.fillRect(0, 0, W, H);

        drawRoundedRect(ctx, 14, 14, W - 28, H - 28, 20);
        ctx.strokeStyle = isLight ? '#dfd2b5' : 'rgba(224, 198, 132, 0.30)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        const leftX = 56;
        ctx.fillStyle = isLight ? '#8c7a5b' : '#a89b7e';
        ctx.font = '700 13px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(tier.en, leftX, 74);

        const handleText = String(data.username || '—');
        const handleSize = handleText.length > 14 ? 32 : handleText.length > 10 ? 38 : 44;
        const goldGrad = ctx.createLinearGradient(0, 82, 0, 134);
        if (isLight) {
            goldGrad.addColorStop(0, '#b88218');
            goldGrad.addColorStop(0.6, '#8f5c0a');
            goldGrad.addColorStop(1, '#6b4205');
        } else {
            goldGrad.addColorStop(0, '#fff3c7');
            goldGrad.addColorStop(0.55, '#e7cc7e');
            goldGrad.addColorStop(1, '#bd9c4f');
        }
        ctx.fillStyle = goldGrad;
        ctx.font = `900 ${handleSize}px ui-sans-serif, system-ui, sans-serif`;
        ctx.fillText(handleText, leftX, 122, 320);

        const rating = Number(data.rating) || 1200;
        ctx.fillStyle = isLight ? '#6b6255' : '#b8b0a0';
        ctx.font = '500 14px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`${rating} · AC ${Number(data.total_solved || 0).toLocaleString()} · ${data.participated_contests || 0} 场`, leftX, 152);

        const avCx = leftX + 145;
        const avCy = 290;
        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(168, 124, 40, 0.08)' : 'rgba(245, 227, 176, 0.065)';
        ctx.font = '900 104px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tier.short, avCx, avCy);
        ctx.restore();

        const avSize = 136;
        const avX = avCx - avSize / 2;
        const avY = avCy - avSize / 2;
        drawRoundedRect(ctx, avX - 4, avY - 4, avSize + 8, avSize + 8, 22);
        ctx.fillStyle = isLight ? '#fffdf8' : '#151412';
        ctx.fill();
        ctx.strokeStyle = isLight ? '#c59b45' : '#d8be7b';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        const avatarUrl = normalizeAvatar(data.avatar);
        const proxyUrl = `${BASE_PREFIX}/api/v1/cf-avatar?url=${encodeURIComponent(avatarUrl)}`;
        const avImg = await loadCanvasImage(proxyUrl);
        ctx.save();
        drawRoundedRect(ctx, avX, avY, avSize, avSize, 18);
        ctx.clip();
        if (avImg) {
            const iw = avImg.naturalWidth || avImg.width;
            const ih = avImg.naturalHeight || avImg.height;
            const ratio = Math.max(avSize / iw, avSize / ih);
            const dw = iw * ratio;
            const dh = ih * ratio;
            ctx.drawImage(avImg, avX + (avSize - dw) / 2, avY + (avSize - dh) / 2, dw, dh);
        } else {
            ctx.fillStyle = '#1c1a17';
            ctx.fillRect(avX, avY, avSize, avSize);
            ctx.fillStyle = goldGrad;
            ctx.font = '900 42px ui-sans-serif, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(handleText.slice(0, 2).toUpperCase(), avCx, avCy);
        }
        ctx.restore();

        // 段位胶囊
        const pillText = `${tier.name} · ${rating}`;
        ctx.font = '700 13px ui-monospace, SFMono-Regular, Menlo, monospace';
        const pillW = ctx.measureText(pillText).width + 28;
        drawRoundedRect(ctx, avCx - pillW / 2, avY + avSize + 16, pillW, 28, 14);
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fill();
        ctx.strokeStyle = tier.color;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = tier.color;
        ctx.textAlign = 'center';
        ctx.fillText(pillText, avCx, avY + avSize + 35);

        if (radar.bestCount > 0) {
            ctx.fillStyle = isLight ? '#8f6315' : '#d8c28d';
            ctx.font = '600 13px ui-sans-serif, system-ui, sans-serif';
            const bestText = radar.empirical
                ? `${radar.bestCount} 项进入${tier.name}前 5%`
                : `${radar.bestCount} 项超出${tier.name}上限`;
            ctx.fillText(bestText, avCx, avY + avSize + 64);
        }
        ctx.textAlign = 'left';

        ctx.strokeStyle = isLight ? '#e6dcc7' : '#2e291e';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(leftX, 468);
        ctx.lineTo(leftX + 292, 468);
        ctx.stroke();

        ctx.fillStyle = isLight ? '#786e5f' : '#9c927d';
        ctx.font = '500 13px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(`${tier.name}同段位排名`, leftX, 496);

        ctx.fillStyle = isLight ? '#9c6a12' : '#e2c982';
        ctx.font = '900 22px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(topWord, leftX, 548);
        const wordW = ctx.measureText(topWord).width;

        const topGrad = ctx.createLinearGradient(0, 502, 0, 558);
        if (isLight) {
            topGrad.addColorStop(0, '#b88218');
            topGrad.addColorStop(1, '#6e4506');
        } else {
            topGrad.addColorStop(0, '#fff3c7');
            topGrad.addColorStop(0.55, '#e7cc7e');
            topGrad.addColorStop(1, '#bd9c4f');
        }
        ctx.fillStyle = topGrad;
        ctx.font = '900 54px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(topVal, leftX + wordW + 10, 552);

        const fx = 408;
        const fy = 40;
        const fw = 752;
        const fh = 540;
        drawRoundedRect(ctx, fx, fy, fw, fh, 12);
        ctx.strokeStyle = isLight ? 'rgba(176, 134, 48, 0.45)' : 'rgba(224, 198, 132, 0.50)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        drawRoundedRect(ctx, fx + 6, fy + 6, fw - 12, fh - 12, 8);
        ctx.strokeStyle = isLight ? 'rgba(176, 134, 48, 0.20)' : 'rgba(224, 198, 132, 0.22)';
        ctx.lineWidth = 1;
        ctx.stroke();

        const cleanSvg = radar.svg.replace('class="donk-poly-anim"', '');
        const svgBlob = new Blob([cleanSvg], { type: 'image/svg+xml;charset=utf-8' });
        const svgUrl = URL.createObjectURL(svgBlob);
        const svgImg = await loadCanvasImage(svgUrl);
        URL.revokeObjectURL(svgUrl);
        if (svgImg) {
            const targetW = 708;
            const targetH = Math.round((436 / 590) * targetW);
            ctx.drawImage(svgImg, fx + (fw - targetW) / 2, fy + (fh - targetH) / 2, targetW, targetH);
        }

        // 右下角克制水印
        ctx.fillStyle = 'rgba(184, 176, 160, 0.45)';
        ctx.font = '500 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'right';
        ctx.fillText('CF-Recommender', W - 28, H - 24);

        return new Promise((resolve) => {
            canvas.toBlob((blob) => {
                if (!blob) { resolve(false); return; }
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `cf-stats-${handleText.replace(/[^A-Za-z0-9_.-]/g, '_')}.png`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1500);
                resolve(true);
            }, 'image/png');
        });
    }

    function renderProfileData(data, animate = true) {
        const container = $('profileContent');
        const rating = Number(data.rating) || 1200;
        const tier = getCfTier(rating);
        const allTags = Array.isArray(data.tags) ? data.tags : [];
        const weakTags = allTags.filter((t) => t.struggled || t.delta < -100);

        const donkAxes = extractDonkAxes(allTags, rating);
        const radar = buildDonkRadarSvg(donkAxes, tier, animate);
        const avgPctRound = radar.avgPct >= 99 ? 99 : Math.max(1, Math.round(radar.avgPct));
        const topWord = '超越';
        const topVal = `${avgPctRound}%`;

        let shown = allTags.slice();
        if (state.diagFilter === 'core') shown = allTags.filter((t) => t.is_core);
        else if (state.diagFilter === 'weak') shown = weakTags;
        shown.sort((a, b) => (Number(b.theta) || 0) - (Number(a.theta) || 0));

        const refVals = allTags.map((t) => {
            const st = computeTierPercentile(Number(t.theta) || 0, tier, t.tag);
            return st.bench ? st.bench.p90 : tier.ceil;
        });
        const maxTheta = Math.max(
            tier.ceil + 380,
            ...allTags.map((t) => Number(t.theta) || 0),
            ...refVals.map((v) => v + 140),
            rating + 150
        );
        const barMin = Math.max(800, tier.low - 320);
        const barSpan = Math.max(300, maxTheta - barMin);

        const rowsHtml = shown.length ? shown.map((t, idx) => {
            const theta = Math.round(Number(t.theta) || 0);
            const stat = computeTierPercentile(theta, tier, t.tag);
            const pct = stat.pct;
            const refLineVal = stat.bench ? Math.round(stat.bench.p90) : tier.ceil;
            const refCeilPct = Math.max(15, Math.min(92, ((refLineVal - barMin) / barSpan) * 100));
            const isBest = stat.empirical ? pct >= 95 : (pct >= 95 || theta >= tier.ceil + 150);
            const fillPct = Math.max(6, Math.min(99, ((theta - barMin) / barSpan) * 100));
            const baseFill = Math.min(fillPct, refCeilPct);
            const overFill = theta > refLineVal ? Math.max(0, fillPct - refCeilPct) : 0;
            const itemCol = isBest ? '#e7cc7e' : getCfRatingColor(theta);
            const zhName = TAG_ZH_MAP[t.tag] || '';
            const pctCol = pct >= 90 ? '#e2c26b' : pct >= 50 ? 'var(--ink)' : '#df7878';
            const pctLabel = `超越 ${pct >= 99 ? '99' : Math.round(pct)}%`;
            const rowTip = stat.bench
                ? `同段位真实样本 ${stat.bench.n} 人：中位 ${Math.round(stat.bench.p50)} · P90 ${Math.round(stat.bench.p90)} · P95 ${Math.round(stat.bench.p95)}（点此刷 ${t.tag}）`
                : `点此直接刷 ${t.tag}`;
            const barTip = stat.bench
                ? `同段位前 10% 线（P90 = ${refLineVal}，中位 = ${Math.round(stat.bench.p50)}）`
                : `${tier.name}上限 ${tier.ceil}`;

            const mom = Number(t.momentum) || 0;
            const momHtml = Math.abs(mom) >= 15
                ? `<span class="momentum-badge ${mom > 0 ? 'up' : 'down'}" title="相对静态历史均值：${mom > 0 ? '+' : ''}${mom}（90天时间衰减+做题质量动量）">${mom > 0 ? `↗ +${mom}` : `↘ ${mom}`}</span>`
                : '';

            return `
                <div class="tier-row" style="--i:${Math.min(idx, 12)}" data-diag-tag="${escapeHtml(t.tag)}" title="${escapeHtml(rowTip)}">
                    <div class="tier-tag-cell">
                        ${t.struggled ? '<span class="dv-err-dot" title="高失败率短板"></span>' : ''}
                        <span class="tier-tag-name">${zhName ? `${escapeHtml(zhName)} <span style="color:var(--ink-3);font-weight:500;font-size:11.5px;font-family:var(--f-mono)">${escapeHtml(t.tag)}</span>` : escapeHtml(t.tag)}</span>
                        ${isBest ? '<span class="gold-serif tier-best-mark">best</span>' : ''}
                    </div>
                    <div class="tier-theta" style="color:${itemCol}">${theta}${momHtml}</div>
                    <div class="tier-bar-cell">
                        <div class="tier-bar-track">
                            <span class="tier-bar-base" style="width:${baseFill.toFixed(1)}%;background:${tier.color}"></span>
                            ${overFill > 0 ? `<span class="tier-bar-over" style="left:${refCeilPct.toFixed(1)}%;width:${overFill.toFixed(1)}%"></span>` : ''}
                            <span class="tier-bar-ceil" style="left:${refCeilPct.toFixed(1)}%" title="${escapeHtml(barTip)}"></span>
                        </div>
                    </div>
                    <div class="tier-pct" style="color:${pctCol}">${pctLabel}</div>
                    <div class="tier-ac">${t.solved} / ${t.failed_only}</div>
                    <div class="tier-go">${ICONS.arrow}</div>
                </div>
            `;
        }).join('') : `<div style="padding:36px;text-align:center;color:var(--ink-3);font-size:13px">当前筛选下没有专题</div>`;

        const bestNoteText = radar.bestCount > 0
            ? (radar.empirical ? `${radar.bestCount} 项进入${tier.name}前 5%` : `${radar.bestCount} 项超出${tier.name}上限`)
            : '点右侧专题可直接刷题';
        const tableSubText = radar.empirical
            ? `基于 ${radar.tierSamples} 位同段位活跃选手真实样本 · 红线为该专题 P90，进前 5% 标为 best，点任意一行直接刷题`
            : `红线为段位上限 ${tier.ceil}，超过 95% 同段位标为 best，点任意一行直接刷题`;
        const barColHeader = radar.empirical ? '相对同段位 P90（红线）' : `相对段位上限（${tier.ceil}）`;

        container.innerHTML = `
            <div class="donk-diag-stack">
                <div class="donk-poster">
                    <div class="donk-poster-grid">
                        <div class="donk-stage">
                            <div>
                                <div class="donk-tier-en">${escapeHtml(tier.en)}</div>
                                <div class="donk-handle gold-solid">${escapeHtml(data.username || '—')}</div>
                                <div class="donk-sub-meta"><span id="kpiRatingNum">${rating}</span> · AC <span id="kpiSolvedNum">${Number(data.total_solved || 0).toLocaleString()}</span> · <span id="kpiContestNum">${data.participated_contests || 0}</span> 场${data.first_ac_rate ? ` · 1A率 ${data.first_ac_rate}%` : ''}</div>
                            </div>

                            <div class="donk-avatar-center">
                                <div class="donk-bg-badge">${escapeHtml(tier.short)}</div>
                                <div class="donk-avatar-ring">
                                    <img src="${escapeHtml(proxyAvatarUrl(data.avatar))}" alt="${escapeHtml(data.username || '')}">
                                </div>
                                <span class="donk-tier-pill" style="color:${tier.color};border:1px solid ${tier.color}">${tier.name} · ${rating}</span>
                                <div class="donk-best-note">${bestNoteText}</div>
                            </div>

                            <div class="donk-top-block">
                                <div class="donk-top-cap">${tier.name}同段位排名${radar.empirical ? `（样本 ${radar.tierSamples} 人）` : ''}</div>
                                <div class="donk-top-row">
                                    <span class="donk-top-word">${topWord}</span>
                                    <span class="donk-top-num gold-solid">${topVal}</span>
                                </div>
                                <div class="donk-share-bar">
                                    <button class="donk-share-btn primary" id="btnExportPosterPng" type="button">
                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                                        <span>保存图片</span>
                                    </button>
                                    <button class="donk-share-btn" id="btnSharePosterLink" type="button">
                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/></svg>
                                        <span>复制分享链接</span>
                                    </button>
                                    <button class="donk-share-btn" id="btnGotoCompareFromDiag" type="button">
                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 17.5L3 6V3h3l11.5 11.5"/><path d="M9.5 17.5L21 6V3h-3L6.5 14.5"/></svg>
                                        <span>找人对比</span>
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div class="donk-frame">
                            ${radar.svg}
                        </div>
                    </div>
                </div>

                <div class="tier-table-card">
                    <div class="tier-table-head">
                        <div>
                            <div class="tier-table-title">${tier.name}（${tier.low}–${tier.ceil}）各专题排行</div>
                            <div class="tier-table-sub">${tableSubText}</div>
                        </div>
                        <div class="seg-track" id="diagFilterSeg">
                            <button class="seg-opt${state.diagFilter === 'core' ? ' active' : ''}" data-df="core" type="button">核心专题</button>
                            <button class="seg-opt${state.diagFilter === 'weak' ? ' active' : ''}" data-df="weak" type="button">偏弱 (${weakTags.length})</button>
                            <button class="seg-opt${state.diagFilter === 'all' ? ' active' : ''}" data-df="all" type="button">全部 (${allTags.length})</button>
                        </div>
                    </div>
                    <div class="tier-table-cols">
                        <span>专题</span>
                        <span style="text-align:right">估算分</span>
                        <span>${barColHeader}</span>
                        <span style="text-align:right">同段位位置</span>
                        <span style="text-align:right">AC / 错</span>
                        <span></span>
                    </div>
                    <div>${rowsHtml}</div>
                </div>
            </div>
        `;

        if (animate) {
            animateCount($('kpiRatingNum'), rating, 560, false);
            animateCount($('kpiSolvedNum'), Number(data.total_solved || 0), 620, true);
            animateCount($('kpiContestNum'), Number(data.participated_contests || 0), 520, false);
        }
        syncSegSlider($('diagFilterSeg'));

        const expBtn = $('btnExportPosterPng');
        if (expBtn) {
            expBtn.addEventListener('click', async () => {
                expBtn.disabled = true;
                const label = expBtn.querySelector('span');
                if (label) label.textContent = '生成中...';
                try {
                    const ok = await exportDonkPosterPng(data, tier, radar, topWord, topVal);
                    showToast(ok ? '战绩图已保存' : '生成图片失败，请重试', ok ? 'success' : 'error');
                } catch (_) {
                    showToast('生成图片失败，请重试', 'error');
                }
                expBtn.disabled = false;
                if (label) label.textContent = '保存图片';
            });
        }
        const linkBtn = $('btnSharePosterLink');
        if (linkBtn) {
            linkBtn.addEventListener('click', () => {
                const shareUrl = `${window.location.origin}${BASE_PREFIX}/?profile=${encodeURIComponent(data.username || '')}`;
                copyText(shareUrl, '分享链接已复制，发给朋友点开就能看');
            });
        }
        const cmpBtn = $('btnGotoCompareFromDiag');
        if (cmpBtn) {
            cmpBtn.addEventListener('click', () => {
                if ($('compareHandleA')) $('compareHandleA').value = data.username || '';
                switchTab('compare');
                if ($('compareHandleB')) $('compareHandleB').focus();
            });
        }

        container.querySelectorAll('#diagFilterSeg .seg-opt').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.diagFilter = btn.dataset.df;
                renderProfileData(data, false);
            });
        });

        container.querySelectorAll('[data-diag-tag]').forEach((el) => {
            el.addEventListener('click', () => {
                const tag = el.dataset.diagTag;
                if (!tag) return;
                state.selectedTags.clear();
                state.selectedTags.add(tag);
                if (!POPULAR_TAGS.includes(tag)) POPULAR_TAGS.push(tag);
                state.tagsDrawerOpen = true;
                $('tagsDrawer').classList.add('open');
                renderTagChips();
                $('personalHandleInput').value = data.username || $('profileHandleInput').value;
                switchTab('personal');
                fetchPersonalOrUpsolve();
            });
        });

        renderPlannerPanel();
    }

    async function fetchProfileDiagnosis() {
        const handle = ($('profileHandleInput').value || state.handleInput || '').trim();
        if (!handle) { showToast('请输入有效的 Codeforces 用户名', 'error'); return; }
        const btn = $('btnFetchProfile');
        btn.disabled = true;
        renderSkeleton($('profileContent'), 5);

        const [bundle] = await Promise.all([
            fetchSingleProfileBundle(handle),
            loadTierBenchmarks(false),
        ]);
        btn.disabled = false;

        if (!bundle.ok) {
            if (bundle.reason === 'not_found') {
                $('profileContent').innerHTML = `<div class="empty-card"><h3>未找到 Codeforces 用户「${escapeHtml(handle)}」</h3><p>请检查用户名拼写是否正确，仅支持查询真实存在的 Codeforces 账号。</p></div>`;
                showToast(`未找到 CF 用户 ${handle}`, 'error');
            } else if (bundle.reason === 'network') {
                $('profileContent').innerHTML = `<div class="empty-card"><h3>暂时无法连接 Codeforces</h3><p>未能校验用户「${escapeHtml(handle)}」，请稍后重试。</p></div>`;
                showToast('连接 Codeforces 失败，请稍后重试', 'error');
            } else {
                $('profileContent').innerHTML = `<div class="empty-card"><h3>分析失败</h3><p>请稍后重试。</p></div>`;
            }
            return;
        }
        const prof = bundle.profile;
        state.profileHandle = prof.username;
        state.profileData = prof;
        state.activeUserInfo = { handle: prof.username, rating: prof.rating, avatar: prof.avatar };
        renderActiveUserPill();
        saveSessionState();
        renderProfileData(state.profileData, true);
    }

    // ==================== 1v1 实力对比（统一绝对 ELO 标尺双人黑金战报） ====================
    async function fetchSingleProfileBundle(rawHandle, forceRefresh = false) {
        const handle = String(rawHandle || '').trim();
        if (!handle) return { ok: false, reason: 'invalid', handle };
        const cacheKey = handle.toLowerCase();
        const cached = state.profileBundleCache.get(cacheKey);
        if (!forceRefresh && cached && Date.now() - cached.ts < 5 * 60 * 1000) {
            return { ok: true, profile: cached.profile };
        }

        // 并行拉取 user.info 与 user.status，节省一整轮 CF 往返耗时（同时支持纯数字 CF 用户名如 1838641320）
        const [infoRes, cfProf] = await Promise.all([
            fetchCfUserInfoDetailed(handle),
            fetchCfClientProfile(handle, forceRefresh),
        ]);
        if (infoRes.status === 'not_found') return { ok: false, reason: 'not_found', handle };
        if (infoRes.status !== 'ok' || !infoRes.profile) return { ok: false, reason: 'network', handle };

        const uInfo = infoRes.profile;
        const rating = uInfo.rating > 0 ? uInfo.rating : 1200;
        const payload = { username: uInfo.handle, rating };
        if (cfProf) payload.client_profile = cfProf.profile;

        const res = await apiRecommend('Profile', payload);
        if (!res.ok || !res.data || !Array.isArray(res.data.tags)) {
            return { ok: false, reason: 'backend', handle: uInfo.handle };
        }
        const profile = {
            ...res.data,
            username: uInfo.handle,
            avatar: uInfo.avatar || '',
            rank: uInfo.rank || 'unrated',
            rating: uInfo.rating > 0 ? uInfo.rating : rating,
        };
        const entry = { profile, ts: Date.now() };
        state.profileBundleCache.set(cacheKey, entry);
        state.profileBundleCache.set(uInfo.handle.toLowerCase(), entry);
        return { ok: true, profile };
    }

    function renderCompareEmpty() {
        const defaultA = (state.account && state.account.verified_handle) || (state.activeUserInfo && state.activeUserInfo.handle) || '233zhang';
        $('compareContent').innerHTML = `
            <div class="empty-card">
                <h3>拉两个人同场比比 ELO</h3>
                <p>输入两个 Codeforces 用户名，在同一套绝对 ELO 标尺上叠加六维雷达，强弱压制和各专题分差直接看清楚。</p>
                <div class="preset-strip">
                    <button class="btn btn-glass btn-sm vs-preset-btn" data-a="jiangly" data-b="tourist" type="button">jiangly vs tourist</button>
                    <button class="btn btn-glass btn-sm vs-preset-btn" data-a="${escapeHtml(defaultA)}" data-b="jiangly" type="button">${escapeHtml(defaultA)} vs jiangly</button>
                </div>
            </div>
        `;
        $('compareContent').querySelectorAll('.vs-preset-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                $('compareHandleA').value = btn.dataset.a || '';
                $('compareHandleB').value = btn.dataset.b || '';
                fetchCompareDuel();
            });
        });
    }

    function buildCompareRadarSvg(axesA, axesB, dataA, dataB, animate = true) {
        const W = 680;
        const H = 456;
        const cx = W / 2;
        const cy = H / 2 + 12;
        const R = 122;
        const N = axesA.length;

        const allVals = [
            ...axesA.map((x) => x.theta),
            ...axesB.map((x) => x.theta),
            Number(dataA.rating) || 1200,
            Number(dataB.rating) || 1200,
        ];
        const rawMax = Math.max(...allVals);
        const rawMin = Math.min(...allVals);
        const maxElo = Math.min(4200, Math.max(1600, Math.ceil((rawMax + 80) / 200) * 200));
        const minElo = Math.max(600, Math.min(maxElo - 800, Math.floor((rawMin - 360) / 200) * 200));
        const span = Math.max(600, maxElo - minElo);

        const isLight = state.theme === 'light';
        const ringSpecs = isLight ? [
            { r: 0.24, stroke: '#b8a88a', op: 0.34, w: 1 },
            { r: 0.44, stroke: '#b09e7c', op: 0.42, w: 1 },
            { r: 0.64, stroke: '#a89268', op: 0.50, w: 1.05 },
            { r: 0.82, stroke: '#9f8554', op: 0.60, w: 1.15 },
            { r: 1.00, stroke: '#b58931', op: 0.72, w: 1.35 },
        ] : [
            { r: 0.24, stroke: '#8c8370', op: 0.30, w: 1 },
            { r: 0.44, stroke: '#a0957e', op: 0.38, w: 1 },
            { r: 0.64, stroke: '#b4a68b', op: 0.48, w: 1.05 },
            { r: 0.82, stroke: '#c7b795', op: 0.58, w: 1.15 },
            { r: 1.00, stroke: '#d8c28d', op: 0.72, w: 1.35 },
        ];

        const pt = (i, ratio) => {
            const ang = (Math.PI * 2 * i) / N - Math.PI / 2;
            return [cx + Math.cos(ang) * R * ratio, cy + Math.sin(ang) * R * ratio];
        };

        const toRatio = (theta) => Math.max(0.14, Math.min(1.02, (theta - minElo) / span));

        const ringsHtml = ringSpecs.map((s) => {
            const pts = axesA.map((_, i) => pt(i, s.r).map((v) => v.toFixed(1)).join(',')).join(' ');
            return `<polygon points="${pts}" fill="none" stroke="${s.stroke}" stroke-opacity="${s.op}" stroke-width="${s.w}"/>`;
        }).join('');

        // 在中轴上打 3 档绝对 ELO 刻度值，直观体现同尺压制
        const scaleTicks = [0.44, 0.72, 1.0].map((r) => {
            const val = Math.round((minElo + span * r) / 50) * 50;
            const y = cy - R * r + 4;
            return `<text x="${cx + 6}" y="${y.toFixed(1)}" font-size="9.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" fill="${isLight ? 'rgba(110,92,60,0.58)' : 'rgba(224,210,180,0.48)'}">${val}</text>`;
        }).join('');

        const coordsA = axesA.map((a, i) => {
            const [x, y] = pt(i, toRatio(a.theta));
            return { x, y, a };
        });
        const coordsB = axesB.map((b, i) => {
            const [x, y] = pt(i, toRatio(b.theta));
            return { x, y, b };
        });

        const polyA = coordsA.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
        const polyB = coordsB.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');

        const labelPositions = [
            { x: cx, y: 28, anchor: 'middle' },
            { x: W - 18, y: cy - 68, anchor: 'end' },
            { x: W - 18, y: cy + 62, anchor: 'end' },
            { x: cx, y: H - 34, anchor: 'middle' },
            { x: 18, y: cy + 62, anchor: 'start' },
            { x: 18, y: cy - 68, anchor: 'start' },
        ];

        let winsA = 0;
        let winsB = 0;
        const labelsHtml = axesA.map((a, i) => {
            const b = axesB[i];
            const diff = a.theta - b.theta;
            if (diff > 0) winsA++;
            else if (diff < 0) winsB++;
            const pos = labelPositions[i];
            const aWin = diff > 0;
            const bWin = diff < 0;
            const aCol = isLight ? (aWin ? '#a66e0c' : '#57534e') : (aWin ? '#f6e1a4' : '#c6bfb2');
            const bCol = isLight ? (bWin ? '#0284c7' : '#57534e') : (bWin ? '#8ee7ff' : '#c6bfb2');
            const diffStr = diff === 0 ? '持平' : (diff > 0 ? `+${diff}` : `${diff}`);
            const diffCol = isLight
                ? (diff > 0 ? '#a66e0c' : diff < 0 ? '#0284c7' : '#78716c')
                : (diff > 0 ? '#ebd289' : diff < 0 ? '#67d5f7' : '#9c9589');

            return `
                <g class="donk-axis-hit" data-vs-tag="${escapeHtml(a.tag)}"><title>${escapeHtml(a.zh)}：${escapeHtml(dataA.username)} ${a.theta} vs ${escapeHtml(dataB.username)} ${b.theta}</title>
                    <text x="${pos.x}" y="${pos.y}" text-anchor="${pos.anchor}" font-size="15.5" font-weight="700" fill="${isLight ? '#1c1917' : '#f4f1ea'}">${escapeHtml(a.zh)} <tspan font-size="11" font-weight="500" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" fill="${isLight ? '#78716c' : '#9c927d'}">${escapeHtml(a.tag)}</tspan></text>
                    <text x="${pos.x}" y="${pos.y + 22}" text-anchor="${pos.anchor}" font-size="15" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">
                        <tspan font-weight="${aWin ? '900' : '600'}" fill="${aCol}">${a.theta}</tspan>
                        <tspan font-size="11.5" fill="${isLight ? 'rgba(28,25,23,0.34)' : 'rgba(255,255,255,0.34)'}"> vs </tspan>
                        <tspan font-weight="${bWin ? '900' : '600'}" fill="${bCol}">${b.theta}</tspan>
                        <tspan font-size="11.5" font-weight="700" fill="${diffCol}"> (${diffStr})</tspan>
                    </text>
                </g>
            `;
        }).join('');

        // 面积更大的放底层，确保小多边形不会被盖住看不见
        const sumA = axesA.reduce((s, x) => s + x.theta, 0);
        const sumB = axesB.reduce((s, x) => s + x.theta, 0);
        const polyElA = `<polygon class="${animate ? 'donk-poly-anim' : ''}" points="${polyA}" fill="url(#vsGoldFill)" stroke="${isLight ? '#b88218' : '#f7e7b4'}" stroke-width="2.3" stroke-linejoin="miter" filter="url(#vsGoldGlow)"/>`;
        const polyElB = `<polygon class="${animate ? 'donk-poly-anim' : ''}" points="${polyB}" fill="url(#vsCyanFill)" stroke="${isLight ? '#0284c7' : '#7de2ff'}" stroke-width="2.3" stroke-linejoin="miter" filter="url(#vsCyanGlow)"/>`;
        const orderedPolys = sumA >= sumB ? `${polyElA}${polyElB}` : `${polyElB}${polyElA}`;

        const svgMarkup = `
            <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="1v1 ELO 对比雷达图">
                <defs>
                    <linearGradient id="vsGoldFill" x1="15%" y1="10%" x2="85%" y2="90%">
                        <stop offset="0%" stop-color="${isLight ? '#d4a02e' : '#f2dc9b'}" stop-opacity="${isLight ? '0.28' : '0.38'}"/>
                        <stop offset="100%" stop-color="${isLight ? '#b58014' : '#c29d4b'}" stop-opacity="${isLight ? '0.16' : '0.22'}"/>
                    </linearGradient>
                    <linearGradient id="vsCyanFill" x1="15%" y1="10%" x2="85%" y2="90%">
                        <stop offset="0%" stop-color="${isLight ? '#0ea5e9' : '#7de2ff'}" stop-opacity="${isLight ? '0.24' : '0.34'}"/>
                        <stop offset="100%" stop-color="${isLight ? '#0284c7' : '#2b8bb3'}" stop-opacity="${isLight ? '0.14' : '0.20'}"/>
                    </linearGradient>
                    <filter id="vsGoldGlow" x="-20%" y="-20%" width="140%" height="140%">
                        <feGaussianBlur stdDeviation="${isLight ? '1.5' : '3'}" result="blur"/>
                        <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
                    </filter>
                    <filter id="vsCyanGlow" x="-20%" y="-20%" width="140%" height="140%">
                        <feGaussianBlur stdDeviation="${isLight ? '1.5' : '3'}" result="blur"/>
                        <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
                    </filter>
                </defs>
                <text x="${cx}" y="${cy + 36}" text-anchor="middle" font-size="112" font-weight="900" fill="none" stroke="${isLight ? 'rgba(168,124,40,0.07)' : 'rgba(255,255,255,0.04)'}" stroke-width="2" font-family="ui-sans-serif,system-ui,sans-serif">VS</text>
                ${ringsHtml}
                ${scaleTicks}
                ${orderedPolys}
                ${labelsHtml}
            </svg>
        `;

        return {
            svg: svgMarkup,
            winsA,
            winsB,
            avgDiff: Math.round((sumA - sumB) / Math.max(1, N)),
            minElo,
            maxElo,
        };
    }

    async function exportComparePosterPng(dataA, dataB, radar, verdictText, diffSummary) {
        const isLight = state.theme === 'light';
        const W = 1200;
        const H = 720;
        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = W * scale;
        canvas.height = H * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);

        const bg = ctx.createLinearGradient(0, 0, W, H);
        if (isLight) {
            bg.addColorStop(0, '#fffdf9');
            bg.addColorStop(0.55, '#f7f4ec');
            bg.addColorStop(1, '#f5f7fa');
        } else {
            bg.addColorStop(0, '#0b0b0d');
            bg.addColorStop(0.55, '#121214');
            bg.addColorStop(1, '#090a0d');
        }
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        const glowL = ctx.createRadialGradient(210, 170, 10, 210, 170, 360);
        glowL.addColorStop(0, isLight ? 'rgba(202, 152, 46, 0.12)' : 'rgba(235, 210, 137, 0.16)');
        glowL.addColorStop(1, 'rgba(235, 210, 137, 0)');
        ctx.fillStyle = glowL;
        ctx.fillRect(0, 0, W, H);

        const glowR = ctx.createRadialGradient(990, 170, 10, 990, 170, 360);
        glowR.addColorStop(0, isLight ? 'rgba(2, 132, 199, 0.10)' : 'rgba(103, 213, 247, 0.15)');
        glowR.addColorStop(1, 'rgba(103, 213, 247, 0)');
        ctx.fillStyle = glowR;
        ctx.fillRect(0, 0, W, H);

        drawRoundedRect(ctx, 14, 14, W - 28, H - 28, 20);
        ctx.strokeStyle = isLight ? '#ddd3be' : 'rgba(224, 198, 132, 0.28)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        const [imgA, imgB] = await Promise.all([
            loadCanvasImage(`${BASE_PREFIX}/api/v1/cf-avatar?url=${encodeURIComponent(normalizeAvatar(dataA.avatar))}`),
            loadCanvasImage(`${BASE_PREFIX}/api/v1/cf-avatar?url=${encodeURIComponent(normalizeAvatar(dataB.avatar))}`),
        ]);

        const drawFighter = (data, img, isRight) => {
            const tier = getCfTier(data.rating);
            const avSize = 74;
            const avX = isRight ? W - 56 - avSize : 56;
            const avY = 48;
            drawRoundedRect(ctx, avX - 3, avY - 3, avSize + 6, avSize + 6, 16);
            ctx.fillStyle = isLight ? '#ffffff' : '#141416';
            ctx.fill();
            ctx.strokeStyle = isRight ? (isLight ? '#0ea5e9' : '#67d5f7') : (isLight ? '#c59b45' : '#e7cc7e');
            ctx.lineWidth = 2.2;
            ctx.stroke();

            ctx.save();
            drawRoundedRect(ctx, avX, avY, avSize, avSize, 13);
            ctx.clip();
            if (img) {
                const iw = img.naturalWidth || img.width;
                const ih = img.naturalHeight || img.height;
                const ratio = Math.max(avSize / iw, avSize / ih);
                const dw = iw * ratio;
                const dh = ih * ratio;
                ctx.drawImage(img, avX + (avSize - dw) / 2, avY + (avSize - dh) / 2, dw, dh);
            } else {
                ctx.fillStyle = isLight ? '#f3efe6' : '#1c1a17';
                ctx.fillRect(avX, avY, avSize, avSize);
            }
            ctx.restore();

            const tx = isRight ? avX - 18 : avX + avSize + 18;
            ctx.textAlign = isRight ? 'right' : 'left';
            const hText = String(data.username || '—');
            const grad = ctx.createLinearGradient(0, 52, 0, 92);
            if (isRight) {
                grad.addColorStop(0, isLight ? '#0284c7' : '#e0f7ff');
                grad.addColorStop(1, isLight ? '#0369a1' : '#4dbde2');
            } else {
                grad.addColorStop(0, isLight ? '#b88218' : '#fff5cf');
                grad.addColorStop(1, isLight ? '#8a590a' : '#c3a051');
            }
            ctx.fillStyle = grad;
            ctx.font = `900 ${hText.length > 13 ? 24 : 30}px ui-sans-serif, system-ui, sans-serif`;
            ctx.fillText(hText, tx, 82, 290);

            ctx.fillStyle = isLight ? '#645d52' : '#b4b0a8';
            ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillText(`${tier.name} ${data.rating} · AC ${Number(data.total_solved || 0).toLocaleString()}`, tx, 108);
        };

        drawFighter(dataA, imgA, false);
        drawFighter(dataB, imgB, true);

        ctx.textAlign = 'center';
        ctx.font = '900 46px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = isLight ? '#a87110' : '#f4dc95';
        ctx.fillText(String(radar.winsA), W / 2 - 34, 88);
        ctx.fillStyle = isLight ? 'rgba(28,25,23,0.24)' : 'rgba(255,255,255,0.28)';
        ctx.font = '900 30px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(':', W / 2, 84);
        ctx.fillStyle = isLight ? '#0284c7' : '#7de2ff';
        ctx.font = '900 46px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(String(radar.winsB), W / 2 + 34, 88);

        ctx.fillStyle = isLight ? '#292524' : '#efe9dc';
        ctx.font = '700 13px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(verdictText, W / 2, 114);
        ctx.fillStyle = isLight ? '#78716c' : '#9b958a';
        ctx.font = '500 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(diffSummary, W / 2, 134);

        ctx.strokeStyle = isLight ? '#e6dfd0' : 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(46, 152);
        ctx.lineTo(W - 46, 152);
        ctx.stroke();

        const fx = 66;
        const fy = 170;
        const fw = W - 132;
        const fh = 492;
        drawRoundedRect(ctx, fx, fy, fw, fh, 14);
        ctx.strokeStyle = isLight ? 'rgba(176, 134, 48, 0.34)' : 'rgba(224, 198, 132, 0.34)';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        const cleanSvg = radar.svg.replaceAll('class="donk-poly-anim"', '');
        const svgBlob = new Blob([cleanSvg], { type: 'image/svg+xml;charset=utf-8' });
        const svgUrl = URL.createObjectURL(svgBlob);
        const svgImg = await loadCanvasImage(svgUrl);
        URL.revokeObjectURL(svgUrl);
        if (svgImg) {
            const targetH = 468;
            const targetW = Math.round((680 / 456) * targetH);
            ctx.drawImage(svgImg, fx + (fw - targetW) / 2, fy + (fh - targetH) / 2, targetW, targetH);
        }

        ctx.textAlign = 'left';
        ctx.fillStyle = isLight ? '#b88218' : '#f4dc95';
        ctx.fillRect(66, H - 36, 14, 4);
        ctx.fillStyle = isLight ? '#57534e' : '#c6bfb2';
        ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(String(dataA.username || ''), 88, H - 30);

        const bLabelX = 240;
        ctx.fillStyle = isLight ? '#0284c7' : '#67d5f7';
        ctx.fillRect(bLabelX, H - 36, 14, 4);
        ctx.fillStyle = isLight ? '#57534e' : '#c6bfb2';
        ctx.fillText(String(dataB.username || ''), bLabelX + 22, H - 30);

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(184, 176, 160, 0.48)';
        ctx.font = '500 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`统一 ELO 标尺 (${radar.minElo}–${radar.maxElo}) · CF-Recommender`, W - 66, H - 30);

        return new Promise((resolve) => {
            canvas.toBlob((blob) => {
                if (!blob) { resolve(false); return; }
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                const safeA = String(dataA.username || 'a').replace(/[^A-Za-z0-9_.-]/g, '_');
                const safeB = String(dataB.username || 'b').replace(/[^A-Za-z0-9_.-]/g, '_');
                a.href = url;
                a.download = `cf-vs-${safeA}-${safeB}.png`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1500);
                resolve(true);
            }, 'image/png');
        });
    }

    function renderCompareData(cmp, animate = true) {
        const container = $('compareContent');
        const dataA = cmp.a;
        const dataB = cmp.b;
        const ratingA = Number(dataA.rating) || 1200;
        const ratingB = Number(dataB.rating) || 1200;
        const tierA = getCfTier(ratingA);
        const tierB = getCfTier(ratingB);

        const axesA = extractDonkAxes(dataA.tags || [], ratingA);
        const axesB = extractDonkAxes(dataB.tags || [], ratingB);
        const radar = buildCompareRadarSvg(axesA, axesB, dataA, dataB, animate);

        let verdictText = '平分秋色';
        let verdictCls = '';
        if (radar.winsA === 6) { verdictText = `${dataA.username} 六维零封`; verdictCls = 'a'; }
        else if (radar.winsB === 6) { verdictText = `${dataB.username} 六维零封`; verdictCls = 'b'; }
        else if (radar.winsA > radar.winsB) { verdictText = `${dataA.username} 占优`; verdictCls = 'a'; }
        else if (radar.winsB > radar.winsA) { verdictText = `${dataB.username} 占优`; verdictCls = 'b'; }
        else if (radar.avgDiff > 25) { verdictText = `${dataA.username} 均分占优`; verdictCls = 'a'; }
        else if (radar.avgDiff < -25) { verdictText = `${dataB.username} 均分占优`; verdictCls = 'b'; }

        const rDiff = ratingA - ratingB;
        const rDiffStr = rDiff === 0 ? '同分' : (rDiff > 0 ? `+${rDiff}` : `${rDiff}`);
        const avgDiffStr = radar.avgDiff === 0 ? '持平' : (radar.avgDiff > 0 ? `+${radar.avgDiff}` : `${radar.avgDiff}`);
        const diffSummary = `Rating 差 ${rDiffStr} · 六维均分差 ${avgDiffStr}`;

        // 合并两边所有专题做明细拔河表
        const mapA = new Map((dataA.tags || []).map((t) => [t.tag, t]));
        const mapB = new Map((dataB.tags || []).map((t) => [t.tag, t]));
        const allTagKeys = Array.from(new Set([...mapA.keys(), ...mapB.keys()]));
        const merged = allTagKeys.map((tag) => {
            const ta = mapA.get(tag);
            const tb = mapB.get(tag);
            const thetaA = Math.round(Number(ta ? ta.theta : Math.max(800, ratingA - 100)) || 0);
            const thetaB = Math.round(Number(tb ? tb.theta : Math.max(800, ratingB - 100)) || 0);
            return {
                tag,
                isCore: Boolean((ta && ta.is_core) || (tb && tb.is_core)),
                thetaA,
                thetaB,
                diff: thetaA - thetaB,
                acA: ta ? Number(ta.solved || 0) : 0,
                acB: tb ? Number(tb.solved || 0) : 0,
            };
        });

        const leadA = merged.filter((x) => x.diff > 0);
        const leadB = merged.filter((x) => x.diff < 0);
        let shown = merged.slice();
        if (state.compareFilter === 'core') shown = merged.filter((x) => x.isCore);
        else if (state.compareFilter === 'a') shown = leadA;
        else if (state.compareFilter === 'b') shown = leadB;
        shown.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));

        const maxAbsDiff = Math.max(120, ...merged.map((x) => Math.abs(x.diff)));
        const rowsHtml = shown.length ? shown.map((item, idx) => {
            const mag = Math.min(48, Math.max(3, (Math.abs(item.diff) / maxAbsDiff) * 48));
            const zh = TAG_ZH_MAP[item.tag] || '';
            const barHtml = item.diff > 0
                ? `<span class="vs-tug-fill a" style="left:${(50 - mag).toFixed(1)}%;width:${mag.toFixed(1)}%"></span>`
                : item.diff < 0
                    ? `<span class="vs-tug-fill b" style="left:50%;width:${mag.toFixed(1)}%"></span>`
                    : '';
            const diffTxt = item.diff === 0 ? '持平' : (item.diff > 0 ? `+${item.diff}` : `${item.diff}`);
            const diffCol = item.diff > 0 ? '#e2c26b' : item.diff < 0 ? '#38bdf8' : 'var(--ink-3)';

            return `
                <div class="vs-row" style="--i:${Math.min(idx, 12)}" data-vs-tag="${escapeHtml(item.tag)}" title="点此针对 ${escapeHtml(item.tag)} 刷题（${escapeHtml(dataA.username)} AC ${item.acA} vs ${escapeHtml(dataB.username)} AC ${item.acB}）">
                    <div class="tier-tag-cell">
                        <span class="tier-tag-name">${zh ? `${escapeHtml(zh)} <span style="color:var(--ink-3);font-weight:500;font-size:11.5px;font-family:var(--f-mono)">${escapeHtml(item.tag)}</span>` : escapeHtml(item.tag)}</span>
                    </div>
                    <div class="vs-score-cell left${item.diff > 0 ? ' win-a' : ''}">${item.thetaA}</div>
                    <div class="vs-tug-cell">
                        <div class="vs-tug-track">
                            <span class="vs-tug-mid"></span>
                            ${barHtml}
                        </div>
                    </div>
                    <div class="vs-score-cell right${item.diff < 0 ? ' win-b' : ''}">${item.thetaB}</div>
                    <div class="vs-diff-cell" style="color:${diffCol}">${diffTxt}</div>
                </div>
            `;
        }).join('') : `<div style="padding:36px;text-align:center;color:var(--ink-3);font-size:13px">当前筛选下没有专题</div>`;

        container.innerHTML = `
            <div class="donk-diag-stack">
                <div class="vs-poster">
                    <div class="vs-head-grid">
                        <div class="vs-fighter left">
                            <div class="vs-av-ring gold"><img src="${escapeHtml(proxyAvatarUrl(dataA.avatar))}" alt="${escapeHtml(dataA.username)}"></div>
                            <div class="vs-f-info">
                                <div class="vs-f-handle gold">${escapeHtml(dataA.username)}</div>
                                <div class="vs-f-meta">
                                    <span class="vs-f-pill" style="color:${tierA.color};border:1px solid ${tierA.color}">${tierA.name} · ${ratingA}</span>
                                    <span>AC ${Number(dataA.total_solved || 0).toLocaleString()}</span>
                                </div>
                            </div>
                        </div>

                        <div class="vs-center-score">
                            <div class="vs-score-nums">
                                <span class="sa">${radar.winsA}</span>
                                <span class="sep">:</span>
                                <span class="sb">${radar.winsB}</span>
                            </div>
                            <span class="vs-verdict-pill ${verdictCls}">${escapeHtml(verdictText)}</span>
                            <div class="vs-diff-sub">${escapeHtml(diffSummary)}</div>
                        </div>

                        <div class="vs-fighter right">
                            <div class="vs-av-ring cyan"><img src="${escapeHtml(proxyAvatarUrl(dataB.avatar))}" alt="${escapeHtml(dataB.username)}"></div>
                            <div class="vs-f-info">
                                <div class="vs-f-handle cyan">${escapeHtml(dataB.username)}</div>
                                <div class="vs-f-meta">
                                    <span class="vs-f-pill" style="color:${tierB.color};border:1px solid ${tierB.color}">${tierB.name} · ${ratingB}</span>
                                    <span>AC ${Number(dataB.total_solved || 0).toLocaleString()}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="vs-radar-stage">
                        <div class="vs-radar-frame">
                            ${radar.svg}
                        </div>
                        <div class="vs-footer-bar">
                            <div class="vs-legend">
                                <span class="vs-legend-item"><span class="vs-legend-swatch gold"></span>${escapeHtml(dataA.username)}</span>
                                <span class="vs-legend-item"><span class="vs-legend-swatch cyan"></span>${escapeHtml(dataB.username)}</span>
                                <span class="num" style="color:#8f897e">统一 ELO 标尺 ${radar.minElo}–${radar.maxElo}</span>
                            </div>
                            <div class="donk-share-bar" style="margin-top:0">
                                <button class="donk-share-btn primary" id="btnExportVsPng" type="button">
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                                    <span>保存对比图</span>
                                </button>
                                <button class="donk-share-btn" id="btnCopyVsLink" type="button">
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/></svg>
                                    <span>复制踩头链接</span>
                                </button>
                                <button class="donk-share-btn" id="btnDuelFromCompare" type="button">
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                                    <span>约战一局</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="tier-table-card">
                    <div class="tier-table-head">
                        <div>
                            <div class="tier-table-title">各专题 ELO 分差明细</div>
                            <div class="tier-table-sub">向左金色表示 ${escapeHtml(dataA.username)} 领先，向右冰蓝表示 ${escapeHtml(dataB.username)} 领先，点任意一行直接刷对应专题</div>
                        </div>
                        <div class="seg-track" id="vsFilterSeg">
                            <button class="seg-opt${state.compareFilter === 'core' ? ' active' : ''}" data-vf="core" type="button">核心专题</button>
                            <button class="seg-opt${state.compareFilter === 'a' ? ' active' : ''}" data-vf="a" type="button">${escapeHtml(dataA.username)} 领先 (${leadA.length})</button>
                            <button class="seg-opt${state.compareFilter === 'b' ? ' active' : ''}" data-vf="b" type="button">${escapeHtml(dataB.username)} 领先 (${leadB.length})</button>
                            <button class="seg-opt${state.compareFilter === 'all' ? ' active' : ''}" data-vf="all" type="button">全部 (${merged.length})</button>
                        </div>
                    </div>
                    <div class="vs-table-cols">
                        <span>专题</span>
                        <span style="text-align:right;color:#e2c26b">${escapeHtml(dataA.username)}</span>
                        <span style="text-align:center">ELO 差值对比</span>
                        <span style="text-align:left;color:#38bdf8">${escapeHtml(dataB.username)}</span>
                        <span style="text-align:right">分差</span>
                    </div>
                    <div>${rowsHtml}</div>
                </div>
            </div>
        `;

        syncSegSlider($('vsFilterSeg'));

        const expBtn = $('btnExportVsPng');
        if (expBtn) {
            expBtn.addEventListener('click', async () => {
                expBtn.disabled = true;
                const sp = expBtn.querySelector('span');
                if (sp) sp.textContent = '生成中...';
                try {
                    const ok = await exportComparePosterPng(dataA, dataB, radar, verdictText, diffSummary);
                    showToast(ok ? '对比战绩图已保存' : '生成图片失败，请重试', ok ? 'success' : 'error');
                } catch (_) {
                    showToast('生成图片失败，请重试', 'error');
                }
                expBtn.disabled = false;
                if (sp) sp.textContent = '保存对比图';
            });
        }

        const copyBtn = $('btnCopyVsLink');
        if (copyBtn) {
            copyBtn.addEventListener('click', () => {
                const url = `${window.location.origin}${BASE_PREFIX}/?compare=${encodeURIComponent(dataA.username)},${encodeURIComponent(dataB.username)}`;
                copyText(url, '踩头链接已复制，丢群里点开就能看');
            });
        }

        const duelFromCmpBtn = $('btnDuelFromCompare');
        if (duelFromCmpBtn) {
            duelFromCmpBtn.addEventListener('click', () => {
                const myH = ((state.account && state.account.verified_handle) || '').toLowerCase();
                const opp = (myH && dataB.username.toLowerCase() === myH) ? dataA.username : dataB.username;
                openCreateDuelModal(opp);
            });
        }

        container.querySelectorAll('#vsFilterSeg .seg-opt').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.compareFilter = btn.dataset.vf;
                renderCompareData(cmp, false);
            });
        });

        container.querySelectorAll('[data-vs-tag]').forEach((el) => {
            el.addEventListener('click', () => {
                const tag = el.dataset.vsTag;
                if (!tag) return;
                state.selectedTags.clear();
                state.selectedTags.add(tag);
                if (!POPULAR_TAGS.includes(tag)) POPULAR_TAGS.push(tag);
                state.tagsDrawerOpen = true;
                $('tagsDrawer').classList.add('open');
                renderTagChips();
                $('personalHandleInput').value = dataA.username || state.handleInput || '';
                switchTab('personal');
                fetchPersonalOrUpsolve();
            });
        });
    }

    async function fetchCompareDuel() {
        const handleA = ($('compareHandleA').value || '').trim();
        const handleB = ($('compareHandleB').value || '').trim();
        if (!handleA || !handleB) {
            showToast('请填好两位选手的 CF 用户名', 'error');
            return;
        }
        if (handleA.toLowerCase() === handleB.toLowerCase()) {
            showToast('自己跟自己比没意思，换个对手试试', 'info');
            return;
        }
        const btn = $('btnFetchCompare');
        btn.disabled = true;
        renderSkeleton($('compareContent'), 5);

        const [resA, resB] = await Promise.all([
            fetchSingleProfileBundle(handleA),
            fetchSingleProfileBundle(handleB),
        ]);
        btn.disabled = false;

        if (!resA.ok || !resB.ok) {
            const bad = !resA.ok ? resA : resB;
            const msg = bad.reason === 'not_found'
                ? `未找到 Codeforces 用户「${escapeHtml(bad.handle)}」`
                : `拉取「${escapeHtml(bad.handle)}」的数据失败，请稍后重试`;
            $('compareContent').innerHTML = `<div class="empty-card"><h3>无法生成对比</h3><p>${msg}</p></div>`;
            showToast(bad.reason === 'not_found' ? `未找到 CF 用户 ${bad.handle}` : '获取对比数据失败，请重试', 'error');
            return;
        }

        $('compareHandleA').value = resA.profile.username;
        $('compareHandleB').value = resB.profile.username;
        state.compareData = { a: resA.profile, b: resB.profile };
        state.compareFilter = 'core';
        saveSessionState();
        renderCompareData(state.compareData, true);
    }

    // ==================== 站内消息铃铛 & 集训队 / 组织（QQ 群权限 + 4 大榜 + 日报） ====================
    const ROLE_ZH = { owner: '创建者', admin: '管理员', member: '成员', none: '访客' };
    const ORG_TAG_LIST = [
        'dp', 'greedy', 'graphs', 'trees', 'data structures',
        'binary search', 'math', 'constructive algorithms',
        'number theory', 'strings', 'implementation', 'sortings',
    ];

    function formatShortTime(ms) {
        if (!ms) return '尚未刷新';
        const diff = Math.max(0, Math.floor((Date.now() - Number(ms)) / 1000));
        if (diff < 60) return '刚刚';
        if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
        if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
        return new Date(Number(ms)).toLocaleDateString('zh-CN');
    }

    function renderInboxBadges() {
        const unread = Number(state.inbox && state.inbox.unread_count) || 0;
        const pendingCnt = (state.inbox && Array.isArray(state.inbox.pending_invites)) ? state.inbox.pending_invites.length : 0;
        const pendingDuels = (state.inbox && Array.isArray(state.inbox.pending_duels)) ? state.inbox.pending_duels.length : 0;
        const bellBadge = $('inboxUnreadBadge');
        if (bellBadge) {
            bellBadge.hidden = unread <= 0;
            bellBadge.textContent = unread > 9 ? '9+' : String(unread);
        }
        const navBadge = $('navOrgInviteBadge');
        if (navBadge) {
            navBadge.hidden = pendingCnt <= 0;
            navBadge.textContent = String(pendingCnt);
        }
        const duelBadge = $('navDuelBadge');
        if (duelBadge) {
            duelBadge.hidden = pendingDuels <= 0;
            duelBadge.textContent = String(pendingDuels);
        }
    }

    async function loadInbox() {
        if (!state.token || !state.account || !state.account.is_verified) return;
        const res = await apiCloud('GET', '/inbox');
        if (res.ok && res.data) {
            state.inbox = res.data;
            renderInboxBadges();
            if ($('inboxModal') && !$('inboxModal').hidden) renderInboxModalBody();
            if (state.tab === 'orgs' && !state.activeOrg && !state.orgsLoading) renderOrgsView();
        }
    }

    function renderInboxModalBody() {
        const body = $('inboxModalBody');
        if (!body) return;
        const invites = (state.inbox && state.inbox.pending_invites) || [];
        const pendingDuels = (state.inbox && state.inbox.pending_duels) || [];
        const notices = (state.inbox && state.inbox.notifications) || [];

        const duelInvHtml = pendingDuels.length ? `
            <div>
                <div class="inbox-section-label">⚔️ 待应战的好友对战（${pendingDuels.length}）</div>
                <div class="inbox-list">${pendingDuels.map((d) => `
                    <div class="inbox-item invite">
                        <div class="inbox-item-top">
                            <div>
                                <div class="inbox-item-title"><strong>${escapeHtml(d.creator_handle)}</strong> 向你发起 1v1 竞速对战</div>
                                <div class="inbox-item-sub">${d.problem_count} 题 · ${d.duration_min} 分钟 · 难度 ${d.rating_min}-${d.rating_max}${d.tag_filter ? ` · ${escapeHtml(d.tag_filter)}` : ''} · ${formatShortTime(d.created_at)}</div>
                            </div>
                        </div>
                        <div class="inbox-item-acts">
                            <button class="btn btn-glass btn-xs btn-duel-inv-decline" data-code="${escapeHtml(d.code)}" type="button">婉拒</button>
                            <button class="btn btn-primary btn-xs btn-duel-inv-accept" data-code="${escapeHtml(d.code)}" type="button">立即应战</button>
                        </div>
                    </div>
                `).join('')}</div>
            </div>
        ` : '';

        const invHtml = invites.length ? invites.map((inv) => `
            <div class="inbox-item invite">
                <div class="inbox-item-top">
                    <div>
                        <div class="inbox-item-title"><strong>${escapeHtml(inv.inviter_handle)}</strong> 邀请你加入「${escapeHtml(inv.org_name)}」</div>
                        <div class="inbox-item-sub">组织码 ${escapeHtml(inv.org_code)} · 当前 ${inv.member_count} 人 · ${formatShortTime(inv.created_at)}</div>
                    </div>
                </div>
                <div class="inbox-item-acts">
                    <button class="btn btn-glass btn-xs btn-inv-respond" data-inv-id="${escapeHtml(inv.id)}" data-act="decline" type="button">拒绝</button>
                    <button class="btn btn-primary btn-xs btn-inv-respond" data-inv-id="${escapeHtml(inv.id)}" data-act="accept" type="button">同意加入</button>
                </div>
            </div>
        `).join('') : `<div style="font-size:12.5px;color:var(--ink-3);padding:8px 2px">暂无待处理的组织邀请</div>`;

        const ntfHtml = notices.length ? notices.map((n) => {
            const duelCode = n.meta && n.meta.duel_code ? String(n.meta.duel_code) : '';
            return `
                <div class="inbox-item${duelCode ? ' clickable' : ''}" ${duelCode ? `data-open-duel="${escapeHtml(duelCode)}" style="cursor:pointer"` : ''}>
                    <div class="inbox-item-top">
                        <div>
                            <div class="inbox-item-title">${escapeHtml(n.title)}</div>
                            ${n.body ? `<div class="inbox-item-sub">${escapeHtml(n.body)}</div>` : ''}
                        </div>
                        <span class="inbox-item-sub num" style="flex-shrink:0">${formatShortTime(n.created_at)}</span>
                    </div>
                </div>
            `;
        }).join('') : `<div style="font-size:12.5px;color:var(--ink-3);padding:8px 2px">暂无历史通知</div>`;

        body.innerHTML = `
            ${duelInvHtml}
            <div>
                <div class="inbox-section-label">待处理的组织邀请（${invites.length}）</div>
                <div class="inbox-list">${invHtml}</div>
            </div>
            <div>
                <div class="inbox-section-label">最近通知</div>
                <div class="inbox-list">${ntfHtml}</div>
            </div>
        `;

        body.querySelectorAll('.btn-duel-inv-accept').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const code = btn.dataset.code;
                btn.disabled = true;
                btn.textContent = '抽题开赛中...';
                const ok = await acceptActiveDuel(code);
                if (ok) closeInboxModal();
                else {
                    btn.disabled = false;
                    btn.textContent = '立即应战';
                }
            });
        });
        body.querySelectorAll('.btn-duel-inv-decline').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const code = btn.dataset.code;
                btn.disabled = true;
                await declineDuelInvite(code);
                await loadInbox();
            });
        });
        body.querySelectorAll('[data-open-duel]').forEach((el) => {
            el.addEventListener('click', () => {
                const code = el.dataset.openDuel;
                if (!code) return;
                closeInboxModal();
                switchTab('duel');
                openDuelRoom(code);
            });
        });

        body.querySelectorAll('.btn-inv-respond').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const invId = btn.dataset.invId;
                const action = btn.dataset.act;
                btn.disabled = true;
                const res = await apiCloud('POST', `/invitations/${encodeURIComponent(invId)}/respond`, { action });
                if (!res.ok || !res.data || !res.data.ok) {
                    btn.disabled = false;
                    showToast((res.data && res.data.detail) || '操作失败', 'error');
                    return;
                }
                await loadInbox();
                if (action === 'accept' && res.data.org_code) {
                    closeInboxModal();
                    showToast(`已加入「${res.data.org_name || res.data.org_code}」`, 'success');
                    switchTab('orgs');
                    openOrgDetail(res.data.org_code);
                } else {
                    showToast('已拒绝该邀请', 'info');
                }
            });
        });
    }

    async function openInboxModal() {
        $('inboxModal').hidden = false;
        renderInboxModalBody();
        await loadInbox();
        await apiCloud('POST', '/inbox/read', {});
        if (state.inbox) {
            state.inbox.notifications = (state.inbox.notifications || []).map((n) => ({ ...n, is_read: true }));
            state.inbox.unread_count = (state.inbox.pending_invites || []).length + (state.inbox.pending_duels || []).length;
            renderInboxBadges();
        }
    }

    function closeInboxModal() {
        $('inboxModal').hidden = true;
    }

    function openCreateOrgModal() {
        if (!state.account || !state.account.is_verified) {
            showToast('请先绑定 CF 账号再创建组织', 'info');
            openAuthModal(true);
            return;
        }
        $('createOrgModal').hidden = false;
        $('createOrgErr').hidden = true;
        $('createOrgNameInput').focus();
    }

    function closeCreateOrgModal() {
        $('createOrgModal').hidden = true;
    }

    async function submitCreateOrg() {
        const name = ($('createOrgNameInput').value || '').trim();
        const desc = ($('createOrgDescInput').value || '').trim();
        const isPublic = $('createOrgPublicCheck').checked;
        const errEl = $('createOrgErr');
        errEl.hidden = true;
        if (name.length < 2) {
            errEl.textContent = '组织名称至少 2 个字';
            errEl.hidden = false;
            return;
        }
        const btn = $('btnSubmitCreateOrg');
        btn.disabled = true;
        btn.textContent = '创建中...';
        const res = await apiCloud('POST', '/orgs', { name, description: desc, is_public: isPublic });
        btn.disabled = false;
        btn.textContent = '立即创建';
        if (!res.ok || !res.data || !res.data.ok) {
            errEl.textContent = (res.data && res.data.detail) || '创建失败，请重试';
            errEl.hidden = false;
            return;
        }
        $('createOrgNameInput').value = '';
        $('createOrgDescInput').value = '';
        closeCreateOrgModal();
        showToast(`已创建组织「${res.data.org.name}」`, 'success');
        await openOrgDetail(res.data.org.code, '', true);
    }

    async function loadMyOrgs() {
        state.activeOrg = null;
        const root = $('orgsRoot');
        if (!state.account || !state.account.is_verified) {
            // 页面刚刷新、本地已有 token 但 /auth/me 尚未返回时先展示骨架屏，避免误闪「先绑定 CF 账号」
            if (!state.authHydrated && state.token) {
                renderSkeleton(root, 3);
                return;
            }
            state.myOrgs = [];
            renderOrgsView();
            return;
        }
        state.orgsLoading = true;
        renderSkeleton(root, 3);
        const res = await apiCloud('GET', '/orgs');
        state.orgsLoading = false;
        state.myOrgs = (res.ok && res.data && Array.isArray(res.data.orgs)) ? res.data.orgs : [];
        renderOrgsView();
    }

    async function openOrgDetail(idOrCode, inviteToken = '', autoRefreshIfEmpty = false) {
        const clean = String(idOrCode || '').trim();
        if (!clean) return;
        const root = $('orgsRoot');
        renderSkeleton(root, 4);
        const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : '';
        const res = await apiCloud('GET', `/orgs/${encodeURIComponent(clean)}${qs}`, null, Boolean(state.token));
        if (!res.ok || !res.data || !res.data.org) {
            state.activeOrg = null;
            root.innerHTML = `<div class="empty-card"><h3>无法打开组织</h3><p>${escapeHtml((res.data && res.data.detail) || '组织不存在或需要邀请链接')}</p><div class="preset-strip"><button class="btn btn-glass btn-sm" id="btnBackOrgHubErr" type="button">返回组织列表</button></div></div>`;
            const bb = $('btnBackOrgHubErr');
            if (bb) bb.addEventListener('click', () => loadMyOrgs());
            return;
        }
        state.activeOrg = { ...res.data, _inviteTokenFromUrl: inviteToken || '' };
        renderOrgsView();

        const cachedHandles = new Set(
            ((res.data.stats && Array.isArray(res.data.stats.members)) ? res.data.stats.members : [])
                .map((m) => String(m.handle || '').toLowerCase())
        );
        const hasMissingMember = Array.isArray(res.data.members) && res.data.members.some(
            (m) => !cachedHandles.has(String(m.cf_handle || '').toLowerCase())
        );
        if ((autoRefreshIfEmpty || hasMissingMember) && res.data.members && res.data.members.length > 0) {
            await refreshActiveOrgStats(true);
        }
    }

    async function joinOrgByInviteLink(code, inviteToken) {
        if (!state.account || !state.account.is_verified) {
            state.orgPendingInviteCode = code;
            state.orgPendingInviteToken = inviteToken;
            showToast('请先完成 CF 账号认证，验证后将自动加入组织', 'info');
            openAuthModal(true);
            return;
        }
        const res = await apiCloud('POST', `/orgs/${encodeURIComponent(code)}/join-by-link`, { invite_token: inviteToken });
        if (!res.ok || !res.data || !res.data.ok) {
            showToast((res.data && res.data.detail) || '加入组织失败', 'error');
            return;
        }
        showToast(res.data.already_member ? '你已经是该组织成员' : `已加入「${res.data.org_name}」`, 'success');
        await loadInbox();
        await openOrgDetail(res.data.org_code, '', true);
    }

    async function refreshActiveOrgStats(silent = false) {
        if (!state.activeOrg || !state.activeOrg.org) return;
        const org = state.activeOrg.org;
        const btn = $('btnRefreshOrgStats');
        if (btn) { btn.disabled = true; btn.textContent = '刷新中...'; }
        const res = await apiCloud('POST', `/orgs/${encodeURIComponent(org.id)}/refresh`, {}, Boolean(state.token));
        if (btn) { btn.disabled = false; btn.textContent = '刷新战况'; }
        if (!res.ok || !res.data || !res.data.ok) {
            if (!silent) showToast((res.data && res.data.detail) || '刷新失败，请稍后重试', 'error');
            return;
        }
        state.activeOrg.stats = res.data.stats;
        state.activeOrg.refreshed_at = res.data.refreshed_at;
        renderOrgsView();
        if (!silent) {
            showToast(res.data.cached ? `数据刚刚刷新过（${res.data.cooldown_left || 30}s 后可再刷）` : '全队战况已更新', res.data.cached ? 'info' : 'success');
        }
    }

    function getOrgMemberStatsList() {
        const detail = state.activeOrg;
        if (!detail) return [];
        const rawMembers = Array.isArray(detail.members) ? detail.members : [];
        const statList = (detail.stats && Array.isArray(detail.stats.members)) ? detail.stats.members : [];
        const statMap = new Map(statList.map((s) => [String(s.handle || '').toLowerCase(), s]));
        return rawMembers.map((m) => {
            const key = String(m.cf_handle || '').toLowerCase();
            const hasStat = statMap.has(key);
            const s = statMap.get(key) || {};
            return {
                account_id: m.account_id,
                handle: m.cf_handle,
                role: m.role,
                synced: hasStat,
                rating: Number(s.rating) || 0,
                maxRating: Number(s.maxRating) || 0,
                avatar: s.avatar || '',
                total_solved: Number(s.total_solved) || 0,
                participated_contests: Number(s.participated_contests) || 0,
                w1: s.w1 || { count: 0, quality: 0, avg_rating: 0, hardest: null },
                w7: s.w7 || { count: 0, quality: 0, avg_rating: 0, hardest: null },
                w30: s.w30 || { count: 0, quality: 0, avg_rating: 0, hardest: null },
                tag_thetas: s.tag_thetas || {},
            };
        });
    }

    function renderOrgsView() {
        const root = $('orgsRoot');
        if (!root) return;

        if (!state.activeOrg) {
            const isVer = Boolean(state.account && state.account.is_verified);
            const pendingInvs = (state.inbox && state.inbox.pending_invites) || [];
            const invBanner = pendingInvs.length ? `
                <div class="org-invite-join-bar" style="margin-bottom:16px">
                    <div>
                        <strong style="color:#f4d373">你有 ${pendingInvs.length} 条待处理的组织邀请</strong>
                        <span style="margin-left:8px;font-size:12.5px;color:var(--ink-2)">来自 ${escapeHtml(pendingInvs.map((x) => x.org_name).join('、'))}</span>
                    </div>
                    <button class="btn btn-primary btn-xs" id="btnOpenInboxFromOrg" type="button">立即查看</button>
                </div>
            ` : '';

            if (!isVer) {
                root.innerHTML = `
                    <div class="empty-card">
                        <h3>先绑定 CF 账号，再创建或加入集训队</h3>
                        <p>绑定后即可作为创建者建群、发链接或直接按 CF 用户名邀人，并在顶栏消息铃铛接收组织邀请。已有公开组织码也可在右上角直接查看。</p>
                        <div class="preset-strip">
                            <button class="btn btn-primary btn-sm" id="btnBindFromOrgs" type="button">绑定 CF 账号</button>
                        </div>
                    </div>
                `;
                const b = $('btnBindFromOrgs');
                if (b) b.addEventListener('click', () => openAuthModal(true));
                return;
            }

            if (!state.myOrgs.length) {
                root.innerHTML = `${invBanner}
                    <div class="empty-card">
                        <h3>还没有加入任何集训队</h3>
                        <p>点右上角「创建组织」拉起你们的集训队，或者输入队友发来的 6 位组织码直接围观。</p>
                        <div class="preset-strip">
                            <button class="btn btn-primary btn-sm" id="btnEmptyCreateOrg" type="button">创建我的第一个组织</button>
                        </div>
                    </div>
                `;
                const c = $('btnEmptyCreateOrg');
                if (c) c.addEventListener('click', openCreateOrgModal);
                const ob = $('btnOpenInboxFromOrg');
                if (ob) ob.addEventListener('click', openInboxModal);
                return;
            }

            root.innerHTML = `${invBanner}
                <div class="org-hub-grid">
                    ${state.myOrgs.map((o) => `
                        <div class="org-card" data-open-org="${escapeHtml(o.code)}">
                            <div class="org-card-top">
                                <span class="org-card-name">${escapeHtml(o.name)}</span>
                                <span class="role-pill ${escapeHtml(o.my_role)}">${ROLE_ZH[o.my_role] || '成员'}</span>
                            </div>
                            <div class="org-card-desc">${escapeHtml(o.description || '暂无简介')}</div>
                            <div class="org-card-foot">
                                <span class="num">${escapeHtml(o.code)} · ${o.member_count} 人 · ${o.is_public ? '公开' : '私密'}</span>
                                <span>更新：${formatShortTime(o.refreshed_at)}</span>
                            </div>
                        </div>
                    `).join('')}
                </div>
            `;
            root.querySelectorAll('[data-open-org]').forEach((card) => {
                card.addEventListener('click', () => openOrgDetail(card.dataset.openOrg));
            });
            const ob = $('btnOpenInboxFromOrg');
            if (ob) ob.addEventListener('click', openInboxModal);
            return;
        }

        // ---- 组织详情视图 ----
        const detail = state.activeOrg;
        const org = detail.org;
        const myRole = org.my_role || 'none';
        const members = getOrgMemberStatsList();
        const myHandle = (state.account && state.account.verified_handle) || '';

        const joinBannerHtml = (myRole === 'none' && org.invite_valid && detail._inviteTokenFromUrl) ? `
            <div class="org-invite-join-bar">
                <div>
                    <strong style="color:#f4d373">你受邀加入「${escapeHtml(org.name)}」</strong>
                    <span style="margin-left:8px;font-size:12.5px;color:var(--ink-2)">同意加入后即可参与队内 4 大排行榜与日报统计</span>
                </div>
                <button class="btn btn-primary btn-sm" id="btnAcceptLinkJoin" type="button">同意加入该组织</button>
            </div>
        ` : '';

        let bodyHtml = '';
        if (state.orgSubTab === 'members') {
            const canManage = myRole === 'owner' || myRole === 'admin';
            const inviteUrl = org.invite_token
                ? `${window.location.origin}${BASE_PREFIX}/?org=${encodeURIComponent(org.code)}&invite=${encodeURIComponent(org.invite_token)}`
                : '';
            const pendingList = Array.isArray(detail.pending_invites) ? detail.pending_invites : [];

            const leftPanel = canManage ? `
                <div class="org-panel">
                    <h3>邀请新成员</h3>
                    <div style="font-size:12px;color:var(--ink-3)">直接输 CF 用户名发站内消息（对方上线/绑定后铃铛立刻收到，点同意即进队）：</div>
                    <div style="display:flex;gap:8px;">
                        <input id="orgInviteHandlesInput" type="text" class="sleek-input" style="flex:1" placeholder="CF 用户名（逗号或空格分隔）" autocomplete="off">
                        <button class="btn btn-primary btn-sm" id="btnSendOrgInvites" type="button">发送邀请</button>
                    </div>
                    <div style="border-top:1px solid var(--line);padding-top:10px;font-size:12px;color:var(--ink-3)">或者发邀请链接到 QQ 群，队友点开同意即可加入：</div>
                    <div style="display:flex;gap:8px;align-items:center;">
                        <input type="text" class="sleek-input num" style="flex:1;font-size:11.5px" value="${escapeHtml(inviteUrl)}" readonly>
                        <button class="btn btn-glass btn-xs" id="btnCopyOrgInviteLink" type="button">复制链接</button>
                        ${myRole === 'owner' ? '<button class="btn btn-glass btn-xs" id="btnRotateOrgInvite" type="button" title="重置后旧邀请链接失效">重置</button>' : ''}
                    </div>
                    ${pendingList.length ? `
                        <div style="border-top:1px solid var(--line);padding-top:10px;">
                            <div class="inbox-section-label">等待对方同意（${pendingList.length}）</div>
                            <div style="display:flex;flex-direction:column;gap:6px;">
                                ${pendingList.map((p) => `
                                    <div class="org-member-line">
                                        <span style="font-size:12.5px"><strong>${escapeHtml(p.target_handle)}</strong> <span style="color:var(--ink-3)">· 由 ${escapeHtml(p.inviter_handle)} 邀请</span></span>
                                        <button class="btn btn-glass btn-xs btn-cancel-inv" data-inv-id="${escapeHtml(p.id)}" type="button">撤销</button>
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                    ` : ''}
                    ${myRole === 'owner' ? `
                        <div style="border-top:1px solid var(--line);padding-top:12px;display:flex;flex-direction:column;gap:8px;">
                            <div class="inbox-section-label">创建者管理</div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                                <button class="btn btn-glass btn-xs" id="btnToggleOrgPublic" type="button">切换为${org.is_public ? '私密组织' : '公开榜'}</button>
                                <button class="btn btn-danger btn-xs" id="btnDissolveOrg" type="button">解散组织</button>
                            </div>
                        </div>
                    ` : ''}
                </div>
            ` : `
                <div class="org-panel">
                    <h3>组织信息</h3>
                    <div style="font-size:13px;color:var(--ink-2);line-height:1.65">
                        组织码：<strong class="num">${escapeHtml(org.code)}</strong><br>
                        当前身份：<strong>${ROLE_ZH[myRole] || '访客'}</strong><br>
                        ${escapeHtml(org.description || '暂无组织公告')}
                    </div>
                    ${myRole !== 'none' && myRole !== 'owner' ? `
                        <div><button class="btn btn-danger btn-xs" id="btnLeaveOrg" type="button">退出组织</button></div>
                    ` : ''}
                </div>
            `;

            const rightPanel = `
                <div class="org-panel">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                        <h3>组织成员（${members.length} 人）</h3>
                        ${myRole === 'admin' ? '<button class="btn btn-danger btn-xs" id="btnLeaveOrg" type="button">退出组织</button>' : ''}
                    </div>
                    <div style="display:flex;flex-direction:column;gap:7px;">
                        ${members.map((m) => {
                            const isSelf = state.account && m.account_id === state.account.account_id;
                            const canSetAdmin = myRole === 'owner' && m.role !== 'owner';
                            const canKick = (myRole === 'owner' && m.role !== 'owner') || (myRole === 'admin' && m.role === 'member');
                            return `
                                <div class="org-member-line">
                                    <div class="org-user-cell">
                                        <img src="${escapeHtml(proxyAvatarUrl(m.avatar))}" alt="">
                                        <div class="org-user-meta">
                                            <div class="org-user-name">
                                                ${formatCfHandleHtml(m.handle, m.rating)}
                                                <span class="role-pill ${escapeHtml(m.role)}">${ROLE_ZH[m.role] || '成员'}</span>
                                                ${isSelf ? '<span style="font-size:11px;color:var(--ink-3)">(我)</span>' : ''}
                                            </div>
                                            <div class="org-user-sub">Rating ${m.rating || '—'} · AC ${m.total_solved}</div>
                                        </div>
                                    </div>
                                    <div class="org-member-acts">
                                        ${canSetAdmin ? `<button class="btn btn-glass btn-xs btn-role-toggle" data-acc="${escapeHtml(m.account_id)}" data-role="${m.role === 'admin' ? 'member' : 'admin'}" type="button">${m.role === 'admin' ? '撤管理员' : '设管理员'}</button>` : ''}
                                        ${canSetAdmin ? `<button class="btn btn-glass btn-xs btn-transfer-owner" data-acc="${escapeHtml(m.account_id)}" data-handle="${escapeHtml(m.handle)}" type="button">转让群主</button>` : ''}
                                        ${canKick ? `<button class="btn btn-danger btn-xs btn-kick-member" data-acc="${escapeHtml(m.account_id)}" data-handle="${escapeHtml(m.handle)}" type="button">移出</button>` : ''}
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
            bodyHtml = `<div class="org-manage-grid">${leftPanel}${rightPanel}</div>`;
        } else {
            let subControlsHtml = '';
            let col3 = '当前 Rating';
            let col4 = '历史最高';
            let col5 = '累计 AC';
            let sorted = members.slice();

            if (state.orgSubTab === 'rating') {
                sorted.sort((a, b) => (b.rating - a.rating) || (b.maxRating - a.maxRating));
            } else if (state.orgSubTab === 'tag') {
                const tag = state.orgSelectedTag || 'dp';
                col3 = `${TAG_ZH_MAP[tag] || tag} 估算分`;
                col4 = '当前 Rating';
                col5 = '相对自身';
                subControlsHtml = `
                    <div class="org-tag-pills">
                        ${ORG_TAG_LIST.map((t) => `<button class="org-tag-btn${t === tag ? ' active' : ''}" data-org-tag="${escapeHtml(t)}" type="button">${escapeHtml(TAG_ZH_MAP[t] || t)} <span style="opacity:0.7;font-family:var(--f-mono);font-size:11px">${escapeHtml(t)}</span></button>`).join('')}
                    </div>
                `;
                sorted.sort((a, b) => (Number(b.tag_thetas[tag]) || 0) - (Number(a.tag_thetas[tag]) || 0));
            } else if (state.orgSubTab === 'volume') {
                const wk = state.orgVolWindow === '1d' ? 'w1' : state.orgVolWindow === '30d' ? 'w30' : 'w7';
                const wLabel = state.orgVolWindow === '1d' ? '今日' : state.orgVolWindow === '30d' ? '近 30 天' : '近 7 天';
                col3 = `${wLabel}新增 AC`;
                col4 = `${wLabel}均分`;
                col5 = `${wLabel}最难题`;
                subControlsHtml = `
                    <div class="org-tag-pills">
                        <button class="org-tag-btn${state.orgVolWindow === '1d' ? ' active' : ''}" data-vol-w="1d" type="button">今日 (24h)</button>
                        <button class="org-tag-btn${state.orgVolWindow === '7d' ? ' active' : ''}" data-vol-w="7d" type="button">近 7 天</button>
                        <button class="org-tag-btn${state.orgVolWindow === '30d' ? ' active' : ''}" data-vol-w="30d" type="button">近 30 天</button>
                    </div>
                `;
                sorted.sort((a, b) => ((b[wk].count || 0) - (a[wk].count || 0)) || ((b[wk].quality || 0) - (a[wk].quality || 0)));
            } else if (state.orgSubTab === 'quality') {
                const wk = state.orgQualWindow === '30d' ? 'w30' : 'w7';
                const wLabel = state.orgQualWindow === '30d' ? '近 30 天' : '近 7 天';
                col3 = `${wLabel}含金量分`;
                col4 = '均分 · 题数';
                col5 = '最高难度 AC';
                subControlsHtml = `
                    <div class="org-tag-pills" style="justify-content:space-between;align-items:center;">
                        <div style="display:flex;gap:6px;">
                            <button class="org-tag-btn${state.orgQualWindow === '7d' ? ' active' : ''}" data-qual-w="7d" type="button">近 7 天</button>
                            <button class="org-tag-btn${state.orgQualWindow === '30d' ? ' active' : ''}" data-qual-w="30d" type="button">近 30 天</button>
                        </div>
                        <span style="font-size:11.5px;color:var(--ink-3)">按「绝对难度 × 相对自身挑战度」加权，水题权重极低</span>
                    </div>
                `;
                sorted.sort((a, b) => ((b[wk].quality || 0) - (a[wk].quality || 0)) || ((b[wk].avg_rating || 0) - (a[wk].avg_rating || 0)));
            }

            const rowsHtml = sorted.map((m, idx) => {
                const rankCls = idx === 0 ? 'r1' : idx === 1 ? 'r2' : idx === 2 ? 'r3' : '';
                let c3Html = '';
                let c4Html = '';
                let c5Html = '';
                if (!m.synced) {
                    c3Html = `<div class="org-metric-main" style="color:var(--ink-3);font-size:12.5px">同步中...</div>`;
                    c4Html = `<div class="org-metric-sub org-lb-hide-sm">待拉取</div>`;
                    c5Html = `<div class="org-metric-sub org-lb-hide-sm">—</div>`;
                } else if (state.orgSubTab === 'rating') {
                    c3Html = `<div class="org-metric-main" style="color:${getCfRatingColor(m.rating)}">${m.rating || '—'}</div>`;
                    c4Html = `<div class="org-metric-sub org-lb-hide-sm" style="color:${getCfRatingColor(m.maxRating)}">最高 ${m.maxRating || '—'}</div>`;
                    c5Html = `<div class="org-metric-sub org-lb-hide-sm">${m.total_solved.toLocaleString()} 题 · ${m.participated_contests} 场</div>`;
                } else if (state.orgSubTab === 'tag') {
                    const th = Number(m.tag_thetas[state.orgSelectedTag]) || 0;
                    const delta = th && m.rating ? th - m.rating : 0;
                    const deltaStr = delta >= 0 ? `+${delta}` : `${delta}`;
                    c3Html = `<div class="org-metric-main" style="color:${idx === 0 && th > 0 ? '#e7cc7e' : getCfRatingColor(th)}">${th || '—'}</div>`;
                    c4Html = `<div class="org-metric-sub org-lb-hide-sm">Rating ${m.rating || '—'}</div>`;
                    c5Html = `<div class="org-metric-sub org-lb-hide-sm" style="color:${delta >= 0 ? 'var(--ok)' : '#df7878'}">${th ? deltaStr : '—'}</div>`;
                } else if (state.orgSubTab === 'volume') {
                    const wk = state.orgVolWindow === '1d' ? 'w1' : state.orgVolWindow === '30d' ? 'w30' : 'w7';
                    const w = m[wk];
                    c3Html = `<div class="org-metric-main" style="color:${w.count === 0 ? '#df7878' : idx === 0 ? '#e7cc7e' : 'var(--ink)'}">${w.count} 题</div>`;
                    c4Html = `<div class="org-metric-sub org-lb-hide-sm">${w.avg_rating ? `均分 ${w.avg_rating}` : '—'}</div>`;
                    c5Html = `<div class="org-metric-sub org-lb-hide-sm">${w.hardest ? `<a class="org-hard-link" href="${escapeHtml(w.hardest.url)}" target="_blank" rel="noopener">${escapeHtml(w.hardest.id)} (${w.hardest.rating})</a>` : '—'}</div>`;
                } else if (state.orgSubTab === 'quality') {
                    const wk = state.orgQualWindow === '30d' ? 'w30' : 'w7';
                    const w = m[wk];
                    c3Html = `<div class="org-metric-main" style="color:${w.quality > 0 && idx === 0 ? '#e7cc7e' : 'var(--ink)'}">${w.quality > 0 ? w.quality.toFixed(1) : '0'}</div>`;
                    c4Html = `<div class="org-metric-sub org-lb-hide-sm">${w.avg_rating ? `均分 ${w.avg_rating} · ${w.count} 题` : '暂无记录'}</div>`;
                    c5Html = `<div class="org-metric-sub org-lb-hide-sm">${w.hardest ? `<a class="org-hard-link" href="${escapeHtml(w.hardest.url)}" target="_blank" rel="noopener">${escapeHtml(w.hardest.id)} (${w.hardest.rating})</a>` : '—'}</div>`;
                }

                const cmpDisabled = myHandle && myHandle.toLowerCase() === m.handle.toLowerCase();
                return `
                    <div class="org-lb-row">
                        <div class="org-rank-num ${rankCls}">#${idx + 1}</div>
                        <div class="org-user-cell">
                            <img src="${escapeHtml(proxyAvatarUrl(m.avatar))}" alt="">
                            <div class="org-user-meta">
                                <div class="org-user-name">
                                    <a href="https://codeforces.com/profile/${encodeURIComponent(m.handle)}" target="_blank" rel="noopener" style="text-decoration:none">${formatCfHandleHtml(m.handle, m.rating)}</a>
                                    ${m.role !== 'member' ? `<span class="role-pill ${escapeHtml(m.role)}">${ROLE_ZH[m.role]}</span>` : ''}
                                </div>
                                <div class="org-user-sub">${!m.synced ? '等待同步战况' : (m.rating ? `Rating ${m.rating}` : 'unrated')}</div>
                            </div>
                        </div>
                        ${c3Html}
                        ${c4Html}
                        ${c5Html}
                        <div style="text-align:right;display:flex;gap:5px;justify-content:flex-end;flex-wrap:wrap">
                            ${cmpDisabled
                                ? `<button class="btn btn-glass btn-xs btn-org-diag" data-h="${escapeHtml(m.handle)}" type="button">诊断</button>`
                                : `<button class="btn btn-glass btn-xs btn-org-vs" data-h="${escapeHtml(m.handle)}" type="button">踩头</button><button class="btn btn-glass btn-xs btn-org-duel" data-h="${escapeHtml(m.handle)}" type="button">约战</button>`
                            }
                        </div>
                    </div>
                `;
            }).join('');

            bodyHtml = `
                <div class="tier-table-card">
                    ${subControlsHtml}
                    <div class="org-lb-cols">
                        <span>排名</span>
                        <span>成员</span>
                        <span style="text-align:right">${col3}</span>
                        <span>${col4}</span>
                        <span>${col5}</span>
                        <span style="text-align:right">操作</span>
                    </div>
                    <div>${rowsHtml || '<div style="padding:36px;text-align:center;color:var(--ink-3);font-size:13px">暂无成员数据，点右上角「刷新战况」拉取</div>'}</div>
                </div>
            `;
        }

        root.innerHTML = `
            <div class="donk-diag-stack">
                ${joinBannerHtml}
                <div class="org-banner">
                    <div class="org-banner-left">
                        <div class="org-banner-title-row">
                            <button class="btn btn-glass btn-xs" id="btnBackOrgHub" type="button">← 返回</button>
                            <h2 class="org-banner-title">${escapeHtml(org.name)}</h2>
                            <span class="org-code-tag">${escapeHtml(org.code)}</span>
                            <span class="role-pill ${escapeHtml(myRole)}">${ROLE_ZH[myRole] || '访客'}</span>
                        </div>
                        <div style="font-size:12.5px;color:var(--ink-3)">
                            ${escapeHtml(org.description || '集训队内部排行')} · ${members.length} 人 · 战况更新：${formatShortTime(detail.refreshed_at)}
                        </div>
                    </div>
                    <div class="org-banner-acts">
                        <button class="btn btn-glass btn-sm" id="btnRefreshOrgStats" type="button">刷新战况</button>
                        <button class="btn btn-primary btn-sm" id="btnOpenOrgDigest" type="button">生成日报</button>
                        <button class="btn btn-glass btn-sm" id="btnCopyOrgShareLink" type="button">复制看榜链接</button>
                    </div>
                </div>

                <div class="org-toolbar">
                    <div class="seg-track" id="orgSubTabSeg">
                        <button class="seg-opt${state.orgSubTab === 'rating' ? ' active' : ''}" data-ot="rating" type="button">Rating 榜</button>
                        <button class="seg-opt${state.orgSubTab === 'tag' ? ' active' : ''}" data-ot="tag" type="button">专题大腿</button>
                        <button class="seg-opt${state.orgSubTab === 'volume' ? ' active' : ''}" data-ot="volume" type="button">近期做题量</button>
                        <button class="seg-opt${state.orgSubTab === 'quality' ? ' active' : ''}" data-ot="quality" type="button">做题含金量</button>
                        <button class="seg-opt${state.orgSubTab === 'members' ? ' active' : ''}" data-ot="members" type="button">成员与邀人 (${members.length})</button>
                    </div>
                </div>

                ${bodyHtml}
            </div>
        `;

        syncSegSlider($('orgSubTabSeg'));

        $('btnBackOrgHub').addEventListener('click', () => loadMyOrgs());
        $('btnRefreshOrgStats').addEventListener('click', () => refreshActiveOrgStats(false));
        $('btnOpenOrgDigest').addEventListener('click', openOrgDigestModal);
        $('btnCopyOrgShareLink').addEventListener('click', () => {
            copyText(`${window.location.origin}${BASE_PREFIX}/?org=${encodeURIComponent(org.code)}`, '组织看榜链接已复制');
        });
        const accBtn = $('btnAcceptLinkJoin');
        if (accBtn) {
            accBtn.addEventListener('click', () => joinOrgByInviteLink(org.code, detail._inviteTokenFromUrl));
        }

        root.querySelectorAll('#orgSubTabSeg .seg-opt').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.orgSubTab = btn.dataset.ot;
                renderOrgsView();
            });
        });
        root.querySelectorAll('[data-org-tag]').forEach((btn) => {
            btn.addEventListener('click', () => { state.orgSelectedTag = btn.dataset.orgTag; renderOrgsView(); });
        });
        root.querySelectorAll('[data-vol-w]').forEach((btn) => {
            btn.addEventListener('click', () => { state.orgVolWindow = btn.dataset.volW; renderOrgsView(); });
        });
        root.querySelectorAll('[data-qual-w]').forEach((btn) => {
            btn.addEventListener('click', () => { state.orgQualWindow = btn.dataset.qualW; renderOrgsView(); });
        });
        root.querySelectorAll('.btn-org-vs').forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = btn.dataset.h || '';
                const selfH = myHandle || (members[0] && members[0].handle !== target ? members[0].handle : '');
                $('compareHandleA').value = selfH || target;
                $('compareHandleB').value = target;
                switchTab('compare');
                if (selfH && selfH.toLowerCase() !== target.toLowerCase()) fetchCompareDuel();
                else $('compareHandleA').focus();
            });
        });
        root.querySelectorAll('.btn-org-diag').forEach((btn) => {
            btn.addEventListener('click', () => {
                $('profileHandleInput').value = btn.dataset.h || '';
                switchTab('profile');
                fetchProfileDiagnosis();
            });
        });
        root.querySelectorAll('.btn-org-duel').forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = btn.dataset.h || '';
                if (target) openCreateDuelModal(target);
            });
        });

        const sendInvBtn = $('btnSendOrgInvites');
        if (sendInvBtn) {
            const doInvite = async () => {
                const raw = ($('orgInviteHandlesInput').value || '').trim();
                const handles = raw.split(/[\s,，;；]+/).filter(Boolean);
                if (!handles.length) { showToast('请输入要邀请的 CF 用户名', 'error'); return; }
                sendInvBtn.disabled = true;
                sendInvBtn.textContent = '发送中...';
                const res = await apiCloud('POST', `/orgs/${encodeURIComponent(org.id)}/invite`, { handles });
                sendInvBtn.disabled = false;
                sendInvBtn.textContent = '发送邀请';
                if (!res.ok || !res.data || !res.data.ok) {
                    showToast((res.data && res.data.detail) || '发送邀请失败', 'error');
                    return;
                }
                $('orgInviteHandlesInput').value = '';
                const parts = [];
                if (res.data.invited.length) parts.push(`已发送邀请：${res.data.invited.join(', ')}`);
                if (res.data.already_member.length) parts.push(`已在队内：${res.data.already_member.join(', ')}`);
                if (res.data.already_invited.length) parts.push(`已邀请待同意：${res.data.already_invited.join(', ')}`);
                if (res.data.not_found.length) parts.push(`未找到 CF 用户：${res.data.not_found.join(', ')}`);
                showToast(parts.join('；') || '处理完成', res.data.invited.length ? 'success' : 'info');
                openOrgDetail(org.code);
            };
            sendInvBtn.addEventListener('click', doInvite);
            $('orgInviteHandlesInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doInvite(); });
        }
        const copyInvBtn = $('btnCopyOrgInviteLink');
        if (copyInvBtn) {
            copyInvBtn.addEventListener('click', () => {
                const url = `${window.location.origin}${BASE_PREFIX}/?org=${encodeURIComponent(org.code)}&invite=${encodeURIComponent(org.invite_token)}`;
                copyText(url, '组织邀请链接已复制，发群里队友点开就能加入');
            });
        }
        const rotBtn = $('btnRotateOrgInvite');
        if (rotBtn) {
            rotBtn.addEventListener('click', async () => {
                const res = await apiCloud('PATCH', `/orgs/${encodeURIComponent(org.id)}`, { rotate_invite: true });
                if (res.ok) { showToast('邀请链接已重置，旧链接立即失效', 'success'); openOrgDetail(org.code); }
            });
        }
        const pubBtn = $('btnToggleOrgPublic');
        if (pubBtn) {
            pubBtn.addEventListener('click', async () => {
                const res = await apiCloud('PATCH', `/orgs/${encodeURIComponent(org.id)}`, { is_public: !org.is_public });
                if (res.ok) { showToast(`已切换为${!org.is_public ? '公开榜' : '私密组织'}`, 'success'); openOrgDetail(org.code); }
            });
        }
        const disBtn = $('btnDissolveOrg');
        if (disBtn) {
            disBtn.addEventListener('click', async () => {
                if (!window.confirm(`确定解散组织「${org.name}」吗？所有成员关系与排行榜缓存将一并删除。`)) return;
                const res = await apiCloud('DELETE', `/orgs/${encodeURIComponent(org.id)}`);
                if (res.ok) { showToast('组织已解散', 'info'); loadMyOrgs(); }
            });
        }
        const leaveBtn = $('btnLeaveOrg');
        if (leaveBtn) {
            leaveBtn.addEventListener('click', async () => {
                if (!window.confirm(`确定退出组织「${org.name}」吗？`)) return;
                const res = await apiCloud('DELETE', `/orgs/${encodeURIComponent(org.id)}/members/${encodeURIComponent(state.account.account_id)}`);
                if (res.ok) { showToast('已退出组织', 'info'); loadMyOrgs(); }
            });
        }
        root.querySelectorAll('.btn-cancel-inv').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const res = await apiCloud('DELETE', `/orgs/${encodeURIComponent(org.id)}/invitations/${encodeURIComponent(btn.dataset.invId)}`);
                if (res.ok) { showToast('已撤销邀请', 'info'); openOrgDetail(org.code); }
            });
        });
        root.querySelectorAll('.btn-role-toggle').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const res = await apiCloud('PATCH', `/orgs/${encodeURIComponent(org.id)}/members/${encodeURIComponent(btn.dataset.acc)}`, { role: btn.dataset.role });
                if (res.ok) { showToast('成员身份已更新', 'success'); openOrgDetail(org.code); }
                else showToast((res.data && res.data.detail) || '操作失败', 'error');
            });
        });
        root.querySelectorAll('.btn-transfer-owner').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (!window.confirm(`确定将「${org.name}」的创建者转让给 ${btn.dataset.handle} 吗？转让后你将变为管理员。`)) return;
                const res = await apiCloud('POST', `/orgs/${encodeURIComponent(org.id)}/transfer`, { target_account_id: btn.dataset.acc });
                if (res.ok) { showToast(`已将创建者转让给 ${btn.dataset.handle}`, 'success'); openOrgDetail(org.code); }
                else showToast((res.data && res.data.detail) || '转让失败', 'error');
            });
        });
        root.querySelectorAll('.btn-kick-member').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (!window.confirm(`确定将 ${btn.dataset.handle} 移出组织吗？`)) return;
                const res = await apiCloud('DELETE', `/orgs/${encodeURIComponent(org.id)}/members/${encodeURIComponent(btn.dataset.acc)}`);
                if (res.ok) { showToast(`已移出 ${btn.dataset.handle}`, 'info'); openOrgDetail(org.code); }
                else showToast((res.data && res.data.detail) || '操作失败', 'error');
            });
        });
    }

    // ---- 集训队日报（文字版 + 2x 黑金长图 PNG） ----
    function buildOrgDigestData(windowKey) {
        const detail = state.activeOrg;
        if (!detail || !detail.org) return null;
        const org = detail.org;
        const members = getOrgMemberStatsList();
        const wk = windowKey === '7d' ? 'w7' : 'w1';
        const periodName = windowKey === '7d' ? '周报（近 7 天）' : '日报（近 24h）';
        const todayStr = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });

        const totalAc = members.reduce((s, m) => s + (m[wk].count || 0), 0);
        const activeMembers = members.filter((m) => (m[wk].count || 0) > 0);
        const zeroMembers = members.filter((m) => (m[wk].count || 0) === 0);

        const byVol = members.slice().sort((a, b) => (b[wk].count - a[wk].count) || (b[wk].quality - a[wk].quality));
        const byQual = members.slice().sort((a, b) => (b[wk].quality - a[wk].quality) || (b[wk].avg_rating - a[wk].avg_rating));
        const topVol = byVol[0] && byVol[0][wk].count > 0 ? byVol[0] : null;
        const topQual = byQual[0] && byQual[0][wk].quality > 0 ? byQual[0] : null;

        let hardest = null;
        for (const m of members) {
            const h = m[wk].hardest;
            if (h && (!hardest || h.rating > hardest.rating)) {
                hardest = { ...h, solver: m.handle };
            }
        }

        const topicKings = ['dp', 'graphs', 'data structures', 'math', 'greedy'].map((tag) => {
            const best = members.slice().sort((a, b) => (Number(b.tag_thetas[tag]) || 0) - (Number(a.tag_thetas[tag]) || 0))[0];
            const val = best ? Number(best.tag_thetas[tag]) || 0 : 0;
            return val > 0 ? { tag, zh: TAG_ZH_MAP[tag] || tag, handle: best.handle, theta: val } : null;
        }).filter(Boolean);

        const lines = [
            `【${org.name} · ${todayStr} ${periodName}】`,
            `全队 ${members.length} 人 · 活跃 ${activeMembers.length} 人 · 累计新增 AC ${totalAc} 题`,
            '',
            topVol ? `卷王第一：${topVol.handle}（${topVol[wk].count} 题${topVol[wk].avg_rating ? `，均分 ${topVol[wk].avg_rating}` : ''}）` : '卷王第一：暂无新增 AC',
            topQual ? `含金量第一：${topQual.handle}（质量分 ${topQual[wk].quality.toFixed(1)}${topQual[wk].avg_rating ? `，均分 ${topQual[wk].avg_rating}` : ''}）` : '含金量第一：暂无评级题 AC',
            hardest ? `最高难度 AC：${hardest.solver} 切掉了 ${hardest.id} ${hardest.title}（${hardest.rating}）` : '最高难度 AC：暂无',
        ];
        if (byVol.filter((m) => m[wk].count > 0).length > 1) {
            lines.push('');
            lines.push('做题榜 Top 5：');
            byVol.filter((m) => m[wk].count > 0).slice(0, 5).forEach((m, i) => {
                lines.push(`  ${i + 1}. ${m.handle} — ${m[wk].count} 题 · 含金量 ${m[wk].quality.toFixed(1)}`);
            });
        }
        if (topicKings.length) {
            lines.push('');
            lines.push('队内专题大腿：');
            lines.push('  ' + topicKings.map((k) => `${k.zh} ${k.handle}(${k.theta})`).join(' · '));
        }
        if (zeroMembers.length) {
            lines.push('');
            lines.push(`待开张（0 题）：${zeroMembers.slice(0, 12).map((m) => m.handle).join('、')}${zeroMembers.length > 12 ? ` 等 ${zeroMembers.length} 人` : ''}`);
        }
        lines.push('');
        lines.push(`在线榜单：${window.location.origin}${BASE_PREFIX}/?org=${org.code}`);

        return {
            org,
            periodName,
            todayStr,
            totalAc,
            memberCount: members.length,
            activeCount: activeMembers.length,
            topVol,
            topQual,
            hardest,
            topList: byVol.slice(0, 5),
            topicKings,
            zeroMembers,
            wk,
            text: lines.join('\n'),
        };
    }

    function openOrgDigestModal() {
        if (!state.activeOrg || !state.activeOrg.org) return;
        $('orgDigestModal').hidden = false;
        renderOrgDigestPreview();
        syncSegSlider($('digestWindowSeg'));
    }

    function closeOrgDigestModal() {
        $('orgDigestModal').hidden = true;
    }

    function renderOrgDigestPreview() {
        const d = buildOrgDigestData(state.digestWindow);
        if (d) $('orgDigestPreview').textContent = d.text;
    }

    async function exportOrgDigestPng() {
        const d = buildOrgDigestData(state.digestWindow);
        if (!d) return false;
        const W = 960;
        const H = 680;
        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = W * scale;
        canvas.height = H * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);

        const bg = ctx.createLinearGradient(0, 0, W, H);
        bg.addColorStop(0, '#0b0b0d');
        bg.addColorStop(0.55, '#131210');
        bg.addColorStop(1, '#09090b');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        const glow = ctx.createRadialGradient(780, 120, 10, 780, 120, 380);
        glow.addColorStop(0, 'rgba(235, 210, 137, 0.16)');
        glow.addColorStop(1, 'rgba(235, 210, 137, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, H);

        drawRoundedRect(ctx, 16, 16, W - 32, H - 32, 20);
        ctx.strokeStyle = 'rgba(224, 198, 132, 0.34)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#a89b7e';
        ctx.font = '700 12px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`SQUAD DIGEST · ${d.todayStr} · CODE ${d.org.code}`, 48, 62);

        const goldGrad = ctx.createLinearGradient(0, 74, 0, 118);
        goldGrad.addColorStop(0, '#fff5cf');
        goldGrad.addColorStop(1, '#c3a051');
        ctx.fillStyle = goldGrad;
        ctx.font = '900 34px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(`${d.org.name} · ${d.periodName}`, 48, 106, W - 96);

        ctx.fillStyle = '#b8b0a0';
        ctx.font = '500 14px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`全队 ${d.memberCount} 人 · 活跃 ${d.activeCount} 人 · 累计新增 AC ${d.totalAc} 题`, 48, 136);

        const cards = [
            {
                label: '卷王第一',
                val: d.topVol ? d.topVol.handle : '暂无',
                sub: d.topVol ? `${d.topVol[d.wk].count} 题 · 均分 ${d.topVol[d.wk].avg_rating || '—'}` : '等待开张',
            },
            {
                label: '含金量第一',
                val: d.topQual ? d.topQual.handle : '暂无',
                sub: d.topQual ? `质量分 ${d.topQual[d.wk].quality.toFixed(1)}` : '暂无评级 AC',
            },
            {
                label: '最高难度 AC',
                val: d.hardest ? `${d.hardest.id} (${d.hardest.rating})` : '暂无',
                sub: d.hardest ? `由 ${d.hardest.solver} 切掉` : '等待首杀',
            },
        ];
        cards.forEach((c, i) => {
            const cx = 48 + i * 294;
            const cy = 162;
            drawRoundedRect(ctx, cx, cy, 276, 110, 14);
            ctx.fillStyle = 'rgba(255,255,255,0.035)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(224, 198, 132, 0.25)';
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.fillStyle = '#a89b7e';
            ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
            ctx.fillText(c.label, cx + 18, cy + 28);

            ctx.fillStyle = '#f5e1a4';
            ctx.font = '800 22px ui-sans-serif, system-ui, sans-serif';
            ctx.fillText(c.val, cx + 18, cy + 62, 240);

            ctx.fillStyle = '#b4aea2';
            ctx.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillText(c.sub, cx + 18, cy + 88, 240);
        });

        drawRoundedRect(ctx, 48, 294, 540, 290, 14);
        ctx.fillStyle = 'rgba(255,255,255,0.025)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.09)';
        ctx.stroke();
        ctx.fillStyle = '#ece6d8';
        ctx.font = '700 15px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText('本期做题榜 Top 5', 68, 326);

        d.topList.forEach((m, idx) => {
            const ry = 366 + idx * 44;
            ctx.fillStyle = idx === 0 ? '#f4d373' : '#9c9589';
            ctx.font = '800 15px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillText(`#${idx + 1}`, 68, ry);

            ctx.fillStyle = '#f4f1ea';
            ctx.font = '700 15px ui-sans-serif, system-ui, sans-serif';
            ctx.fillText(m.handle, 114, ry, 180);

            ctx.fillStyle = '#d8c28d';
            ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'right';
            ctx.fillText(`${m[d.wk].count} 题 · 含金量 ${m[d.wk].quality.toFixed(1)}`, 568, ry);
            ctx.textAlign = 'left';
        });

        drawRoundedRect(ctx, 608, 294, 304, 290, 14);
        ctx.fillStyle = 'rgba(255,255,255,0.025)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.09)';
        ctx.stroke();
        ctx.fillStyle = '#ece6d8';
        ctx.font = '700 15px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText('队内专题大腿', 628, 326);

        d.topicKings.slice(0, 5).forEach((k, idx) => {
            const ry = 366 + idx * 44;
            ctx.fillStyle = '#a89b7e';
            ctx.font = '600 13px ui-sans-serif, system-ui, sans-serif';
            ctx.fillText(k.zh, 628, ry);

            ctx.fillStyle = '#f5e1a4';
            ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'right';
            ctx.fillText(`${k.handle} · ${k.theta}`, 892, ry);
            ctx.textAlign = 'left';
        });

        const zeroText = d.zeroMembers.length
            ? `待开张：${d.zeroMembers.slice(0, 8).map((m) => m.handle).join('、')}${d.zeroMembers.length > 8 ? ` 等 ${d.zeroMembers.length} 人` : ''}`
            : '全员均已开张！';
        ctx.fillStyle = '#9c927d';
        ctx.font = '500 12.5px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(zeroText, 48, 626, 620);

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(184, 176, 160, 0.5)';
        ctx.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText('CF-Recommender', W - 48, 626);

        return new Promise((resolve) => {
            canvas.toBlob((blob) => {
                if (!blob) { resolve(false); return; }
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `cf-digest-${d.org.code}-${d.wk}.png`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1500);
                resolve(true);
            }, 'image/png');
        });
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
            showToast(res.ok ? `已移出补题本：${pid}` : `本地已移出：${pid}`, 'info');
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
        if (state.tab === 'personal') reportExperimentEvent('bookmark', pid);
        showToast(res.ok ? `已加入补题本：${pid}` : `已本地收藏 ${pid}`, 'success');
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
        if (res.ok) showToast(`已保存 ${pid} 思路笔记`, 'success');
    }

    async function skipProblem(pid) {
        if (!state.skips.includes(pid)) {
            state.skips.push(pid);
            saveJson(STORAGE.SKIPS, state.skips);
            renderBookmarkCounts();
        }
        state.personalItems = state.personalItems.filter((p) => String(p.id) !== pid);
        state.upsolveItems = state.upsolveItems.filter((p) => String(p.id) !== pid);
        saveSessionState({ syncCloud: true });
        renderPersonalList();
        if (state.token) apiCloud('POST', '/skips', { problem_ids: [pid] });
        if (state.tab === 'personal') reportExperimentEvent('skip', pid);
        showToast(`已跳过 ${pid}`, 'info');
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
            banner.className = 'banner-strip ok';
            banner.textContent = `已绑定 ${state.account.verified_handle}（${state.account.device_count || 1} 台设备在线），补题本与 FSRS 变式复习曲线会自动云端同步。`;
            bindBtn.hidden = true;
        } else {
            banner.className = 'banner-strip warn';
            banner.textContent = '现在是临时保存状态，建议点右上角「绑定 CF」验证一下账号，以后换电脑或清缓存也不会丢。';
            bindBtn.hidden = false;
        }

        const dueItems = state.bookmarks.filter((bm) => bm.fsrs && bm.fsrs.is_due);
        const scheduled = state.bookmarks.filter((bm) => bm.fsrs && bm.fsrs.reps > 0);
        const mastered = scheduled.filter((bm) => (bm.fsrs.stability || 0) >= 14);
        const avgR = scheduled.length
            ? Math.round(scheduled.reduce((acc, x) => acc + (Number(x.fsrs.retrievability) || 0), 0) * 100 / scheduled.length)
            : null;
        const dueBadge = $('bmDueCountBadge');
        if (dueBadge) dueBadge.textContent = String(dueItems.length);

        const summaryBar = $('fsrsSummaryBar');
        if (summaryBar) {
            summaryBar.hidden = state.bookmarks.length === 0;
            if (!summaryBar.hidden) {
                summaryBar.innerHTML = `
                    <div class="fsrs-kpi"><span class="fsrs-kpi-label">今日到期变式复习</span><span class="fsrs-kpi-val${dueItems.length ? ' due' : ''}">${dueItems.length} 题</span></div>
                    <div class="fsrs-kpi"><span class="fsrs-kpi-label">已纳入 FSRS 排期</span><span class="fsrs-kpi-val">${scheduled.length} / ${state.bookmarks.length}</span></div>
                    <div class="fsrs-kpi"><span class="fsrs-kpi-label">平均记忆保持率 R</span><span class="fsrs-kpi-val${avgR !== null && avgR >= 85 ? ' good' : ''}">${avgR !== null ? `${avgR}%` : '—'}</span></div>
                    <div class="fsrs-kpi"><span class="fsrs-kpi-label">已稳固掌握 (S ≥ 14d)</span><span class="fsrs-kpi-val good">${mastered.length} 题</span></div>
                `;
            }
        }

        const q = state.bmQuery.trim().toLowerCase();
        const filtered = state.bookmarks.filter((bm) => {
            const isAc = state.solvedSet.has(String(bm.id));
            if (state.bmFilter === 'due' && !(bm.fsrs && bm.fsrs.is_due)) return false;
            if (state.bmFilter === 'todo' && isAc) return false;
            if (state.bmFilter === 'ac' && !isAc) return false;
            if (q) {
                const stuckStr = (bm.fsrs && Array.isArray(bm.fsrs.stuck_tags)) ? bm.fsrs.stuck_tags.join(' ') : '';
                const hay = `${bm.id} ${bm.title} ${bm.note} ${(bm.tag || []).join(' ')} ${stuckStr}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const listEl = $('bookmarksList');
        if (!filtered.length) {
            listEl.innerHTML = `<div class="empty-card"><h3>${state.bookmarks.length ? '当前筛选下没有题目' : '补题本还是空的'}</h3><p>${state.bmFilter === 'due' ? '太棒了，今日到期变式复习已清空！可以在全部列表里给做过的题标注掌握方式以开启 FSRS 排期。' : (state.bookmarks.length ? '换个关键词或筛选条件试试。' : '看到值得复盘的题，点一下右侧书签图标就能收进来记笔记、抽变式题复习。')}</p></div>`;
            return;
        }
        renderProblemSheet(listEl, filtered, { editableNote: true, showFsrsControls: true, forceShowTags: true, col4Label: '通过数' });
        if ($('bmFilterSeg')) syncSegSlider($('bmFilterSeg'));
    }

    // ==================== FSRS-4.5 变式检验复习 ====================
    async function updateBookmarkMasteryGrade(pid, grade) {
        await ensureCloudSession();
        const target = state.bookmarks.find((b) => String(b.id) === String(pid));
        const stuckTags = (target && target.fsrs && Array.isArray(target.fsrs.stuck_tags)) ? target.fsrs.stuck_tags : [];
        const res = await apiCloud('POST', `/fsrs/bookmarks/${encodeURIComponent(pid)}/meta`, {
            mastery_grade: grade,
            stuck_tags: stuckTags,
        });
        if (!res.ok || !res.data || !res.data.bookmark) {
            showToast((res.data && res.data.detail) || '更新掌握状态失败', 'error');
            return;
        }
        state.bookmarks = state.bookmarks.map((b) => (String(b.id) === String(pid) ? res.data.bookmark : b));
        saveJson(STORAGE.BOOKMARKS, state.bookmarks);
        renderBookmarksView();
        const nextDue = res.data.bookmark.fsrs && res.data.bookmark.fsrs.days_until_due;
        showToast(nextDue != null ? `已纳入 FSRS 记忆排期：约 ${Math.max(1, Math.ceil(nextDue))} 天后变式复测` : `已更新 ${pid} 掌握状态`, 'success');
    }

    async function openFsrsReviewModal(bm) {
        state.fsrsActiveCard = bm;
        state.fsrsVariant = null;
        state.fsrsAlternatives = [];
        state.fsrsRevealVariantTags = false;
        state.fsrsSelectedStuck = (bm.fsrs && Array.isArray(bm.fsrs.stuck_tags)) ? [...bm.fsrs.stuck_tags] : [];
        $('fsrsModalTitle').textContent = `FSRS 变式检验 · ${bm.id} ${bm.title || ''}`;
        $('fsrsReviewModal').hidden = false;
        await loadFsrsVariantIntoModal(bm, []);
    }

    function closeFsrsReviewModal() {
        $('fsrsReviewModal').hidden = true;
        state.fsrsActiveCard = null;
    }

    async function loadFsrsVariantIntoModal(bm, extraExclude = []) {
        const body = $('fsrsModalBody');
        body.innerHTML = '<div style="padding:24px;text-align:center;color:var(--ink-3)">正在基于 Item-CF 召回同套路未做变式题...</div>';
        await ensureCloudSession();
        const handle = (state.account && state.account.verified_handle) || (state.activeUserInfo && state.activeUserInfo.handle) || state.handleInput || '';
        const cleanHandle = isManualRatingInput(handle) ? '' : handle;
        const cfProf = cleanHandle ? state.cfStatusCache.get(cleanHandle.toLowerCase()) : null;
        const payload = {
            username: cleanHandle,
            rating: Number(bm.rating) || state.personalRating || 1400,
            exclude_ids: extraExclude,
        };
        if (cfProf && cfProf.profile) payload.client_profile = cfProf.profile;

        const res = await apiCloud('POST', `/fsrs/bookmarks/${encodeURIComponent(bm.id)}/variant`, payload);
        if (res.ok && res.data && res.data.variant) {
            state.fsrsVariant = res.data.variant;
            state.fsrsAlternatives = Array.isArray(res.data.alternatives) ? res.data.alternatives : [];
        } else {
            state.fsrsVariant = null;
            state.fsrsAlternatives = [];
        }
        renderFsrsReviewModalBody();
    }

    function renderFsrsReviewModalBody() {
        const bm = state.fsrsActiveCard;
        if (!bm) return;
        const f = bm.fsrs || { stability: 0, difficulty: 5, reps: 0, lapses: 0, next_intervals: { 1: 1, 2: 2, 3: 4, 4: 10 } };
        const ivls = f.next_intervals || { 1: 1, 2: 2, 3: 4, 4: 10 };
        const v = state.fsrsVariant;

        let variantHtml = '';
        if (v) {
            const vUrl = resolveProblemUrl(v);
            const vTags = Array.isArray(v.tag) ? v.tag : [];
            const vTagsHtml = state.fsrsRevealVariantTags
                ? vTags.map((t) => `<span class="p-tag">${escapeHtml(t)}</span>`).join('')
                : `<button class="link-quiet" id="btnRevealFsrsVarTags" type="button">防剧透已隐藏算法标签 · 点击揭晓</button>`;
            variantHtml = `
                <div class="fsrs-variant-card">
                    <div class="fsrs-variant-head">
                        <div>
                            <span style="font-size:11px;color:var(--ink-3)">Item-CF 变式检验题（未做过 · 同套路）</span>
                            <div style="margin-top:4px;font-size:15px;font-weight:700">
                                <a href="${escapeHtml(vUrl)}" target="_blank" rel="noopener" style="color:var(--ink)">${escapeHtml(v.id)} · ${escapeHtml(v.title || '')}</a>
                                <span style="margin-left:8px;font-family:var(--f-mono);color:${getCfRatingColor(v.rating)}">${v.rating || '—'}</span>
                            </div>
                        </div>
                        <div style="display:flex;gap:6px">
                            <button class="btn btn-glass btn-xs" id="btnSwapFsrsVariant" type="button">换一道变式</button>
                            <a class="btn btn-primary btn-xs" href="${escapeHtml(vUrl)}" target="_blank" rel="noopener">去 CF 做题 ↗</a>
                        </div>
                    </div>
                    ${v.reason ? `<div class="p-reason" style="margin-bottom:6px">${escapeHtml(v.reason)}</div>` : ''}
                    <div class="p-tags">${vTagsHtml}</div>
                </div>
            `;
        } else {
            variantHtml = `
                <div class="fsrs-variant-card">
                    <div style="font-size:13px;color:var(--ink-2)">暂未找到新的未做变式题，可以直接打开原题 <a href="${escapeHtml(resolveProblemUrl(bm))}" target="_blank" rel="noopener">${escapeHtml(bm.id)}</a> 口述/重敲思路后打分。</div>
                </div>
            `;
        }

        const stuckChipsHtml = (state.stuckTagCatalog || []).map((st) => {
            const active = state.fsrsSelectedStuck.includes(st);
            return `<button class="stuck-chip selectable${active ? ' active' : ''}" data-stuck="${escapeHtml(st)}" type="button">${escapeHtml(st)}</button>`;
        }).join('');

        $('fsrsModalBody').innerHTML = `
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;font-size:12.5px;color:var(--ink-2)">
                <span>原题：<a href="${escapeHtml(resolveProblemUrl(bm))}" target="_blank" rel="noopener" style="color:var(--ink);font-weight:600">${escapeHtml(bm.id)} ${escapeHtml(bm.title || '')}</a> (${bm.rating || '—'})</span>
                <span style="font-family:var(--f-mono)">已复习 ${f.reps || 0} 次 · 稳定性 S=${Number(f.stability || 0).toFixed(1)}d · 遗忘 ${f.lapses || 0} 次</span>
            </div>
            ${variantHtml}
            <div style="margin-top:10px">
                <div style="font-size:12px;color:var(--ink-2);margin-bottom:6px">卡点标签（多选，方便复盘高频失误模式）：</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px">${stuckChipsHtml}</div>
            </div>
            <div style="margin-top:10px">
                <input id="fsrsReviewNoteInput" class="note-in" type="text" value="${escapeHtml(bm.note || '')}" placeholder="更新复盘笔记（例如：关键在把维度压成差分 / 注意 N=1 特判）...">
            </div>
            <div style="margin-top:12px;font-size:12px;color:var(--ink-2)">完成变式题后，根据真实做题体感打分（FSRS-4.5 自动计算下次复习时间）：</div>
            <div class="fsrs-rate-grid">
                <button class="fsrs-rate-btn r1" data-grade="1" type="button"><strong>不会 / 看题解</strong><span>${ivls['1'] || 1} 天后重测</span></button>
                <button class="fsrs-rate-btn r2" data-grade="2" type="button"><strong>看提示才过</strong><span>${ivls['2'] || 2} 天后复测</span></button>
                <button class="fsrs-rate-btn r3" data-grade="3" type="button"><strong>独立 AC</strong><span>${ivls['3'] || 4} 天后巩固</span></button>
                <button class="fsrs-rate-btn r4" data-grade="4" type="button"><strong>轻松秒杀 1A</strong><span>${ivls['4'] || 10} 天后抽检</span></button>
            </div>
        `;

        const revBtn = $('btnRevealFsrsVarTags');
        if (revBtn) {
            revBtn.addEventListener('click', () => {
                state.fsrsRevealVariantTags = true;
                renderFsrsReviewModalBody();
            });
        }
        const swapBtn = $('btnSwapFsrsVariant');
        if (swapBtn) {
            swapBtn.addEventListener('click', () => {
                if (state.fsrsAlternatives.length) {
                    const prev = state.fsrsVariant;
                    state.fsrsVariant = state.fsrsAlternatives.shift();
                    if (prev) state.fsrsAlternatives.push(prev);
                    state.fsrsRevealVariantTags = false;
                    renderFsrsReviewModalBody();
                } else {
                    loadFsrsVariantIntoModal(bm, state.fsrsVariant ? [String(state.fsrsVariant.id)] : []);
                }
            });
        }
        $('fsrsModalBody').querySelectorAll('[data-stuck]').forEach((el) => {
            el.addEventListener('click', () => {
                const tag = el.dataset.stuck;
                if (state.fsrsSelectedStuck.includes(tag)) {
                    state.fsrsSelectedStuck = state.fsrsSelectedStuck.filter((x) => x !== tag);
                } else {
                    state.fsrsSelectedStuck.push(tag);
                }
                renderFsrsReviewModalBody();
            });
        });
        $('fsrsModalBody').querySelectorAll('[data-grade]').forEach((btn) => {
            btn.addEventListener('click', () => submitFsrsReviewGrade(Number(btn.dataset.grade)));
        });
    }

    async function submitFsrsReviewGrade(rating) {
        const bm = state.fsrsActiveCard;
        if (!bm) return;
        const noteVal = $('fsrsReviewNoteInput') ? $('fsrsReviewNoteInput').value.trim() : bm.note;
        const res = await apiCloud('POST', `/fsrs/bookmarks/${encodeURIComponent(bm.id)}/review`, {
            rating,
            variant_problem_id: state.fsrsVariant ? String(state.fsrsVariant.id || '') : '',
            stuck_tags: state.fsrsSelectedStuck,
            note: noteVal,
        });
        if (!res.ok || !res.data || !res.data.bookmark) {
            showToast((res.data && res.data.detail) || '提交复习评分失败', 'error');
            return;
        }
        state.bookmarks = state.bookmarks.map((b) => (String(b.id) === String(bm.id) ? res.data.bookmark : b));
        saveJson(STORAGE.BOOKMARKS, state.bookmarks);
        closeFsrsReviewModal();
        renderBookmarksView();
        const ivl = res.data.step && res.data.step.interval_days;
        showToast(`FSRS 已记录本次检验！下次复习：${ivl || 1} 天后`, 'success');
    }

    // ==================== 冲分路线图（方案一：攀登路径图） ====================
    const RM_ICONS = {
        sync: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>',
        refresh: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
        trophy: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 5h-2V3H7v2H5c-1.1 0-2 .9-2 2v1c0 2.55 1.92 4.63 4.39 4.94A5.01 5.01 0 0 0 11 15.9V19H7v2h10v-2h-4v-3.1a5.01 5.01 0 0 0 3.61-2.96C19.08 12.63 21 10.55 21 8V7c0-1.1-.9-2-2-2zM5 8V7h2v3.82C5.84 10.4 5 9.3 5 8zm14 0c0 1.3-.84 2.4-2 2.82V7h2v1z"/></svg>',
        arrowRight: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
        arrowOut: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>',
        checkCircle: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>',
    };

    function getCfShortTierName(rating) {
        const r = Number(rating) || 0;
        if (r < 1200) return '灰名';
        if (r < 1400) return '绿名';
        if (r < 1600) return '青名';
        if (r < 1900) return '蓝名';
        if (r < 2100) return '紫名';
        if (r < 2300) return '黄名';
        if (r < 2400) return '橙名';
        return '红名';
    }

    function formatShortMd(dateObj) {
        return `${dateObj.getMonth() + 1}/${dateObj.getDate()}`;
    }

    function getDayFocusZh(dayObj, phaseLabelMap) {
        if (!dayObj) return '';
        if (dayObj.focus_tag && String(dayObj.focus_tag).includes('+')) return '综合自测';
        return TAG_ZH_MAP[dayObj.focus_tag] || dayObj.focus_tag || phaseLabelMap[dayObj.phase] || '';
    }

    function getDaysRatingSpan(daysList) {
        const ratings = [];
        (daysList || []).forEach((d) => {
            (d.tasks || []).forEach((t) => {
                const r = Number(t.rating);
                if (r > 0) ratings.push(r);
            });
        });
        if (!ratings.length) return { min: 0, max: 0, mid: 0 };
        const min = Math.min(...ratings);
        const max = Math.max(...ratings);
        const mid = Math.round(ratings.reduce((a, b) => a + b, 0) / ratings.length / 100) * 100;
        return { min, max, mid };
    }

    function buildRoadmapStations(plan, startDay) {
        const days = Array.isArray(plan.days) ? plan.days : [];
        const n = days.length;
        if (!n) return [];

        const day1 = days[0];
        const day2 = n >= 2 ? days[1] : null;
        const checkpointDays = days.filter((d) => d.phase === 'checkpoint');
        const bossDays = checkpointDays.length ? checkpointDays : (n >= 3 ? [days[n - 1]] : []);
        const bossDaySet = new Set(bossDays.map((d) => d.day));
        const midDays = days.filter((d) => d.day > (day2 ? 2 : 1) && !bossDaySet.has(d.day));
        const splitIdx = Math.ceil(midDays.length / 2);
        const climbFirst = midDays.slice(0, splitIdx);
        const climbSecond = midDays.slice(splitIdx);

        const mkDateRange = (list) => {
            if (!list.length) return '';
            const a = new Date(startDay.getTime() + (list[0].day - 1) * 86400000);
            const b = new Date(startDay.getTime() + (list[list.length - 1].day - 1) * 86400000);
            return list.length === 1 ? formatShortMd(a) : `${formatShortMd(a)}–${formatShortMd(b)}`;
        };

        const stations = [];
        // 视觉顺序从顶到底：Boss 终点 → 高阶冲刺 → 专项爬坡 → Day 2 过渡 → Day 1 起点
        if (bossDays.length) {
            stations.push({
                kind: 'boss',
                align: 'align-right',
                days: bossDays,
                dateRange: mkDateRange(bossDays),
                daySpan: bossDays.length === 1 ? `Day ${bossDays[0].day}` : `Day ${bossDays[0].day}–${bossDays[bossDays.length - 1].day}`,
            });
        }
        if (climbSecond.length) {
            stations.push({
                kind: 'climb-high',
                align: 'align-left',
                days: climbSecond,
                dateRange: mkDateRange(climbSecond),
                daySpan: climbSecond.length === 1 ? `Day ${climbSecond[0].day}` : `Day ${climbSecond[0].day}–${climbSecond[climbSecond.length - 1].day}`,
            });
        }
        if (climbFirst.length) {
            stations.push({
                kind: 'climb-mid',
                align: 'align-right',
                days: climbFirst,
                dateRange: mkDateRange(climbFirst),
                daySpan: climbFirst.length === 1 ? `Day ${climbFirst[0].day}` : `Day ${climbFirst[0].day}–${climbFirst[climbFirst.length - 1].day}`,
            });
        }
        if (day2) {
            stations.push({
                kind: 'pill-day2',
                align: 'align-mid',
                days: [day2],
                dateRange: mkDateRange([day2]),
                daySpan: `Day ${day2.day}`,
            });
        }
        if (day1) {
            stations.push({
                kind: 'start-day1',
                align: 'align-left',
                days: [day1],
                dateRange: mkDateRange([day1]),
                daySpan: `Day ${day1.day}`,
            });
        }
        return stations;
    }

    async function loadCurrentTrainingPlan() {
        const root = $('plannerSectionRoot');
        if (!root) return;
        if (!state.token) {
            renderPlannerPanel();
            return;
        }
        const res = await apiCloud('GET', '/planner/current');
        if (res.ok && res.data) {
            state.trainingPlan = res.data.plan || null;
        }
        renderPlannerPanel();
    }

    function renderPlannerPanel() {
        const root = $('plannerSectionRoot');
        if (!root) return;
        const plan = state.trainingPlan;
        const curR = (state.profileData && Number(state.profileData.rating)) || (state.activeUserInfo && Number(state.activeUserInfo.rating)) || (plan && plan.current_rating) || 1400;
        const defaultTier = state.plannerTierKey || (plan && plan.target_tier_key) || (curR < 1360 ? 'specialist' : curR < 1560 ? 'expert' : curR < 1860 ? 'cm' : curR < 2060 ? 'master' : 'gm');
        const durDays = state.plannerDurationDays || (plan && plan.duration_days) || 14;

        const tierOptions = [
            ['pupil', '绿名 1200+'],
            ['specialist', '青名 1400+'],
            ['expert', '蓝名 1600+'],
            ['cm', '紫名 1900+'],
            ['master', '黄名 2100+'],
            ['im', '橙名 2300+'],
            ['gm', '红名 2400+'],
        ].map(([k, lbl]) => `<option value="${k}"${k === defaultTier ? ' selected' : ''}>目标：${lbl}</option>`).join('');

        let rangeMetaText = '基于动态 6 维 IRT 与目标段位基准定制冲分路径';
        let bodyHtml = '';

        if (!plan || !Array.isArray(plan.days) || !plan.days.length) {
            bodyHtml = `
                <div class="rm-empty-card">
                    <div class="rm-empty-copy">
                        <h4>开启你的专属冲分攀登路线</h4>
                        <p>系统将结合你的动态 6 维 IRT 能力模型与目标段位真实基准，自动锁定提分 ROI 最高的 <strong>2 个核心短板</strong>，按「基础巩固 → 专项爬坡 → 综合验收」三阶段排布 7 / 14 天冲分里程碑。</p>
                    </div>
                    <button class="rm-btn-start" id="btnGeneratePlannerEmpty" type="button">立即生成路线图</button>
                </div>
            `;
        } else {
            const startRaw = plan.created_at ? new Date(plan.created_at) : new Date();
            const startDay = new Date(startRaw.getFullYear(), startRaw.getMonth(), startRaw.getDate());
            const nowDate = new Date();
            const todayDay = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
            const diffDaysFromStart = Math.round((todayDay.getTime() - startDay.getTime()) / 86400000);
            const todayPlanDay = (diffDaysFromStart >= 0 && diffDaysFromStart < plan.days.length) ? (diffDaysFromStart + 1) : 1;

            if (!state.plannerSelectedDay || state.plannerSelectedDay < 1 || state.plannerSelectedDay > plan.days.length) {
                state.plannerSelectedDay = todayPlanDay;
            }
            const selDayNum = state.plannerSelectedDay;
            const wkNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
            const phaseLabelMap = { foundation: '基础巩固', climb: '专项爬坡', checkpoint: '综合验收' };
            const stageTitleMap = { foundation: '阶段一 · 基础巩固', climb: '阶段二 · 专项爬坡', checkpoint: '阶段三 · 综合验收 Boss 关' };

            const endDate = new Date(startDay.getTime() + (plan.days.length - 1) * 86400000);
            const rangeStr = `${startDay.getMonth() + 1}月${startDay.getDate()}日 — ${endDate.getMonth() + 1}月${endDate.getDate()}日`;
            rangeMetaText = `${rangeStr} · Day ${selDayNum} / ${plan.days.length}`;

            const pct = Number(plan.completion_pct) || 0;
            const targetTierObj = plan.target_tier || {};
            const targetMin = Number(targetTierObj.min_rating) || 2100;
            const targetTierName = String(targetTierObj.name || plan.target_tier_key || '目标段位').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
            const targetShortTier = getCfShortTierName(targetMin);
            const curShortTier = getCfShortTierName(plan.current_rating);
            const curRatingCol = getCfRatingColor(plan.current_rating);
            const targetRatingCol = getCfRatingColor(targetMin);

            const focusNames = (plan.focus_details || []).map((f) => f.zh || TAG_ZH_MAP[f.tag] || f.tag).filter(Boolean);
            const focusPairText = focusNames.length >= 2 ? `${focusNames[0]} × ${focusNames[1]}` : (focusNames[0] || '核心短板');

            // 动态计算 S 型路径高亮进度（至少 14% 起点高亮，随实际完成度平滑爬升至 100%）
            const activeTrailPct = Math.max(14, Math.min(100, pct > 0 ? Math.max(18, pct) : Math.round(14 + ((todayPlanDay - 1) / Math.max(1, plan.days.length - 1)) * 20)));
            const activeDashOffset = (100 - activeTrailPct).toFixed(1);

            const stations = buildRoadmapStations(plan, startDay);
            const stationsHtml = stations.map((st) => {
                const stDays = st.days;
                const isSelStation = stDays.some((d) => d.day === selDayNum);
                const isAllDone = stDays.every((d) => d.completed);
                const defaultTargetDay = (stDays.find((d) => !d.completed) || stDays[0]).day;
                const span = getDaysRatingSpan(stDays);

                if (st.kind === 'pill-day2') {
                    const d = stDays[0];
                    const doneCnt = d.completed_count || 0;
                    const totCnt = d.total_count || (d.tasks || []).length;
                    const focusZh = getDayFocusZh(d, phaseLabelMap);
                    return `
                        <div class="rm-station-row ${st.align}">
                            <button type="button" class="rm-node-pill${isSelStation ? ' is-selected' : ''}${isAllDone ? ' is-completed' : ''}" data-cal-day="${d.day}">
                                <span class="rm-pill-num">${isAllDone ? '✓' : d.day}</span>
                                <span>${st.dateRange} · ${escapeHtml(focusZh)} (${doneCnt}/${totCnt})</span>
                            </button>
                        </div>
                    `;
                }

                if (st.kind === 'start-day1') {
                    const d = stDays[0];
                    const doneCnt = d.completed_count || 0;
                    const totCnt = d.total_count || (d.tasks || []).length;
                    const focusZh = getDayFocusZh(d, phaseLabelMap);
                    const isD1Today = todayPlanDay === d.day;
                    const ratingText = span.min ? (span.min === span.max ? `Rating ${span.min}` : `Rating ${span.min}–${span.max}`) : '热身巩固';
                    return `
                        <div class="rm-station-row ${st.align}">
                            <button type="button" class="rm-node is-start${isSelStation ? ' is-selected' : ''}${isAllDone ? ' is-completed' : ''}" data-cal-day="${d.day}">
                                <span class="rm-badge-circle start${isAllDone ? ' done' : ''}">
                                    <span>D${d.day}</span>
                                    <span>${isAllDone ? '✓' : `${doneCnt}/${totCnt}`}</span>
                                </span>
                                <span class="rm-node-body">
                                    <span class="rm-node-top">
                                        <span class="rm-node-title">阶段一 · 基础巩固${isD1Today ? '（今日）' : ''}</span>
                                        <span class="rm-node-date">${st.dateRange}</span>
                                    </span>
                                    <span class="rm-node-desc">${escapeHtml(focusZh)}核心套路 · ${ratingText}</span>
                                </span>
                            </button>
                        </div>
                    `;
                }

                if (st.kind === 'boss') {
                    const chipsHtml = stDays.length > 1
                        ? `<span class="rm-day-chips">${stDays.map((d) => `<button type="button" class="rm-day-chip${d.day === selDayNum ? ' is-active' : ''}${d.completed ? ' is-done' : ''}" data-cal-day="${d.day}">D${d.day}${d.completed ? ' ✓' : ''}</button>`).join('')}</span>`
                        : '';
                    return `
                        <div class="rm-station-row ${st.align}">
                            <div class="rm-node is-boss${isSelStation ? ' is-selected' : ''}${isAllDone ? ' is-completed' : ''}" role="button" tabindex="0" data-cal-day="${defaultTargetDay}">
                                <span class="rm-badge-circle boss${isAllDone ? ' done' : ''}">${isAllDone ? '✓' : RM_ICONS.trophy}</span>
                                <span class="rm-node-body">
                                    <span class="rm-node-top">
                                        <span class="rm-node-title">阶段三 · 综合验收 Boss 关</span>
                                        <span class="rm-node-date">${st.dateRange}</span>
                                    </span>
                                    <span class="rm-node-desc">${st.daySpan} · 90 分钟限时自测 · 冲刺${escapeHtml(targetShortTier)}</span>
                                    ${chipsHtml}
                                </span>
                            </div>
                        </div>
                    `;
                }

                // 阶段二：专项爬坡（前段 / 高阶冲刺）
                const isHigh = st.kind === 'climb-high';
                const badgeNum = isHigh ? (span.max || span.mid || targetMin) : (span.min || span.mid || targetMin);
                const nodeTitle = isHigh ? '高阶专项冲刺' : '阶段二 · 专项爬坡';
                const rangeDesc = span.min && span.max && span.min !== span.max
                    ? `难度 ${span.min}→${span.max}`
                    : (span.mid ? `目标难度 ~${span.mid}` : '阶梯拔高');
                const nodeDesc = isHigh
                    ? `${focusPairText}交替拔高 · ${rangeDesc}`
                    : `${focusPairText}专项突破 · ${rangeDesc}`;
                const chipsHtml = `<span class="rm-day-chips">${stDays.map((d) => `<button type="button" class="rm-day-chip${d.day === selDayNum ? ' is-active' : ''}${d.completed ? ' is-done' : ''}" data-cal-day="${d.day}">D${d.day}${d.completed ? ' ✓' : ''}</button>`).join('')}</span>`;

                return `
                    <div class="rm-station-row ${st.align}">
                        <div class="rm-node is-climb${isSelStation ? ' is-selected' : ''}${isAllDone ? ' is-completed' : ''}" role="button" tabindex="0" data-cal-day="${defaultTargetDay}">
                            <span class="rm-badge-circle climb${isAllDone ? ' done' : ''}">${isAllDone ? '✓' : badgeNum}</span>
                            <span class="rm-node-body">
                                <span class="rm-node-top">
                                    <span class="rm-node-title">${nodeTitle}</span>
                                    <span class="rm-node-date">${st.daySpan} · ${st.dateRange}</span>
                                </span>
                                <span class="rm-node-desc">${escapeHtml(nodeDesc)}</span>
                                ${chipsHtml}
                            </span>
                        </div>
                    </div>
                `;
            }).join('');

            // 右侧：当前选中日任务卡
            const activeDayObj = plan.days[selDayNum - 1] || plan.days[0];
            const activeDate = new Date(startDay.getTime() + (activeDayObj.day - 1) * 86400000);
            const activeDateLabel = `${activeDate.getMonth() + 1}月${activeDate.getDate()}日 ${wkNames[activeDate.getDay()]}`;
            const isSelToday = activeDayObj.day === todayPlanDay;
            const activeStageTitle = stageTitleMap[activeDayObj.phase] || activeDayObj.phase_label || '专项训练';
            const cleanGoal = String(activeDayObj.goal || '').replace(/，找回 1A 手感/g, '');

            let focusAssigned = false;
            const questsHtml = (activeDayObj.tasks || []).map((t) => {
                const tUrl = resolveProblemUrl(t);
                const starred = isBookmarked(t.id);
                const tags = Array.isArray(t.tag) ? t.tag.slice(0, 3) : [];
                const tagsHtml = tags.map((tg) => `<span class="rm-tag-chip">${escapeHtml(tg)}</span>`).join('');
                const rCol = getCfRatingColor(t.rating);

                if (t.solved) {
                    return `
                        <article class="rm-quest-card is-ac">
                            <div class="rm-quest-top">
                                <div class="rm-quest-title-wrap">
                                    <span class="rm-ac-ico">${RM_ICONS.checkCircle}</span>
                                    <h4 class="rm-quest-title"><a href="${escapeHtml(tUrl)}" target="_blank" rel="noopener">${escapeHtml(t.id)} · ${escapeHtml(t.title || t.id)}</a></h4>
                                </div>
                                <span class="rm-ac-pill">已 AC</span>
                            </div>
                            <div class="rm-quest-meta">
                                <div class="rm-tag-list">${tagsHtml}</div>
                                <div style="display:inline-flex;align-items:center;gap:8px">
                                    <span class="rm-quest-rating" style="color:${rCol}">Rating ${t.rating || '—'}</span>
                                    <button class="rm-star-btn is-sm btn-plan-star${starred ? ' starred' : ''}" data-plan-pid="${escapeHtml(t.id)}" type="button" title="${starred ? '移出补题本' : '加入补题本'}">${starred ? ICONS.starFill : ICONS.star}</button>
                                </div>
                            </div>
                        </article>
                    `;
                }

                if (!focusAssigned) {
                    focusAssigned = true;
                    return `
                        <article class="rm-quest-card is-focus">
                            <div class="rm-quest-top">
                                <div style="min-width:0">
                                    <span class="rm-quest-kicker">${isSelToday ? '下一题冲刺' : '本关主攻题'}</span>
                                    <h4 class="rm-quest-title"><a href="${escapeHtml(tUrl)}" target="_blank" rel="noopener">${escapeHtml(t.id)} · ${escapeHtml(t.title || t.id)}</a></h4>
                                </div>
                                <span class="rm-quest-rating" style="color:${rCol}">${t.rating || '—'}</span>
                            </div>
                            ${tagsHtml ? `<div class="rm-tag-list">${tagsHtml}</div>` : ''}
                            <div class="rm-quest-actions">
                                <a class="rm-cta-primary" href="${escapeHtml(tUrl)}" target="_blank" rel="noopener">
                                    <span>去挑战</span>
                                    ${RM_ICONS.arrowOut}
                                </a>
                                <button class="rm-star-btn btn-plan-star${starred ? ' starred' : ''}" data-plan-pid="${escapeHtml(t.id)}" type="button" title="${starred ? '移出补题本' : '加入补题本'}">${starred ? ICONS.starFill : ICONS.star}</button>
                            </div>
                        </article>
                    `;
                }

                return `
                    <article class="rm-quest-card">
                        <div class="rm-quest-top">
                            <div style="min-width:0">
                                <h4 class="rm-quest-title"><a href="${escapeHtml(tUrl)}" target="_blank" rel="noopener">${escapeHtml(t.id)} · ${escapeHtml(t.title || t.id)}</a></h4>
                            </div>
                            <span class="rm-quest-rating" style="color:${rCol}">${t.rating || '—'}</span>
                        </div>
                        <div class="rm-quest-meta">
                            <div class="rm-tag-list">${tagsHtml}</div>
                            <div style="display:inline-flex;align-items:center;gap:6px">
                                <a class="rm-cta-compact" href="${escapeHtml(tUrl)}" target="_blank" rel="noopener">去挑战 ${RM_ICONS.arrowOut}</a>
                                <button class="rm-star-btn is-sm btn-plan-star${starred ? ' starred' : ''}" data-plan-pid="${escapeHtml(t.id)}" type="button" title="${starred ? '移出补题本' : '加入补题本'}">${starred ? ICONS.starFill : ICONS.star}</button>
                            </div>
                        </div>
                    </article>
                `;
            }).join('');

            const weaknessPillsHtml = (plan.focus_details || []).map((f, idx) => {
                const gapTxt = f.gap > 0 ? ` (差 ${f.gap})` : '';
                return `<span class="rm-weakness-pill${idx === 0 ? ' is-primary' : ''}">${escapeHtml(f.zh || f.tag)} θ ${f.theta} → ${f.target_p50}${gapTxt}</span>`;
            }).join('');

            bodyHtml = `
                <div class="rm-grid">
                    <!-- 左栏：S 型攀登路径 -->
                    <section class="rm-path-card" aria-label="冲分攀登路径">
                        <div class="rm-path-head">
                            <div>
                                <span class="rm-eyebrow">阶段攀登轨迹</span>
                                <h4 class="rm-path-title">${escapeHtml(curShortTier)} ${plan.current_rating} → ${escapeHtml(targetShortTier)} ${targetMin}+ 里程碑</h4>
                            </div>
                            <div class="rm-legend">
                                <span class="rm-legend-item"><i class="rm-dot cobalt"></i>当前焦点</span>
                                <span class="rm-legend-item"><i class="rm-dot emerald"></i>已通关</span>
                                <span class="rm-legend-item"><i class="rm-dot gold"></i>${escapeHtml(targetShortTier)}验收</span>
                            </div>
                        </div>

                        <div class="rm-trail-stage">
                            <svg class="rm-trail-svg" viewBox="0 0 600 540" fill="none" preserveAspectRatio="none" aria-hidden="true">
                                <path class="rm-trail-base" d="M 118 486 C 118 398, 466 416, 466 330 C 466 244, 134 268, 134 182 C 134 96, 466 116, 466 56" />
                                <path class="rm-trail-active" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${activeDashOffset}" d="M 118 486 C 118 398, 466 416, 466 330 C 466 244, 134 268, 134 182 C 134 96, 466 116, 466 56" />
                            </svg>
                            <div class="rm-stations">${stationsHtml}</div>
                        </div>

                        <div class="rm-path-foot">
                            <span>共 3 个训练阶段 · ${plan.days.length} 天总计 ${plan.total_tasks || 0} 题</span>
                            <span class="rm-path-foot-stat">当前已完成 ${plan.completed_tasks || 0} / ${plan.total_tasks || 0} 题 (${pct}%)</span>
                        </div>
                    </section>

                    <!-- 右栏：冲分进度 Hero + 今日通关任务 -->
                    <aside class="rm-side-col" aria-label="今日通关任务">
                        <div class="rm-hero-card">
                            <div class="rm-hero-top">
                                <span>冲分进度 · ${escapeHtml(plan.cf_handle || '当前账号')}</span>
                                <span class="rm-hero-pct">Day ${todayPlanDay} / ${plan.days.length} · ${pct}%</span>
                            </div>
                            <div class="rm-hero-climb">
                                <span class="rm-hero-num" style="color:${curRatingCol}">${plan.current_rating}</span>
                                <span class="rm-hero-arrow">${RM_ICONS.arrowRight}</span>
                                <span class="rm-hero-num" style="color:${targetRatingCol}">${targetMin}+</span>
                                <span class="rm-hero-tier-lbl">${escapeHtml(targetTierName)}</span>
                            </div>
                            <div class="rm-progress-track">
                                <div class="rm-progress-fill" style="width:${pct}%"></div>
                            </div>
                        </div>

                        <div class="rm-mission-card">
                            <div class="rm-mission-main">
                                <div class="rm-mission-head">
                                    <div>
                                        <span class="rm-mission-eyebrow">${isSelToday ? '今日任务' : '日程任务'} · Day ${activeDayObj.day} · ${activeDateLabel}</span>
                                        <h4 class="rm-mission-title">${escapeHtml(activeStageTitle)}</h4>
                                    </div>
                                    <div class="rm-day-stepper">
                                        <button class="rm-step-btn" id="btnCalPrevDay" type="button"${selDayNum <= 1 ? ' disabled' : ''}>上一天</button>
                                        <button class="rm-step-btn${isSelToday ? ' is-current' : ''}" id="btnCalToday" type="button">今天</button>
                                        <button class="rm-step-btn" id="btnCalNextDay" type="button"${selDayNum >= plan.days.length ? ' disabled' : ''}>下一天</button>
                                    </div>
                                </div>
                                ${cleanGoal ? `<p class="rm-mission-goal">${escapeHtml(cleanGoal)}</p>` : ''}
                                <div class="rm-quest-list">${questsHtml}</div>
                            </div>

                            ${weaknessPillsHtml ? `
                                <div class="rm-weakness-foot">
                                    <span class="rm-weakness-label">薄弱项能力缺口</span>
                                    <div class="rm-weakness-pills">${weaknessPillsHtml}</div>
                                </div>
                            ` : ''}
                        </div>
                    </aside>
                </div>
            `;
        }

        root.innerHTML = `
            <div class="rm-shell">
                <div class="rm-header">
                    <div class="rm-header-left">
                        <h3 class="rm-title">冲分路线图</h3>
                        <span class="rm-range-meta">${escapeHtml(rangeMetaText)}</span>
                    </div>
                    <div class="rm-controls">
                        <select id="plannerTierSelect" class="rm-select-pill is-gold" aria-label="目标段位">${tierOptions}</select>
                        <select id="plannerDaysSelect" class="rm-select-pill" aria-label="训练周期">
                            <option value="7"${durDays === 7 ? ' selected' : ''}>7 天</option>
                            <option value="14"${durDays === 14 ? ' selected' : ''}>14 天</option>
                        </select>
                        ${plan ? `<button class="rm-btn-sync" id="btnSyncPlanner" type="button">${RM_ICONS.sync}<span>同步打卡</span></button>` : ''}
                        <button class="${plan ? 'rm-btn-regen' : 'rm-btn-start'}" id="btnGeneratePlanner" type="button">${plan ? `${RM_ICONS.refresh}<span>重新生成</span>` : '生成计划'}</button>
                    </div>
                </div>
                ${bodyHtml}
            </div>
        `;

        const tierSel = $('plannerTierSelect');
        if (tierSel) tierSel.addEventListener('change', () => { state.plannerTierKey = tierSel.value; });
        const daysSel = $('plannerDaysSelect');
        if (daysSel) daysSel.addEventListener('change', () => { state.plannerDurationDays = Number(daysSel.value) || 14; });
        const genBtn = $('btnGeneratePlanner');
        if (genBtn) genBtn.addEventListener('click', generateTrainingPlan);
        const genEmptyBtn = $('btnGeneratePlannerEmpty');
        if (genEmptyBtn) genEmptyBtn.addEventListener('click', generateTrainingPlan);
        const syncBtn = $('btnSyncPlanner');
        if (syncBtn) syncBtn.addEventListener('click', syncTrainingPlanProgress);

        root.querySelectorAll('[data-cal-day]').forEach((el) => {
            const selectDay = (e) => {
                e.stopPropagation();
                state.plannerSelectedDay = Number(el.dataset.calDay) || 1;
                renderPlannerPanel();
            };
            el.addEventListener('click', selectDay);
            if (el.tagName !== 'BUTTON') {
                el.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectDay(e);
                    }
                });
            }
        });
        const prevBtn = $('btnCalPrevDay');
        if (prevBtn) {
            prevBtn.addEventListener('click', () => {
                if (state.plannerSelectedDay > 1) {
                    state.plannerSelectedDay -= 1;
                    renderPlannerPanel();
                }
            });
        }
        const nextBtn = $('btnCalNextDay');
        if (nextBtn) {
            nextBtn.addEventListener('click', () => {
                if (plan && state.plannerSelectedDay < plan.days.length) {
                    state.plannerSelectedDay += 1;
                    renderPlannerPanel();
                }
            });
        }
        const todayBtn = $('btnCalToday');
        if (todayBtn && plan) {
            todayBtn.addEventListener('click', () => {
                state.plannerSelectedDay = 0;
                renderPlannerPanel();
            });
        }
        if (plan) {
            const activeDayObj = plan.days[(state.plannerSelectedDay || 1) - 1];
            const taskMap = new Map(((activeDayObj && activeDayObj.tasks) || []).map((t) => [String(t.id), t]));
            root.querySelectorAll('.btn-plan-star').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const task = taskMap.get(String(btn.dataset.planPid || ''));
                    if (task) {
                        await toggleBookmark(task);
                        renderPlannerPanel();
                    }
                });
            });
        }
    }

    async function generateTrainingPlan() {
        const btn = $('btnGeneratePlanner') || $('btnGeneratePlannerEmpty');
        if (btn) { btn.disabled = true; btn.textContent = '规划生成中...'; }
        await ensureCloudSession();
        const handle = (($('profileHandleInput') && $('profileHandleInput').value) || (state.profileData && state.profileData.username) || (state.account && state.account.verified_handle) || state.handleInput || '').trim();
        const cleanHandle = isManualRatingInput(handle) ? '' : handle;
        let curRating = (state.profileData && Number(state.profileData.rating)) || 1400;
        let clientProfile = null;
        if (cleanHandle) {
            const infoRes = await fetchCfUserInfoDetailed(cleanHandle);
            if (infoRes.status === 'ok' && infoRes.profile && infoRes.profile.rating > 0) {
                curRating = infoRes.profile.rating;
            }
            const cfProf = await fetchCfClientProfile(cleanHandle);
            if (cfProf && cfProf.profile) clientProfile = cfProf.profile;
        }
        const targetKey = ($('plannerTierSelect') && $('plannerTierSelect').value) || state.plannerTierKey || '';
        const durDays = Number(($('plannerDaysSelect') && $('plannerDaysSelect').value) || state.plannerDurationDays || 14);
        const res = await apiCloud('POST', '/planner/generate', {
            cf_handle: cleanHandle,
            current_rating: curRating,
            target_tier_key: targetKey,
            duration_days: durDays,
            client_profile: clientProfile,
        });
        if (btn) { btn.disabled = false; btn.textContent = '重新生成'; }
        if (!res.ok || !res.data || !res.data.plan) {
            showToast((res.data && res.data.detail) || '生成冲分路线失败', 'error');
            return;
        }
        state.trainingPlan = res.data.plan;
        state.plannerTierKey = res.data.plan.target_tier_key;
        state.plannerDurationDays = res.data.plan.duration_days;
        state.plannerSelectedDay = 1;
        renderPlannerPanel();
        showToast(`已生成 ${res.data.plan.duration_days} 天冲分路线图！`, 'success');
    }

    async function syncTrainingPlanProgress() {
        const btn = $('btnSyncPlanner');
        if (btn) { btn.disabled = true; btn.textContent = '同步中...'; }
        const handle = (state.trainingPlan && state.trainingPlan.cf_handle) || (state.account && state.account.verified_handle) || '';
        let solvedIds = null;
        if (handle) {
            const cfProf = await fetchCfClientProfile(handle, true);
            if (cfProf && cfProf.solvedSet) {
                solvedIds = Array.from(cfProf.solvedSet);
                if (cfProf.solvedTimestamps) maybeTriggerDelayedAttribution(handle, cfProf.solvedTimestamps, true);
            }
        }
        const res = await apiCloud('POST', '/planner/sync', { solved_ids: solvedIds });
        if (btn) { btn.disabled = false; btn.innerHTML = `${RM_ICONS.sync}<span>同步打卡</span>`; }
        if (!res.ok || !res.data || !res.data.plan) {
            showToast((res.data && res.data.detail) || '同步进度失败', 'error');
            return;
        }
        state.trainingPlan = res.data.plan;
        renderPlannerPanel();
        showToast(`进度已同步：已完成 ${res.data.plan.completed_tasks}/${res.data.plan.total_tasks} 题 (${res.data.plan.completion_pct}%)`, 'success');
    }

    // ==================== 在线 A/B 实验埋点与 7 日延迟 AC 归因看板 ====================
    function updateExpBucketPill() {
        const el = $('expBucketPillText');
        if (!el) return;
        const b = state.lastRecMeta && state.lastRecMeta.bucket;
        if (b === 'A') el.textContent = '对照组 A · 实验看板';
        else if (b === 'B') el.textContent = '实验组 B · 实验看板';
        else el.textContent = 'A/B 实验';
    }

    function reportExperimentImpressions(meta, username, items) {
        if (!meta || !meta.request_id || !Array.isArray(items) || !items.length) return;
        apiCloud('POST', '/experiments/impressions', {
            request_id: meta.request_id,
            experiment_id: meta.experiment_id || 'rec_v2_dyn_irt_fb',
            bucket: meta.bucket || 'B',
            cf_handle: username || (state.account && state.account.verified_handle) || '',
            items: items.slice(0, 20).map((it) => ({
                id: String(it.id || ''),
                rating: Number(it.rating) || 0,
                solve_prob: Number(it.solve_prob) || 0.5,
            })),
        }, Boolean(state.token)).catch(() => {});
    }

    function reportExperimentEvent(eventType, problemId) {
        if (!problemId) return;
        const handle = (state.account && state.account.verified_handle) || (state.activeUserInfo && state.activeUserInfo.handle) || '';
        apiCloud('POST', '/experiments/event', {
            event_type: eventType,
            problem_id: String(problemId),
            request_id: (state.lastRecMeta && state.lastRecMeta.request_id) || '',
            cf_handle: handle,
        }, Boolean(state.token)).catch(() => {});
    }

    function maybeTriggerDelayedAttribution(handle, solvedTimestamps, force = false) {
        const clean = String(handle || '').trim();
        if (!clean || !solvedTimestamps) return;
        const now = Date.now();
        if (!force && state.lastAttributedHandle === clean.toLowerCase() && (now - state.lastAttributedTs) < 5 * 60 * 1000) {
            return;
        }
        state.lastAttributedHandle = clean.toLowerCase();
        state.lastAttributedTs = now;
        apiCloud('POST', '/experiments/attribute', {
            cf_handle: clean,
            solved_timestamps: solvedTimestamps,
        }, Boolean(state.token)).catch(() => {});
    }

    async function openExpDashboardModal() {
        $('expDashboardModal').hidden = false;
        $('expModalBody').innerHTML = '<div style="padding:24px;text-align:center;color:var(--ink-3)">正在加载 A/B 实验与 7 日延迟 AC 归因指标...</div>';
        const res = await apiCloud('GET', '/experiments/summary?days=30', null, false);
        if (!res.ok || !res.data || !res.data.buckets) {
            $('expModalBody').innerHTML = `<div class="empty-card"><h3>加载实验数据失败</h3><p>${escapeHtml((res.data && res.data.detail) || '请稍后重试')}</p></div>`;
            return;
        }
        renderExpDashboardModal(res.data);
    }

    function closeExpDashboardModal() {
        $('expDashboardModal').hidden = true;
    }

    function renderExpDashboardModal(data) {
        const a = data.buckets.A || {};
        const b = data.buckets.B || {};
        const sig = data.significance || {};
        const acSig = sig.ac_7d || {};
        const ctrSig = sig.ctr || {};
        const skipSig = sig.skip || {};

        const fmtSig = (s) => {
            const diff = Number(s.lift_abs || 0);
            const sign = diff > 0 ? '+' : '';
            const rel = s.lift_rel_pct != null ? `（相对 ${s.lift_rel_pct > 0 ? '+' : ''}${s.lift_rel_pct}%）` : '';
            const pTxt = s.p_value != null ? `p=${s.p_value}` : 'p=1.0';
            return `${sign}${diff.toFixed(2)}pp ${rel} · ${pTxt}${s.significant ? ' ✅显著' : '（样本累积中）'}`;
        };

        const renderCard = (m, isTreat) => `
            <div class="ab-card${isTreat ? ' treatment' : ''}">
                <div style="font-size:13.5px;font-weight:700;margin-bottom:8px">${escapeHtml(m.label || m.bucket)}</div>
                <div class="ab-metric-row"><span>总曝光题目数 / 请求数</span><strong>${m.impressions || 0} / ${m.requests || 0}</strong></div>
                <div class="ab-metric-row"><span>覆盖独立选手</span><strong>${m.unique_users || 0}</strong></div>
                <div class="ab-metric-row"><span>点击率 (CTR)</span><strong>${m.ctr_pct || 0}% (${m.clicks || 0})</strong></div>
                <div class="ab-metric-row"><span>收藏转化率</span><strong>${m.bookmark_rate_pct || 0}% (${m.bookmarks || 0})</strong></div>
                <div class="ab-metric-row"><span>跳过率 (越低越好)</span><strong>${m.skip_rate_pct || 0}% (${m.skips || 0})</strong></div>
                <div class="ab-metric-row"><span>7 日真实 AC 转化率</span><strong style="color:var(--ok)">${m.ac_7d_rate_pct || 0}% (${m.ac_7d_count || 0})</strong></div>
                <div class="ab-metric-row"><span>排序质量 NDCG@6</span><strong>${Number(m.ndcg_at_6 || 0).toFixed(4)}</strong></div>
                <div class="ab-metric-row"><span>中位 AC 耗时</span><strong>${m.median_time_to_ac_min != null ? `${m.median_time_to_ac_min} min` : '—'}</strong></div>
            </div>
        `;

        const curBkt = state.lastRecMeta && state.lastRecMeta.bucket ? `当前请求命中分桶：<strong>${state.lastRecMeta.bucket}</strong>（${state.lastRecMeta.request_id}）` : '在「个人推题」点击生成题单后即可自动分配并记录实验分桶';

        $('expModalBody').innerHTML = `
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;font-size:12.5px;color:var(--ink-2)">
                <span>实验 ID：<code>${escapeHtml(data.experiment_id || '')}</code> · 统计窗口近 ${data.window_days || 30} 天 · ${curBkt}</span>
                <button class="btn btn-primary btn-xs" id="btnRunAttributionNow" type="button">立即执行 7 日 AC 归因</button>
            </div>
            <div class="ab-grid">
                ${renderCard(a, false)}
                ${renderCard(b, true)}
            </div>
            <div class="fsrs-variant-card" style="margin-top:8px">
                <div style="font-size:12.5px;font-weight:700;margin-bottom:6px">双比例 Z 检验（B 相对 A）</div>
                <div class="ab-metric-row"><span>7 日真实 AC 转化率差值</span><strong>${fmtSig(acSig)}</strong></div>
                <div class="ab-metric-row"><span>CTR 点击率差值</span><strong>${fmtSig(ctrSig)}</strong></div>
                <div class="ab-metric-row"><span>跳过率差值</span><strong>${fmtSig(skipSig)}</strong></div>
            </div>
        `;

        const attrBtn = $('btnRunAttributionNow');
        if (attrBtn) {
            attrBtn.addEventListener('click', async () => {
                attrBtn.disabled = true;
                attrBtn.textContent = '归因中...';
                const h = (state.account && state.account.verified_handle) || (state.activeUserInfo && state.activeUserInfo.handle) || (isManualRatingInput(state.handleInput) ? '' : state.handleInput) || '';
                let solvedTs = null;
                if (h) {
                    const cfProf = await fetchCfClientProfile(h, true);
                    if (cfProf && cfProf.solvedTimestamps) solvedTs = cfProf.solvedTimestamps;
                }
                const r = await apiCloud('POST', '/experiments/attribute', { cf_handle: h, solved_timestamps: solvedTs });
                showToast(r.ok ? `归因完成：新匹配 ${r.data && r.data.attributed || 0} 条 7 日内真实 AC 转化` : '归因请求失败', r.ok ? 'success' : 'error');
                await openExpDashboardModal();
            });
        }
    }

    function rerenderActiveList() {
        if (state.tab === 'home') renderHomeView();
        else if (state.tab === 'personal' || state.tab === 'upsolve') renderPersonalList();
        else if (state.tab === 'team') renderTeamView();
        else if (state.tab === 'bookmarks') renderBookmarksView();
        else if (state.tab === 'similar' && state.similarItems.length) {
            renderProblemSheet($('similarList'), state.similarItems, { forceShowTags: true });
        }
    }

    function setSecretInputVisibility(inputId, btnId, visible) {
        const inp = $(inputId);
        const btn = $(btnId);
        if (!inp || !btn) return;
        inp.type = visible ? 'text' : 'password';
        btn.innerHTML = visible ? ICONS.eyeOff : ICONS.eye;
        btn.title = visible ? '隐藏密钥' : '显示密钥';
    }

    function saveLoginPrefs() {
        try {
            localStorage.setItem(STORAGE.LOGIN_PREFS, JSON.stringify({
                mode: state.loginMode,
                ttlDays: state.loginTtlDays,
                remember: state.loginRemember,
            }));
        } catch (_) {}
    }

    function getSelectedLoginPolicy() {
        const mode = state.loginMode === 'temp' ? 'temp' : 'long';
        const ttlDays = mode === 'temp' ? 0 : (Number(state.loginTtlDays) || 0);
        const remember = mode === 'long' && Boolean($('chkRememberDevice') ? $('chkRememberDevice').checked : state.loginRemember);
        return { session_mode: mode, ttl_days: ttlDays, remember_device: remember };
    }

    function loadTrustedDevices() {
        const arr = loadJson(STORAGE.TRUSTED_DEVICES, []);
        return Array.isArray(arr) ? arr.filter((x) => x && x.device_token && x.handle) : [];
    }

    function saveTrustedDevice(entry) {
        if (!entry || !entry.device_token || !entry.handle) return;
        const list = loadTrustedDevices().filter(
            (x) => x.handle.toLowerCase() !== entry.handle.toLowerCase() && x.account_id !== entry.account_id
        );
        list.unshift({
            account_id: entry.account_id || '',
            handle: entry.handle,
            avatar: entry.avatar || '',
            device_token: entry.device_token,
            saved_at: Date.now(),
        });
        saveJson(STORAGE.TRUSTED_DEVICES, list.slice(0, 5));
    }

    function removeTrustedDeviceLocal(deviceToken) {
        if (!deviceToken) return;
        const list = loadTrustedDevices().filter((x) => x.device_token !== deviceToken);
        saveJson(STORAGE.TRUSTED_DEVICES, list);
    }

    function findTrustedDeviceForAccount(accountId, handle) {
        const list = loadTrustedDevices();
        const hl = String(handle || '').toLowerCase();
        return list.find((x) => (accountId && x.account_id === accountId) || (hl && x.handle.toLowerCase() === hl)) || null;
    }

    function formatSessionBadge(acc) {
        const isTemp = (acc && acc.session_mode === 'temp') || state.sessionMode === 'temp';
        const expMs = acc && acc.expires_at_ms ? Number(acc.expires_at_ms) : 0;
        if (isTemp) {
            if (expMs > Date.now()) {
                const remMin = Math.max(1, Math.round((expMs - Date.now()) / 60000));
                const h = Math.floor(remMin / 60);
                const m = remMin % 60;
                return { text: h > 0 ? `临时登录 · 剩 ${h} 小时 ${m} 分` : `临时登录 · 剩 ${m} 分钟`, isTemp: true };
            }
            return { text: '临时登录 · 关闭页面退出', isTemp: true };
        }
        if (!expMs || Number(acc && acc.ttl_days) === 0) {
            return { text: '长期登录 · 永久有效', isTemp: false };
        }
        const remDays = Math.max(1, Math.ceil((expMs - Date.now()) / 86400000));
        return { text: `长期登录 · 剩 ${remDays} 天`, isTemp: false };
    }

    function syncLoginPolicyUI() {
        const isTemp = state.loginMode === 'temp';
        document.querySelectorAll('#authModePills .policy-pill').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.mode === state.loginMode);
        });
        document.querySelectorAll('#authTtlPills .policy-pill').forEach((btn) => {
            btn.classList.toggle('active', Number(btn.dataset.ttl) === Number(state.loginTtlDays));
        });
        if ($('authLongTtlRow')) $('authLongTtlRow').hidden = isTemp;
        if ($('authTempHint')) $('authTempHint').hidden = !isTemp;
        if ($('chkRememberDevice')) $('chkRememberDevice').checked = Boolean(state.loginRemember);
    }

    function syncVerifiedModalFields() {
        const acc = state.account || {};
        $('verifiedHandleDisplay').textContent = acc.verified_handle || '';
        $('verifiedMetaDisplay').textContent = `${acc.device_count || 1} 台活跃设备 · ${state.bookmarks.length} 道补题本`;
        const badge = formatSessionBadge(acc);
        const badgeEl = $('verifiedSessionBadge');
        if (badgeEl) {
            badgeEl.textContent = badge.text;
            badgeEl.classList.toggle('temp', badge.isTemp);
        }
        const apiInp = $('verifiedApiKeyInput');
        if (apiInp) apiInp.value = acc.api_key || '';
        const td = findTrustedDeviceForAccount(acc.account_id, acc.verified_handle);
        if ($('logoutForgetWrap')) {
            $('logoutForgetWrap').hidden = !td;
        }
    }

    function renderTrustedDevicesList() {
        const box = $('trustedDevicesBox');
        const listEl = $('trustedDevicesList');
        if (!box || !listEl) return;
        const list = loadTrustedDevices();
        if (!list.length) {
            box.hidden = true;
            listEl.innerHTML = '';
            return;
        }
        box.hidden = false;
        listEl.innerHTML = list.map((item, idx) => {
            const av = item.avatar
                ? `<img class="trusted-avatar" src="${escapeHtml(proxyAvatarUrl(item.avatar))}" alt="">`
                : `<span class="trusted-avatar">${escapeHtml(item.handle.slice(0, 2).toUpperCase())}</span>`;
            return `
                <div class="trusted-item" data-td-idx="${idx}">
                    <div class="trusted-left">
                        ${av}
                        <div class="trusted-meta">
                            <div class="trusted-handle">${escapeHtml(item.handle)}</div>
                            <div class="trusted-sub">本机已认证 · 免验证重登</div>
                        </div>
                    </div>
                    <div class="trusted-actions">
                        <button class="btn btn-primary btn-xs btn-td-login" type="button" data-td-idx="${idx}">一键登录</button>
                        <button class="btn btn-glass btn-xs btn-td-forget" type="button" data-td-idx="${idx}" title="移除本机快捷登录">移除</button>
                    </div>
                </div>
            `;
        }).join('');

        listEl.querySelectorAll('.btn-td-login').forEach((btn) => {
            btn.addEventListener('click', () => {
                const entry = list[Number(btn.dataset.tdIdx)];
                if (entry) loginWithTrustedDevice(entry, btn);
            });
        });
        listEl.querySelectorAll('.btn-td-forget').forEach((btn) => {
            btn.addEventListener('click', () => {
                const entry = list[Number(btn.dataset.tdIdx)];
                if (entry) forgetTrustedDevice(entry);
            });
        });
    }

    async function completeVerifiedLogin(data, toastText) {
        const sessionMode = data.session_mode === 'temp' ? 'temp' : 'long';
        persistActiveToken(data.token, sessionMode);
        localStorage.removeItem(STORAGE.EXPLICIT_LOGOUT);
        if (data.verified_handle) {
            state.handleInput = data.verified_handle;
            localStorage.setItem(STORAGE.HANDLE, state.handleInput);
            syncHandleInputs();
        }
        if (data.trusted_device_token && data.verified_handle && sessionMode === 'long') {
            const info = await fetchCfUserInfo(data.verified_handle);
            saveTrustedDevice({
                account_id: data.account_id || '',
                handle: data.verified_handle,
                avatar: info ? info.avatar : '',
                device_token: data.trusted_device_token,
            });
        }
        state.workspaceUpdatedAt = 0;
        await Promise.all([refreshCloudData(true), loadTierBenchmarks(false)]);
        notifyBridgeToken();
        closeAuthModal();
        showToast(toastText, 'success');
        if (state.duelPendingAcceptCode) {
            const dcode = state.duelPendingAcceptCode;
            state.duelPendingAcceptCode = '';
            await acceptActiveDuel(dcode);
        } else if (state.orgPendingInviteCode && state.orgPendingInviteToken) {
            const code = state.orgPendingInviteCode;
            const tok = state.orgPendingInviteToken;
            state.orgPendingInviteCode = '';
            state.orgPendingInviteToken = '';
            await joinOrgByInviteLink(code, tok);
        } else if (state.tab === 'orgs') {
            loadMyOrgs();
        } else if (state.tab === 'duel') {
            if (state.activeDuel) openDuelRoom(state.activeDuel.code);
            else loadDuelHub();
        }
    }

    async function loginWithTrustedDevice(entry, btnEl) {
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = '登录中...';
        }
        const policy = getSelectedLoginPolicy();
        const res = await fetchJsonWithTimeout(`${BASE_PREFIX}/api/v1/auth/trusted/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                device_token: entry.device_token,
                device_label: 'web',
                session_mode: policy.session_mode,
                ttl_days: policy.ttl_days,
            }),
        }, 10000);
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.textContent = '一键登录';
        }
        if (!res.ok || !res.data || !res.data.token) {
            if (res.status === 401) {
                removeTrustedDeviceLocal(entry.device_token);
                renderTrustedDevicesList();
            }
            showToast((res.data && res.data.detail) || '快捷登录已失效，请重新验证或用 API Key 登录', 'error');
            return;
        }
        const modeHint = res.data.session_mode === 'temp' ? '（临时登录 4 小时）' : '';
        await completeVerifiedLogin(res.data, `欢迎回来，${res.data.verified_handle}${modeHint}`);
    }

    async function forgetTrustedDevice(entry) {
        removeTrustedDeviceLocal(entry.device_token);
        renderTrustedDevicesList();
        await fetchJsonWithTimeout(`${BASE_PREFIX}/api/v1/auth/trusted/forget`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device_token: entry.device_token }),
        }, 8000);
        showToast(`已移除 ${entry.handle} 的本机快捷登录记录`, 'info');
    }

    // ==================== CF CE 认证弹窗 ====================
    function openAuthModal(forceChallengeForm = false) {
        $('authModal').hidden = false;
        $('syncKeyInput').value = '';
        setSecretInputVisibility('syncKeyInput', 'btnToggleSyncKeyVis', false);
        setSecretInputVisibility('verifiedApiKeyInput', 'btnToggleApiKeyVis', false);
        $('authErr1').hidden = true;
        $('authErr2').hidden = true;
        if ($('authKeyErr')) $('authKeyErr').hidden = true;
        if ($('resetKeyConfirmBox')) $('resetKeyConfirmBox').hidden = true;
        if ($('chkLogoutForgetDevice')) $('chkLogoutForgetDevice').checked = false;

        const isVerified = state.account && state.account.is_verified && state.account.verified_handle;
        if (isVerified && !forceChallengeForm) {
            $('authVerifiedBox').hidden = false;
            $('authLoginPanel').hidden = true;
            syncVerifiedModalFields();
        } else {
            $('authVerifiedBox').hidden = true;
            $('authLoginPanel').hidden = false;
            $('authStep1').hidden = false;
            $('authStep2').hidden = true;
            syncLoginPolicyUI();
            renderTrustedDevicesList();
            const { username } = parseHandleOrRating(state.handleInput);
            $('ceHandleInput').value = username || state.account.verified_handle || '';
        }
    }

    function closeAuthModal() {
        $('authModal').hidden = true;
        if (state.challengeTimer) { clearInterval(state.challengeTimer); state.challengeTimer = null; }
    }

    async function startCfChallenge() {
        const handle = $('ceHandleInput').value.trim();
        const errEl = $('authErr1');
        errEl.hidden = true;
        if (!handle) { errEl.textContent = '请输入 Codeforces 用户名'; errEl.hidden = false; return; }
        const btn = $('btnStartChallenge');
        btn.disabled = true;
        btn.textContent = '获取中...';

        const res = await apiCloud('POST', '/auth/cf/challenge', { handle }, false);
        btn.disabled = false;
        btn.textContent = '获取验证题';

        if (!res.ok || !res.data || !res.data.challenge_id) {
            errEl.textContent = (res.data && res.data.detail) || '发起认证失败，请检查用户名';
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
        btn.textContent = '核验中...';

        const policy = getSelectedLoginPolicy();
        const res = await apiCloud('POST', '/auth/cf/verify', {
            challenge_id: state.challenge.challenge_id,
            device_label: 'web',
            session_mode: policy.session_mode,
            ttl_days: policy.ttl_days,
            remember_device: policy.remember_device,
        }, Boolean(state.token));

        btn.disabled = false;
        btn.textContent = '我交好了，检查一下';

        if (!res.ok || !res.data || !res.data.ok) {
            errEl.textContent = (res.data && res.data.detail) || '暂未检测到新的 CE 提交，请稍等 3 秒重试';
            errEl.hidden = false;
            return;
        }

        const extra = res.data.merged_from_anon ? '（已合并本地临时补题本）' : '';
        const modeHint = res.data.session_mode === 'temp' ? ' · 临时登录' : '';
        await completeVerifiedLogin(res.data, `认证成功：${res.data.verified_handle}${modeHint}${extra}`);
    }

    async function confirmResetApiKey() {
        const btn = $('btnConfirmResetKey');
        btn.disabled = true;
        btn.textContent = '重置中...';
        const revokeOthers = Boolean($('chkResetRevokeOthers') && $('chkResetRevokeOthers').checked);
        const revokeTrusted = Boolean($('chkResetRevokeTrusted') && $('chkResetRevokeTrusted').checked);
        const myTd = findTrustedDeviceForAccount(state.account.account_id, state.account.verified_handle);
        const res = await apiCloud('POST', '/auth/api-key/reset', {
            revoke_other_sessions: revokeOthers,
            revoke_trusted_devices: revokeTrusted,
            keep_trusted_device_token: myTd ? myTd.device_token : '',
        }, true);
        btn.disabled = false;
        btn.textContent = '确认重置密钥';

        if (!res.ok || !res.data || !res.data.api_key) {
            showToast((res.data && res.data.detail) || '重置密钥失败，请稍后重试', 'error');
            return;
        }
        state.account.api_key = res.data.api_key;
        $('verifiedApiKeyInput').value = res.data.api_key;
        $('resetKeyConfirmBox').hidden = true;
        await refreshCloudData(true);
        const kicked = Number(res.data.revoked_sessions) || 0;
        const extra = kicked > 0 ? `，已下线 ${kicked} 台其他设备` : '';
        showToast(`专属 API Key 已重置，旧密钥立即失效${extra}`, 'success');
    }

    async function revokeOtherSessions() {
        const btn = $('btnRevokeOtherSessions');
        btn.disabled = true;
        const myTd = findTrustedDeviceForAccount(state.account.account_id, state.account.verified_handle);
        const res = await apiCloud('POST', '/auth/sessions/revoke-others', {
            also_revoke_trusted_devices: false,
            keep_trusted_device_token: myTd ? myTd.device_token : '',
        }, true);
        btn.disabled = false;
        if (!res.ok || !res.data) {
            showToast((res.data && res.data.detail) || '操作失败，请重试', 'error');
            return;
        }
        const n = Number(res.data.revoked_sessions) || 0;
        await refreshCloudData(true);
        showToast(n > 0 ? `已下线 ${n} 台其他设备` : '当前没有其他在线设备', 'info');
    }

    async function logoutCurrentDevice() {
        const forgetChecked = Boolean($('chkLogoutForgetDevice') && $('chkLogoutForgetDevice').checked);
        const myTd = findTrustedDeviceForAccount(state.account.account_id, state.account.verified_handle);
        const forgetTok = (forgetChecked && myTd) ? myTd.device_token : '';

        if (state.token) {
            await apiCloud('POST', '/auth/logout', { forget_device_token: forgetTok });
        }
        if (forgetTok) {
            removeTrustedDeviceLocal(forgetTok);
        }
        clearActiveToken();
        state.account = {
            account_id: '', cf_handle: '', verified_handle: '', is_verified: false,
            device_count: 0, trusted_device_count: 0, bookmark_count: 0,
            api_key: '', session_mode: 'long', ttl_days: 0, expires_at_ms: null,
        };
        state.bookmarks = [];
        state.activeOrg = null;
        localStorage.removeItem(STORAGE.BOOKMARKS);
        localStorage.setItem(STORAGE.EXPLICIT_LOGOUT, '1');
        renderAuthUI();
        renderBookmarkCounts();
        closeAuthModal();

        const keptQuick = !forgetChecked && Boolean(myTd);
        showToast(
            keptQuick
                ? '已退出登录（已保留本机一键重登，不影响专属 API Key 与油猴插件）'
                : '已退出当前设备并清除本机记录（专属 API Key 仍可随时登录）',
            'info'
        );
        if (state.tab === 'bookmarks') renderBookmarksView();
        if (state.tab === 'orgs') loadMyOrgs();
    }

    async function importManualSyncKey() {
        const key = $('syncKeyInput').value.trim().replace(/^["']|["']$/g, '');
        const errEl = $('authKeyErr');
        if (errEl) errEl.hidden = true;
        if (key.length < 16) {
            if (errEl) { errEl.textContent = '请输入完整的专属 API Key (cfk_...)'; errEl.hidden = false; }
            return;
        }
        const btn = $('btnImportSyncKey');
        btn.disabled = true;
        btn.textContent = '登录中...';

        const policy = getSelectedLoginPolicy();
        const res = await fetchJsonWithTimeout(`${BASE_PREFIX}/api/v1/auth/login-key`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                key,
                device_label: 'web',
                session_mode: policy.session_mode,
                ttl_days: policy.ttl_days,
                remember_device: policy.remember_device,
            }),
        }, 10000);

        btn.disabled = false;
        btn.textContent = '密钥登录';

        if (!res.ok || !res.data || !res.data.token) {
            const msg = (res.data && res.data.detail) || '密钥无效或已重置，请核对后重试';
            if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
            showToast(msg, 'error');
            return;
        }
        const modeHint = res.data.session_mode === 'temp' ? '（临时登录 4 小时）' : '';
        await completeVerifiedLogin(res.data, `已通过专属密钥登录：${res.data.verified_handle}${modeHint}`);
    }

    function copyText(text, okMsg) {
        const val = String(text || '');
        if (!val) return;
        const fallbackCopy = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = val;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.top = '-9999px';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.focus();
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                if (ok) { showToast(okMsg, 'success'); return; }
            } catch (_) {}
            showToast('复制失败，请点小眼睛显示后手动复制', 'error');
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(val).then(() => showToast(okMsg, 'success')).catch(fallbackCopy);
        } else {
            fallbackCopy();
        }
    }

    // ==================== 问题反馈与诊断状态快照 ====================
    function collectDiagnosticSnapshot() {
        const summarizeItems = (arr) => (Array.isArray(arr) ? arr.slice(0, 12) : []).map((p) => ({
            id: p.id,
            rating: p.rating || 0,
            solve_prob: p.solve_prob ? Math.round(p.solve_prob * 100) / 100 : 0,
            reason: String(p.reason || '').slice(0, 80),
        }));
        const prof = state.profileData;
        return {
            client: {
                source: 'web',
                version: '8.7.1',
                env: IS_STAGING ? 'staging' : 'prod',
                theme: state.theme,
                viewport: `${window.innerWidth}x${window.innerHeight}`,
                url: window.location.href,
                tm_bridge: Boolean(window.__cfrecTampermonkeyBridge),
                captured_at: new Date().toISOString(),
            },
            identity: {
                handle_input: state.handleInput || '',
                verified_handle: (state.account && state.account.verified_handle) || '',
                is_verified: Boolean(state.account && state.account.is_verified),
                account_id: (state.account && state.account.account_id) || '',
                has_token: Boolean(state.token),
                active_user: state.activeUserInfo ? {
                    handle: state.activeUserInfo.handle,
                    rating: state.activeUserInfo.rating,
                } : null,
            },
            active_tab: state.tab,
            filters: {
                diff_mode: state.diffMode,
                count: state.count,
                team_count: state.teamCount,
                min_contest_id: $('minContestSelect') ? Number($('minContestSelect').value) || 0 : 0,
                exclude_interactive: state.excludeInteractive,
                hide_tags: state.hideTags,
                selected_tags: Array.from(state.selectedTags),
                diag_filter: state.diagFilter,
            },
            state_summary: {
                personal_rating: state.personalRating,
                personal_items: summarizeItems(state.personalItems),
                upsolve_items: summarizeItems(state.upsolveItems),
                team_members: state.teamMembers.map((m) => ({ handle: m.handle, rating: m.rating || 0 })),
                team_items: summarizeItems(state.teamItems),
                active_room_code: (state.activeRoom && state.activeRoom.code) || '',
                similar_pid: state.similarPid || '',
                similar_count: state.similarItems.length,
                bookmarks_count: state.bookmarks.length,
                skips_count: state.skips.length,
                solved_set_size: state.solvedSet.size,
                attempted_set_size: state.attemptedSet.size,
                workspace_updated_at: state.workspaceUpdatedAt || 0,
            },
            profile_diag: prof ? {
                username: prof.username,
                rating: prof.rating,
                total_solved: prof.total_solved,
                participated_contests: prof.participated_contests,
                tags_count: Array.isArray(prof.tags) ? prof.tags.length : 0,
                weak_sample: (prof.tags || []).slice(0, 5).map((t) => ({ tag: t.tag, theta: t.theta, delta: t.delta, ac: t.solved })),
            } : null,
            recent_api_logs: state.recentApiLogs.slice(-12),
            recent_errors: state.recentErrors.slice(-8),
        };
    }

    function compressScreenshotFile(file) {
        return new Promise((resolve, reject) => {
            if (!file || !/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')) {
                reject(new Error('仅支持 PNG / JPG / WebP 图片'));
                return;
            }
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('读取图片失败'));
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => reject(new Error('解析图片失败'));
                img.onload = () => {
                    const maxSide = 1440;
                    let w = img.naturalWidth || img.width;
                    let h = img.naturalHeight || img.height;
                    if (w > maxSide || h > maxSide) {
                        const scale = maxSide / Math.max(w, h);
                        w = Math.max(1, Math.round(w * scale));
                        h = Math.max(1, Math.round(h * scale));
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, w, h);
                    let dataUrl = canvas.toDataURL('image/webp', 0.82);
                    if (!dataUrl.startsWith('data:image/webp')) {
                        dataUrl = canvas.toDataURL('image/jpeg', 0.84);
                    }
                    const estBytes = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
                    if (estBytes > 850 * 1024) {
                        dataUrl = canvas.toDataURL('image/jpeg', 0.68);
                    }
                    const finalKB = Math.max(1, Math.round((((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4) / 1024));
                    resolve({ dataUrl, sizeKB: finalKB });
                };
                img.src = String(reader.result || '');
            };
            reader.readAsDataURL(file);
        });
    }

    function renderFeedbackShots() {
        const grid = $('fbShotGrid');
        if (!grid) return;
        if (!state.fbScreenshots.length) {
            grid.hidden = true;
            grid.innerHTML = '';
            return;
        }
        grid.hidden = false;
        grid.innerHTML = state.fbScreenshots.map((shot, idx) => `
            <div class="fb-shot-thumb">
                <img src="${shot.dataUrl}" alt="截图 ${idx + 1}">
                <span class="fb-shot-size">${shot.sizeKB}KB</span>
                <button class="fb-shot-rm" type="button" data-shot-idx="${idx}" aria-label="移除截图">&times;</button>
            </div>
        `).join('');
        grid.querySelectorAll('.fb-shot-rm').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.fbScreenshots.splice(Number(btn.dataset.shotIdx), 1);
                renderFeedbackShots();
            });
        });
    }

    async function appendFeedbackFiles(files) {
        const arr = Array.from(files || []).filter((f) => f && /^image\//i.test(f.type || ''));
        if (!arr.length) return;
        for (const f of arr) {
            if (state.fbScreenshots.length >= 3) {
                showToast('最多附带 3 张截图', 'info');
                break;
            }
            try {
                const compressed = await compressScreenshotFile(f);
                state.fbScreenshots.push(compressed);
                renderFeedbackShots();
            } catch (err) {
                showToast((err && err.message) || '图片处理失败', 'error');
            }
        }
    }

    function openFeedbackModal() {
        $('feedbackModal').hidden = false;
        $('fbErr').hidden = true;
        renderFeedbackShots();
        if (!$('fbContactInput').value) {
            const h = (state.account && state.account.verified_handle) || state.handleInput || '';
            if (h && !isManualRatingInput(h)) $('fbContactInput').value = h;
        }
        const snap = collectDiagnosticSnapshot();
        $('fbSnapshotPreview').textContent = JSON.stringify(snap, null, 2);
        $('fbSnapshotDetails').open = false;
        $('fbMessageInput').focus();
    }

    function closeFeedbackModal() {
        $('feedbackModal').hidden = true;
    }

    async function submitFeedbackForm() {
        const msg = $('fbMessageInput').value.trim();
        const errEl = $('fbErr');
        errEl.hidden = true;
        if (msg.length < 2) {
            errEl.textContent = '请简单描述一下你遇到的问题或建议';
            errEl.hidden = false;
            return;
        }
        const btn = $('btnSubmitFeedback');
        btn.disabled = true;
        btn.textContent = '提交中...';

        const includeSnap = $('fbIncludeSnapshot').checked;
        const payload = {
            category: state.fbCategory || 'bug',
            message: msg,
            contact: $('fbContactInput').value.trim(),
            cf_handle: (state.account && state.account.verified_handle) || state.handleInput || '',
            client_source: 'web',
            page_url: window.location.href,
            snapshot: includeSnap ? collectDiagnosticSnapshot() : null,
            screenshots: state.fbScreenshots.map((s) => s.dataUrl),
        };

        const res = await apiCloud('POST', '/feedback', payload, Boolean(state.token));
        btn.disabled = false;
        btn.textContent = '提交反馈';

        if (!res.ok || !res.data || !res.data.ok) {
            errEl.textContent = (res.data && res.data.detail) || '提交失败，请稍后重试';
            errEl.hidden = false;
            return;
        }
        $('fbMessageInput').value = '';
        state.fbScreenshots = [];
        renderFeedbackShots();
        closeFeedbackModal();
        const attHint = res.data.attachment_count ? `，含 ${res.data.attachment_count} 张截图` : '';
        showToast(`感谢反馈！已记录（编号 ${res.data.feedback_id}${attHint}）`, 'success');
    }

    // ==================== 1v1 好友竞速对战 & Duel ELO ====================
    function stopDuelTimers() {
        if (state.duelPollTimer) { clearInterval(state.duelPollTimer); state.duelPollTimer = null; }
        if (state.duelClockTimer) { clearInterval(state.duelClockTimer); state.duelClockTimer = null; }
        if (state.duelEventSource) {
            try { state.duelEventSource.close(); } catch (_) {}
            state.duelEventSource = null;
        }
    }

    function formatElapsedMMSS(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    }

    function formatCountdownHMS(ms) {
        const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    async function probeDuelFromBrowser() {
        const d = state.activeDuel;
        if (!d || d.status !== 'running' || !d.code || !Array.isArray(d.problems) || !d.problems.length) return;
        const pidSet = new Set(d.problems.map((p) => String(p.id)));
        const minTs = Math.floor((Number(d.started_at) || 0) / 1000) - 5;
        if (state.duelClientSig.code !== d.code) {
            state.duelClientSig = { code: d.code, creator: '', opponent: '', tick: 0 };
        }
        state.duelClientSig.tick += 1;

        const buildSig = async (handle) => {
            if (!handle) return null;
            const r = await fetchJsonWithTimeout(
                `https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=8`,
                {},
                6000
            );
            if (!r.ok || !r.data || r.data.status !== 'OK' || !Array.isArray(r.data.result)) return null;
            const relevant = [];
            for (const s of r.data.result) {
                if (!s || !s.problem) continue;
                const ts = Number(s.creationTimeSeconds) || 0;
                if (ts < minTs) break;
                const pid = `${s.problem.contestId}${s.problem.index}`;
                if (!pidSet.has(pid)) continue;
                relevant.push(`${s.id}:${s.verdict || 'TESTING'}`);
            }
            return relevant.join(',');
        };

        const [sigC, sigO] = await Promise.all([
            buildSig(d.creator && d.creator.handle),
            buildSig(d.opponent && d.opponent.handle),
        ]);

        const prevC = state.duelClientSig.creator;
        const prevO = state.duelClientSig.opponent;
        const changedC = sigC !== null && sigC !== prevC && (prevC !== '' || sigC !== '');
        const changedO = sigO !== null && sigO !== prevO && (prevO !== '' || sigO !== '');
        if (sigC !== null) state.duelClientSig.creator = sigC;
        if (sigO !== null) state.duelClientSig.opponent = sigO;

        if (changedC || changedO) {
            const side = (changedC && changedO) ? 'both' : (changedC ? 'creator' : 'opponent');
            await refreshActiveDuel(true, side, true);
        } else if (state.duelClientSig.tick % 2 === 0) {
            // 轻量查库同步对手插件主动推送的结果（服务端 35 秒内不重复打 CF API）
            const res = await apiCloud('GET', `/duels/${encodeURIComponent(d.code)}`, null, false);
            if (res.ok && res.data && res.data.code) {
                const prevStatus = state.activeDuel ? state.activeDuel.status : '';
                state.activeDuel = res.data;
                renderDuelRoom();
                if (prevStatus === 'running' && res.data.status === 'finished') {
                    stopDuelTimers();
                    loadInbox();
                    showToast('🏁 对战已结束，Duel Rating 已结算！', 'success');
                }
            }
        }
    }

    function connectDuelSSE(code) {
        if (typeof EventSource === 'undefined' || !code) return;
        if (state.duelEventSource) {
            try { state.duelEventSource.close(); } catch (_) {}
            state.duelEventSource = null;
        }
        try {
            const url = `${BASE_PREFIX}/api/v1/duels/${encodeURIComponent(code)}/stream`;
            const es = new EventSource(url);
            state.duelEventSource = es;
            es.addEventListener('duel', (evt) => {
                if (!evt || !evt.data || state.tab !== 'duel' || !state.activeDuel) return;
                if ((state.activeDuel.code || '').toUpperCase() !== code.toUpperCase()) return;
                try {
                    const next = JSON.parse(evt.data);
                    if (!next || !next.code) return;
                    const prevStatus = state.activeDuel.status;
                    state.activeDuel = next;
                    renderDuelRoom();
                    if (next.status !== prevStatus) {
                        if (next.status === 'running') {
                            startDuelTimers();
                            showToast(`🔥 ${next.opponent.handle} 已应战，比赛开始！`, 'success');
                        } else if (next.status === 'finished' || next.status === 'cancelled' || next.status === 'declined') {
                            stopDuelTimers();
                        }
                    }
                } catch (_) {}
            });
            es.onerror = () => {
                // 静默降级至保底轮询，浏览器原生 EventSource 会自动退避重连
            };
        } catch (_) {}
    }

    function startDuelTimers() {
        stopDuelTimers();
        const d = state.activeDuel;
        if (!d) return;
        if (d.status === 'running' || d.status === 'pending') {
            connectDuelSSE(d.code);
        }
        if (d.status === 'running') {
            const updateClock = () => {
                const el = $('duelLiveClock');
                if (!el || !state.activeDuel || state.activeDuel.status !== 'running') return;
                const rem = (state.activeDuel.deadline_at || 0) - Date.now();
                el.textContent = formatCountdownHMS(rem);
                el.classList.toggle('urgent', rem > 0 && rem <= 5 * 60 * 1000);
                if (rem <= 0) {
                    refreshActiveDuel(true, 'both', false);
                }
            };
            updateClock();
            state.duelClockTimer = setInterval(updateClock, 1000);
            // 有 SSE 实时推送承接油猴秒级回传，浏览器端探测周期拉宽至 12s，降低无效请求
            state.duelPollTimer = setInterval(() => {
                if (state.tab === 'duel' && state.activeDuel && state.activeDuel.status === 'running') {
                    probeDuelFromBrowser();
                }
            }, 12000);
        } else if (d.status === 'pending') {
            // 有 SSE 实时承接应战推送，兜底轮询放宽至 12s
            state.duelPollTimer = setInterval(async () => {
                if (state.tab !== 'duel' || !state.activeDuel || state.activeDuel.status !== 'pending') return;
                const res = await apiCloud('GET', `/duels/${encodeURIComponent(state.activeDuel.code)}`, null, false);
                if (res.ok && res.data && res.data.code) {
                    const prev = state.activeDuel.status;
                    state.activeDuel = res.data;
                    if (res.data.status !== prev) {
                        renderDuelRoom();
                        startDuelTimers();
                        if (res.data.status === 'running') {
                            showToast(`🔥 ${res.data.opponent.handle} 已应战，比赛开始！`, 'success');
                        }
                    }
                }
            }, 12000);
        }
    }

    async function loadDuelHub() {
        stopDuelTimers();
        state.activeDuel = null;
        $('duelHubView').hidden = false;
        $('duelRoomView').hidden = true;
        const listEl = $('duelHubList');
        if (listEl && !state.duelOverview) renderSkeleton(listEl, 4);

        const res = await apiCloud('GET', '/duels/overview', null, Boolean(state.token));
        if (!res.ok || !res.data) {
            if (listEl) listEl.innerHTML = `<div class="empty-card"><h3>加载对战大厅失败</h3><p>${escapeHtml((res.data && res.data.detail) || '请稍后重试')}</p></div>`;
            return;
        }
        state.duelOverview = res.data;
        renderDuelHub();
    }

    function renderDuelHub() {
        const data = state.duelOverview;
        if (!data) return;
        const myCard = $('duelMyCard');
        const activeWrap = $('duelActiveWrap');
        const listEl = $('duelHubList');
        const myH = ((state.account && state.account.verified_handle) || '').toLowerCase();

        if (myCard) {
            if (data.my_rating) {
                const mr = data.my_rating;
                const games = mr.wins + mr.losses + mr.draws;
                const wr = games > 0 ? Math.round((mr.wins / games) * 100) : 0;
                const cachedInfo = mr.handle ? state.cfInfoCache.get(mr.handle.toLowerCase()) : null;
                const resolvedAvatar = mr.avatar || (cachedInfo && cachedInfo.data && cachedInfo.data.avatar) || '';
                const avHtml = resolvedAvatar
                    ? `<img class="duel-my-av" id="duelMyAvEl" src="${escapeHtml(proxyAvatarUrl(resolvedAvatar))}" alt="">`
                    : `<span class="duel-my-av" id="duelMyAvEl">${escapeHtml((mr.handle || 'CF').slice(0, 2).toUpperCase())}</span>`;
                const streakTxt = mr.streak > 0 ? `🔥 ${mr.streak} 连胜` : (mr.streak < 0 ? `${Math.abs(mr.streak)} 连败` : '—');
                const tierColor = (mr.tier && mr.tier.color) || '#2dd4bf';
                const tierName = (mr.tier && mr.tier.name) || '青名 Specialist';
                myCard.innerHTML = `
                    <div class="duel-my-card">
                        <div class="duel-my-id">
                            ${avHtml}
                            <div style="min-width:0">
                                <div class="duel-my-name">${escapeHtml(mr.handle)}</div>
                                <span class="duel-tier-pill" style="color:${escapeHtml(tierColor)}">${escapeHtml(tierName)}</span>
                            </div>
                        </div>
                        <div class="duel-stat-box">
                            <span class="duel-stat-lbl">Duel Rating</span>
                            <span class="duel-stat-val num" style="color:${escapeHtml(tierColor)}">${mr.elo}</span>
                        </div>
                        <div class="duel-stat-box">
                            <span class="duel-stat-lbl">历史巅峰</span>
                            <span class="duel-stat-val num" style="color:${escapeHtml(getRatingColor(mr.peak_elo))}">${mr.peak_elo}</span>
                        </div>
                        <div class="duel-stat-box">
                            <span class="duel-stat-lbl">胜 / 负 / 平</span>
                            <span class="duel-stat-val num" style="font-size:16px">${mr.wins}W · ${mr.losses}L · ${mr.draws}D</span>
                        </div>
                        <div class="duel-stat-box">
                            <span class="duel-stat-lbl">胜率 · 状态</span>
                            <span class="duel-stat-val num" style="font-size:15px">${games ? `${wr}%` : '未定级'} · ${streakTxt}</span>
                        </div>
                    </div>
                `;
                if (!resolvedAvatar && mr.handle) {
                    fetchCfUserInfo(mr.handle).then((info) => {
                        if (!info || !info.avatar) return;
                        const slot = $('duelMyAvEl');
                        if (slot && slot.tagName !== 'IMG') {
                            const img = document.createElement('img');
                            img.className = 'duel-my-av';
                            img.id = 'duelMyAvEl';
                            img.src = proxyAvatarUrl(info.avatar);
                            img.alt = '';
                            slot.replaceWith(img);
                        }
                    });
                }
            } else {
                myCard.innerHTML = `
                    <div class="banner-strip" style="margin-bottom:14px">
                        <span>绑定 Codeforces 账号后即可发起 1v1 好友竞速、收发站内战书并计入 Duel ELO 积分榜。</span>
                        <button class="btn btn-primary btn-xs" id="btnBindFromDuel" type="button">立即绑定</button>
                    </div>
                `;
                const b = $('btnBindFromDuel');
                if (b) b.addEventListener('click', () => openAuthModal(true));
            }
        }

        if (activeWrap) {
            const actives = data.active_duels || [];
            if (!actives.length) {
                activeWrap.innerHTML = '';
            } else {
                activeWrap.innerHTML = `<div class="duel-active-stack">${actives.map((d) => {
                    const isLive = d.status === 'running';
                    const isIncoming = d.status === 'pending' && myH && d.opponent.handle.toLowerCase() === myH;
                    const oppLabel = d.opponent.handle || '公开链接等待对手';
                    const title = isLive
                        ? `🔥 进行中：${escapeHtml(d.creator.handle)} (${d.creator.solved}题) vs ${escapeHtml(oppLabel)} (${d.opponent.solved}题)`
                        : (isIncoming
                            ? `⚔️ ${escapeHtml(d.creator.handle)} 向你发起 1v1 竞速约战`
                            : `⏳ 等待应战：${escapeHtml(d.creator.handle)} vs ${escapeHtml(oppLabel)}`);
                    const meta = `房间 ${escapeHtml(d.code)} · ${d.problem_count} 题 · ${d.duration_min} 分钟 · 难度 ${d.rating_min}-${d.rating_max}${d.tag_filter ? ` · ${escapeHtml(d.tag_filter)}` : ''}`;
                    const acts = isIncoming
                        ? `<button class="btn btn-glass btn-xs btn-hub-duel-decline" data-code="${escapeHtml(d.code)}" type="button">婉拒</button>
                           <button class="btn btn-primary btn-xs btn-hub-duel-accept" data-code="${escapeHtml(d.code)}" type="button">立即应战</button>`
                        : `<button class="btn ${isLive ? 'btn-primary' : 'btn-glass'} btn-xs btn-hub-duel-open" data-code="${escapeHtml(d.code)}" type="button">${isLive ? '进入战场' : '查看房间'}</button>`;
                    return `
                        <div class="duel-active-card ${isLive ? 'live' : (isIncoming ? 'incoming' : '')}">
                            <div class="duel-active-left">
                                ${isLive ? '<span class="duel-live-dot"></span>' : ''}
                                <div>
                                    <div class="duel-active-title">${title}</div>
                                    <div class="duel-active-meta">${meta}</div>
                                </div>
                            </div>
                            <div class="duel-active-acts">${acts}</div>
                        </div>
                    `;
                }).join('')}</div>`;

                activeWrap.querySelectorAll('.btn-hub-duel-open').forEach((btn) => {
                    btn.addEventListener('click', () => openDuelRoom(btn.dataset.code));
                });
                activeWrap.querySelectorAll('.btn-hub-duel-accept').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        btn.disabled = true;
                        btn.textContent = '抽题开赛中...';
                        const ok = await acceptActiveDuel(btn.dataset.code);
                        if (!ok) { btn.disabled = false; btn.textContent = '立即应战'; }
                    });
                });
                activeWrap.querySelectorAll('.btn-hub-duel-decline').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        btn.disabled = true;
                        await declineDuelInvite(btn.dataset.code);
                        await loadDuelHub();
                    });
                });
            }
        }

        if (!listEl) return;
        const tab = state.duelHubTab || 'history';
        if (tab === 'leaderboard') {
            const lb = data.leaderboard || [];
            if (!lb.length) {
                listEl.innerHTML = `<div class="empty-card"><h3>Duel ELO 榜还是空的</h3><p>打完第一场 1v1 好友竞速后，双方就会登上全站对战积分榜！</p></div>`;
                return;
            }
            listEl.innerHTML = `
                <div class="duel-list-card">
                    <div class="duel-lb-row head">
                        <span>排名</span>
                        <span>选手</span>
                        <span>Duel ELO</span>
                        <span class="hide-sm">段位</span>
                        <span>胜 / 负 / 平</span>
                        <span class="hide-sm">历史峰值</span>
                        <span style="text-align:right">操作</span>
                    </div>
                    ${lb.map((p) => {
                        const isMe = myH && p.handle.toLowerCase() === myH;
                        const av = p.avatar
                            ? `<img class="trusted-avatar" src="${escapeHtml(proxyAvatarUrl(p.avatar))}" alt="">`
                            : `<span class="trusted-avatar">${escapeHtml(p.handle.slice(0, 2).toUpperCase())}</span>`;
                        const stBadge = p.streak >= 2 ? `<span style="margin-left:6px;font-size:11px;color:#f59e0b">🔥${p.streak}连胜</span>` : '';
                        return `
                            <div class="duel-lb-row">
                                <span class="num" style="font-weight:700;color:${p.rank <= 3 ? '#f5d38a' : 'var(--ink-3)'}">#${p.rank}</span>
                                <div class="trusted-left">
                                    ${av}
                                    <div class="trusted-meta">
                                        <div class="trusted-handle">${escapeHtml(p.handle)}${stBadge}</div>
                                        <div class="trusted-sub num">CF ${p.cf_rating || 'unrated'} · 累计 ${p.total_solved} 题</div>
                                    </div>
                                </div>
                                <span class="num" style="font-size:16px;font-weight:800;color:${escapeHtml(p.tier.color)}">${p.elo}</span>
                                <span class="hide-sm" style="font-size:12px;color:${escapeHtml(p.tier.color)};font-weight:600">${escapeHtml(p.tier.name)}</span>
                                <span class="num" style="font-size:12.5px;color:var(--ink-2)">${p.wins}W ${p.losses}L ${p.draws}D</span>
                                <span class="num hide-sm" style="font-size:12.5px;color:var(--ink-3)">${p.peak_elo}</span>
                                <div style="text-align:right">
                                    ${isMe ? '<span style="font-size:11.5px;color:var(--ink-3)">我自己</span>' : `<button class="btn btn-glass btn-xs btn-lb-duel" data-h="${escapeHtml(p.handle)}" type="button">约战</button>`}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
            listEl.querySelectorAll('.btn-lb-duel').forEach((btn) => {
                btn.addEventListener('click', () => openCreateDuelModal(btn.dataset.h));
            });
            return;
        }

        const items = tab === 'public' ? (data.recent_public || []) : (data.history_duels || []);
        if (!items.length) {
            listEl.innerHTML = `<div class="empty-card"><h3>${tab === 'public' ? '暂无全站近期对局' : '还没有对战记录'}</h3><p>点右上角「发起对战」，向好友或集训队队友下战书吧！</p></div>`;
            return;
        }

        listEl.innerHTML = `
            <div class="duel-list-card">
                <div class="duel-row head">
                    <span>结果</span>
                    <span>对阵双方</span>
                    <span class="hide-sm">比分（题数 / 罚时）</span>
                    <span class="hide-sm">ELO 变化</span>
                    <span style="text-align:right">操作</span>
                </div>
                ${items.map((d) => {
                    const isCreator = myH && d.creator.handle.toLowerCase() === myH;
                    const isOpp = myH && d.opponent.handle.toLowerCase() === myH;
                    let pillCls = 'draw';
                    let pillTxt = '平局';
                    let deltaHtml = '<span class="duel-elo-delta zero num">0</span>';
                    if (d.status === 'running') {
                        pillCls = 'live';
                        pillTxt = 'LIVE';
                        deltaHtml = '<span class="duel-elo-delta zero">进行中</span>';
                    } else if (d.status === 'declined') {
                        pillCls = 'draw';
                        pillTxt = '已婉拒';
                    } else if (d.status === 'cancelled' || d.finish_reason === 'no_contest') {
                        pillCls = 'draw';
                        pillTxt = d.finish_reason === 'no_contest' ? '流局' : '已取消';
                    } else if (tab === 'history' && (isCreator || isOpp)) {
                        const myWin = (isCreator && d.winner_side === 'creator') || (isOpp && d.winner_side === 'opponent');
                        const myLoss = (isCreator && d.winner_side === 'opponent') || (isOpp && d.winner_side === 'creator');
                        pillCls = myWin ? 'win' : (myLoss ? 'loss' : 'draw');
                        pillTxt = myWin ? '胜利' : (myLoss ? '落败' : '平局');
                        const delta = isCreator ? d.creator.elo_delta : d.opponent.elo_delta;
                        const dCls = delta > 0 ? 'pos' : (delta < 0 ? 'neg' : 'zero');
                        deltaHtml = `<span class="duel-elo-delta ${dCls} num">${delta > 0 ? `+${delta}` : delta}</span>`;
                    } else {
                        const w = d.winner_side === 'creator' ? d.creator.handle : (d.winner_side === 'opponent' ? d.opponent.handle : '');
                        pillCls = w ? 'win' : 'draw';
                        pillTxt = w ? '已决胜' : '平局';
                        const dc = d.creator.elo_delta;
                        deltaHtml = `<span class="duel-elo-delta ${dc > 0 ? 'pos' : (dc < 0 ? 'neg' : 'zero')} num">${dc > 0 ? `+${dc}` : dc}</span>`;
                    }
                    const scoreStr = `${d.creator.solved} (${d.creator.penalty}) : ${d.opponent.solved} (${d.opponent.penalty})`;
                    return `
                        <div class="duel-row">
                            <span class="duel-res-pill ${pillCls}">${pillTxt}</span>
                            <div style="min-width:0">
                                <div style="font-weight:700;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                                    ${escapeHtml(d.creator.handle)} <span style="color:var(--ink-3);font-weight:500">vs</span> ${escapeHtml(d.opponent.handle || '未应战')}
                                </div>
                                <div style="font-size:11.5px;color:var(--ink-3)">
                                    ${escapeHtml(d.code)} · ${d.problem_count} 题 · ${d.rating_min}-${d.rating_max} · ${formatShortTime(d.ended_at || d.started_at || d.created_at)}
                                </div>
                            </div>
                            <span class="num hide-sm" style="font-weight:600;color:var(--ink-2)">${scoreStr}</span>
                            <div class="hide-sm">${deltaHtml}</div>
                            <div style="text-align:right">
                                <button class="btn btn-glass btn-xs btn-hist-duel-open" data-code="${escapeHtml(d.code)}" type="button">${d.status === 'running' ? '观战' : '战报'}</button>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
        listEl.querySelectorAll('.btn-hist-duel-open').forEach((btn) => {
            btn.addEventListener('click', () => openDuelRoom(btn.dataset.code));
        });
    }

    async function openDuelRoom(code) {
        const clean = String(code || '').trim().toUpperCase();
        if (!clean) return;
        stopDuelTimers();
        state.duelResignArmed = false;
        $('duelHubView').hidden = true;
        $('duelRoomView').hidden = false;
        renderSkeleton($('duelRoomView'), 4);

        const res = await apiCloud('GET', `/duels/${encodeURIComponent(clean)}`, null, false);
        if (!res.ok || !res.data || !res.data.code) {
            $('duelRoomView').innerHTML = `
                <div class="empty-card">
                    <h3>未找到对战房间 ${escapeHtml(clean)}</h3>
                    <p>${escapeHtml((res.data && res.data.detail) || '请检查对战码是否正确')}</p>
                    <button class="btn btn-glass btn-sm" id="btnDuelErrBack" type="button" style="margin-top:12px">返回对战大厅</button>
                </div>
            `;
            const b = $('btnDuelErrBack');
            if (b) b.addEventListener('click', loadDuelHub);
            return;
        }
        state.activeDuel = res.data;
        renderDuelRoom();
        startDuelTimers();
    }

    async function refreshActiveDuel(force = true, side = 'both', fromProbe = false) {
        if (!state.activeDuel || !state.activeDuel.code) return;
        const code = state.activeDuel.code;
        const prevStatus = state.activeDuel.status;
        const res = await apiCloud('POST', `/duels/${encodeURIComponent(code)}/refresh`, {
            side,
            from_client_probe: Boolean(fromProbe),
        }, false);
        if (res.ok && res.data && res.data.code) {
            state.activeDuel = res.data;
            renderDuelRoom();
            if (prevStatus === 'running' && res.data.status === 'finished') {
                stopDuelTimers();
                loadInbox();
                showToast('🏁 对战已结束，Duel Rating 已结算！', 'success');
            }
        }
    }

    async function acceptActiveDuel(code) {
        const clean = String(code || '').trim().toUpperCase();
        if (!state.account || !state.account.is_verified) {
            state.duelPendingAcceptCode = clean;
            showToast('请先绑定或登录你的 CF 账号即可自动应战', 'info');
            openAuthModal(false);
            return false;
        }
        const res = await apiCloud('POST', `/duels/${encodeURIComponent(clean)}/accept`, {});
        if (!res.ok || !res.data || !res.data.code) {
            showToast((res.data && res.data.detail) || '接受应战失败', 'error');
            return false;
        }
        state.activeDuel = res.data;
        switchTab('duel');
        $('duelHubView').hidden = true;
        $('duelRoomView').hidden = false;
        renderDuelRoom();
        startDuelTimers();
        loadInbox();
        showToast('🔥 已抽题并开始倒计时，祝你旗开得胜！', 'success');
        return true;
    }

    async function declineDuelInvite(code) {
        const res = await apiCloud('POST', `/duels/${encodeURIComponent(code)}/decline`, {});
        if (res.ok) showToast('已婉拒该约战', 'info');
        else showToast((res.data && res.data.detail) || '操作失败', 'error');
    }

    async function cancelActiveDuel(code) {
        const res = await apiCloud('POST', `/duels/${encodeURIComponent(code)}/cancel`, {});
        if (!res.ok) {
            showToast((res.data && res.data.detail) || '取消失败', 'error');
            return;
        }
        showToast('对战已取消', 'info');
        loadDuelHub();
    }

    async function resignActiveDuel(code) {
        if (!state.duelResignArmed) {
            state.duelResignArmed = true;
            const btn = $('btnDuelResign');
            if (btn) btn.textContent = '再点一次确认认输';
            setTimeout(() => {
                if (state.duelResignArmed) {
                    state.duelResignArmed = false;
                    const b2 = $('btnDuelResign');
                    if (b2) b2.textContent = '认输';
                }
            }, 4000);
            return;
        }
        state.duelResignArmed = false;
        const btn = $('btnDuelResign');
        if (btn) { btn.disabled = true; btn.textContent = '结算中...'; }
        const res = await apiCloud('POST', `/duels/${encodeURIComponent(code)}/resign`, {});
        if (!res.ok || !res.data) {
            if (btn) { btn.disabled = false; btn.textContent = '认输'; }
            showToast((res.data && res.data.detail) || '认输失败', 'error');
            return;
        }
        state.activeDuel = res.data;
        stopDuelTimers();
        renderDuelRoom();
        loadInbox();
        showToast(res.data.status === 'cancelled' ? '开赛不足 1 分钟且无人过题，已流局取消（不扣 ELO）' : '已认输并完成结算', 'info');
    }

    async function rematchDuel(d) {
        if (!state.account || !state.account.is_verified) {
            openAuthModal(false);
            return;
        }
        const myH = state.account.verified_handle.toLowerCase();
        const opp = d.creator.handle.toLowerCase() === myH ? d.opponent.handle : d.creator.handle;
        openCreateDuelModal(opp, {
            count: d.problem_count,
            dur: d.duration_min,
            tag: d.tag_filter || '',
        });
    }

    function renderDuelRoom() {
        const root = $('duelRoomView');
        const d = state.activeDuel;
        if (!root || !d) return;
        const myH = ((state.account && state.account.verified_handle) || '').toLowerCase();
        const isCreator = myH && d.creator.handle.toLowerCase() === myH;
        const isOpponent = myH && d.opponent.handle && d.opponent.handle.toLowerCase() === myH;
        const canAccept = d.status === 'pending' && !isCreator && (d.is_open_invite || isOpponent || !myH);
        const shareUrl = `${window.location.origin}${BASE_PREFIX}/?duel=${encodeURIComponent(d.code)}`;

        const renderFighter = (f, side) => {
            const hasUser = Boolean(f && f.handle);
            const av = hasUser && f.avatar
                ? `<img class="duel-fighter-av" src="${escapeHtml(proxyAvatarUrl(f.avatar))}" alt="">`
                : `<span class="duel-fighter-av">${hasUser ? escapeHtml(f.handle.slice(0, 2).toUpperCase()) : '?'}</span>`;
            const deltaHtml = (d.status === 'finished' && d.elo_settled && f.elo_delta !== 0)
                ? `<span class="duel-elo-delta ${f.elo_delta > 0 ? 'pos' : 'neg'} num" style="margin-left:4px">${f.elo_delta > 0 ? `+${f.elo_delta}` : f.elo_delta}</span>`
                : '';
            const perfHtml = (d.status === 'finished' && f.perf > 0)
                ? ` · Perf <strong style="color:${getRatingColor(f.perf)}">${f.perf}</strong>`
                : '';
            const tierColor = (f && f.tier && f.tier.color) || getRatingColor((f && f.elo_after) || 1400);
            const crown = (d.status === 'finished' && d.winner_side === side) ? '👑 ' : '';
            return `
                <div class="duel-fighter ${side === 'creator' ? 'left' : 'right'}">
                    ${av}
                    <div style="min-width:0">
                        <div class="duel-fighter-name">${crown}${escapeHtml(hasUser ? f.handle : '等待好友应战')}</div>
                        <div class="duel-fighter-meta num">
                            ${hasUser
                                ? `<span>CF ${f.cf_rating || 'unrated'} · Duel <strong style="color:${escapeHtml(tierColor)}">${f.elo_after}</strong>${deltaHtml}${perfHtml}</span>`
                                : `<span>复制约战链接发给好友即可开打</span>`
                            }
                        </div>
                        ${d.status === 'running' || d.status === 'finished' ? `
                            <div class="duel-fighter-score num">
                                <span class="duel-big-solved">${f.solved} 题</span>
                                <span class="duel-pen-lbl">罚时 ${f.penalty} min</span>
                            </div>
                        ` : ''}
                    </div>
                </div>
            `;
        };

        let centerHtml = '';
        if (d.status === 'pending') {
            centerHtml = `
                <span class="duel-status-badge">等待应战</span>
                <div class="duel-clock num">VS</div>
                <div class="duel-config-line">${d.problem_count} 题 · ${d.duration_min} 分钟 · 难度 ${d.rating_min}-${d.rating_max}${d.tag_filter ? ` · ${escapeHtml(d.tag_filter)}` : ''}</div>
            `;
        } else if (d.status === 'running') {
            const rem = (d.deadline_at || 0) - Date.now();
            centerHtml = `
                <span class="duel-status-badge running">● LIVE 竞速中</span>
                <div class="duel-clock num${rem <= 300000 ? ' urgent' : ''}" id="duelLiveClock">${formatCountdownHMS(rem)}</div>
                <div class="duel-config-line">${d.problem_count} 题 · 难度 ${d.rating_min}-${d.rating_max}${d.tag_filter ? ` · ${escapeHtml(d.tag_filter)}` : ''}</div>
            `;
        } else if (d.status === 'finished') {
            let banner = '势均力敌 · 平局';
            if (d.finish_reason === 'no_contest') banner = '双方均未过题 · 流局';
            else if (d.winner_side === 'creator') banner = `${d.creator.handle} 获胜！`;
            else if (d.winner_side === 'opponent') banner = `${d.opponent.handle} 获胜！`;
            const subReason = d.finish_reason === 'resign_creator'
                ? `${d.creator.handle} 认输`
                : (d.finish_reason === 'resign_opponent' ? `${d.opponent.handle} 认输` : (d.finish_reason === 'completed' ? '双方 AK 全场' : '时间到自动结算'));
            centerHtml = `
                <span class="duel-status-badge finished">对战已结算</span>
                <div class="duel-verdict-banner">${escapeHtml(banner)}</div>
                <div class="duel-config-line">${escapeHtml(subReason)} · ${d.problem_count} 题 · ${d.rating_min}-${d.rating_max}</div>
            `;
        } else {
            centerHtml = `
                <span class="duel-status-badge">${d.status === 'declined' ? '对方已婉拒' : '对战已取消'}</span>
                <div class="duel-clock num">—</div>
            `;
        }

        const h2h = d.h2h;
        const h2hHtml = (h2h && d.opponent.handle)
            ? `<div class="duel-h2h-strip">
                   <span>历史交手（H2H）：<strong>${escapeHtml(d.creator.handle)}</strong> ${h2h.a_wins} 胜 · ${h2h.draws} 平 · <strong>${escapeHtml(d.opponent.handle)}</strong> ${h2h.b_wins} 胜（共 ${h2h.total} 场）</span>
                   <span class="num" style="color:var(--ink-3)">规则：过题数多者胜，同题数比 ICPC 罚时（CE 不计罚时）</span>
               </div>`
            : `<div class="duel-h2h-strip"><span>规则：竞速模式，双方均可做每道题，按过题数 > ICPC 罚时分胜负</span></div>`;

        let actionBarHtml = '';
        if (d.status === 'pending') {
            actionBarHtml = `
                <div class="duel-action-bar">
                    <span style="font-size:12.5px;color:var(--ink-2)">
                        ${canAccept ? '点击应战后系统将立刻排除双方已做题、抽取梯度题单并启动倒计时！' : '已向对手发送站内战书，也可以复制链接发到 QQ / 微信催他应战。'}
                    </span>
                    <div class="duel-active-acts">
                        <button class="btn btn-glass btn-sm" id="btnDuelCopyLink" type="button">复制约战链接</button>
                        ${canAccept ? `<button class="btn btn-primary btn-sm" id="btnDuelAccept" type="button">⚔️ 接受应战并开赛</button>` : ''}
                        ${isOpponent ? `<button class="btn btn-glass btn-sm" id="btnDuelDecline" type="button">婉拒</button>` : ''}
                        ${isCreator ? `<button class="btn btn-danger btn-sm" id="btnDuelCancel" type="button">取消约战</button>` : ''}
                    </div>
                </div>
            `;
        } else if (d.status === 'running') {
            actionBarHtml = `
                <div class="duel-action-bar">
                    <span style="font-size:12.5px;color:var(--ink-2)">
                        插件提交秒报 + 浏览器本机探活（防 CF 限流） · 上次同步：${formatShortTime(d.last_polled_at)}
                    </span>
                    <div class="duel-active-acts">
                        <button class="btn btn-glass btn-sm" id="btnDuelCopyLink" type="button">复制观战链接</button>
                        <button class="btn btn-primary btn-sm" id="btnDuelRefresh" type="button">立即刷新判题</button>
                        ${(isCreator || isOpponent) ? `<button class="btn btn-danger btn-sm" id="btnDuelResign" type="button">认输</button>` : ''}
                    </div>
                </div>
            `;
        } else if (d.status === 'finished') {
            actionBarHtml = `
                <div class="duel-action-bar">
                    <span style="font-size:12.5px;color:var(--ink-2)">本场对战已归档至双方战绩与 H2H 记录，可一键导出战报图发群。</span>
                    <div class="duel-active-acts">
                        <button class="btn btn-primary btn-sm" id="btnDuelExportPng" type="button">保存黑金战报图</button>
                        <button class="btn btn-glass btn-sm" id="btnDuelRematch" type="button">再战一局</button>
                        <button class="btn btn-glass btn-sm" id="btnDuelCopyLink" type="button">复制战报链接</button>
                    </div>
                </div>
            `;
        }

        let bodyHtml = '';
        if (d.problems && d.problems.length) {
            const st = d.standings || {};
            const cMap = st.creator || {};
            const oMap = st.opponent || {};
            const renderCell = (rec) => {
                if (!rec) return '<div class="duel-cell">—</div>';
                if (rec.solved) {
                    const sub = rec.wrong > 0 ? `+${rec.wrong} · 罚时 ${rec.penalty}` : `一发 AC`;
                    return `<div class="duel-cell ac num"><span>✓ ${formatElapsedMMSS(rec.ac_sec)}</span><span class="duel-cell-sub">${sub}</span></div>`;
                }
                if (rec.testing) {
                    return `<div class="duel-cell testing">评测中...</div>`;
                }
                if (rec.wrong > 0) {
                    return `<div class="duel-cell wa num">-${rec.wrong}</div>`;
                }
                return '<div class="duel-cell">—</div>';
            };

            const probRows = d.problems.map((p) => `
                <div class="duel-prob-row">
                    <span class="duel-letter num">${escapeHtml(p.letter || '')}</span>
                    <a class="duel-prob-link" href="${escapeHtml(p.url)}" target="_blank" rel="noopener">
                        <span class="duel-prob-title">${escapeHtml(p.title)}</span>
                        <span class="duel-prob-sub num">
                            <span>${escapeHtml(p.id)}</span>
                            <span style="color:${getRatingColor(p.rating)}">*${p.rating}</span>
                            ${d.status === 'finished' && Array.isArray(p.tags) ? `<span>${escapeHtml(p.tags.slice(0, 3).join(', '))}</span>` : ''}
                        </span>
                    </a>
                    ${renderCell(cMap[p.id])}
                    ${renderCell(oMap[p.id])}
                </div>
            `).join('');

            const events = Array.isArray(st.events) ? st.events : [];
            const feedHtml = events.length ? events.map((ev) => {
                const isOk = ev.verdict === 'OK';
                const vTxt = isOk
                    ? `拿下 <strong>${escapeHtml(ev.letter)} 题</strong> (+${ev.penalty_add} min)`
                    : `在 <strong>${escapeHtml(ev.letter)} 题</strong> 吃到 ${escapeHtml(ev.verdict)}`;
                return `
                    <div class="duel-feed-item ${isOk ? 'ok' : 'wa'}">
                        <span class="duel-feed-ts">${formatElapsedMMSS(ev.ts_sec)}</span>
                        <span><strong>${escapeHtml(ev.handle)}</strong> ${vTxt}</span>
                    </div>
                `;
            }).join('') : `<div style="font-size:12px;color:var(--ink-3);padding:14px 4px;text-align:center">比赛进行中，双方提交记录会实时播报在这里</div>`;

            bodyHtml = `
                <div class="duel-arena-body">
                    <div class="duel-prob-card">
                        <div class="duel-prob-row head">
                            <span>题</span>
                            <span>题目（点击直达 Codeforces 提交）</span>
                            <span style="text-align:center;color:#f5d38a">${escapeHtml(d.creator.handle)}</span>
                            <span style="text-align:center;color:#67d5ff">${escapeHtml(d.opponent.handle || '对手')}</span>
                        </div>
                        ${probRows}
                    </div>
                    <div class="duel-feed-card">
                        <div class="duel-feed-head">
                            <span>实时战况播报</span>
                            <span class="num" style="font-size:11px;color:var(--ink-3)">${events.length} 条动态</span>
                        </div>
                        <div class="duel-feed-list">${feedHtml}</div>
                    </div>
                </div>
            `;
        }

        root.innerHTML = `
            <div class="duel-room-topbar">
                <div class="duel-room-topbar-left">
                    <button class="btn btn-glass btn-xs" id="btnDuelBackHub" type="button">← 返回对战大厅</button>
                    <span class="duel-code-pill">#${escapeHtml(d.code)}</span>
                </div>
            </div>

            <div class="duel-arena-hero">
                <div class="duel-hero-grid">
                    ${renderFighter(d.creator, 'creator')}
                    <div class="duel-center-core">${centerHtml}</div>
                    ${renderFighter(d.opponent, 'opponent')}
                </div>
                ${h2hHtml}
            </div>

            ${actionBarHtml}
            ${bodyHtml}
        `;

        const bind = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
        bind('btnDuelBackHub', loadDuelHub);
        bind('btnDuelCopyLink', () => copyText(shareUrl, '对战链接已复制，发给好友点开即可进入'));
        bind('btnDuelAccept', async () => {
            const b = $('btnDuelAccept');
            if (b) { b.disabled = true; b.textContent = '抽题开赛中...'; }
            const ok = await acceptActiveDuel(d.code);
            if (!ok && b) { b.disabled = false; b.textContent = '⚔️ 接受应战并开赛'; }
        });
        bind('btnDuelDecline', async () => { await declineDuelInvite(d.code); loadDuelHub(); });
        bind('btnDuelCancel', () => cancelActiveDuel(d.code));
        bind('btnDuelRefresh', async () => {
            const b = $('btnDuelRefresh');
            if (b) { b.disabled = true; b.textContent = '同步中...'; }
            await refreshActiveDuel(true);
            if (b) { b.disabled = false; b.textContent = '立即刷新判题'; }
            showToast('已同步最新 Codeforces 提交', 'info');
        });
        bind('btnDuelResign', () => resignActiveDuel(d.code));
        bind('btnDuelRematch', () => rematchDuel(d));
        bind('btnDuelExportPng', async () => {
            const b = $('btnDuelExportPng');
            if (b) { b.disabled = true; b.textContent = '生成中...'; }
            const ok = await exportDuelBattlePosterPng(d);
            if (b) { b.disabled = false; b.textContent = '保存黑金战报图'; }
            showToast(ok ? '对战战报图已保存' : '生成战报图失败，请重试', ok ? 'success' : 'error');
        });
    }

    async function exportDuelBattlePosterPng(d) {
        try {
            const isLight = state.theme === 'light';
            const W = 1600;
            const probs = Array.isArray(d.problems) ? d.problems : [];
            const H = 520 + Math.max(3, probs.length) * 86 + 110;
            const canvas = document.createElement('canvas');
            canvas.width = W;
            canvas.height = H;
            const ctx = canvas.getContext('2d');

            const bg = ctx.createLinearGradient(0, 0, W, H);
            if (isLight) {
                bg.addColorStop(0, '#fdfbf6');
                bg.addColorStop(1, '#f1eadc');
            } else {
                bg.addColorStop(0, '#14151b');
                bg.addColorStop(1, '#0c0d11');
            }
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, W, H);

            const glowL = ctx.createRadialGradient(240, 180, 20, 240, 180, 420);
            glowL.addColorStop(0, isLight ? 'rgba(180,134,62,0.16)' : 'rgba(245,211,138,0.18)');
            glowL.addColorStop(1, 'transparent');
            ctx.fillStyle = glowL;
            ctx.fillRect(0, 0, W, H);

            const glowR = ctx.createRadialGradient(W - 240, 180, 20, W - 240, 180, 420);
            glowR.addColorStop(0, isLight ? 'rgba(37,99,235,0.14)' : 'rgba(103,213,255,0.18)');
            glowR.addColorStop(1, 'transparent');
            ctx.fillStyle = glowR;
            ctx.fillRect(0, 0, W, H);

            const gold = isLight ? '#9a651b' : '#f5d38a';
            const cyan = isLight ? '#1d4ed8' : '#67d5ff';
            const ink = isLight ? '#1c1917' : '#f4f4f6';
            const ink2 = isLight ? '#57534e' : '#a1a1aa';
            const line = isLight ? 'rgba(168,128,66,0.22)' : 'rgba(245,211,138,0.20)';

            ctx.strokeStyle = line;
            ctx.lineWidth = 2;
            ctx.strokeRect(36, 36, W - 72, H - 72);

            ctx.fillStyle = ink2;
            ctx.font = '700 20px "Inter", system-ui, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(`CF-RECOMMENDER · 1V1 RACE DUEL  #${d.code}`, 76, 86);
            ctx.textAlign = 'right';
            ctx.fillText(new Date(d.ended_at || Date.now()).toLocaleString('zh-CN'), W - 76, 86);

            const [imgL, imgR] = await Promise.all([
                d.creator.avatar ? loadCanvasImage(`${BASE_PREFIX}/api/v1/cf-avatar?url=${encodeURIComponent(normalizeAvatar(d.creator.avatar))}`).catch(() => null) : Promise.resolve(null),
                d.opponent.avatar ? loadCanvasImage(`${BASE_PREFIX}/api/v1/cf-avatar?url=${encodeURIComponent(normalizeAvatar(d.opponent.avatar))}`).catch(() => null) : Promise.resolve(null),
            ]);

            const drawAvatar = (img, x, y, size, borderColor, initials) => {
                ctx.save();
                ctx.beginPath();
                ctx.roundRect(x, y, size, size, 24);
                ctx.clip();
                if (img) {
                    ctx.drawImage(img, x, y, size, size);
                } else {
                    ctx.fillStyle = isLight ? '#e7e0d0' : '#23252f';
                    ctx.fillRect(x, y, size, size);
                    ctx.fillStyle = ink2;
                    ctx.font = '800 42px "Inter", system-ui, sans-serif';
                    ctx.textAlign = 'center';
                    ctx.fillText(initials, x + size / 2, y + size / 2 + 15);
                }
                ctx.restore();
                ctx.strokeStyle = borderColor;
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.roundRect(x, y, size, size, 24);
                ctx.stroke();
            };

            drawAvatar(imgL, 84, 138, 126, gold, (d.creator.handle || 'A').slice(0, 2).toUpperCase());
            drawAvatar(imgR, W - 84 - 126, 138, 126, cyan, (d.opponent.handle || 'B').slice(0, 2).toUpperCase());

            // Left Fighter
            ctx.textAlign = 'left';
            ctx.fillStyle = gold;
            ctx.font = '800 42px "Inter", system-ui, sans-serif';
            ctx.fillText(`${d.winner_side === 'creator' ? '👑 ' : ''}${d.creator.handle}`, 234, 186);
            ctx.fillStyle = ink2;
            ctx.font = '600 22px "JetBrains Mono", monospace';
            const dC = d.creator.elo_delta;
            const cPerfTxt = d.creator.perf > 0 ? `  ·  Perf ${d.creator.perf}` : '';
            ctx.fillText(`CF ${d.creator.cf_rating || 'unrated'}  ·  Duel ${d.creator.elo_after} (${dC >= 0 ? `+${dC}` : dC})${cPerfTxt}`, 234, 224);
            ctx.fillStyle = ink;
            ctx.font = '800 46px "JetBrains Mono", monospace';
            ctx.fillText(`${d.creator.solved} 题`, 234, 278);
            ctx.fillStyle = ink2;
            ctx.font = '600 22px "JetBrains Mono", monospace';
            ctx.fillText(`罚时 ${d.creator.penalty} min`, 360, 276);

            // Right Fighter
            ctx.textAlign = 'right';
            ctx.fillStyle = cyan;
            ctx.font = '800 42px "Inter", system-ui, sans-serif';
            ctx.fillText(`${d.winner_side === 'opponent' ? '👑 ' : ''}${d.opponent.handle}`, W - 234, 186);
            ctx.fillStyle = ink2;
            ctx.font = '600 22px "JetBrains Mono", monospace';
            const dO = d.opponent.elo_delta;
            const oPerfTxt = d.opponent.perf > 0 ? `  ·  Perf ${d.opponent.perf}` : '';
            ctx.fillText(`CF ${d.opponent.cf_rating || 'unrated'}  ·  Duel ${d.opponent.elo_after} (${dO >= 0 ? `+${dO}` : dO})${oPerfTxt}`, W - 234, 224);
            ctx.fillStyle = ink;
            ctx.font = '800 46px "JetBrains Mono", monospace';
            ctx.fillText(`${d.opponent.solved} 题`, W - 234, 278);
            ctx.fillStyle = ink2;
            ctx.font = '600 22px "JetBrains Mono", monospace';
            ctx.fillText(`罚时 ${d.opponent.penalty} min`, W - 360, 276);

            // Center Verdict
            ctx.textAlign = 'center';
            ctx.fillStyle = gold;
            ctx.font = '900 54px "JetBrains Mono", monospace';
            ctx.fillText(`${d.creator.solved}  :  ${d.opponent.solved}`, W / 2, 206);
            const vLabel = d.winner_side === 'creator'
                ? `${d.creator.handle} 胜出`
                : (d.winner_side === 'opponent' ? `${d.opponent.handle} 胜出` : '平局收场');
            ctx.fillStyle = ink;
            ctx.font = '700 24px "Inter", system-ui, sans-serif';
            ctx.fillText(vLabel, W / 2, 250);
            if (d.h2h) {
                ctx.fillStyle = ink2;
                ctx.font = '600 19px "Inter", system-ui, sans-serif';
                ctx.fillText(`历史交手 H2H：${d.h2h.a_wins} 胜 · ${d.h2h.draws} 平 · ${d.h2h.b_wins} 负`, W / 2, 286);
            }

            // Divider
            ctx.strokeStyle = line;
            ctx.beginPath();
            ctx.moveTo(76, 336);
            ctx.lineTo(W - 76, 336);
            ctx.stroke();

            // Problems table
            const st = d.standings || {};
            const cMap = st.creator || {};
            const oMap = st.opponent || {};
            let y = 392;
            ctx.font = '700 20px "Inter", system-ui, sans-serif';
            ctx.fillStyle = ink2;
            ctx.textAlign = 'left';
            ctx.fillText('题号与题目', 92, y);
            ctx.textAlign = 'center';
            ctx.fillStyle = gold;
            ctx.fillText(d.creator.handle, W - 440, y);
            ctx.fillStyle = cyan;
            ctx.fillText(d.opponent.handle, W - 190, y);

            y += 28;
            for (const p of probs) {
                ctx.fillStyle = isLight ? 'rgba(255,255,255,0.68)' : 'rgba(255,255,255,0.035)';
                ctx.beginPath();
                ctx.roundRect(76, y, W - 152, 70, 14);
                ctx.fill();

                ctx.textAlign = 'left';
                ctx.fillStyle = gold;
                ctx.font = '800 26px "JetBrains Mono", monospace';
                ctx.fillText(p.letter || '', 104, y + 44);

                ctx.fillStyle = ink;
                ctx.font = '700 23px "Inter", system-ui, sans-serif';
                const titleCut = String(p.title || '').length > 36 ? `${p.title.slice(0, 35)}…` : (p.title || '');
                ctx.fillText(`${p.id} · ${titleCut}`, 158, y + 36);
                ctx.fillStyle = ink2;
                ctx.font = '600 18px "JetBrains Mono", monospace';
                ctx.fillText(`Rating *${p.rating}`, 158, y + 60);

                const drawCell = (rec, cx) => {
                    ctx.textAlign = 'center';
                    if (rec && rec.solved) {
                        ctx.fillStyle = isLight ? '#15803d' : '#4ade80';
                        ctx.font = '800 24px "JetBrains Mono", monospace';
                        ctx.fillText(`✓ ${formatElapsedMMSS(rec.ac_sec)}`, cx, y + 36);
                        ctx.font = '600 16px "JetBrains Mono", monospace';
                        ctx.fillText(rec.wrong > 0 ? `+${rec.wrong} · ${rec.penalty}m` : '1A', cx, y + 58);
                    } else if (rec && rec.wrong > 0) {
                        ctx.fillStyle = isLight ? '#dc2626' : '#f87171';
                        ctx.font = '800 24px "JetBrains Mono", monospace';
                        ctx.fillText(`-${rec.wrong}`, cx, y + 44);
                    } else {
                        ctx.fillStyle = ink2;
                        ctx.font = '600 22px "JetBrains Mono", monospace';
                        ctx.fillText('—', cx, y + 44);
                    }
                };
                drawCell(cMap[p.id], W - 440);
                drawCell(oMap[p.id], W - 190);
                y += 84;
            }

            ctx.textAlign = 'center';
            ctx.fillStyle = ink2;
            ctx.font = '600 18px "Inter", system-ui, sans-serif';
            ctx.fillText(`CF-Recommender · ${d.problem_count} 题 ${d.duration_min} 分钟竞速赛 · 难度 ${d.rating_min}-${d.rating_max}`, W / 2, H - 56);

            const link = document.createElement('a');
            link.download = `cf-duel-${d.code}-${d.creator.handle}-vs-${d.opponent.handle}.png`;
            link.href = canvas.toDataURL('image/png');
            link.click();
            return true;
        } catch (_) {
            return false;
        }
    }

    function openCreateDuelModal(prefillOpponent = '', opts = {}) {
        if (!state.account || !state.account.is_verified) {
            showToast('请先绑定或登录你的 CF 账号后再发起好友对战', 'info');
            openAuthModal(false);
            return;
        }
        $('createDuelModal').hidden = false;
        $('createDuelErr').hidden = true;
        $('duelOppInput').value = String(prefillOpponent || '').trim();
        $('duelOppPreview').hidden = true;

        if (opts.count) state.duelCreateCount = Number(opts.count);
        if (opts.dur) state.duelCreateDur = Number(opts.dur);
        if (opts.tag != null && $('duelTagSelect')) $('duelTagSelect').value = String(opts.tag);

        syncCreateDuelPills();
        if (prefillOpponent) scheduleDuelOppPreview();
        $('duelOppInput').focus();
    }

    function closeCreateDuelModal() {
        $('createDuelModal').hidden = true;
    }

    function syncCreateDuelPills() {
        document.querySelectorAll('#duelCountPills .policy-pill').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.val) === Number(state.duelCreateCount));
        });
        document.querySelectorAll('#duelDurPills .policy-pill').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.val) === Number(state.duelCreateDur));
        });
        document.querySelectorAll('#duelDiffModePills .policy-pill').forEach((b) => {
            b.classList.toggle('active', b.dataset.val === state.duelCreateDiffMode);
        });
        if ($('duelCustomRangeRow')) $('duelCustomRangeRow').hidden = state.duelCreateDiffMode !== 'custom';
    }

    function scheduleDuelOppPreview() {
        if (state.duelOppPreviewTimer) clearTimeout(state.duelOppPreviewTimer);
        const raw = ($('duelOppInput').value || '').trim();
        const box = $('duelOppPreview');
        if (!raw) { if (box) box.hidden = true; return; }
        state.duelOppPreviewTimer = setTimeout(async () => {
            const myH = (state.account && state.account.verified_handle) || '';
            const [infoRes, h2hRes] = await Promise.all([
                fetchCfUserInfoDetailed(raw),
                myH ? apiCloud('GET', `/duels/h2h/${encodeURIComponent(myH)}/${encodeURIComponent(raw)}`, null, false) : Promise.resolve({ ok: false }),
            ]);
            if (($('duelOppInput').value || '').trim() !== raw) return;
            if (infoRes.status !== 'ok' || !infoRes.profile) {
                box.hidden = false;
                box.innerHTML = `<span style="color:var(--err)">未找到 CF 用户 ${escapeHtml(raw)}</span>`;
                return;
            }
            const p = infoRes.profile;
            const h2h = (h2hRes.ok && h2hRes.data && h2hRes.data.h2h) ? h2hRes.data.h2h : null;
            const oppElo = (h2hRes.ok && h2hRes.data && h2hRes.data.elo_b) ? h2hRes.data.elo_b.elo : 1400;
            const oppTierColor = (h2hRes.ok && h2hRes.data && h2hRes.data.elo_b && h2hRes.data.elo_b.tier) ? h2hRes.data.elo_b.tier.color : getRatingColor(oppElo);
            const h2hTxt = h2h && h2h.total > 0 ? `历史交手 ${h2h.a_wins}胜-${h2h.b_wins}负-${h2h.draws}平` : '首次交锋';
            box.hidden = false;
            box.innerHTML = `
                <span><strong>${escapeHtml(p.handle)}</strong> · CF <strong class="num" style="color:${getRatingColor(p.rating)}">${p.rating || 'unrated'}</strong> · Duel <strong class="num" style="color:${escapeHtml(oppTierColor)}">${oppElo}</strong></span>
                <span style="color:var(--ink-3)">${h2hTxt}</span>
            `;
        }, 420);
    }

    async function submitCreateDuel() {
        const errEl = $('createDuelErr');
        errEl.hidden = true;
        const opp = ($('duelOppInput').value || '').trim();
        const rmin = Number($('duelRatingMin').value) || 1400;
        const rmax = Math.max(rmin, Number($('duelRatingMax').value) || 2000);
        const tag = ($('duelTagSelect').value || '').trim();
        const btn = $('btnSubmitCreateDuel');
        btn.disabled = true;
        btn.textContent = '创建中...';

        const res = await apiCloud('POST', '/duels', {
            opponent_handle: opp,
            problem_count: state.duelCreateCount,
            duration_min: state.duelCreateDur,
            rating_mode: state.duelCreateDiffMode,
            rating_min: rmin,
            rating_max: rmax,
            tag_filter: tag,
            min_contest_id: 1200,
        });

        btn.disabled = false;
        btn.textContent = '创建对战并通知对手';

        if (!res.ok || !res.data || !res.data.code) {
            errEl.textContent = (res.data && res.data.detail) || '发起对战失败，请检查用户名或稍后重试';
            errEl.hidden = false;
            return;
        }
        closeCreateDuelModal();
        state.activeDuel = res.data;
        switchTab('duel');
        $('duelHubView').hidden = true;
        $('duelRoomView').hidden = false;
        renderDuelRoom();
        startDuelTimers();
        showToast(
            opp ? `已向 ${res.data.opponent.handle} 发出站内约战通知！` : `公开约战房 #${res.data.code} 已创建，复制链接发给好友即可应战`,
            'success'
        );
    }

    // ==================== 事件绑定 ====================
    function bindSegmented(containerId, onSelect) {
        const wrap = $(containerId);
        if (!wrap) return;
        syncSegSlider(wrap);
        wrap.querySelectorAll('.seg-opt').forEach((btn) => {
            btn.addEventListener('click', () => {
                wrap.querySelectorAll('.seg-opt').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                syncSegSlider(wrap);
                onSelect(btn.dataset.val);
            });
        });
    }

    function bindEvents() {
        $('brandHomeLink').addEventListener('click', (e) => {
            e.preventDefault();
            switchTab('home');
        });
        $('btnHomeResume').addEventListener('click', () => switchTab('personal'));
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

        $('btnFetchPersonal').addEventListener('click', fetchPersonalOrUpsolve);
        $('personalHandleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchPersonalOrUpsolve(); });

        bindSegmented('diffModeSeg', (val) => { state.diffMode = val; saveSessionState({ syncCloud: true }); });
        bindSegmented('countSeg', (val) => { state.count = Number(val) || 6; saveSessionState({ syncCloud: true }); });
        bindSegmented('teamCountSeg', (val) => { state.teamCount = Number(val) || 6; saveSessionState({ syncCloud: true }); });
        bindSegmented('bmFilterSeg', (val) => { state.bmFilter = val; renderBookmarksView(); });

        $('minContestSelect').addEventListener('change', (e) => {
            state.minContestId = String(e.target.value || '0');
            saveSessionState({ syncCloud: true });
        });

        $('btnToggleInteractive').addEventListener('click', () => {
            state.excludeInteractive = !state.excludeInteractive;
            $('btnToggleInteractive').classList.toggle('active', state.excludeInteractive);
            saveSessionState({ syncCloud: true });
        });

        $('btnToggleHideTags').classList.toggle('active', state.hideTags);
        $('btnToggleHideTags').addEventListener('click', () => {
            state.hideTags = !state.hideTags;
            localStorage.setItem(STORAGE.HIDE_TAGS, state.hideTags ? '1' : '0');
            $('btnToggleHideTags').classList.toggle('active', state.hideTags);
            state.revealedIds.clear();
            saveSessionState({ syncCloud: true });
            renderPersonalList();
        });

        $('btnToggleTagsDrawer').addEventListener('click', () => {
            state.tagsDrawerOpen = !state.tagsDrawerOpen;
            $('tagsDrawer').classList.toggle('open', state.tagsDrawerOpen);
            renderTagChips();
        });
        $('btnClearTags').addEventListener('click', () => {
            state.selectedTags.clear();
            renderTagChips();
            saveSessionState({ syncCloud: true });
        });

        $('btnSyncAc').addEventListener('click', syncLiveAc);
        $('btnReplaceAc').addEventListener('click', fetchPersonalOrUpsolve);
        $('btnClearSkips').addEventListener('click', clearAllSkips);

        $('btnAddMember').addEventListener('click', addTeamMember);
        $('teamMemberInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addTeamMember(); });
        $('btnFetchTeam').addEventListener('click', fetchTeamProblems);
        $('btnCreateRoom').addEventListener('click', createTeamRoom);
        $('btnJoinRoom').addEventListener('click', () => joinTeamRoom($('joinRoomInput').value));
        $('joinRoomInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinTeamRoom($('joinRoomInput').value); });
        $('btnStartRoomTimer').addEventListener('click', startRoomTimer);
        $('btnRefreshStandings').addEventListener('click', () => refreshRoomStandings(false));
        $('btnCopyRoomLink').addEventListener('click', () => {
            if (state.activeRoom && state.activeRoom.code) copyText(`${window.location.origin}${BASE_PREFIX}/?room=${state.activeRoom.code}`, '房间链接已复制');
        });
        $('btnLeaveRoom').addEventListener('click', leaveRoom);

        $('btnFetchSimilar').addEventListener('click', fetchSimilarProblems);
        $('similarPidInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchSimilarProblems(); });
        $('btnFetchProfile').addEventListener('click', fetchProfileDiagnosis);
        $('profileHandleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchProfileDiagnosis(); });

        $('btnFetchCompare').addEventListener('click', fetchCompareDuel);
        $('compareHandleA').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchCompareDuel(); });
        $('compareHandleB').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchCompareDuel(); });
        $('btnSwapCompare').addEventListener('click', () => {
            const a = $('compareHandleA').value;
            $('compareHandleA').value = $('compareHandleB').value;
            $('compareHandleB').value = a;
            if (state.compareData && state.compareData.a && state.compareData.b) {
                state.compareData = { a: state.compareData.b, b: state.compareData.a };
                saveSessionState();
                renderCompareData(state.compareData, true);
            }
        });

        $('bmSearchInput').addEventListener('input', (e) => { state.bmQuery = e.target.value; renderBookmarksView(); });
        $('btnRefreshBookmarks').addEventListener('click', async () => { await refreshCloudData(true); showToast('已刷新补题本', 'success'); });
        $('btnBindFromBm').addEventListener('click', () => openAuthModal(true));

        $('authHeaderBtn').addEventListener('click', () => openAuthModal(false));
        $('authSidebarBtn').addEventListener('click', () => openAuthModal(false));
        $('btnCloseAuthModal').addEventListener('click', closeAuthModal);
        $('authModal').addEventListener('click', (e) => { if (e.target === $('authModal')) closeAuthModal(); });

        $('btnOpenFeedback').addEventListener('click', openFeedbackModal);
        $('btnOpenInbox').addEventListener('click', openInboxModal);
        $('btnCloseInboxModal').addEventListener('click', closeInboxModal);
        $('inboxModal').addEventListener('click', (e) => { if (e.target === $('inboxModal')) closeInboxModal(); });

        $('btnOpenCreateOrg').addEventListener('click', openCreateOrgModal);
        $('btnCloseCreateOrgModal').addEventListener('click', closeCreateOrgModal);
        $('btnCancelCreateOrg').addEventListener('click', closeCreateOrgModal);
        $('createOrgModal').addEventListener('click', (e) => { if (e.target === $('createOrgModal')) closeCreateOrgModal(); });
        $('btnSubmitCreateOrg').addEventListener('click', submitCreateOrg);
        $('createOrgNameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitCreateOrg(); });

        $('btnLookupOrg').addEventListener('click', () => {
            const c = ($('lookupOrgInput').value || '').trim();
            if (c) openOrgDetail(c);
            else showToast('请输入组织码', 'info');
        });
        $('lookupOrgInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                const c = ($('lookupOrgInput').value || '').trim();
                if (c) openOrgDetail(c);
            }
        });

        // 好友对战事件绑定
        bindSegmented('duelHubSeg', (val) => { state.duelHubTab = val; renderDuelHub(); });
        $('btnRefreshDuelHub').addEventListener('click', loadDuelHub);
        $('btnOpenCreateDuel').addEventListener('click', () => openCreateDuelModal(''));
        $('btnCloseCreateDuelModal').addEventListener('click', closeCreateDuelModal);
        $('btnCancelCreateDuel').addEventListener('click', closeCreateDuelModal);
        $('createDuelModal').addEventListener('click', (e) => { if (e.target === $('createDuelModal')) closeCreateDuelModal(); });
        $('btnSubmitCreateDuel').addEventListener('click', submitCreateDuel);
        $('duelOppInput').addEventListener('input', scheduleDuelOppPreview);
        $('duelOppInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitCreateDuel(); });
        $('btnLookupDuel').addEventListener('click', () => {
            const c = ($('lookupDuelInput').value || '').trim();
            if (c) openDuelRoom(c);
            else showToast('请输入对战码', 'info');
        });
        $('lookupDuelInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                const c = ($('lookupDuelInput').value || '').trim();
                if (c) openDuelRoom(c);
            }
        });
        document.querySelectorAll('#duelCountPills .policy-pill').forEach((b) => {
            b.addEventListener('click', () => { state.duelCreateCount = Number(b.dataset.val) || 4; syncCreateDuelPills(); });
        });
        document.querySelectorAll('#duelDurPills .policy-pill').forEach((b) => {
            b.addEventListener('click', () => { state.duelCreateDur = Number(b.dataset.val) || 45; syncCreateDuelPills(); });
        });
        document.querySelectorAll('#duelDiffModePills .policy-pill').forEach((b) => {
            b.addEventListener('click', () => { state.duelCreateDiffMode = b.dataset.val === 'custom' ? 'custom' : 'auto'; syncCreateDuelPills(); });
        });

        $('btnCloseDigestModal').addEventListener('click', closeOrgDigestModal);
        $('orgDigestModal').addEventListener('click', (e) => { if (e.target === $('orgDigestModal')) closeOrgDigestModal(); });
        bindSegmented('digestWindowSeg', (val) => { state.digestWindow = val; renderOrgDigestPreview(); });
        $('btnCopyDigestText').addEventListener('click', () => {
            const d = buildOrgDigestData(state.digestWindow);
            if (d) copyText(d.text, '日报文字已复制，直接粘贴进群即可');
        });
        $('btnExportDigestPng').addEventListener('click', async () => {
            const btn = $('btnExportDigestPng');
            btn.disabled = true;
            btn.textContent = '生成中...';
            const ok = await exportOrgDigestPng();
            btn.disabled = false;
            btn.textContent = '保存黑金日报图';
            showToast(ok ? '黑金日报图已保存' : '生成失败，请重试', ok ? 'success' : 'error');
        });
        $('btnCloseFeedbackModal').addEventListener('click', closeFeedbackModal);
        $('btnCancelFeedback').addEventListener('click', closeFeedbackModal);
        $('feedbackModal').addEventListener('click', (e) => { if (e.target === $('feedbackModal')) closeFeedbackModal(); });
        $('fbCategoryPills').querySelectorAll('.fb-cat').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.fbCategory = btn.dataset.cat || 'bug';
                $('fbCategoryPills').querySelectorAll('.fb-cat').forEach((b) => b.classList.toggle('active', b === btn));
            });
        });
        $('btnSubmitFeedback').addEventListener('click', submitFeedbackForm);

        const shotZone = $('fbShotZone');
        const fileInput = $('fbFileInput');
        if (shotZone && fileInput) {
            shotZone.addEventListener('click', () => fileInput.click());
            fileInput.addEventListener('change', () => {
                if (fileInput.files && fileInput.files.length) appendFeedbackFiles(fileInput.files);
                fileInput.value = '';
            });
            shotZone.addEventListener('dragover', (e) => { e.preventDefault(); shotZone.classList.add('dragover'); });
            shotZone.addEventListener('dragleave', () => shotZone.classList.remove('dragover'));
            shotZone.addEventListener('drop', (e) => {
                e.preventDefault();
                shotZone.classList.remove('dragover');
                if (e.dataTransfer && e.dataTransfer.files) appendFeedbackFiles(e.dataTransfer.files);
            });
        }
        document.addEventListener('paste', (e) => {
            if (!$('feedbackModal') || $('feedbackModal').hidden) return;
            const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
            const imgs = items.filter((it) => it.kind === 'file' && /^image\//i.test(it.type)).map((it) => it.getAsFile()).filter(Boolean);
            if (imgs.length) {
                e.preventDefault();
                appendFeedbackFiles(imgs);
                showToast(`已粘贴 ${imgs.length} 张截图`, 'success');
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (!$('authModal').hidden) closeAuthModal();
                if (!$('feedbackModal').hidden) closeFeedbackModal();
                if (!$('inboxModal').hidden) closeInboxModal();
                if (!$('createOrgModal').hidden) closeCreateOrgModal();
                if (!$('createDuelModal').hidden) closeCreateDuelModal();
                if (!$('orgDigestModal').hidden) closeOrgDigestModal();
            }
        });
        $('btnStartChallenge').addEventListener('click', startCfChallenge);
        $('ceHandleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') startCfChallenge(); });
        $('btnCopyCeSnippet').addEventListener('click', () => { if (state.challenge) copyText(state.challenge.ce_snippet, '已复制 CE 验证代码'); });
        $('btnVerifyChallenge').addEventListener('click', verifyCfChallenge);
        $('btnBackStep1').addEventListener('click', () => { $('authStep2').hidden = true; $('authStep1').hidden = false; });
        $('btnReverifyOther').addEventListener('click', () => openAuthModal(true));
        $('btnRevokeOtherSessions').addEventListener('click', revokeOtherSessions);
        $('btnLogoutDevice').addEventListener('click', logoutCurrentDevice);

        document.querySelectorAll('#authModePills .policy-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.loginMode = btn.dataset.mode === 'temp' ? 'temp' : 'long';
                saveLoginPrefs();
                syncLoginPolicyUI();
            });
        });
        document.querySelectorAll('#authTtlPills .policy-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const v = Number(btn.dataset.ttl);
                state.loginTtlDays = [0, 7, 30, 90].includes(v) ? v : 30;
                saveLoginPrefs();
                syncLoginPolicyUI();
            });
        });
        if ($('chkRememberDevice')) {
            $('chkRememberDevice').addEventListener('change', (e) => {
                state.loginRemember = Boolean(e.target.checked);
                saveLoginPrefs();
            });
        }

        $('btnToggleApiKeyVis').addEventListener('click', () => {
            const inp = $('verifiedApiKeyInput');
            setSecretInputVisibility('verifiedApiKeyInput', 'btnToggleApiKeyVis', inp && inp.type === 'password');
        });
        $('btnCopyApiKey').addEventListener('click', () => {
            const val = ($('verifiedApiKeyInput').value || (state.account && state.account.api_key) || '').trim();
            if (val) copyText(val, '已复制专属 API Key');
            else showToast('密钥尚未加载，请稍候', 'info');
        });
        $('btnOpenResetKey').addEventListener('click', () => {
            const box = $('resetKeyConfirmBox');
            if (box) box.hidden = !box.hidden;
        });
        $('btnCancelResetKey').addEventListener('click', () => {
            if ($('resetKeyConfirmBox')) $('resetKeyConfirmBox').hidden = true;
        });
        $('btnConfirmResetKey').addEventListener('click', confirmResetApiKey);

        $('btnToggleSyncKeyVis').addEventListener('click', () => {
            const inp = $('syncKeyInput');
            setSecretInputVisibility('syncKeyInput', 'btnToggleSyncKeyVis', inp && inp.type === 'password');
        });
        $('btnImportSyncKey').addEventListener('click', importManualSyncKey);
        $('syncKeyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') importManualSyncKey(); });

        if ($('btnCloseFsrsModal')) $('btnCloseFsrsModal').addEventListener('click', closeFsrsReviewModal);
        if ($('fsrsReviewModal')) {
            $('fsrsReviewModal').addEventListener('click', (e) => {
                if (e.target === $('fsrsReviewModal')) closeFsrsReviewModal();
            });
        }
        if ($('btnOpenExpModal')) $('btnOpenExpModal').addEventListener('click', openExpDashboardModal);
        if ($('btnCloseExpModal')) $('btnCloseExpModal').addEventListener('click', closeExpDashboardModal);
        if ($('expDashboardModal')) {
            $('expDashboardModal').addEventListener('click', (e) => {
                if (e.target === $('expDashboardModal')) closeExpDashboardModal();
            });
        }
    }

    async function init() {
        if (IS_STAGING) {
            const pill = $('stagingEnvPill');
            if (pill) pill.hidden = false;
            document.title = '[预发] CF-Recommender · Codeforces 刷题助手';
        }
        initDiagnosticCapture();
        initLayoutListeners();
        restoreSessionState();
        applyTheme(state.theme);
        renderTagChips();
        syncHandleInputs();
        renderAuthUI();
        renderBookmarkCounts();
        bindEvents();

        const params = new URLSearchParams(window.location.search);
        const roomParam = params.get('room');
        const duelParam = params.get('duel');
        const orgParam = params.get('org');
        const inviteParam = params.get('invite') || '';
        const profileParam = params.get('profile');
        const compareParam = params.get('compare');
        if (roomParam) {
            switchTab('team');
            joinTeamRoom(roomParam);
        } else if (duelParam) {
            switchTab('duel');
            openDuelRoom(duelParam);
        } else if (orgParam) {
            switchTab('orgs');
            openOrgDetail(orgParam, inviteParam);
        } else if (compareParam) {
            const parts = compareParam.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
            switchTab('compare');
            if (parts[0]) $('compareHandleA').value = parts[0];
            if (parts[1]) $('compareHandleB').value = parts[1];
            if (parts.length >= 2) fetchCompareDuel();
        } else if (profileParam) {
            switchTab('profile');
            $('profileHandleInput').value = profileParam.trim();
            fetchProfileDiagnosis();
        } else {
            switchTab(state.tab || 'home', { skipSave: true });
            if (state.activeRoom && state.activeRoom.code) {
                startRoomTimerLoop();
            }
        }
        requestAnimationFrame(syncNavSlider);

        window.addEventListener('cfrec:bridge-token', async (e) => {
            if (IS_STAGING) return;
            if (localStorage.getItem(STORAGE.EXPLICIT_LOGOUT) === '1') return;
            if (state.sessionMode === 'temp') return;
            const tok = e && e.detail && e.detail.token ? String(e.detail.token).trim() : '';
            if (!tok || tok === state.token) return;
            // 为网页端签发独立设备 token，避免网页退出时误注销油猴插件的 token
            const cloneRes = await fetchJsonWithTimeout(`${BASE_PREFIX}/api/v1/auth/clone`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
                body: JSON.stringify({
                    device_label: 'web-bridge',
                    session_mode: 'long',
                    ttl_days: state.loginTtlDays || 30,
                    remember_device: true,
                }),
            }, 8000);
            if (!cloneRes.ok || !cloneRes.data || !cloneRes.data.token) return;
            persistActiveToken(cloneRes.data.token, 'long');
            if (cloneRes.data.trusted_device_token && cloneRes.data.verified_handle) {
                saveTrustedDevice({
                    account_id: cloneRes.data.account_id || '',
                    handle: cloneRes.data.verified_handle,
                    avatar: '',
                    device_token: cloneRes.data.trusted_device_token,
                });
            }
            state.workspaceUpdatedAt = 0;
            refreshCloudData(true);
        });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                refreshCloudData(false);
            }
        });

        await Promise.all([refreshCloudData(true), loadTierBenchmarks(false)]);
    }

    init();
})();
