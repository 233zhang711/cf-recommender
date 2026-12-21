/** CF-Recommender 核心状态、常量、存储与主题辅助模块 */

import { scheduleWorkspacePush } from './api.js';
import { rerenderActiveList } from './personal.js';
import { renderCompareData, renderProfileData } from './profile.js';
import { renderOrgsView } from './orgs.js';
import { renderDuelHub, renderDuelRoom } from './duels.js';

export const IS_STAGING = window.location.pathname === '/staging' || window.location.pathname.startsWith('/staging/');
export const BASE_PREFIX = IS_STAGING ? '/staging' : '';
const ENV_KEY_PREFIX = IS_STAGING ? 'stg_' : '';

export const STORAGE = {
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

export const ICONS = {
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

export const POPULAR_TAGS = [
    'dp', 'greedy', 'graphs', 'trees', 'data structures',
    'binary search', 'math', 'constructive algorithms',
    'number theory', 'strings', 'implementation', 'two pointers',
];

export const CF_TIERS = [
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

export const DONK_AXES = [
    { tag: 'dp', benchKey: 'dp', en: 'DP', zh: '动态规划' },
    { tag: 'graphs', altTag: 'trees', benchKey: '__axis_graphs__', en: 'Graphs', zh: '图论与树' },
    { tag: 'math', benchKey: 'math', en: 'Math', zh: '数学数论' },
    { tag: 'binary search', benchKey: 'binary search', en: 'B-Search', zh: '二分查找' },
    { tag: 'data structures', benchKey: 'data structures', en: 'Data Str', zh: '数据结构' },
    { tag: 'greedy', altTag: 'constructive algorithms', benchKey: '__axis_greedy__', en: 'Greedy', zh: '贪心构造' },
];

export const TAG_ZH_MAP = {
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

export const VIEW_TITLES = {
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

export function persistActiveToken(token, sessionMode = 'long') {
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

export function clearActiveToken() {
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

export const state = {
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
    plannerCustomFocus: '',
    lastRecMeta: { request_id: '', experiment_id: 'rec_v3_gbdt_dyn_irt', bucket: '' },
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

export const $ = (id) => document.getElementById(id);

export function loadJson(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
}

export function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
}

export function saveSessionState(opts = {}) {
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

export function applySegmentedActive(containerId, val) {
    const wrap = $(containerId);
    if (!wrap) return;
    const target = String(val);
    const opts = Array.from(wrap.querySelectorAll('.seg-opt'));
    if (!opts.some((b) => b.dataset.val === target)) return;
    opts.forEach((b) => b.classList.toggle('active', b.dataset.val === target));
    syncSegSlider(wrap);
}

export function renderActiveUserPill() {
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

export function restoreSessionState() {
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

export function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function showToast(msg, type = 'info') {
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
export function getCfRatingColor(rating) {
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

export function formatCfHandleHtml(handle, rating) {
    const clean = String(handle || '');
    const r = Number(rating) || 0;
    const col = getCfRatingColor(r);
    if (r >= 3000 && clean.length >= 2) {
        return `<span style="display:inline-flex;align-items:baseline;"><span style="color:var(--ink)">${escapeHtml(clean[0])}</span><span style="color:${col}">${escapeHtml(clean.slice(1))}</span></span>`;
    }
    return `<span style="color:${col}">${escapeHtml(clean)}</span>`;
}

export function animateCount(el, target, duration = 560, formatLocale = false) {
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

export function buildProbRingSvg(prob) {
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

export function normalizeAvatar(url) {
    if (!url) return 'https://userpic.codeforces.org/no-title.jpg';
    if (url.startsWith('//')) return 'https:' + url;
    return url;
}

export function proxyAvatarUrl(url) {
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

export function isManualRatingInput(raw) {
    const val = String(raw || '').trim();
    if (!/^\d{3,4}$/.test(val)) return false;
    const n = Number(val);
    return n >= 800 && n <= 4000;
}

export function parseHandleOrRating(raw) {
    const val = String(raw || '').trim();
    if (!val) return { username: '', manualRating: 1100 };
    if (isManualRatingInput(val)) return { username: '', manualRating: Number(val) };
    return { username: val, manualRating: null };
}

export function normalizeExactTitle(title) {
    return String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeBaseTitle(title) {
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

export function renderSkeleton(container, count = 5) {
    container.innerHTML = `<div class="sheet">${Array.from({ length: count }).map(() => `
        <div class="skel-item">
            <div class="skel-bar" style="width:42%"></div>
            <div class="skel-bar" style="width:74%;height:9px"></div>
        </div>
    `).join('')}</div>`;
}

// ==================== 主题与物理弹簧滑块 ====================
export function applyTheme(theme) {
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

export function syncNavSlider() {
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

export function syncSegSlider(track) {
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

export function refreshAllSegSliders() {
    requestAnimationFrame(() => {
        document.querySelectorAll('.seg-track').forEach(syncSegSlider);
    });
}

export function initLayoutListeners() {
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
