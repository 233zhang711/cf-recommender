/** 能力诊断（V3 Donk 黑金雷达 + 段位分位表）与 1v1 实力对比模块 */

import {
    $,
    BASE_PREFIX,
    CF_TIERS,
    DONK_AXES,
    ICONS,
    POPULAR_TAGS,
    STORAGE,
    TAG_ZH_MAP,
    animateCount,
    escapeHtml,
    getCfRatingColor,
    normalizeAvatar,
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
    fetchCfClientProfile,
    fetchCfUserInfoDetailed,
    renderTagChips,
    switchTab,
} from './api.js';
import { fetchPersonalOrUpsolve } from './personal.js';
import { renderPlannerPanel } from './planner.js';
import { openCreateDuelModal } from './duels.js';
import { copyText } from './modals.js';

// ==================== 能力诊断（V3 魔童 Donk 黑金破框雷达 + 同色段位分位表） ====================
function getCfTier(rating) {
    const r = Number(rating) || 1200;
    for (let i = CF_TIERS.length - 1; i >= 0; i--) {
        if (r >= CF_TIERS[i].low) return CF_TIERS[i];
    }
    return CF_TIERS[0];
}

export function getRatingColor(rating) {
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

export async function loadTierBenchmarks(force = false) {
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

export function renderProfileEmpty() {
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

export function loadCanvasImage(src) {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

export function drawRoundedRect(ctx, x, y, w, h, r) {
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

export function renderProfileData(data, animate = true) {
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

export async function fetchProfileDiagnosis() {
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

export function renderCompareEmpty() {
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

export function renderCompareData(cmp, animate = true) {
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

export async function fetchCompareDuel() {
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
