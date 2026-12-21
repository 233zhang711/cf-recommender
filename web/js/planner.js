/** 冲分路线图（Rating Gain Planner 三阶段攀登路径、单题换题与自定义主攻专题）模块 */

import {
    $,
    ICONS,
    TAG_ZH_MAP,
    escapeHtml,
    getCfRatingColor,
    isManualRatingInput,
    showToast,
    state,
} from './core.js';
import {
    apiCloud,
    ensureCloudSession,
    fetchCfClientProfile,
    fetchCfUserInfoDetailed,
    isBookmarked,
    resolveProblemUrl,
} from './api.js';
import { maybeTriggerDelayedAttribution, toggleBookmark } from './personal.js';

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

function buildRoadmapStages(plan, startDay) {
    const days = Array.isArray(plan.days) ? plan.days : [];
    if (!days.length) return [];

    const foundation = days.filter((d) => d.phase === 'foundation');
    const climb = days.filter((d) => d.phase === 'climb');
    const checkpoint = days.filter((d) => d.phase === 'checkpoint');

    // 兜底：若后端未显式打 phase，按首尾自动切分 3 阶段
    const fDays = foundation.length ? foundation : days.slice(0, Math.min(2, days.length));
    const used = new Set(fDays.map((d) => d.day));
    const bDays = checkpoint.length ? checkpoint.filter((d) => !used.has(d.day)) : days.slice(Math.max(fDays.length, days.length - (days.length >= 14 ? 2 : 1)));
    bDays.forEach((d) => used.add(d.day));
    const cDays = climb.length ? climb.filter((d) => !used.has(d.day)) : days.filter((d) => !used.has(d.day));

    const mkDateRange = (list) => {
        if (!list.length) return '';
        const a = new Date(startDay.getTime() + (list[0].day - 1) * 86400000);
        const b = new Date(startDay.getTime() + (list[list.length - 1].day - 1) * 86400000);
        return list.length === 1 ? formatShortMd(a) : `${formatShortMd(a)}–${formatShortMd(b)}`;
    };

    const stages = [];
    if (fDays.length) {
        stages.push({
            key: 'foundation',
            cls: 'stage-foundation',
            marker: '01',
            title: '阶段一 · 基础巩固',
            days: fDays,
            dateRange: mkDateRange(fDays),
            cols: fDays.length === 1 ? 'cols-1' : 'cols-2',
        });
    }
    if (cDays.length) {
        stages.push({
            key: 'climb',
            cls: 'stage-climb',
            marker: '02',
            title: '阶段二 · 专项爬坡',
            days: cDays,
            dateRange: mkDateRange(cDays),
            cols: cDays.length <= 4 ? 'cols-4' : 'cols-5',
        });
    }
    if (bDays.length) {
        stages.push({
            key: 'checkpoint',
            cls: 'stage-boss',
            marker: 'boss',
            title: '阶段三 · 综合验收 Boss 关',
            days: bDays,
            dateRange: mkDateRange(bDays),
            cols: bDays.length === 1 ? 'cols-1' : 'cols-2',
        });
    }
    return stages;
}

export async function loadCurrentTrainingPlan() {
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

export function renderPlannerPanel() {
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
    const focusSelVal = state.plannerCustomFocus || '';
    const focusOptions = [
        ['', '主攻：自动短板'],
        ['dp', '主攻：动态规划'],
        ['graphs', '主攻：图论与树'],
        ['data structures', '主攻：数据结构'],
        ['math', '主攻：数学与数论'],
        ['greedy', '主攻：贪心与构造'],
        ['binary search', '主攻：二分双指针'],
    ].map(([k, lbl]) => `<option value="${k}"${k === focusSelVal ? ' selected' : ''}>${lbl}</option>`).join('');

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
        rangeMetaText = `${rangeStr} · 共 ${plan.days.length} 天`;

        const pct = Number(plan.completion_pct) || 0;
        const targetTierObj = plan.target_tier || {};
        const targetMin = Number(targetTierObj.min_rating) || 2100;
        const targetTierName = String(targetTierObj.name || plan.target_tier_key || '目标段位').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
        const targetShortTier = getCfShortTierName(targetMin);
        const curShortTier = getCfShortTierName(plan.current_rating);
        const curRatingCol = getCfRatingColor(plan.current_rating);
        const targetRatingCol = getCfRatingColor(targetMin);

        const stages = buildRoadmapStages(plan, startDay);
        const stagesHtml = stages.map((st) => {
            const stDays = st.days;
            const isStageActive = stDays.some((d) => d.day === selDayNum);
            const isStageDone = stDays.every((d) => d.completed);
            const stDoneTasks = stDays.reduce((acc, d) => acc + (d.completed_count || 0), 0);
            const stTotalTasks = stDays.reduce((acc, d) => acc + (d.total_count || (d.tasks || []).length), 0);
            const span = getDaysRatingSpan(stDays);
            const spanTxt = span.min ? (span.min === span.max ? `难度 ${span.min}` : `难度 ${span.min}→${span.max}`) : '';
            const markerHtml = isStageDone ? '✓' : (st.marker === 'boss' ? RM_ICONS.trophy : st.marker);

            const tilesHtml = stDays.map((d) => {
                const dDate = new Date(startDay.getTime() + (d.day - 1) * 86400000);
                const isToday = d.day === todayPlanDay;
                const isSel = d.day === selDayNum;
                const focusZh = getDayFocusZh(d, phaseLabelMap);
                const doneCnt = d.completed_count || 0;
                const totCnt = d.total_count || (d.tasks || []).length;
                const dotsHtml = (d.tasks || []).map((t) => `<span class="rm-tile-dot${t.solved ? ' ac' : ''}"></span>`).join('');
                return `
                    <button type="button" class="rm-day-tile${isSel ? ' is-selected' : ''}${d.completed ? ' is-done' : ''}" data-cal-day="${d.day}">
                        <div class="rm-tile-top">
                            <span class="rm-tile-day">D${d.day}${isToday ? '<span class="rm-today-tag">今</span>' : ''}</span>
                            <span class="rm-tile-date">${formatShortMd(dDate)}</span>
                        </div>
                        <div class="rm-tile-topic" title="${escapeHtml(focusZh)}">${escapeHtml(focusZh)}</div>
                        <div class="rm-tile-foot">
                            <span class="rm-tile-dots">${dotsHtml}</span>
                            <span class="rm-tile-cnt">${d.completed ? '✓' : `${doneCnt}/${totCnt}`}</span>
                        </div>
                    </button>
                `;
            }).join('');

            return `
                <div class="rm-stage ${st.cls}${isStageActive ? ' is-stage-active' : ''}${isStageDone ? ' is-stage-done' : ''}">
                    <div class="rm-stage-rail">
                        <span class="rm-stage-marker">${markerHtml}</span>
                        <span class="rm-stage-line"></span>
                    </div>
                    <div class="rm-stage-box">
                        <div class="rm-stage-head">
                            <div class="rm-stage-title-group">
                                <h4 class="rm-stage-title">${st.title}</h4>
                                <span class="rm-stage-sub">${st.dateRange}${spanTxt ? ` · ${spanTxt}` : ''}</span>
                            </div>
                            <span class="rm-stage-stat">${stDoneTasks} / ${stTotalTasks} 题</span>
                        </div>
                        <div class="rm-day-grid ${st.cols}">${tilesHtml}</div>
                    </div>
                </div>
            `;
        }).join('');

        // 右侧：当前选中日任务卡（所有题目样式与按钮完全统一）
        const activeDayObj = plan.days[selDayNum - 1] || plan.days[0];
        const activeDate = new Date(startDay.getTime() + (activeDayObj.day - 1) * 86400000);
        const activeDateLabel = `${activeDate.getMonth() + 1}月${activeDate.getDate()}日 ${wkNames[activeDate.getDay()]}`;
        const isSelToday = activeDayObj.day === todayPlanDay;
        const activeStageTitle = stageTitleMap[activeDayObj.phase] || activeDayObj.phase_label || '专项训练';
        const activeFocusZh = getDayFocusZh(activeDayObj, phaseLabelMap);
        const activeSpan = getDaysRatingSpan([activeDayObj]);
        const activeRatingStr = activeSpan.min
            ? (activeSpan.min === activeSpan.max ? `题目难度 ${activeSpan.min}` : `题目难度 ${activeSpan.min}–${activeSpan.max}`)
            : '';
        const dayGoalText = activeDayObj.phase === 'checkpoint'
            ? `90 分钟限时综合自测${activeRatingStr ? ` · ${activeRatingStr}` : ''}`
            : `${activeFocusZh}专项训练${activeRatingStr ? ` · ${activeRatingStr}` : ''}`;

        const questsHtml = (activeDayObj.tasks || []).map((t, idx) => {
            const tUrl = resolveProblemUrl(t);
            const starred = isBookmarked(t.id);
            const tags = Array.isArray(t.tag) ? t.tag.slice(0, 3) : [];
            const tagsHtml = tags.map((tg) => `<span class="rm-tag-chip">${escapeHtml(tg)}</span>`).join('');
            const rCol = getCfRatingColor(t.rating);
            const idxStr = String(idx + 1).padStart(2, '0');

            return `
                <article class="rm-quest-card${t.solved ? ' is-ac' : ''}">
                    <div class="rm-quest-top">
                        <div class="rm-quest-title-wrap">
                            ${t.solved ? `<span class="rm-ac-ico">${RM_ICONS.checkCircle}</span>` : `<span class="rm-quest-idx">${idxStr}</span>`}
                            <h4 class="rm-quest-title"><a href="${escapeHtml(tUrl)}" target="_blank" rel="noopener">${escapeHtml(t.id)} · ${escapeHtml(t.title || t.id)}</a></h4>
                        </div>
                        <span class="rm-quest-rating" style="color:${rCol}">${t.rating || '—'}</span>
                    </div>
                    <div class="rm-quest-bottom">
                        <div class="rm-tag-list">${tagsHtml}</div>
                        <div class="rm-quest-btns">
                            ${t.solved
                                ? '<span class="rm-ac-pill">✓ 已 AC</span>'
                                : `<button class="rm-swap-btn btn-plan-swap" data-plan-day="${activeDayObj.day}" data-plan-pid="${escapeHtml(t.id)}" type="button" title="换一道同专题同难度题">${RM_ICONS.refresh}</button><a class="rm-cta-btn" href="${escapeHtml(tUrl)}" target="_blank" rel="noopener"><span>去挑战</span>${RM_ICONS.arrowOut}</a>`}
                            <button class="rm-star-btn btn-plan-star${starred ? ' starred' : ''}" data-plan-pid="${escapeHtml(t.id)}" type="button" title="${starred ? '移出补题本' : '加入补题本'}">${starred ? ICONS.starFill : ICONS.star}</button>
                        </div>
                    </div>
                </article>
            `;
        }).join('');

        const activeFocusList = String(activeDayObj.focus_tag || '')
            .split('+')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
        const isCheckpointDay = activeDayObj.phase === 'checkpoint' || activeFocusList.length > 1;
        const weaknessItemsHtml = (plan.focus_details || []).map((f) => {
            const gapTxt = f.gap > 0 ? ` · 差 ${f.gap}` : '';
            const fTag = String(f.tag || '').trim().toLowerCase();
            const isTodayFocus = activeFocusList.includes(fTag);
            const badgeTxt = isTodayFocus ? (isCheckpointDay ? '本日综合' : '本日主攻') : '';
            return `
                <div class="rm-weakness-item${isTodayFocus ? ' is-primary' : ''}">
                    <div class="rm-weakness-top">
                        <span class="rm-weakness-name">${escapeHtml(f.zh || f.tag)}</span>
                        ${badgeTxt ? `<span class="rm-weakness-badge">${badgeTxt}</span>` : ''}
                    </div>
                    <span class="rm-weakness-stat">θ ${f.theta} → ${f.target_p50}${gapTxt}</span>
                </div>
            `;
        }).join('');

        bodyHtml = `
            <div class="rm-grid">
                <!-- 左栏：三阶段垂直攀登路线 -->
                <section class="rm-path-card" aria-label="三阶段冲分路线">
                    <div class="rm-path-head">
                        <div>
                            <span class="rm-eyebrow">点击任意日程切换右侧任务</span>
                            <h4 class="rm-path-title">${escapeHtml(curShortTier)} ${plan.current_rating} → ${escapeHtml(targetShortTier)} ${targetMin}+ 三阶段路线</h4>
                        </div>
                        <div class="rm-legend">
                            <span class="rm-legend-item"><i class="rm-dot cobalt"></i>选中</span>
                            <span class="rm-legend-item"><i class="rm-dot emerald"></i>已通关</span>
                            <span class="rm-legend-item"><i class="rm-dot gold"></i>验收</span>
                        </div>
                    </div>

                    <div class="rm-timeline">${stagesHtml}</div>

                    <div class="rm-path-foot">
                        <span>共 ${stages.length} 个训练阶段 · ${plan.days.length} 天总计 ${plan.total_tasks || 0} 题</span>
                        <span class="rm-path-foot-stat">总完成 ${plan.completed_tasks || 0} / ${plan.total_tasks || 0} 题 (${pct}%)</span>
                    </div>
                </section>

                <!-- 右栏：冲分进度 Hero + 当日任务 -->
                <aside class="rm-side-col" aria-label="当日通关任务">
                    <div class="rm-hero-card">
                        <div class="rm-hero-top">
                            <span>冲分进度 · ${escapeHtml(plan.cf_handle || '当前账号')}</span>
                            <span class="rm-hero-pct">今日为 Day ${todayPlanDay} / ${plan.days.length} · ${pct}%</span>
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
                                    <span class="rm-mission-eyebrow">${isSelToday ? '今日任务' : '查看日程'} · Day ${activeDayObj.day} · ${activeDateLabel}</span>
                                    <h4 class="rm-mission-title">${escapeHtml(activeStageTitle)}</h4>
                                </div>
                                <div class="rm-day-stepper">
                                    <button class="rm-step-btn" id="btnCalPrevDay" type="button"${selDayNum <= 1 ? ' disabled' : ''}>上一天</button>
                                    <button class="rm-step-btn${isSelToday ? ' is-current' : ''}" id="btnCalToday" type="button">今天</button>
                                    <button class="rm-step-btn" id="btnCalNextDay" type="button"${selDayNum >= plan.days.length ? ' disabled' : ''}>下一天</button>
                                </div>
                            </div>
                            <p class="rm-mission-goal">${escapeHtml(dayGoalText)}</p>
                            <div class="rm-quest-list">${questsHtml}</div>
                        </div>

                        ${weaknessItemsHtml ? `
                            <div class="rm-weakness-foot">
                                <span class="rm-weakness-label">薄弱项能力缺口（本计划主攻）</span>
                                <div class="rm-weakness-grid">${weaknessItemsHtml}</div>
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
                    <select id="plannerFocusSelect" class="rm-select-pill" aria-label="主攻专题">${focusOptions}</select>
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
    const focusSel = $('plannerFocusSelect');
    if (focusSel) focusSel.addEventListener('change', () => { state.plannerCustomFocus = focusSel.value; });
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
        root.querySelectorAll('.btn-plan-swap').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const dayNum = Number(btn.dataset.planDay) || state.plannerSelectedDay || 1;
                const pid = String(btn.dataset.planPid || '');
                if (!pid) return;
                await swapTrainingPlanTask(dayNum, pid, btn);
            });
        });
    }
}

async function swapTrainingPlanTask(dayNum, problemId, btnEl) {
    if (btnEl) btnEl.disabled = true;
    await ensureCloudSession();
    const handle = (state.trainingPlan && state.trainingPlan.cf_handle) || (state.account && state.account.verified_handle) || '';
    let clientProfile = null;
    if (handle) {
        const cfProf = await fetchCfClientProfile(handle);
        if (cfProf && cfProf.profile) clientProfile = cfProf.profile;
    }
    const res = await apiCloud('POST', '/planner/swap', {
        day: dayNum,
        problem_id: problemId,
        client_profile: clientProfile,
    });
    if (btnEl) btnEl.disabled = false;
    if (!res.ok || !res.data || !res.data.plan) {
        showToast((res.data && res.data.detail) || '暂未找到同专题同难度替代题', 'error');
        return;
    }
    state.trainingPlan = res.data.plan;
    renderPlannerPanel();
    const rep = res.data.replacement;
    showToast(rep ? `已替换为 ${rep.id} (${rep.rating || '—'})` : '已为你换题', 'success');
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
    const customFocusVal = ($('plannerFocusSelect') && $('plannerFocusSelect').value) || state.plannerCustomFocus || '';
    const durDays = Number(($('plannerDaysSelect') && $('plannerDaysSelect').value) || state.plannerDurationDays || 14);
    const res = await apiCloud('POST', '/planner/generate', {
        cf_handle: cleanHandle,
        current_rating: curRating,
        target_tier_key: targetKey,
        duration_days: durDays,
        focus_tags: customFocusVal ? [customFocusVal] : null,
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
