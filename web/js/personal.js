/** 题单渲染、首页 Bento、个人推题/补题、相似题、云端补题本、FSRS 复习与静默 A/B 埋点模块 */

import {
    $,
    BASE_PREFIX,
    ICONS,
    STORAGE,
    buildProbRingSvg,
    escapeHtml,
    getCfRatingColor,
    isManualRatingInput,
    loadJson,
    parseHandleOrRating,
    persistActiveToken,
    proxyAvatarUrl,
    renderActiveUserPill,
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
    ensureCloudSession,
    fetchCfClientProfile,
    fetchCfUserInfo,
    fetchCfUserInfoDetailed,
    fetchJsonWithTimeout,
    isBookmarked,
    notifyBridgeToken,
    refreshCloudData,
    renderBookmarkCounts,
    resolveProblemUrl,
    switchTab,
    syncHandleInputs,
} from './api.js';
import { fetchProfileDiagnosis, loadTierBenchmarks } from './profile.js';
import { joinOrgByInviteLink, loadMyOrgs, renderTeamView } from './orgs.js';
import { acceptActiveDuel, loadDuelHub, openDuelRoom } from './duels.js';
import { closeAuthModal } from './modals.js';

// ==================== 题单渲染 ====================
export function renderProblemSheet(container, items, opts = {}) {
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
export async function fetchPersonalOrUpsolve() {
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
                experiment_id: String(res.data.experiment_id || 'rec_v3_gbdt_dyn_irt'),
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

export function renderHomeView() {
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

export function renderPersonalList() {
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

export async function syncLiveAc() {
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

// ==================== 相似题检索 ====================
export function renderSimilarEmpty() {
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

export async function fetchSimilarProblems() {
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

// ==================== 云端补题本 & 跳过 ====================
export async function toggleBookmark(prob) {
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

export async function clearAllSkips() {
    state.skips = [];
    saveJson(STORAGE.SKIPS, []);
    renderBookmarkCounts();
    if (state.token) await apiCloud('DELETE', '/skips');
    showToast('已清空跳过记录', 'info');
}

export function renderBookmarksView() {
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

export function closeFsrsReviewModal() {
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
        experiment_id: meta.experiment_id || 'rec_v3_gbdt_dyn_irt',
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

export function maybeTriggerDelayedAttribution(handle, solvedTimestamps, force = false) {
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

export async function openExpDashboardModal() {
    $('expDashboardModal').hidden = false;
    $('expModalBody').innerHTML = '<div style="padding:24px;text-align:center;color:var(--ink-3)">正在加载 A/B 实验与 7 日延迟 AC 归因指标...</div>';
    const res = await apiCloud('GET', '/experiments/summary?days=30', null, false);
    if (!res.ok || !res.data || !res.data.buckets) {
        $('expModalBody').innerHTML = `<div class="empty-card"><h3>加载实验数据失败</h3><p>${escapeHtml((res.data && res.data.detail) || '请稍后重试')}</p></div>`;
        return;
    }
    renderExpDashboardModal(res.data);
}

export function closeExpDashboardModal() {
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

export function rerenderActiveList() {
    if (state.tab === 'home') renderHomeView();
    else if (state.tab === 'personal' || state.tab === 'upsolve') renderPersonalList();
    else if (state.tab === 'team') renderTeamView();
    else if (state.tab === 'bookmarks') renderBookmarksView();
    else if (state.tab === 'similar' && state.similarItems.length) {
        renderProblemSheet($('similarList'), state.similarItems, { forceShowTags: true });
    }
}

export function setSecretInputVisibility(inputId, btnId, visible) {
    const inp = $(inputId);
    const btn = $(btnId);
    if (!inp || !btn) return;
    inp.type = visible ? 'text' : 'password';
    btn.innerHTML = visible ? ICONS.eyeOff : ICONS.eye;
    btn.title = visible ? '隐藏密钥' : '显示密钥';
}

export function saveLoginPrefs() {
    try {
        localStorage.setItem(STORAGE.LOGIN_PREFS, JSON.stringify({
            mode: state.loginMode,
            ttlDays: state.loginTtlDays,
            remember: state.loginRemember,
        }));
    } catch (_) {}
}

export function getSelectedLoginPolicy() {
    const mode = state.loginMode === 'temp' ? 'temp' : 'long';
    const ttlDays = mode === 'temp' ? 0 : (Number(state.loginTtlDays) || 0);
    const remember = mode === 'long' && Boolean($('chkRememberDevice') ? $('chkRememberDevice').checked : state.loginRemember);
    return { session_mode: mode, ttl_days: ttlDays, remember_device: remember };
}

export function loadTrustedDevices() {
    const arr = loadJson(STORAGE.TRUSTED_DEVICES, []);
    return Array.isArray(arr) ? arr.filter((x) => x && x.device_token && x.handle) : [];
}

export function saveTrustedDevice(entry) {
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

export function removeTrustedDeviceLocal(deviceToken) {
    if (!deviceToken) return;
    const list = loadTrustedDevices().filter((x) => x.device_token !== deviceToken);
    saveJson(STORAGE.TRUSTED_DEVICES, list);
}

export function findTrustedDeviceForAccount(accountId, handle) {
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

export function syncLoginPolicyUI() {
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

export function syncVerifiedModalFields() {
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

export function renderTrustedDevicesList() {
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

export async function completeVerifiedLogin(data, toastText) {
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
