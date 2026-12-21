/** CF CE 认证弹窗与问题反馈/诊断状态快照模块 */

import {
    $,
    BASE_PREFIX,
    IS_STAGING,
    STORAGE,
    clearActiveToken,
    isManualRatingInput,
    parseHandleOrRating,
    showToast,
    state,
} from './core.js';
import {
    apiCloud,
    fetchJsonWithTimeout,
    refreshCloudData,
    renderAuthUI,
    renderBookmarkCounts,
} from './api.js';
import {
    completeVerifiedLogin,
    findTrustedDeviceForAccount,
    getSelectedLoginPolicy,
    removeTrustedDeviceLocal,
    renderBookmarksView,
    renderTrustedDevicesList,
    setSecretInputVisibility,
    syncLoginPolicyUI,
    syncVerifiedModalFields,
} from './personal.js';
import { loadMyOrgs } from './orgs.js';

// ==================== CF CE 认证弹窗 ====================
export function openAuthModal(forceChallengeForm = false) {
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

export function closeAuthModal() {
    $('authModal').hidden = true;
    if (state.challengeTimer) { clearInterval(state.challengeTimer); state.challengeTimer = null; }
}

export async function startCfChallenge() {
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

export async function verifyCfChallenge() {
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

export async function confirmResetApiKey() {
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

export async function revokeOtherSessions() {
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

export async function logoutCurrentDevice() {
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

export async function importManualSyncKey() {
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

export function copyText(text, okMsg) {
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

export async function appendFeedbackFiles(files) {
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

export function openFeedbackModal() {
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

export function closeFeedbackModal() {
    $('feedbackModal').hidden = true;
}

export async function submitFeedbackForm() {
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
