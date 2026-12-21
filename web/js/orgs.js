/** 团队模拟赛、站内消息铃铛与集训队/组织（4 大榜 + 日报）模块 */

import {
    $,
    BASE_PREFIX,
    STORAGE,
    TAG_ZH_MAP,
    escapeHtml,
    formatCfHandleHtml,
    getCfRatingColor,
    proxyAvatarUrl,
    renderSkeleton,
    saveJson,
    saveSessionState,
    showToast,
    state,
    syncSegSlider,
} from './core.js';
import {
    apiCloud,
    apiRecommend,
    fetchCfClientProfile,
    fetchCfUserInfo,
    fetchJsonWithTimeout,
    switchTab,
} from './api.js';
import { renderProblemSheet } from './personal.js';
import { drawRoundedRect, fetchCompareDuel, fetchProfileDiagnosis } from './profile.js';
import { acceptActiveDuel, declineDuelInvite, openCreateDuelModal, openDuelRoom } from './duels.js';
import { copyText, openAuthModal } from './modals.js';

// ==================== 团队模拟赛 ====================
export async function addTeamMember() {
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

export async function fetchTeamProblems() {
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

export async function createTeamRoom() {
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

export async function joinTeamRoom(rawCode) {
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

export async function startRoomTimer() {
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

export function leaveRoom() {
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

export function syncTopRoomPill() {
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

export function startRoomTimerLoop() {
    if (state.roomTimer) clearInterval(state.roomTimer);
    syncTopRoomPill();
    if (!state.activeRoom) return;
    state.roomTimer = setInterval(syncTopRoomPill, 1000);
}

export async function refreshRoomStandings(silent = false) {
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

export function renderTeamView() {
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

// ==================== 站内消息铃铛 & 集训队 / 组织（QQ 群权限 + 4 大榜 + 日报） ====================
const ROLE_ZH = { owner: '创建者', admin: '管理员', member: '成员', none: '访客' };
const ORG_TAG_LIST = [
    'dp', 'greedy', 'graphs', 'trees', 'data structures',
    'binary search', 'math', 'constructive algorithms',
    'number theory', 'strings', 'implementation', 'sortings',
];

export function formatShortTime(ms) {
    if (!ms) return '尚未刷新';
    const diff = Math.max(0, Math.floor((Date.now() - Number(ms)) / 1000));
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    return new Date(Number(ms)).toLocaleDateString('zh-CN');
}

export function renderInboxBadges() {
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

export async function loadInbox() {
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

export async function openInboxModal() {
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

export function closeInboxModal() {
    $('inboxModal').hidden = true;
}

export function openCreateOrgModal() {
    if (!state.account || !state.account.is_verified) {
        showToast('请先绑定 CF 账号再创建组织', 'info');
        openAuthModal(true);
        return;
    }
    $('createOrgModal').hidden = false;
    $('createOrgErr').hidden = true;
    $('createOrgNameInput').focus();
}

export function closeCreateOrgModal() {
    $('createOrgModal').hidden = true;
}

export async function submitCreateOrg() {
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

export async function loadMyOrgs() {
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

export async function openOrgDetail(idOrCode, inviteToken = '', autoRefreshIfEmpty = false) {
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

export async function joinOrgByInviteLink(code, inviteToken) {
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

export function renderOrgsView() {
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
export function buildOrgDigestData(windowKey) {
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

export function closeOrgDigestModal() {
    $('orgDigestModal').hidden = true;
}

export function renderOrgDigestPreview() {
    const d = buildOrgDigestData(state.digestWindow);
    if (d) $('orgDigestPreview').textContent = d.text;
}

export async function exportOrgDigestPng() {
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
