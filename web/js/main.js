/** 应用入口：全局事件绑定与初始化 */

import {
    $,
    BASE_PREFIX,
    IS_STAGING,
    STORAGE,
    applyTheme,
    initLayoutListeners,
    persistActiveToken,
    restoreSessionState,
    saveSessionState,
    showToast,
    state,
    syncNavSlider,
    syncSegSlider,
} from './core.js';
import {
    closeMobileSidebar,
    fetchJsonWithTimeout,
    initDiagnosticCapture,
    refreshCloudData,
    renderAuthUI,
    renderBookmarkCounts,
    renderTagChips,
    switchTab,
    syncHandleInputs,
} from './api.js';
import {
    clearAllSkips,
    closeExpDashboardModal,
    closeFsrsReviewModal,
    fetchPersonalOrUpsolve,
    fetchSimilarProblems,
    openExpDashboardModal,
    renderBookmarksView,
    renderPersonalList,
    saveLoginPrefs,
    saveTrustedDevice,
    setSecretInputVisibility,
    syncLiveAc,
    syncLoginPolicyUI,
} from './personal.js';
import { fetchCompareDuel, fetchProfileDiagnosis, loadTierBenchmarks, renderCompareData } from './profile.js';
import {
    addTeamMember,
    buildOrgDigestData,
    closeCreateOrgModal,
    closeInboxModal,
    closeOrgDigestModal,
    createTeamRoom,
    exportOrgDigestPng,
    fetchTeamProblems,
    joinTeamRoom,
    leaveRoom,
    openCreateOrgModal,
    openInboxModal,
    openOrgDetail,
    refreshRoomStandings,
    renderOrgDigestPreview,
    startRoomTimer,
    startRoomTimerLoop,
    submitCreateOrg,
} from './orgs.js';
import {
    closeCreateDuelModal,
    loadDuelHub,
    openCreateDuelModal,
    openDuelRoom,
    renderDuelHub,
    scheduleDuelOppPreview,
    submitCreateDuel,
    syncCreateDuelPills,
} from './duels.js';
import {
    appendFeedbackFiles,
    closeAuthModal,
    closeFeedbackModal,
    confirmResetApiKey,
    copyText,
    importManualSyncKey,
    logoutCurrentDevice,
    openAuthModal,
    openFeedbackModal,
    revokeOtherSessions,
    startCfChallenge,
    submitFeedbackForm,
    verifyCfChallenge,
} from './modals.js';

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
