/** Codeforces 公共 API、Cloud/bRPC 网关、会话同步与导航身份模块 */

import {
    $,
    BASE_PREFIX,
    IS_STAGING,
    POPULAR_TAGS,
    STORAGE,
    VIEW_TITLES,
    applySegmentedActive,
    clearActiveToken,
    escapeHtml,
    isManualRatingInput,
    normalizeAvatar,
    normalizeBaseTitle,
    normalizeExactTitle,
    persistActiveToken,
    proxyAvatarUrl,
    refreshAllSegSliders,
    saveJson,
    saveSessionState,
    showToast,
    state,
    syncNavSlider,
} from './core.js';
import {
    loadTrustedDevices,
    renderBookmarksView,
    renderHomeView,
    renderPersonalList,
    renderProblemSheet,
    renderSimilarEmpty,
    rerenderActiveList,
    syncVerifiedModalFields,
} from './personal.js';
import { loadCurrentTrainingPlan } from './planner.js';
import { renderCompareData, renderCompareEmpty, renderProfileData, renderProfileEmpty } from './profile.js';
import {
    loadInbox,
    loadMyOrgs,
    openOrgDetail,
    renderInboxBadges,
    renderOrgsView,
    renderTeamView,
    startRoomTimerLoop,
    syncTopRoomPill,
} from './orgs.js';
import { loadDuelHub, renderDuelRoom, startDuelTimers, stopDuelTimers } from './duels.js';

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

export function initDiagnosticCapture() {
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

export async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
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

export async function fetchCfUserInfoDetailed(handle) {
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

export async function fetchCfUserInfo(handle) {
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
                tleCount: 0,
                earlyWaCount: 0,
                lateWaCount: 0,
                maxPassedTests: 0,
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
            const ptc = Number(sub.passedTestCount) || 0;
            if (ptc > agg.maxPassedTests) agg.maxPassedTests = ptc;
            if (sub.verdict === 'TIME_LIMIT_EXCEEDED' || sub.verdict === 'MEMORY_LIMIT_EXCEEDED') {
                agg.tleCount += 1;
            } else if (sub.verdict === 'WRONG_ANSWER' || sub.verdict === 'RUNTIME_ERROR') {
                if (ptc <= 3) agg.earlyWaCount += 1;
                else agg.lateWaCount += 1;
            }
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
    let totalTleCount = 0;
    let totalEarlyWaCount = 0;
    let totalLateWaCount = 0;
    const tagTleCounts = {};
    const tagEarlyWaCounts = {};
    const tagLateWaCounts = {};
    const attemptedProblemVerdicts = {};

    for (const [pid, agg] of probAgg.entries()) {
        totalTleCount += agg.tleCount;
        totalEarlyWaCount += agg.earlyWaCount;
        totalLateWaCount += agg.lateWaCount;
        for (const tag of agg.tags) {
            if (agg.tleCount > 0) tagTleCounts[tag] = (tagTleCounts[tag] || 0) + agg.tleCount;
            if (agg.earlyWaCount > 0) tagEarlyWaCounts[tag] = (tagEarlyWaCounts[tag] || 0) + agg.earlyWaCount;
            if (agg.lateWaCount > 0) tagLateWaCounts[tag] = (tagLateWaCounts[tag] || 0) + agg.lateWaCount;
        }
        if (!agg.solved && agg.waTotal > 0) {
            attemptedProblemVerdicts[pid] = {
                attempts: agg.waTotal,
                max_passed_tests: agg.maxPassedTests,
                has_tle: agg.tleCount > 0,
                has_early_wa: agg.earlyWaCount > 0,
                has_late_wa: agg.lateWaCount > 0,
            };
        }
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
            total_tle_count: totalTleCount,
            total_early_wa_count: totalEarlyWaCount,
            total_late_wa_count: totalLateWaCount,
            tag_tle_counts: tagTleCounts,
            tag_early_wa_counts: tagEarlyWaCounts,
            tag_late_wa_counts: tagLateWaCounts,
            attempted_problem_verdicts: attemptedProblemVerdicts,
        },
        solvedSet: solvedIds,
        attemptedSet: attemptedIds,
        solvedTimestamps,
    };
}

export async function fetchCfClientProfile(handle, forceRefresh = false) {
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
export async function apiRecommend(endpoint, payload) {
    return fetchJsonWithTimeout(
        `${BASE_PREFIX}/HttpService/${endpoint}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
        20000
    );
}

export async function apiCloud(method, path, body = null, useAuth = true) {
    const headers = { 'Content-Type': 'application/json' };
    if (useAuth && state.token) headers.Authorization = `Bearer ${state.token}`;
    return fetchJsonWithTimeout(
        `${BASE_PREFIX}/api/v1${path}`,
        { method, headers, body: body ? JSON.stringify(body) : undefined },
        14000
    );
}

export async function notifyBridgeToken() {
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

export function scheduleWorkspacePush() {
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

export async function ensureCloudSession() {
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

export async function refreshCloudData(forcePull = false) {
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
export function closeMobileSidebar() {
    $('sidebar').classList.remove('open');
    $('sidebarOverlay').hidden = true;
}

export function switchTab(tabName, opts = {}) {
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

export function syncHandleInputs() {
    const val = state.handleInput || '';
    $('personalHandleInput').value = val;
    if (!$('similarHandleInput').value) $('similarHandleInput').value = val;
    if (!$('profileHandleInput').value) $('profileHandleInput').value = val;
    if ($('compareHandleA') && !$('compareHandleA').value && val && !isManualRatingInput(val)) $('compareHandleA').value = val;
}

export async function renderAuthUI() {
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

export function renderBookmarkCounts() {
    $('navBmCount').textContent = String(state.bookmarks.length);
    $('skipCountBadge').textContent = String(state.skips.length);
}

export function isBookmarked(pid) {
    return state.bookmarks.some((b) => String(b.id) === String(pid));
}

export function renderTagChips() {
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

export function resolveProblemUrl(prob) {
    const raw = String((prob && prob.url) || '').trim();
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith('/')) return `https://codeforces.com${raw}`;
    const pid = String((prob && prob.id) || '').trim();
    const m = pid.match(/^(\d+)([A-Za-z]\d?)$/);
    if (m) return `https://codeforces.com/problemset/problem/${m[1]}/${m[2].toUpperCase()}`;
    return 'https://codeforces.com/problemset';
}
