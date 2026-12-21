/** 1v1 好友竞速对战、Duel ELO 与 SSE 实时同步模块 */

import {
    $,
    BASE_PREFIX,
    escapeHtml,
    normalizeAvatar,
    proxyAvatarUrl,
    renderSkeleton,
    showToast,
    state,
} from './core.js';
import {
    apiCloud,
    fetchCfUserInfo,
    fetchCfUserInfoDetailed,
    fetchJsonWithTimeout,
    switchTab,
} from './api.js';
import { getRatingColor, loadCanvasImage } from './profile.js';
import { formatShortTime, loadInbox } from './orgs.js';
import { copyText, openAuthModal } from './modals.js';

// ==================== 1v1 好友竞速对战 & Duel ELO ====================
export function stopDuelTimers() {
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

export function startDuelTimers() {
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

export async function loadDuelHub() {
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

export function renderDuelHub() {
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

export async function openDuelRoom(code) {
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

export async function acceptActiveDuel(code) {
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

export async function declineDuelInvite(code) {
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

export function renderDuelRoom() {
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

export function openCreateDuelModal(prefillOpponent = '', opts = {}) {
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

export function closeCreateDuelModal() {
    $('createDuelModal').hidden = true;
}

export function syncCreateDuelPills() {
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

export function scheduleDuelOppPreview() {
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

export async function submitCreateDuel() {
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
