// ==UserScript==
// @name         Codeforces Smart Recommender
// @namespace    http://tampermonkey.net/
// @version      7.0.1
// @description  原生融入 Codeforces 的智能推题助手（GBDT 在线精排、提交错因诊断、题目页一键云端补题本同步、团队模拟赛房间）
// @author       cf-recommender
// @updateURL    https://233zhang.top/codeforces.user.js
// @downloadURL  https://233zhang.top/codeforces.user.js
// @match        https://codeforces.com/*
// @match        https://233zhang.top/*
// @match        http://233zhang.top/*
// @match        https://www.233zhang.top/*
// @match        http://122.51.68.31/*
// @match        https://122.51.68.31/*
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      233zhang.top
// @connect      122.51.68.31
// @connect      127.0.0.1
// @connect      localhost
// @connect      codeforces.com
// @connect      *
// ==/UserScript==

(function () {
    'use strict';

    const DEFAULT_BACKEND_URL = 'https://233zhang.top';
    const STORAGE_KEY_CLOUD_TOKEN = 'cf_like_cloud_token_v1';
    const STORAGE_KEY_CLOUD_VERIFIED = 'cf_like_cloud_verified_v1';
    const STORAGE_KEY_WORKSPACE_TS = 'cf_like_workspace_ts_v1';

    // ==================== 网页版静默 Token 桥接（同浏览器免登录自动同步） ====================
    if (window.location.hostname !== 'codeforces.com') {
        const WEB_TOKEN_KEY = 'cfrec_web_cloud_token_v1';
        const WEB_LOGOUT_KEY = 'cfrec_web_explicit_logout_v1';
        const readGm = (k) => {
            try { return typeof GM_getValue === 'function' ? String(GM_getValue(k, '') || '') : ''; } catch (_) { return ''; }
        };
        const writeGm = (k, v) => {
            try { if (typeof GM_setValue === 'function') GM_setValue(k, String(v || '')); } catch (_) {}
        };
        const syncInitialBridge = () => {
            let explicitLogout = false;
            let hasTempWeb = false;
            try { explicitLogout = localStorage.getItem(WEB_LOGOUT_KEY) === '1'; } catch (_) {}
            try { hasTempWeb = Boolean(sessionStorage.getItem(WEB_TOKEN_KEY)); } catch (_) {}
            if (explicitLogout || hasTempWeb) return;
            const gmToken = readGm(STORAGE_KEY_CLOUD_TOKEN).trim();
            const gmVerified = readGm(STORAGE_KEY_CLOUD_VERIFIED) === '1';
            let webToken = '';
            try { webToken = String(localStorage.getItem(WEB_TOKEN_KEY) || '').trim(); } catch (_) {}

            if (gmToken && (!webToken || (gmVerified && gmToken !== webToken))) {
                window.dispatchEvent(new CustomEvent('cfrec:bridge-token', { detail: { token: gmToken } }));
            } else if (webToken && !gmToken) {
                writeGm(STORAGE_KEY_CLOUD_TOKEN, webToken);
            }
        };

        window.addEventListener('cfrec:web-token-changed', (e) => {
            const d = (e && e.detail) || {};
            const tok = String(d.token || '').trim();
            // 仅在网页端长期已验证登录时同步给油猴；网页主动退出或临时登录不覆盖油猴会话
            if (tok && d.isVerified) {
                writeGm(STORAGE_KEY_CLOUD_TOKEN, tok);
                writeGm(STORAGE_KEY_CLOUD_VERIFIED, '1');
            }
        });

        try { window.__cfrecTampermonkeyBridge = { version: '7.0.0' }; } catch (_) {}
        syncInitialBridge();
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', syncInitialBridge, { once: true });
        }
        return;
    }

    const DEFAULT_GUEST_RATING = 1100;
    const STORAGE_KEY_BACKEND = 'cf_like_backend_url';
    const CLIENT_PROFILE_TTL_MS = 5 * 60 * 1000;
    const clientProfileCache = new Map();
    const STORAGE_KEY_LAST_DATA = 'cf_like_last_recommendations_v3';
    const STORAGE_KEY_SETTINGS = 'cf_like_panel_settings_v2';
    const STORAGE_KEY_TEAM_PROFILES = 'cf_like_team_profiles_v1';
    const STORAGE_KEY_SKIPPED_IDS = 'cf_like_skipped_ids_v1';
    const STORAGE_KEY_RECENT_SHOWN = 'cf_like_recent_shown_v1';
    const STORAGE_KEY_BOOKMARKS = 'cf_like_bookmarks_cache_v1';
    const STORAGE_KEY_ACTIVE_ROOM = 'cf_like_active_room_v1';
    const RECENT_CONTEST_ID_THRESHOLD = 1500;
    const MAX_RECENT_SHOWN_PER_MODE = 18;

    const HOT_TAGS = [
        'dp',
        'greedy',
        'graphs',
        'trees',
        'data structures',
        'binary search',
        'math',
        'constructive algorithms',
        'number theory',
        'strings'
    ];

    const GUEST_PRESET_RATINGS = [1000, 1200, 1400, 1600, 1900];

    const ICONS = {
        sparkle: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/></svg>',
        refresh: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
        expand: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
        back: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>',
        settings: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
        external: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
        eye: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
        eyeOff: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
        compass: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>',
        users: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
        user: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
        plus: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
        trash: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
        building: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/></svg>',
        skip: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
        radar: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 22 8.5 18.5 20 5.5 20 2 8.5 12 2"/><circle cx="12" cy="12" r="2.5"/></svg>',
        upsolve: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V10"/><path d="M18 20V4"/><path d="M6 20v-4"/></svg>',
        link: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
        check: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
        star: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
        starFilled: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
        trophy: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>',
        clock: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
        copy: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>'
    };

    GM_addStyle(`
        :root {
            --cfrec-font: "Helvetica Neue", Helvetica, Arial, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
            --cfrec-bg: #ffffff;
            --cfrec-surface: #f7f8fa;
            --cfrec-border: #cfd4dc;
            --cfrec-border-hover: #adb5c2;
            --cfrec-text: #222222;
            --cfrec-text-sub: #555e6d;
            --cfrec-text-muted: #8a94a6;
            --cfrec-primary: #3b5998;
            --cfrec-primary-hover: #2d4475;
            --cfrec-primary-soft: #eef2f8;
            --cfrec-radius-lg: 8px;
            --cfrec-radius-md: 6px;
            --cfrec-radius-sm: 4px;
            --cfrec-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
            --cfrec-shadow-hover: 0 3px 10px rgba(0, 0, 0, 0.08);
        }

        /* 隐藏原页面主内容（仅当工作台打开时） */
        .cfrec-hidden-orig {
            display: none !important;
        }

        /* 顶部导航栏原生入口 */
        .main-menu-list li.cfrec-nav-item a {
            display: inline-flex !important;
            align-items: center;
            gap: 5px;
            color: #3b5998 !important;
            font-weight: 700 !important;
        }
        .main-menu-list li.cfrec-nav-item a:hover {
            color: #2d4475 !important;
        }
        .main-menu-list li.cfrec-nav-item.cfrec-nav-active {
            border-bottom: 3px solid #3b5998 !important;
        }
        .cfrec-nav-dot {
            width: 5px;
            height: 5px;
            border-radius: 999px;
            background: #3b5998;
            display: inline-block;
        }

        /* 找不到主菜单时的右下角极简兜底入口 */
        .cfrec-fallback-fab {
            position: fixed;
            bottom: 22px;
            right: 22px;
            z-index: 9990;
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 9px 14px;
            border-radius: 999px;
            border: 1px solid #bfdbfe;
            background: #ffffff;
            color: #1d4ed8;
            font-family: var(--cfrec-font);
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
            box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);
            transition: transform 0.15s ease, box-shadow 0.15s ease;
        }
        .cfrec-fallback-fab:hover {
            transform: translateY(-1px);
            box-shadow: 0 10px 24px rgba(37, 99, 235, 0.2);
        }

        /* 公共基础隔离 */
        .cfrec-root, .cfrec-root * {
            box-sizing: border-box;
            font-family: var(--cfrec-font);
        }
        .cfrec-root button, .cfrec-root input {
            font-family: var(--cfrec-font);
            outline: none;
        }
        .cfrec-root a {
            text-decoration: none;
        }

        /* ==================== 右侧栏紧凑卡片（贴合 CF roundbox 风格） ==================== */
        .cfrec-sidebar-card {
            background: var(--cfrec-bg);
            border: 1px solid #b9b9b9;
            border-radius: 6px;
            margin-bottom: 1.2em;
            overflow: hidden;
            box-shadow: none;
            color: var(--cfrec-text);
        }
        .cfrec-sb-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 8px 10px;
            background: #f5f6f8;
            border-bottom: 1px solid #d9dce2;
        }
        .cfrec-sb-title-wrap {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
        }
        .cfrec-sb-icon {
            width: 20px;
            height: 20px;
            border-radius: 4px;
            background: #e6ecf5;
            color: var(--cfrec-primary);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        .cfrec-sb-title {
            font-size: 13px;
            font-weight: 700;
            color: #3b5998;
            white-space: nowrap;
        }
        .cfrec-sb-badge {
            font-size: 10px;
            font-weight: 600;
            padding: 1px 6px;
            border-radius: 999px;
            background: #f1f5f9;
            color: #475569;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            max-width: 86px;
        }
        .cfrec-sb-badge.guest {
            background: #fef3c7;
            color: #92400e;
        }
        .cfrec-sb-badge.team {
            background: #ede9fe;
            color: #6d28d9;
        }
        .cfrec-sb-actions {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            flex-shrink: 0;
        }
        .cfrec-icon-btn {
            width: 26px;
            height: 26px;
            border-radius: 6px;
            border: 1px solid transparent;
            background: transparent;
            color: var(--cfrec-text-sub);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            transition: background 0.15s, color 0.15s, border-color 0.15s;
        }
        .cfrec-icon-btn:hover {
            background: #f1f5f9;
            color: var(--cfrec-primary);
            border-color: var(--cfrec-border);
        }
        .cfrec-sb-list {
            padding: 6px 8px;
            display: flex;
            flex-direction: column;
            gap: 5px;
        }
        .cfrec-sb-tabs {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 2px;
            padding: 6px 8px 3px;
            background: #ffffff;
            border-bottom: 1px solid #eef0f4;
        }
        .cfrec-sb-tab {
            border: 1px solid transparent;
            background: transparent;
            color: var(--cfrec-text-sub);
            font-size: 11px;
            font-weight: 600;
            padding: 4px 4px;
            border-radius: 4px;
            cursor: pointer;
            transition: all 0.14s;
            white-space: nowrap;
        }
        .cfrec-sb-tab:hover {
            color: var(--cfrec-primary);
            background: #f5f7fa;
        }
        .cfrec-sb-tab.active {
            background: var(--cfrec-primary-soft);
            color: var(--cfrec-primary);
            border-color: #c8d4e8;
        }
        .cfrec-sb-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 6px 7px;
            border-radius: 4px;
            border: 1px solid transparent;
            border-bottom-color: #f0f2f5;
            background: #ffffff;
            transition: background 0.14s, border-color 0.14s;
            color: inherit !important;
        }
        .cfrec-sb-item:last-child {
            border-bottom-color: transparent;
        }
        .cfrec-sb-item:hover {
            background: #f5f7fb;
            border-color: #d6deec;
        }
        .cfrec-sb-item-main {
            min-width: 0;
            flex: 1;
        }
        .cfrec-sb-item-title {
            font-size: 12px;
            font-weight: 600;
            color: var(--cfrec-text);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            margin-bottom: 2px;
        }
        .cfrec-sb-item-id {
            color: var(--cfrec-primary);
            font-weight: 700;
            margin-right: 4px;
            font-variant-numeric: tabular-nums;
        }
        .cfrec-sb-item-sub {
            font-size: 11px;
            color: var(--cfrec-text-muted);
            display: flex;
            align-items: center;
            gap: 8px;
            font-variant-numeric: tabular-nums;
        }
        .cfrec-sb-footer {
            padding: 7px 8px 8px;
            border-top: 1px solid #e5e8ee;
            background: #fafbfc;
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 6px;
        }
        .cfrec-sb-open-btn {
            width: 100%;
            padding: 6px 7px;
            border-radius: 4px;
            border: 1px solid #c5d0e3;
            background: #ffffff;
            color: var(--cfrec-primary) !important;
            font-size: 11.5px;
            font-weight: 600;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 4px;
            text-decoration: none !important;
            transition: background 0.14s, color 0.14s, border-color 0.14s;
        }
        .cfrec-sb-open-btn:hover {
            background: var(--cfrec-primary);
            color: #ffffff !important;
            border-color: var(--cfrec-primary);
        }
        .cfrec-sb-open-btn.primary {
            background: var(--cfrec-primary);
            color: #ffffff !important;
            border-color: var(--cfrec-primary);
        }
        .cfrec-sb-open-btn.primary:hover {
            background: var(--cfrec-primary-hover);
            border-color: var(--cfrec-primary-hover);
        }
        .cfrec-sb-empty {
            padding: 16px 10px;
            text-align: center;
            font-size: 12px;
            color: var(--cfrec-text-muted);
        }

        /* ==================== 主内容区宽敞工作台 ==================== */
        .cfrec-workspace {
            display: none;
            color: var(--cfrec-text);
            padding: 4px 2px 24px;
            animation: cfrecFadeIn 0.18s ease-out;
        }
        .cfrec-workspace.open {
            display: block;
        }
        /* 若页面没有 #pageContent 时退化为居中弹层 */
        .cfrec-workspace.modal-mode {
            position: fixed;
            inset: 24px;
            z-index: 9995;
            background: #f8fafc;
            border: 1px solid var(--cfrec-border);
            border-radius: 16px;
            padding: 20px;
            overflow-y: auto;
            box-shadow: 0 24px 60px rgba(15, 23, 42, 0.25);
        }

        @keyframes cfrecFadeIn {
            from { opacity: 0; transform: translateY(4px); }
            to { opacity: 1; transform: translateY(0); }
        }
        @keyframes cfrecSpin {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
        }
        .cfrec-spinning svg {
            animation: cfrecSpin 0.8s linear infinite;
        }

        /* 顶部 Hero 栏（贴合 CF 经典简约风，零渐变花哨） */
        .cfrec-hero {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 13px 16px;
            background: #f7f8fa;
            border: 1px solid #b9b9b9;
            border-radius: var(--cfrec-radius-md);
            margin-bottom: 12px;
        }
        .cfrec-hero-left {
            display: flex;
            align-items: center;
            gap: 11px;
            min-width: 0;
        }
        .cfrec-logo {
            width: 34px;
            height: 34px;
            border-radius: 6px;
            background: #3b5998;
            color: #ffffff;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        .cfrec-hero-title-row {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 8px;
        }
        .cfrec-hero-title {
            font-size: 17px;
            font-weight: 750;
            color: var(--cfrec-text);
            letter-spacing: -0.01em;
            margin: 0;
        }
        .cfrec-identity-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 3px 10px;
            border-radius: 999px;
            font-size: 12px;
            font-weight: 600;
        }
        .cfrec-identity-pill.logged-in {
            background: #ecfdf5;
            color: #047857;
            border: 1px solid #a7f3d0;
        }
        .cfrec-identity-pill.guest {
            background: #fffbeb;
            color: #b45309;
            border: 1px solid #fde68a;
        }
        .cfrec-status-dot {
            width: 7px;
            height: 7px;
            border-radius: 999px;
            background: currentColor;
        }
        .cfrec-hero-sub {
            font-size: 12px;
            color: var(--cfrec-text-sub);
            margin-top: 3px;
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
        }
        .cfrec-hero-right {
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .cfrec-ghost-btn {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 7px 11px;
            border-radius: 8px;
            border: 1px solid var(--cfrec-border);
            background: #ffffff;
            color: var(--cfrec-text-sub);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.15s, border-color 0.15s, color 0.15s;
        }
        .cfrec-ghost-btn:hover {
            background: var(--cfrec-surface);
            border-color: var(--cfrec-border-hover);
            color: var(--cfrec-text);
        }
        .cfrec-ghost-btn.active {
            background: var(--cfrec-primary-soft);
            border-color: #bfdbfe;
            color: var(--cfrec-primary);
        }

        /* 折叠后端设置栏 */
        .cfrec-settings-drawer {
            display: none;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 10px;
            padding: 10px 14px;
            margin-bottom: 14px;
            background: #f8fafc;
            border: 1px dashed #cbd5e1;
            border-radius: var(--cfrec-radius-md);
            font-size: 12px;
            color: var(--cfrec-text-sub);
        }
        .cfrec-settings-drawer.open {
            display: flex;
        }
        .cfrec-settings-drawer input {
            flex: 1;
            min-width: 220px;
            padding: 6px 10px;
            border: 1px solid var(--cfrec-border);
            border-radius: 7px;
            background: #ffffff;
            font-size: 12px;
            color: var(--cfrec-text);
        }
        .cfrec-settings-drawer input:focus {
            border-color: var(--cfrec-primary);
            box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
        }

        /* 控制面板卡片 */
        .cfrec-controls-card {
            background: var(--cfrec-bg);
            border: 1px solid var(--cfrec-border);
            border-radius: var(--cfrec-radius-lg);
            padding: 14px 16px;
            margin-bottom: 16px;
            box-shadow: var(--cfrec-shadow);
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .cfrec-ctrl-row {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
        }
        .cfrec-ctrl-group {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
        }

        /* 分段胶囊切换器 */
        .cfrec-segmented {
            display: inline-flex;
            padding: 3px;
            background: #f1f5f9;
            border-radius: 9px;
            gap: 2px;
        }
        .cfrec-seg-btn {
            border: none;
            background: transparent;
            color: var(--cfrec-text-sub);
            padding: 5px 11px;
            border-radius: 7px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            transition: background 0.15s, color 0.15s, box-shadow 0.15s;
            white-space: nowrap;
        }
        .cfrec-seg-btn:hover {
            color: var(--cfrec-text);
        }
        .cfrec-seg-btn.active {
            background: #ffffff;
            color: var(--cfrec-primary);
            box-shadow: 0 1px 3px rgba(15, 23, 42, 0.1);
        }
        .cfrec-seg-btn.active[data-diff="easy"] { color: #0f766e; }
        .cfrec-seg-btn.active[data-diff="moderate"] { color: #2563eb; }
        .cfrec-seg-btn.active[data-diff="hard"] { color: #dc2626; }

        /* 主刷新按钮 */
        .cfrec-primary-btn {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 14px;
            border: 1px solid #2d4475;
            border-radius: 5px;
            background: #3b5998;
            color: #ffffff;
            font-size: 12.5px;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.14s, opacity 0.14s;
            white-space: nowrap;
        }
        .cfrec-primary-btn:hover {
            background: #2d4475;
        }
        .cfrec-primary-btn:active {
            transform: translateY(0);
        }
        .cfrec-primary-btn:disabled {
            opacity: 0.72;
            cursor: wait;
            transform: none;
        }

        /* 输入框 */
        .cfrec-input {
            padding: 7px 11px;
            border: 1px solid var(--cfrec-border);
            border-radius: 8px;
            background: var(--cfrec-surface);
            color: var(--cfrec-text);
            font-size: 12.5px;
            transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
        }
        .cfrec-input:focus {
            background: #ffffff;
            border-color: var(--cfrec-primary);
            box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
        }
        .cfrec-input::placeholder {
            color: var(--cfrec-text-muted);
        }

        /* 上下文输入行（未登录 / 团队） */
        .cfrec-context-row {
            display: none;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            padding: 10px 12px;
            border-radius: 10px;
            background: var(--cfrec-surface);
            border: 1px solid #eef2f7;
        }
        .cfrec-context-row.visible {
            display: flex;
        }
        .cfrec-preset-chips {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            flex-wrap: wrap;
        }
        .cfrec-mini-chip {
            padding: 3px 8px;
            border-radius: 999px;
            border: 1px solid var(--cfrec-border);
            background: #ffffff;
            color: var(--cfrec-text-sub);
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.15s;
            font-variant-numeric: tabular-nums;
        }
        .cfrec-mini-chip:hover {
            border-color: var(--cfrec-primary);
            color: var(--cfrec-primary);
        }
        .cfrec-mini-chip.active {
            background: var(--cfrec-primary);
            border-color: var(--cfrec-primary);
            color: #ffffff;
        }

        /* 热门标签快捷条 + 防剧透开关 */
        .cfrec-tags-toolbar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding-top: 2px;
            border-top: 1px solid #f1f5f9;
        }
        .cfrec-hot-tags {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 5px;
            flex: 1;
            min-width: 240px;
        }
        .cfrec-tag-chip {
            padding: 3px 9px;
            border-radius: 999px;
            border: 1px solid var(--cfrec-border);
            background: #ffffff;
            color: var(--cfrec-text-sub);
            font-size: 11.5px;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.14s;
        }
        .cfrec-tag-chip:hover {
            border-color: #93c5fd;
            color: var(--cfrec-primary);
            background: var(--cfrec-primary-soft);
        }
        .cfrec-tag-chip.active {
            background: var(--cfrec-primary);
            border-color: var(--cfrec-primary);
            color: #ffffff;
            font-weight: 600;
        }

        /* iOS 风格防剧透开关 */
        .cfrec-switch-wrap {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            cursor: pointer;
            user-select: none;
            font-size: 12px;
            font-weight: 600;
            color: var(--cfrec-text-sub);
            white-space: nowrap;
        }
        .cfrec-switch {
            position: relative;
            width: 34px;
            height: 20px;
            border-radius: 999px;
            background: #cbd5e1;
            transition: background 0.18s;
            flex-shrink: 0;
        }
        .cfrec-switch::after {
            content: '';
            position: absolute;
            top: 2px;
            left: 2px;
            width: 16px;
            height: 16px;
            border-radius: 50%;
            background: #ffffff;
            box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
            transition: transform 0.18s;
        }
        .cfrec-switch-wrap input {
            display: none;
        }
        .cfrec-switch-wrap input:checked + .cfrec-switch {
            background: #2563eb;
        }
        .cfrec-switch-wrap input:checked + .cfrec-switch::after {
            transform: translateX(14px);
        }

        /* ==================== 推荐题目卡片网格 ==================== */
        .cfrec-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
            gap: 14px;
        }
        .cfrec-card {
            background: var(--cfrec-bg);
            border: 1px solid #d0d4dc;
            border-radius: var(--cfrec-radius-md);
            padding: 13px 14px;
            display: flex;
            flex-direction: column;
            gap: 9px;
            box-shadow: var(--cfrec-shadow);
            cursor: pointer;
            transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
        }
        .cfrec-card:hover {
            border-color: #3b5998;
            background: #fcfdff;
            box-shadow: var(--cfrec-shadow-hover);
        }
        .cfrec-card:hover .cfrec-card-title {
            color: var(--cfrec-primary) !important;
        }
        .cfrec-card-top {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 10px;
        }
        .cfrec-card-title-wrap {
            min-width: 0;
            flex: 1;
        }
        .cfrec-pid-badge {
            display: inline-block;
            font-size: 11px;
            font-weight: 700;
            color: var(--cfrec-primary);
            background: var(--cfrec-primary-soft);
            padding: 2px 7px;
            border-radius: 6px;
            margin-right: 6px;
            font-variant-numeric: tabular-nums;
            vertical-align: middle;
        }
        .cfrec-card-title {
            font-size: 14.5px;
            font-weight: 700;
            color: var(--cfrec-text) !important;
            line-height: 1.38;
            word-break: break-word;
            vertical-align: middle;
        }
        .cfrec-card-title:hover {
            color: var(--cfrec-primary) !important;
        }

        /* CF 段位色 Rating 徽章 */
        .cfrec-rating-pill {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 3px 9px;
            border-radius: 999px;
            font-size: 12px;
            font-weight: 750;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
            flex-shrink: 0;
        }
        .cfrec-rating-pill.compact {
            padding: 2px 7px;
            font-size: 11px;
        }
        .cfrec-rating-dot {
            width: 6px;
            height: 6px;
            border-radius: 50%;
            background: currentColor;
        }

        /* 预计攻克率进度条 */
        .cfrec-prob-block {
            display: flex;
            flex-direction: column;
            gap: 5px;
        }
        .cfrec-prob-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 11.5px;
            color: var(--cfrec-text-sub);
            font-variant-numeric: tabular-nums;
        }
        .cfrec-prob-val {
            font-weight: 700;
        }
        .cfrec-prob-track {
            width: 100%;
            height: 6px;
            border-radius: 999px;
            background: #f1f5f9;
            overflow: hidden;
        }
        .cfrec-prob-fill {
            height: 100%;
            border-radius: 999px;
            transition: width 0.35s ease;
        }

        /* 推荐理由 */
        .cfrec-reason {
            display: flex;
            align-items: flex-start;
            gap: 6px;
            padding: 7px 10px;
            border-radius: 8px;
            background: #f8fafc;
            border: 1px solid #eef2f7;
            font-size: 12px;
            line-height: 1.45;
            color: var(--cfrec-text-sub);
        }
        .cfrec-reason-icon {
            color: var(--cfrec-primary);
            margin-top: 2px;
            flex-shrink: 0;
        }

        /* 底部标签 + 跳转按钮 */
        .cfrec-card-bottom {
            display: flex;
            align-items: flex-end;
            justify-content: space-between;
            gap: 10px;
            margin-top: auto;
            padding-top: 4px;
        }
        .cfrec-card-tags {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 5px;
            flex: 1;
            min-width: 0;
        }
        .cfrec-tag-pill {
            font-size: 11px;
            font-weight: 500;
            padding: 2px 8px;
            border-radius: 999px;
            background: #eff6ff;
            color: #1d4ed8;
            border: 1px solid #dbeafe;
        }
        .cfrec-tag-pill.analyzed {
            background: #f5f3ff;
            color: #6d28d9;
            border-color: #ede9fe;
        }
        .cfrec-peek-btn {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 3px 9px;
            border-radius: 999px;
            border: 1px dashed #cbd5e1;
            background: #ffffff;
            color: var(--cfrec-text-sub);
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.14s;
        }
        .cfrec-peek-btn:hover {
            border-color: var(--cfrec-primary);
            color: var(--cfrec-primary);
            background: var(--cfrec-primary-soft);
        }
        .cfrec-solve-btn {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 6px 12px;
            border-radius: 8px;
            background: #0f172a;
            color: #ffffff !important;
            font-size: 12px;
            font-weight: 600;
            white-space: nowrap;
            flex-shrink: 0;
            transition: background 0.15s, transform 0.12s;
        }
        .cfrec-solve-btn:hover {
            background: var(--cfrec-primary);
            transform: translateY(-1px);
        }

        /* 骨架屏 */
        .cfrec-skeleton-card {
            background: #ffffff;
            border: 1px solid var(--cfrec-border);
            border-radius: var(--cfrec-radius-lg);
            padding: 16px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .cfrec-skel-line {
            height: 12px;
            border-radius: 6px;
            background: linear-gradient(90deg, #f1f5f9 25%, #e2e8f0 50%, #f1f5f9 75%);
            background-size: 200% 100%;
            animation: cfrecShimmer 1.3s infinite linear;
        }
        @keyframes cfrecShimmer {
            0% { background-position: 200% 0; }
            100% { background-position: -200% 0; }
        }

        /* 空状态 */
        .cfrec-empty-state {
            grid-column: 1 / -1;
            padding: 36px 20px;
            text-align: center;
            background: #ffffff;
            border: 1px dashed var(--cfrec-border);
            border-radius: var(--cfrec-radius-lg);
            color: var(--cfrec-text-sub);
            font-size: 13px;
        }

        /* 右下角精致 Toast 提示（绝不挡顶部导航） */
        .cfrec-toast {
            position: fixed;
            right: 22px;
            bottom: 22px;
            z-index: 9999;
            padding: 9px 15px;
            border-radius: 10px;
            background: #0f172a;
            color: #ffffff;
            font-family: var(--cfrec-font);
            font-size: 12.5px;
            font-weight: 500;
            box-shadow: 0 10px 28px rgba(15, 23, 42, 0.24);
            opacity: 0;
            transform: translateY(8px);
            pointer-events: none;
            transition: opacity 0.22s ease, transform 0.22s ease;
            max-width: 360px;
        }
        .cfrec-toast.show {
            opacity: 1;
            transform: translateY(0);
        }
        .cfrec-toast.success { background: #065f46; }
        .cfrec-toast.error { background: #991b1b; }
        .cfrec-toast.info { background: #1e3a8a; }

        /* ==================== 团队队员头像墙 & 悬停个人名片 ==================== */
        .cfrec-team-panel {
            flex-direction: column;
            align-items: stretch !important;
            gap: 10px !important;
        }
        .cfrec-team-top-row {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            width: 100%;
        }
        .cfrec-add-member-wrap {
            display: flex;
            align-items: center;
            gap: 6px;
            flex: 1.5;
            min-width: 240px;
        }
        .cfrec-add-btn {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 7px 12px;
            border-radius: 8px;
            border: 1px solid #bfdbfe;
            background: #eff6ff;
            color: #1d4ed8;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
            transition: background 0.15s, color 0.15s, border-color 0.15s;
        }
        .cfrec-add-btn:hover:not(:disabled) {
            background: #2563eb;
            color: #ffffff;
            border-color: #2563eb;
        }
        .cfrec-add-btn:disabled {
            opacity: 0.65;
            cursor: wait;
        }
        .cfrec-team-error {
            display: none;
            font-size: 12px;
            color: #b91c1c;
            background: #fef2f2;
            border: 1px solid #fecaca;
            border-radius: 7px;
            padding: 6px 10px;
        }
        .cfrec-team-error.visible {
            display: block;
        }
        .cfrec-roster-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            width: 100%;
            padding-top: 2px;
        }
        .cfrec-avatar-roster {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 12px;
            min-height: 50px;
        }
        .cfrec-roster-empty {
            font-size: 12px;
            color: var(--cfrec-text-muted);
            padding: 6px 2px;
        }
        .cfrec-roster-summary {
            display: flex;
            align-items: center;
            gap: 10px;
            font-size: 11.5px;
            color: var(--cfrec-text-sub);
            flex-wrap: wrap;
        }
        .cfrec-self-toggle {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            font-size: 11.5px;
            color: var(--cfrec-text-sub);
            cursor: pointer;
            user-select: none;
            padding: 3px 8px;
            border-radius: 999px;
            background: #ffffff;
            border: 1px solid var(--cfrec-border);
        }
        .cfrec-self-toggle input {
            margin: 0;
            cursor: pointer;
        }

        /* 单个队员头像容器（承载悬停名片） */
        .cfrec-member-slot {
            position: relative;
            display: inline-flex;
            flex-direction: column;
            align-items: center;
        }
        .cfrec-avatar-link {
            position: relative;
            display: block;
            width: 44px;
            height: 44px;
            border-radius: 50%;
            padding: 2px;
            background: #ffffff;
            border: 2.5px solid var(--cfrec-ring-color, #94a3b8);
            box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1);
            transition: transform 0.16s ease, box-shadow 0.16s ease;
        }
        .cfrec-member-slot:hover .cfrec-avatar-link {
            transform: translateY(-2px) scale(1.06);
            box-shadow: 0 6px 16px rgba(15, 23, 42, 0.16);
        }
        .cfrec-avatar-img {
            width: 100%;
            height: 100%;
            border-radius: 50%;
            object-fit: cover;
            display: block;
            background: #e2e8f0;
        }
        .cfrec-avatar-rating {
            position: absolute;
            left: 50%;
            bottom: -6px;
            transform: translateX(-50%);
            padding: 0 5px;
            height: 15px;
            line-height: 15px;
            border-radius: 999px;
            font-size: 9.5px;
            font-weight: 750;
            font-variant-numeric: tabular-nums;
            border: 1.5px solid #ffffff;
            box-shadow: 0 1px 3px rgba(15, 23, 42, 0.16);
            white-space: nowrap;
            pointer-events: none;
        }
        .cfrec-avatar-self-tag {
            position: absolute;
            top: -4px;
            left: -4px;
            padding: 0 4px;
            height: 15px;
            line-height: 15px;
            border-radius: 999px;
            background: #2563eb;
            color: #ffffff;
            font-size: 9px;
            font-weight: 700;
            border: 1.5px solid #ffffff;
            pointer-events: none;
        }
        .cfrec-avatar-remove {
            position: absolute;
            top: -5px;
            right: -5px;
            width: 17px;
            height: 17px;
            border-radius: 50%;
            border: 1.5px solid #ffffff;
            background: #475569;
            color: #ffffff;
            font-size: 11px;
            line-height: 1;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            opacity: 0;
            transform: scale(0.8);
            transition: opacity 0.14s, transform 0.14s, background 0.14s;
            z-index: 3;
            padding: 0;
        }
        .cfrec-member-slot:hover .cfrec-avatar-remove {
            opacity: 1;
            transform: scale(1);
        }
        .cfrec-avatar-remove:hover {
            background: #dc2626;
        }

        /* 悬停个人名片浮层 */
        .cfrec-member-card {
            position: absolute;
            top: calc(100% + 12px);
            left: 0;
            width: 274px;
            background: #ffffff;
            border: 1px solid var(--cfrec-border);
            border-radius: 13px;
            padding: 13px 14px;
            box-shadow: 0 14px 36px -6px rgba(15, 23, 42, 0.22), 0 4px 12px rgba(15, 23, 42, 0.08);
            z-index: 120;
            opacity: 0;
            visibility: hidden;
            pointer-events: none;
            transform: translateY(-4px);
            transition: opacity 0.16s ease, transform 0.16s ease, visibility 0.16s;
        }
        .cfrec-member-card.align-right {
            left: auto;
            right: 0;
        }
        /* 透明悬停桥接层，避免鼠标从头像滑到名片时闪烁消失 */
        .cfrec-member-card::before {
            content: '';
            position: absolute;
            top: -14px;
            left: 0;
            right: 0;
            height: 16px;
        }
        .cfrec-member-slot:hover .cfrec-member-card,
        .cfrec-member-slot:focus-within .cfrec-member-card {
            opacity: 1;
            visibility: visible;
            pointer-events: auto;
            transform: translateY(0);
        }
        .cfrec-mc-header {
            display: flex;
            align-items: center;
            gap: 11px;
            margin-bottom: 10px;
        }
        .cfrec-mc-avatar {
            width: 48px;
            height: 48px;
            border-radius: 50%;
            object-fit: cover;
            border: 2px solid var(--cfrec-ring-color, #cbd5e1);
            flex-shrink: 0;
            background: #e2e8f0;
        }
        .cfrec-mc-identity {
            min-width: 0;
            flex: 1;
        }
        .cfrec-mc-handle {
            display: inline-block;
            font-size: 14.5px;
            font-weight: 800;
            line-height: 1.25;
            word-break: break-all;
        }
        .cfrec-mc-handle:hover {
            text-decoration: underline;
        }
        .cfrec-mc-rank {
            display: inline-block;
            margin-top: 3px;
            padding: 1px 7px;
            border-radius: 999px;
            font-size: 10.5px;
            font-weight: 650;
            text-transform: capitalize;
        }
        .cfrec-mc-stats {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 6px;
            padding: 8px;
            border-radius: 9px;
            background: #f8fafc;
            border: 1px solid #f1f5f9;
            margin-bottom: 9px;
            text-align: center;
        }
        .cfrec-mc-stat-val {
            font-size: 13px;
            font-weight: 750;
            font-variant-numeric: tabular-nums;
            color: var(--cfrec-text);
        }
        .cfrec-mc-stat-lbl {
            font-size: 10px;
            color: var(--cfrec-text-muted);
            margin-top: 1px;
        }
        .cfrec-mc-meta {
            display: flex;
            align-items: center;
            gap: 5px;
            font-size: 11px;
            color: var(--cfrec-text-sub);
            margin-bottom: 9px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .cfrec-mc-footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding-top: 8px;
            border-top: 1px solid #f1f5f9;
        }
        .cfrec-mc-profile-btn {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 5px 10px;
            border-radius: 7px;
            background: #eff6ff;
            color: #1d4ed8 !important;
            font-size: 11.5px;
            font-weight: 650;
            transition: background 0.14s, color 0.14s;
        }
        .cfrec-mc-profile-btn:hover {
            background: #2563eb;
            color: #ffffff !important;
        }
        .cfrec-mc-remove-btn {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 5px 8px;
            border-radius: 7px;
            border: 1px solid transparent;
            background: transparent;
            color: #94a3b8;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.14s;
        }
        .cfrec-mc-remove-btn:hover {
            background: #fef2f2;
            border-color: #fecaca;
            color: #dc2626;
        }
        .cfrec-filter-switches {
            display: inline-flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
        }
        .cfrec-filter-pill {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 4px 9px;
            border-radius: 999px;
            border: 1px solid var(--cfrec-border);
            background: #ffffff;
            color: var(--cfrec-text-sub);
            font-size: 11.5px;
            font-weight: 600;
            cursor: pointer;
            user-select: none;
            transition: all 0.14s;
        }
        .cfrec-filter-pill:hover {
            border-color: #93c5fd;
            color: var(--cfrec-primary);
        }
        .cfrec-filter-pill.active {
            background: #eff6ff;
            border-color: #93c5fd;
            color: #1d4ed8;
        }
        .cfrec-card-actions {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
        }
        .cfrec-skip-btn {
            display: inline-flex;
            align-items: center;
            gap: 3px;
            padding: 6px 8px;
            border-radius: 8px;
            border: 1px solid var(--cfrec-border);
            background: #ffffff;
            color: #64748b;
            font-size: 11.5px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
            transition: all 0.14s;
        }
        .cfrec-skip-btn:hover {
            border-color: #fecaca;
            background: #fef2f2;
            color: #dc2626;
        }
        .cfrec-skip-btn:disabled {
            opacity: 0.55;
            cursor: wait;
        }

        /* ==================== AC / 尝试状态打卡 ==================== */
        .cfrec-card.is-solved {
            border-color: #86efac;
            background: linear-gradient(180deg, #ffffff 0%, #f0fdf4 100%);
        }
        .cfrec-card.is-attempted {
            border-color: #fde68a;
        }
        .cfrec-verdict-pill {
            display: inline-flex;
            align-items: center;
            gap: 3px;
            padding: 2px 7px;
            border-radius: 999px;
            font-size: 10.5px;
            font-weight: 700;
            margin-right: 5px;
            vertical-align: middle;
        }
        .cfrec-verdict-pill.ac {
            background: #dcfce7;
            color: #15803d;
            border: 1px solid #86efac;
        }
        .cfrec-verdict-pill.try {
            background: #fef3c7;
            color: #b45309;
            border: 1px solid #fde68a;
        }
        .cfrec-ac-banner {
            display: none;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 9px 14px;
            margin-bottom: 14px;
            border-radius: 11px;
            background: #ecfdf5;
            border: 1px solid #a7f3d0;
            color: #065f46;
            font-size: 12.5px;
            font-weight: 600;
        }
        .cfrec-ac-banner.visible {
            display: flex;
        }
        .cfrec-ac-replace-btn {
            padding: 5px 12px;
            border: none;
            border-radius: 7px;
            background: #059669;
            color: #ffffff;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.14s;
        }
        .cfrec-ac-replace-btn:hover {
            background: #047857;
        }

        /* ==================== 分 Tag MAP-IRT 能力诊断面板 ==================== */
        .cfrec-profile-drawer {
            display: none;
            margin-bottom: 16px;
            padding: 16px 18px;
            background: #ffffff;
            border: 1px solid var(--cfrec-border);
            border-radius: var(--cfrec-radius-lg);
            box-shadow: var(--cfrec-shadow);
        }
        .cfrec-profile-drawer.open {
            display: block;
        }
        .cfrec-prof-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 8px;
            margin-bottom: 12px;
            padding-bottom: 10px;
            border-bottom: 1px solid #f1f5f9;
        }
        .cfrec-prof-title {
            font-size: 14px;
            font-weight: 750;
            color: var(--cfrec-text);
            display: inline-flex;
            align-items: center;
            gap: 6px;
        }
        .cfrec-prof-summary {
            font-size: 12px;
            color: var(--cfrec-text-sub);
        }
        .cfrec-prof-body {
            display: grid;
            grid-template-columns: 240px 1fr;
            gap: 18px;
            align-items: center;
        }
        @media (max-width: 760px) {
            .cfrec-prof-body {
                grid-template-columns: 1fr;
            }
        }
        .cfrec-radar-wrap {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
        }
        .cfrec-tag-bars {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
            gap: 8px;
            max-height: 250px;
            overflow-y: auto;
            padding-right: 4px;
        }
        .cfrec-tag-bar-item {
            padding: 8px 10px;
            border-radius: 9px;
            border: 1px solid #eef2f7;
            background: #f8fafc;
            cursor: pointer;
            transition: all 0.14s;
        }
        .cfrec-tag-bar-item:hover {
            border-color: #93c5fd;
            background: #eff6ff;
            transform: translateY(-1px);
        }
        .cfrec-tag-bar-item.struggled {
            border-color: #fecaca;
            background: #fef2f2;
        }
        .cfrec-tag-bar-top {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            font-size: 12px;
            margin-bottom: 5px;
        }
        .cfrec-tag-bar-name {
            font-weight: 700;
            color: var(--cfrec-text);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .cfrec-tag-bar-score {
            font-weight: 750;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
        }
        .cfrec-tag-bar-track {
            width: 100%;
            height: 5px;
            border-radius: 999px;
            background: #e2e8f0;
            overflow: hidden;
            margin-bottom: 4px;
        }
        .cfrec-tag-bar-fill {
            height: 100%;
            border-radius: 999px;
        }
        .cfrec-tag-bar-meta {
            font-size: 10.5px;
            color: var(--cfrec-text-sub);
            display: flex;
            justify-content: space-between;
            gap: 4px;
        }
        .cfrec-struggle-badge {
            font-size: 10px;
            padding: 0 5px;
            border-radius: 999px;
            background: #fee2e2;
            color: #dc2626;
            font-weight: 700;
        }

        /* ==================== 云端收藏 / 补题本 & 笔记 ==================== */
        .cfrec-star-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 30px;
            height: 29px;
            border-radius: 8px;
            border: 1px solid var(--cfrec-border);
            background: #ffffff;
            color: #94a3b8;
            cursor: pointer;
            transition: all 0.14s;
        }
        .cfrec-star-btn:hover {
            border-color: #fcd34d;
            color: #d97706;
            background: #fffbeb;
        }
        .cfrec-star-btn.starred {
            border-color: #fcd34d;
            color: #f59e0b;
            background: #fffbeb;
        }
        .cfrec-note-box {
            width: 100%;
            padding: 6px 9px;
            border-radius: 7px;
            border: 1px dashed #cbd5e1;
            background: #f8fafc;
            color: var(--cfrec-text);
            font-size: 12px;
            transition: all 0.14s;
        }
        .cfrec-note-box:focus {
            border-style: solid;
            border-color: var(--cfrec-primary);
            background: #ffffff;
        }
        .cfrec-bm-toolbar {
            display: none;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
            padding: 8px 12px;
            border-radius: 10px;
            background: #fffbeb;
            border: 1px solid #fde68a;
            font-size: 12px;
            color: #92400e;
        }
        .cfrec-bm-toolbar.visible {
            display: flex;
        }

        /* ==================== 团队 6 位短码模拟赛房间 & 队内首杀 ==================== */
        .cfrec-room-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding-top: 8px;
            border-top: 1px dashed #e2e8f0;
            width: 100%;
        }
        .cfrec-room-active-banner {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            width: 100%;
            padding: 9px 12px;
            border-radius: 6px;
            background: #eef2f8;
            border: 1px solid #c5d0e3;
            color: #24365c;
            font-size: 12px;
        }
        .cfrec-room-code-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 3px 9px;
            border-radius: 4px;
            background: #3b5998;
            color: #ffffff;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 13px;
            font-weight: 800;
            letter-spacing: 0.08em;
        }
        .cfrec-room-timer {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 3px 9px;
            border-radius: 7px;
            background: #ffffff;
            border: 1px solid #c7d2fe;
            color: #3730a3;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 12.5px;
            font-weight: 750;
        }
        .cfrec-fb-row {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
            padding: 5px 8px;
            border-radius: 8px;
            background: #fffbeb;
            border: 1px solid #fde68a;
            font-size: 11px;
            color: #92400e;
            font-weight: 650;
        }
        .cfrec-fb-avatar {
            width: 18px;
            height: 18px;
            border-radius: 50%;
            object-fit: cover;
            border: 1.5px solid #f59e0b;
            vertical-align: middle;
        }
        .cfrec-settings-row {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 8px;
            width: 100%;
        }
        .cfrec-secret-wrap {
            position: relative;
            flex: 1;
            min-width: 220px;
            display: inline-flex;
            align-items: center;
        }
        .cfrec-secret-wrap input {
            width: 100%;
            min-width: 0 !important;
            padding-right: 30px !important;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        .cfrec-secret-eye {
            position: absolute;
            right: 4px;
            width: 22px;
            height: 22px;
            border: none;
            border-radius: 4px;
            background: transparent;
            color: #64748b;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            padding: 0;
        }
        .cfrec-secret-eye:hover {
            color: #222222;
            background: #eef0f4;
        }
    `);

    // ==================== 状态管理 ====================
    const state = {
        mode: 'personal',           // 'personal' | 'upsolve' | 'team' | 'bookmarks'
        modePrefs: {
            personal: { difficultyMode: 'moderate', count: 4, tags: '', excludeInteractive: false, recentOnly: false },
            upsolve: { difficultyMode: 'moderate', count: 4, tags: '', excludeInteractive: false, recentOnly: false },
            team: { difficultyMode: 'moderate', count: 6, tags: '', excludeInteractive: false, recentOnly: false }
        },
        handles: '',
        teamMembers: [],
        includeSelfInTeam: true,
        selfProfile: null,
        teamAddLoading: false,
        teamError: '',
        teamRating: '',
        guestTarget: '',
        showSpoilers: false,
        resolvedRating: null,
        skippedIds: [],
        recentShownByMode: { personal: [], upsolve: [], team: [] },
        loadingByMode: { personal: false, upsolve: false, team: false },
        userSolvedSet: new Set(),
        userAttemptedSet: new Set(),
        lastStatusSyncTs: 0,
        profileDrawerOpen: false,
        profileDiagLoading: false,
        profileDiagData: null,
        similarProblemId: '',
        similarLoading: false,
        similarList: [],
        cloudToken: '',
        verifiedHandle: '',
        isVerified: false,
        workspaceUpdatedAt: 0,
        workspacePushTimer: null,
        lastCloudSyncMs: 0,
        tokenInputDirty: false,
        ceChallenge: null,
        bookmarks: [],
        bookmarkFilter: 'all',
        activeRoom: null,
        roomStandings: {},
        roomStandingsLoading: false,
        isWorkspaceOpen: false,
        settingsOpen: false
    };

    let navItemEl = null;
    let sidebarEl = null;
    let similarSidebarEl = null;
    let workspaceEl = null;
    let toastEl = null;
    let toastTimer = null;
    let roomCountdownTimer = null;
    let roomPollTimer = null;
    const cachedByMode = { personal: null, upsolve: null, team: null };
    const requestSeqByMode = { personal: 0, upsolve: 0, team: 0 };
    const revealedByMode = { personal: new Set(), upsolve: new Set(), team: new Set(), bookmarks: new Set() };

    function normalizeMode(mode) {
        if (mode === 'team' || mode === 'upsolve' || mode === 'bookmarks') return mode;
        return 'personal';
    }

    function getModePrefs(mode = state.mode) {
        const m = normalizeMode(mode);
        return state.modePrefs[m] || state.modePrefs.personal;
    }

    function isModeLoading(mode = state.mode) {
        const m = normalizeMode(mode);
        return Boolean(state.loadingByMode[m]);
    }

    function readPersist(key, fallback = '') {
        try {
            if (typeof GM_getValue === 'function') {
                const v = GM_getValue(key, null);
                if (v !== null && v !== undefined && v !== '') return String(v);
            }
        } catch (_) {}
        try {
            const lv = localStorage.getItem(key);
            if (lv !== null) return lv;
        } catch (_) {}
        return fallback;
    }

    function writePersist(key, val) {
        try {
            if (typeof GM_setValue === 'function') GM_setValue(key, String(val));
        } catch (_) {}
        try {
            localStorage.setItem(key, String(val));
        } catch (_) {}
    }

    // ==================== 工具函数 ====================
    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getBackendUrl() {
        const raw = (localStorage.getItem(STORAGE_KEY_BACKEND) || DEFAULT_BACKEND_URL).replace(/\/+$/, '');
        // 自动将旧版裸 IP HTTP 默认配置平滑迁移至正式 HTTPS 域名，避免在 HTTPS Codeforces 页面混合内容受限
        if (raw === 'http://122.51.68.31' || raw === 'https://122.51.68.31') {
            return DEFAULT_BACKEND_URL;
        }
        return raw;
    }

    function loadSavedSettings() {
        try {
            const rawV2 = localStorage.getItem(STORAGE_KEY_SETTINGS);
            const rawLegacy = !rawV2 ? localStorage.getItem('cf_like_panel_settings_v1') : null;
            const parsed = JSON.parse(rawV2 || rawLegacy || '{}');
            if (['personal', 'upsolve', 'team', 'bookmarks'].includes(parsed.mode)) {
                state.mode = parsed.mode;
            }

            const loadPref = (src, dst) => {
                if (!src || typeof src !== 'object') return;
                if (['easy', 'moderate', 'hard'].includes(src.difficultyMode)) dst.difficultyMode = src.difficultyMode;
                if ([4, 6, 8].includes(Number(src.count))) dst.count = Number(src.count);
                if (typeof src.tags === 'string') dst.tags = src.tags;
                if (typeof src.excludeInteractive === 'boolean') dst.excludeInteractive = src.excludeInteractive;
                if (typeof src.recentOnly === 'boolean') dst.recentOnly = src.recentOnly;
            };

            if (parsed.modePrefs) {
                loadPref(parsed.modePrefs.personal, state.modePrefs.personal);
                loadPref(parsed.modePrefs.upsolve, state.modePrefs.upsolve);
                loadPref(parsed.modePrefs.team, state.modePrefs.team);
            } else {
                // 从旧版共享配置迁移到个人偏好
                loadPref(parsed, state.modePrefs.personal);
            }

            if (typeof parsed.handles === 'string') state.handles = parsed.handles;
            if (typeof parsed.includeSelfInTeam === 'boolean') state.includeSelfInTeam = parsed.includeSelfInTeam;
            if (typeof parsed.teamRating === 'string') state.teamRating = parsed.teamRating;
            if (typeof parsed.guestTarget === 'string') state.guestTarget = parsed.guestTarget;
            state.showSpoilers = Boolean(parsed.showSpoilers);
        } catch (_) {}

        try {
            const rawTeam = localStorage.getItem(STORAGE_KEY_TEAM_PROFILES);
            if (rawTeam) {
                const list = JSON.parse(rawTeam);
                if (Array.isArray(list)) {
                    state.teamMembers = list.filter((m) => m && m.handle);
                }
            }
        } catch (_) {}

        try {
            const rawSkipped = localStorage.getItem(STORAGE_KEY_SKIPPED_IDS);
            if (rawSkipped) {
                const list = JSON.parse(rawSkipped);
                if (Array.isArray(list)) {
                    state.skippedIds = list.map((x) => String(x || '').trim()).filter(Boolean);
                }
            }
        } catch (_) {}

        try {
            const rawRecent = localStorage.getItem(STORAGE_KEY_RECENT_SHOWN);
            if (rawRecent) {
                const parsed = JSON.parse(rawRecent);
                if (parsed && typeof parsed === 'object') {
                    if (Array.isArray(parsed.personal)) state.recentShownByMode.personal = parsed.personal;
                    if (Array.isArray(parsed.upsolve)) state.recentShownByMode.upsolve = parsed.upsolve;
                    if (Array.isArray(parsed.team)) state.recentShownByMode.team = parsed.team;
                }
            }
        } catch (_) {}

        state.cloudToken = readPersist(STORAGE_KEY_CLOUD_TOKEN, '');
        state.workspaceUpdatedAt = Number(readPersist(STORAGE_KEY_WORKSPACE_TS, '0')) || 0;
        try {
            const rawBm = localStorage.getItem(STORAGE_KEY_BOOKMARKS);
            if (rawBm) {
                const list = JSON.parse(rawBm);
                if (Array.isArray(list)) state.bookmarks = list;
            }
        } catch (_) {}
        try {
            const rawRoom = localStorage.getItem(STORAGE_KEY_ACTIVE_ROOM);
            if (rawRoom) {
                const rm = JSON.parse(rawRoom);
                if (rm && rm.code && Array.isArray(rm.problems)) {
                    state.activeRoom = rm;
                }
            }
        } catch (_) {}
    }

    function saveBookmarksLocal() {
        try {
            localStorage.setItem(STORAGE_KEY_BOOKMARKS, JSON.stringify(state.bookmarks));
        } catch (_) {}
    }

    function saveActiveRoomLocal(skipCloudPush = false) {
        try {
            if (state.activeRoom) {
                localStorage.setItem(STORAGE_KEY_ACTIVE_ROOM, JSON.stringify(state.activeRoom));
            } else {
                localStorage.removeItem(STORAGE_KEY_ACTIVE_ROOM);
            }
        } catch (_) {}
        if (!skipCloudPush) markPluginWorkspaceDirty();
    }

    function isBookmarked(pid) {
        return state.bookmarks.some((b) => String(b.id) === String(pid));
    }

    function copyTextReliable(text, okMsg) {
        const val = String(text || '');
        if (!val) return;
        const fallback = () => {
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
                if (ok) {
                    showToast(okMsg, 'success');
                    return;
                }
            } catch (_) {}
            showToast('复制失败，请点小眼睛显示后手动复制', 'info');
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(val).then(() => showToast(okMsg, 'success')).catch(fallback);
        } else {
            fallback();
        }
    }

    // ==================== 云端网关 API（PostgreSQL 补题本 + Redis 房间） ====================
    function requestCloudApi(method, path, bodyObj = null, useAuth = true, overrideToken = '') {
        const headers = { 'Content-Type': 'application/json' };
        const authTok = overrideToken || (useAuth ? state.cloudToken : '');
        if (authTok) {
            headers.Authorization = `Bearer ${authTok}`;
        }
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method,
                url: `${getBackendUrl()}${path}`,
                headers,
                timeout: 12000,
                data: bodyObj ? JSON.stringify(bodyObj) : undefined,
                onload: function (response) {
                    try {
                        const data = response.responseText ? JSON.parse(response.responseText) : {};
                        if (response.status >= 200 && response.status < 300) {
                            resolve({ ok: true, status: response.status, data });
                        } else {
                            resolve({ ok: false, status: response.status, error: data.detail || `HTTP ${response.status}` });
                        }
                    } catch (_) {
                        resolve({ ok: false, status: response.status, error: '云端响应解析失败' });
                    }
                },
                onerror: function () { resolve({ ok: false, status: 0, error: '连接云端网关失败' }); },
                ontimeout: function () { resolve({ ok: false, status: 0, error: '云端网关请求超时' }); }
            });
        });
    }

    function buildPluginWorkspacePayload() {
        const pCache = getActiveCache('personal');
        const uCache = getActiveCache('upsolve');
        const tCache = getActiveCache('team');
        const pPrefs = getModePrefs('personal');
        const tPrefs = getModePrefs('team');
        const tagList = String(pPrefs.tags || '').split(/[,，]+/).map((s) => s.trim()).filter(Boolean);
        return {
            personal_items: (pCache && pCache.data && Array.isArray(pCache.data.feedList)) ? pCache.data.feedList.slice(0, 24) : [],
            personal_rating: Number(state.resolvedRating || (pCache && pCache.rating) || DEFAULT_GUEST_RATING),
            upsolve_items: (uCache && uCache.data && Array.isArray(uCache.data.feedList)) ? uCache.data.feedList.slice(0, 24) : [],
            team_items: (tCache && tCache.data && Array.isArray(tCache.data.feedList)) ? tCache.data.feedList.slice(0, 24) : [],
            team_members: Array.isArray(state.teamMembers) ? state.teamMembers.slice(0, 10) : [],
            active_room: state.activeRoom && state.activeRoom.code ? state.activeRoom : null,
            prefs: {
                diff_mode: pPrefs.difficultyMode || 'moderate',
                count: Number(pPrefs.count) || 4,
                team_count: Number(tPrefs.count) || 6,
                min_contest_id: pPrefs.recentOnly ? RECENT_CONTEST_ID_THRESHOLD : 0,
                exclude_interactive: Boolean(pPrefs.excludeInteractive),
                hide_tags: !state.showSpoilers,
                tags: tagList,
                handle_input: getActivePersonalHandle() || state.guestTarget || ''
            },
            updated_at_ms: state.workspaceUpdatedAt || Date.now()
        };
    }

    function markPluginWorkspaceDirty() {
        state.workspaceUpdatedAt = Date.now();
        writePersist(STORAGE_KEY_WORKSPACE_TS, String(state.workspaceUpdatedAt));
        if (state.workspacePushTimer) clearTimeout(state.workspacePushTimer);
        state.workspacePushTimer = setTimeout(() => {
            state.workspacePushTimer = null;
            pushPluginWorkspaceToCloud();
        }, 450);
    }

    async function pushPluginWorkspaceToCloud(force = false) {
        const token = await ensureCloudToken();
        if (!token) return;
        const body = buildPluginWorkspacePayload();
        body.force = Boolean(force);
        const res = await requestCloudApi('PUT', '/api/v1/workspace', body);
        if (res.ok && res.data) {
            if (res.data.stale && res.data.workspace) {
                applyPluginCloudWorkspace(res.data.workspace, Number(res.data.updated_at_ms) || 0);
            } else if (Number(res.data.updated_at_ms) > 0) {
                state.workspaceUpdatedAt = Number(res.data.updated_at_ms);
                writePersist(STORAGE_KEY_WORKSPACE_TS, String(state.workspaceUpdatedAt));
            }
        }
    }

    function applyPluginCloudWorkspace(ws, serverTs) {
        if (!ws || typeof ws !== 'object') return false;
        const pCur = getActiveCache('personal');
        const tCur = getActiveCache('team');
        const localEmpty = (!pCur || !pCur.data || !pCur.data.feedList || !pCur.data.feedList.length)
            && (!tCur || !tCur.data || !tCur.data.feedList || !tCur.data.feedList.length)
            && state.teamMembers.length === 0;
        if (serverTs <= state.workspaceUpdatedAt && !localEmpty) return false;

        const idKey = getPersonalIdentityKey();
        if (Array.isArray(ws.personal_items) && ws.personal_items.length > 0) {
            const r = Number(ws.personal_rating) || state.resolvedRating || DEFAULT_GUEST_RATING;
            state.resolvedRating = r;
            saveModeCache('personal', { feedList: ws.personal_items, rating: r }, r, idKey, true);
        }
        if (Array.isArray(ws.upsolve_items) && ws.upsolve_items.length > 0) {
            saveModeCache('upsolve', { feedList: ws.upsolve_items, rating: Number(ws.personal_rating) || 0 }, Number(ws.personal_rating) || 0, idKey, true);
        }
        if (Array.isArray(ws.team_items) && ws.team_items.length > 0) {
            saveModeCache('team', { feedList: ws.team_items, rating: 0 }, 0, 'team', true);
        }
        if (Array.isArray(ws.team_members)) {
            const loggedInLow = getLoggedInUsername().toLowerCase();
            state.teamMembers = ws.team_members
                .filter((m) => m && m.handle && (!loggedInLow || m.handle.toLowerCase() !== loggedInLow))
                .map((m) => ({
                    handle: m.handle,
                    rating: Number(m.rating) || 0,
                    maxRating: Number(m.maxRating) || 0,
                    rank: String(m.rank || ''),
                    maxRank: String(m.rank || ''),
                    avatar: normalizeAvatarUrl(m.avatar),
                    organization: String(m.organization || ''),
                    country: '',
                    city: '',
                    contribution: 0,
                    friendOfCount: 0,
                    fetchedAt: 0
                }));
            saveTeamProfiles(true);
        }
        if (ws.active_room && ws.active_room.code) {
            state.activeRoom = ws.active_room;
            saveActiveRoomLocal(true);
            startRoomTimers();
            refreshRoomStandings(true);
        } else if (ws.active_room === null && state.activeRoom) {
            state.activeRoom = null;
            saveActiveRoomLocal(true);
            stopRoomTimers();
        }
        if (ws.prefs && typeof ws.prefs === 'object') {
            const p = ws.prefs;
            if (['easy', 'moderate', 'hard'].includes(p.diff_mode)) state.modePrefs.personal.difficultyMode = p.diff_mode;
            if ([4, 6, 8].includes(Number(p.count))) state.modePrefs.personal.count = Number(p.count);
            if ([4, 6, 8].includes(Number(p.team_count))) state.modePrefs.team.count = Number(p.team_count);
            if (typeof p.exclude_interactive === 'boolean') state.modePrefs.personal.excludeInteractive = p.exclude_interactive;
            if (typeof p.min_contest_id === 'number') state.modePrefs.personal.recentOnly = p.min_contest_id >= 1200;
            if (typeof p.hide_tags === 'boolean') state.showSpoilers = !p.hide_tags;
            if (Array.isArray(p.tags)) state.modePrefs.personal.tags = p.tags.join(', ');
            saveSettings(true);
        }

        state.workspaceUpdatedAt = serverTs || Date.now();
        writePersist(STORAGE_KEY_WORKSPACE_TS, String(state.workspaceUpdatedAt));
        return true;
    }

    async function ensureCloudToken() {
        const res = await requestCloudApi('POST', '/api/v1/auth/init', {
            cf_handle: getActivePersonalHandle(),
            device_label: 'tampermonkey'
        }, Boolean(state.cloudToken));
        if (res.ok && res.data && res.data.token) {
            state.cloudToken = res.data.token;
            state.verifiedHandle = res.data.verified_handle || '';
            state.isVerified = Boolean(res.data.is_verified);
            writePersist(STORAGE_KEY_CLOUD_TOKEN, state.cloudToken);
            writePersist(STORAGE_KEY_CLOUD_VERIFIED, state.isVerified ? '1' : '0');
            return state.cloudToken;
        }
        return state.cloudToken;
    }

    async function syncCloudUserData(forcePull = true) {
        const now = Date.now();
        if (!forcePull && now - state.lastCloudSyncMs < 2800) return;
        state.lastCloudSyncMs = now;

        const latestPersistedTok = readPersist(STORAGE_KEY_CLOUD_TOKEN, '').trim();
        if (latestPersistedTok && latestPersistedTok !== state.cloudToken) {
            state.cloudToken = latestPersistedTok;
            state.workspaceUpdatedAt = 0;
            state.tokenInputDirty = false;
        }

        const token = state.cloudToken || await ensureCloudToken();
        if (!token) return;
        const [meRes, bmRes, skipRes, wsRes] = await Promise.all([
            requestCloudApi('GET', '/api/v1/auth/me'),
            requestCloudApi('GET', '/api/v1/bookmarks'),
            requestCloudApi('GET', '/api/v1/skips'),
            requestCloudApi('GET', '/api/v1/workspace')
        ]);
        if (meRes.status === 401 && state.cloudToken) {
            state.cloudToken = '';
            state.apiKey = '';
            state.verifiedHandle = '';
            state.isVerified = false;
            writePersist(STORAGE_KEY_CLOUD_TOKEN, '');
            writePersist(STORAGE_KEY_CLOUD_VERIFIED, '0');
            renderAll();
            return;
        }
        if (meRes.ok && meRes.data) {
            state.verifiedHandle = meRes.data.verified_handle || '';
            state.isVerified = Boolean(meRes.data.is_verified);
            state.apiKey = meRes.data.api_key || '';
            writePersist(STORAGE_KEY_CLOUD_VERIFIED, state.isVerified ? '1' : '0');
        }
        if (bmRes.ok && bmRes.data && Array.isArray(bmRes.data.bookmarks)) {
            state.bookmarks = bmRes.data.bookmarks;
            saveBookmarksLocal();
        }
        if (skipRes.ok && skipRes.data && Array.isArray(skipRes.data.problem_ids)) {
            const merged = Array.from(new Set([...state.skippedIds, ...skipRes.data.problem_ids]));
            state.skippedIds = merged;
            saveSkippedIds();
        }
        if (wsRes.ok && wsRes.data) {
            const serverTs = Number(wsRes.data.updated_at_ms) || 0;
            if (wsRes.data.workspace && serverTs > 0) {
                applyPluginCloudWorkspace(wsRes.data.workspace, serverTs);
            } else {
                const p = getActiveCache('personal');
                const t = getActiveCache('team');
                if ((p && p.data && p.data.feedList && p.data.feedList.length) || (t && t.data && t.data.feedList && t.data.feedList.length) || state.teamMembers.length) {
                    pushPluginWorkspaceToCloud();
                }
            }
        }
        renderAll();
    }

    async function startCfCeChallengeInPlugin(rawHandle) {
        const handle = String(rawHandle || getActivePersonalHandle() || '').trim();
        if (!handle) {
            showToast('请先登录 Codeforces 或输入 CF 用户名', 'error');
            return;
        }
        const res = await requestCloudApi('POST', '/api/v1/auth/cf/challenge', { handle }, false);
        if (!res.ok || !res.data || !res.data.challenge_id) {
            showToast(res.error || '发起 CF CE 认证失败', 'error');
            return;
        }
        state.ceChallenge = res.data;
        renderCeAuthBox();
        showToast(`已生成 ${res.data.problem_id} 验证题，请提交一发 CE 后点“立即验证”`, 'info');
    }

    async function verifyCfCeChallengeInPlugin() {
        if (!state.ceChallenge || !state.ceChallenge.challenge_id) return;
        const res = await requestCloudApi('POST', '/api/v1/auth/cf/verify', {
            challenge_id: state.ceChallenge.challenge_id,
            device_label: 'tampermonkey',
            session_mode: 'long',
            ttl_days: 0,
            remember_device: false
        }, Boolean(state.cloudToken));
        if (!res.ok || !res.data || !res.data.ok) {
            showToast(res.error || '暂未检测到新的 CE 提交，请稍等 3 秒重试', 'error');
            return;
        }
        state.cloudToken = res.data.token;
        state.apiKey = res.data.api_key || '';
        state.verifiedHandle = res.data.verified_handle || '';
        state.isVerified = true;
        state.ceChallenge = null;
        state.workspaceUpdatedAt = 0;
        writePersist(STORAGE_KEY_CLOUD_TOKEN, state.cloudToken);
        writePersist(STORAGE_KEY_CLOUD_VERIFIED, '1');
        await syncCloudUserData(true);
        renderCeAuthBox();
        const mergedTip = res.data.merged_from_anon ? '（已自动合并本地临时补题本）' : '';
        showToast(`✓ 已认证 CF 账号 ${state.verifiedHandle}，与独立网页版补题本实时互通${mergedTip}`, 'success');
    }

    function renderCeAuthBox() {
        if (!workspaceEl) return;
        const box = workspaceEl.querySelector('#cfrecCeAuthBox');
        const bmAuthHint = workspaceEl.querySelector('#cfrecBmAuthStatus');
        if (bmAuthHint) {
            if (state.isVerified && state.verifiedHandle) {
                bmAuthHint.innerHTML = `<span style="color:#059669;font-weight:700;">✓ 已认证 ${escapeHtml(state.verifiedHandle)} · 与网页版互通</span>`;
            } else {
                bmAuthHint.innerHTML = `<button type="button" id="cfrecOpenCeFromBm" class="cfrec-add-btn" style="padding:3px 10px;font-size:11.5px;">CF 交 CE 绑定账号（防丢失/网页互通）</button>`;
                const btn = bmAuthHint.querySelector('#cfrecOpenCeFromBm');
                if (btn) {
                    btn.addEventListener('click', () => {
                        state.settingsOpen = true;
                        workspaceEl.querySelector('#cfrecSettingsBtn').classList.add('active');
                        workspaceEl.querySelector('#cfrecSettingsDrawer').classList.add('open');
                        renderCeAuthBox();
                    });
                }
            }
        }
        if (!box) return;
        const defaultHandle = getActivePersonalHandle() || state.verifiedHandle || '';
        if (state.ceChallenge) {
            const ch = state.ceChallenge;
            box.innerHTML = `
                <div style="display:flex;flex-direction:column;gap:8px;width:100%;padding:10px 12px;border-radius:9px;background:#eff6ff;border:1px solid #bfdbfe;">
                    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                        <span><strong>CF CE 认证中（${escapeHtml(ch.handle)}）</strong> · 请在 5 分钟内向 <a href="${escapeHtml(ch.submit_url)}" target="_blank" rel="noopener" style="font-weight:700;color:#1d4ed8;">${escapeHtml(ch.problem_id)} ${escapeHtml(ch.problem_name)}</a> 提交一发 Compilation Error：</span>
                        <button type="button" id="cfrecCancelCeBtn" class="cfrec-ghost-btn" style="padding:3px 8px;font-size:11px;">取消</button>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <code style="background:#0f172a;color:#e2e8f0;padding:4px 8px;border-radius:6px;font-size:11.5px;">${escapeHtml(ch.ce_snippet.replace(/\n/g, ' '))}</code>
                        <button type="button" id="cfrecCopyCeBtn" class="cfrec-ghost-btn" style="padding:4px 9px;font-size:11.5px;">${ICONS.copy} 复制 CE 代码</button>
                        <a href="${escapeHtml(ch.submit_url)}" target="_blank" rel="noopener" class="cfrec-ghost-btn" style="padding:4px 9px;font-size:11.5px;">打开提交页 ↗</a>
                        <button type="button" id="cfrecVerifyCeBtn" class="cfrec-add-btn" style="padding:5px 12px;font-size:12px;">我已提交，立即验证</button>
                    </div>
                </div>
            `;
            box.querySelector('#cfrecCopyCeBtn').addEventListener('click', () => {
                try { navigator.clipboard.writeText(ch.ce_snippet); } catch (_) {}
                showToast('已复制 CE 验证代码', 'success');
            });
            box.querySelector('#cfrecVerifyCeBtn').addEventListener('click', verifyCfCeChallengeInPlugin);
            box.querySelector('#cfrecCancelCeBtn').addEventListener('click', () => {
                state.ceChallenge = null;
                renderCeAuthBox();
            });
            return;
        }
        if (state.isVerified && state.verifiedHandle) {
            box.innerHTML = `
                <span style="color:#059669;font-weight:700;">✓ 已通过 CF 归属认证：${escapeHtml(state.verifiedHandle)}</span>
                <a href="${escapeHtml(getBackendUrl())}/" target="_blank" rel="noopener" class="cfrec-ghost-btn" style="padding:4px 9px;font-size:11.5px;">打开独立网页版 ↗</a>
                <button type="button" id="cfrecSwitchCeBtn" class="cfrec-ghost-btn" style="padding:4px 9px;font-size:11.5px;">切换 / 重新认证 CF 账号</button>
            `;
            box.querySelector('#cfrecSwitchCeBtn').addEventListener('click', () => {
                state.isVerified = false;
                renderCeAuthBox();
            });
            return;
        }
        box.innerHTML = `
            <span><strong>CF 无密码归属认证</strong>（与独立网页版互通，丢密钥也能找回）：</span>
            <input id="cfrecCeHandleInput" type="text" value="${escapeHtml(defaultHandle)}" placeholder="输入 CF Handle" style="max-width:170px;" />
            <button type="button" id="cfrecStartCeBtn" class="cfrec-add-btn" style="padding:5px 12px;font-size:12px;">交一发 CE 绑定账号</button>
            <a href="${escapeHtml(getBackendUrl())}/" target="_blank" rel="noopener" class="cfrec-ghost-btn" style="padding:4px 9px;font-size:11.5px;">打开独立网页版 ↗</a>
        `;
        const hInput = box.querySelector('#cfrecCeHandleInput');
        box.querySelector('#cfrecStartCeBtn').addEventListener('click', () => startCfCeChallengeInPlugin(hInput.value));
    }

    async function toggleBookmarkProblem(problem) {
        const pid = String(problem && problem.id ? problem.id : '').trim();
        if (!pid) return;
        await ensureCloudToken();

        if (isBookmarked(pid)) {
            state.bookmarks = state.bookmarks.filter((b) => String(b.id) !== pid);
            saveBookmarksLocal();
            renderAll();
            const res = await requestCloudApi('DELETE', `/api/v1/bookmarks/${encodeURIComponent(pid)}`);
            showToast(res.ok ? `已从云端补题本移出 ${pid}` : `本地已移出 ${pid}`, 'info');
            return;
        }

        const entry = {
            id: pid,
            title: String(problem.title || ''),
            url: String(problem.url || ''),
            rating: Number(problem.rating) || 0,
            solved: Number(problem.solved) || 0,
            tag: Array.isArray(problem.tag) ? problem.tag : [],
            note: '',
            updated_at: Date.now()
        };
        state.bookmarks = [entry, ...state.bookmarks];
        saveBookmarksLocal();
        renderAll();

        const res = await requestCloudApi('POST', '/api/v1/bookmarks', {
            problem_id: pid,
            title: entry.title,
            url: entry.url,
            rating: entry.rating,
            solved: entry.solved,
            tags: entry.tag,
            note: ''
        });
        reportPluginExperimentEvent('bookmark', pid);
        showToast(res.ok ? `★ 已云端收藏 ${pid} 到补题本` : `已本地收藏 ${pid}（云端稍后同步）`, 'success');
    }

    let lastPluginRecMeta = { request_id: '', experiment_id: 'rec_v3_gbdt_dyn_irt', bucket: 'B' };
    let lastPluginAttributedTs = 0;

    function reportPluginExperimentImpressions(meta, username, items) {
        if (!meta || !meta.request_id || !Array.isArray(items) || !items.length) return;
        requestCloudApi('POST', '/api/v1/experiments/impressions', {
            request_id: meta.request_id,
            experiment_id: meta.experiment_id || 'rec_v3_gbdt_dyn_irt',
            bucket: meta.bucket || 'B',
            cf_handle: username || getActivePersonalHandle() || '',
            items: items.slice(0, 20).map((it) => ({
                id: String(it.id || ''),
                rating: Number(it.rating) || 0,
                solve_prob: Number(it.solve_prob) || 0.5,
            })),
        }, Boolean(getCloudToken())).catch(() => {});
    }

    function reportPluginExperimentEvent(eventType, problemId) {
        if (!problemId) return;
        requestCloudApi('POST', '/api/v1/experiments/event', {
            event_type: eventType,
            problem_id: String(problemId),
            request_id: (lastPluginRecMeta && lastPluginRecMeta.request_id) || '',
            cf_handle: getActivePersonalHandle() || '',
        }, Boolean(getCloudToken())).catch(() => {});
    }

    function maybePluginAttributeDelayedAc(handle, solvedTimestamps) {
        const clean = String(handle || '').trim();
        if (!clean || !solvedTimestamps || !Object.keys(solvedTimestamps).length) return;
        const now = Date.now();
        if (now - lastPluginAttributedTs < 10 * 60 * 1000) return;
        lastPluginAttributedTs = now;
        requestCloudApi('POST', '/api/v1/experiments/attribute', {
            cf_handle: clean,
            solved_timestamps: solvedTimestamps,
        }, Boolean(getCloudToken())).catch(() => {});
    }

    function formatMistakeBadge(dominantErr) {
        if (dominantErr === 'tle') return '<span style="display:inline-block;padding:1px 6px;border-radius:999px;font-size:10px;font-weight:700;background:#fef3c7;color:#b45309;margin-left:5px;" title="该专题主要失分为 TLE/MLE：建议关注算法复杂度与常数优化">⏱ 易卡常 TLE</span>';
        if (dominantErr === 'early_wa') return '<span style="display:inline-block;padding:1px 6px;border-radius:999px;font-size:10px;font-weight:700;background:#fee2e2;color:#b91c1c;margin-left:5px;" title="该专题主要在前 3 个测点 WA/RE：建议着重检查边界、特判与初始化">⚠️ 边界 Early WA</span>';
        if (dominantErr === 'late_wa') return '<span style="display:inline-block;padding:1px 6px;border-radius:999px;font-size:10px;font-weight:700;background:#ede9fe;color:#6d28d9;margin-left:5px;" title="该专题常在深层测点 WA：建议加强对拍与贪心/结论反例构造">🔍 反例 Late WA</span>';
        return '';
    }

    function extractCurrentProblemMeta(pid) {
        let title = pid;
        const titleEl = document.querySelector('.problem-statement .header .title');
        if (titleEl && titleEl.textContent) {
            title = titleEl.textContent.replace(/^[A-Z0-9]+\.\s*/i, '').trim() || pid;
        }
        let rating = 0;
        const ratingEl = document.querySelector('span[title="Difficulty"]');
        if (ratingEl && ratingEl.textContent) {
            const m = ratingEl.textContent.match(/\d+/);
            if (m) rating = parseInt(m[0], 10) || 0;
        }
        const tags = Array.from(document.querySelectorAll('.tag-box'))
            .map((el) => (el.textContent || '').trim())
            .filter((t) => t && !/^\*\d+$/.test(t));
        return {
            id: pid,
            title,
            url: window.location.href.split('#')[0],
            rating,
            solved: 0,
            tag: tags,
        };
    }

    async function saveBookmarkNote(pid, noteText) {
        const target = state.bookmarks.find((b) => String(b.id) === String(pid));
        if (!target) return;
        const cleanNote = String(noteText || '').trim();
        if (target.note === cleanNote) return;
        target.note = cleanNote;
        target.updated_at = Date.now();
        saveBookmarksLocal();
        await ensureCloudToken();
        const res = await requestCloudApi('POST', '/api/v1/bookmarks', {
            problem_id: String(target.id),
            title: target.title || '',
            url: target.url || '',
            rating: Number(target.rating) || 0,
            solved: Number(target.solved) || 0,
            tags: Array.isArray(target.tag) ? target.tag : [],
            note: cleanNote
        });
        if (res.ok) {
            showToast(`已云端保存 ${pid} 笔记`, 'success');
        }
    }

    async function createTeamContestRoom() {
        const teamCache = getActiveCache('team');
        const problems = (teamCache && teamCache.data && Array.isArray(teamCache.data.feedList))
            ? teamCache.data.feedList
            : [];
        if (problems.length === 0) {
            showToast('请先点击“生成团队题单”，再创建模拟赛房间', 'error');
            return;
        }
        const roster = getActiveTeamRoster();
        const res = await requestCloudApi('POST', '/api/v1/rooms', {
            title: '团队模拟赛',
            duration_min: 120,
            members: roster.map((m) => ({
                handle: m.handle,
                rating: Number(m.rating) || 0,
                maxRating: Number(m.maxRating) || 0,
                rank: String(m.rank || ''),
                avatar: String(m.avatar || '')
            })),
            problems,
            start_now: false
        }, false);

        if (!res.ok || !res.data || !res.data.code) {
            showToast(res.error || '创建房间失败', 'error');
            return;
        }
        state.activeRoom = res.data;
        state.roomStandings = {};
        saveActiveRoomLocal();
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(res.data.code);
            }
        } catch (_) {}
        showToast(`模拟赛房间 ${res.data.code} 已创建（已复制 6 位房间码）`, 'success');
        startRoomTimers();
        refreshRoomStandings(true);
        renderAll();
    }

    async function joinTeamContestRoom(rawCode) {
        const code = String(rawCode || '').trim().toUpperCase();
        if (!code) {
            showToast('请输入 6 位模拟赛房间码', 'error');
            return;
        }
        const res = await requestCloudApi('GET', `/api/v1/rooms/${encodeURIComponent(code)}`, null, false);
        if (!res.ok || !res.data || !res.data.code) {
            showToast(res.error || `未找到房间 ${code}`, 'error');
            return;
        }
        const room = res.data;
        state.activeRoom = room;
        state.roomStandings = {};
        saveActiveRoomLocal();

        const loggedInLow = getLoggedInUsername().toLowerCase();
        const roomMembers = Array.isArray(room.members) ? room.members : [];
        if (roomMembers.length > 0) {
            state.teamMembers = roomMembers
                .filter((m) => m && m.handle && m.handle.toLowerCase() !== loggedInLow)
                .map((m) => ({
                    handle: m.handle,
                    rating: Number(m.rating) || 0,
                    maxRating: Number(m.maxRating) || 0,
                    rank: String(m.rank || ''),
                    maxRank: String(m.rank || ''),
                    avatar: normalizeAvatarUrl(m.avatar),
                    organization: '',
                    country: '',
                    city: '',
                    contribution: 0,
                    friendOfCount: 0,
                    fetchedAt: 0
                }));
            saveTeamProfiles();
        }
        saveModeCache('team', { feedList: room.problems || [], rating: 0 }, 0, 'team');
        state.mode = 'team';
        saveSettings();
        showToast(`已加入模拟赛房间 ${room.code}（${(room.problems || []).length} 题）`, 'success');
        startRoomTimers();
        refreshRoomStandings(true);
        renderAll();
    }

    async function startActiveRoomCountdown() {
        if (!state.activeRoom || !state.activeRoom.code) return;
        const res = await requestCloudApi('POST', `/api/v1/rooms/${encodeURIComponent(state.activeRoom.code)}/start`, {
            duration_min: state.activeRoom.duration_min || 120
        }, false);
        if (res.ok && res.data) {
            state.activeRoom = res.data;
            saveActiveRoomLocal();
            showToast(`房间 ${state.activeRoom.code} 2 小时模拟赛计时开始！`, 'success');
            startRoomTimers();
            renderTeamRoster();
        } else {
            showToast(res.error || '启动计时失败', 'error');
        }
    }

    function leaveActiveRoom() {
        state.activeRoom = null;
        state.roomStandings = {};
        saveActiveRoomLocal();
        stopRoomTimers();
        showToast('已退出当前模拟赛房间', 'info');
        renderAll();
    }

    function formatCountdownText(room) {
        if (!room || !room.started_at) return '未开始计时';
        const endMs = Number(room.started_at) + (Number(room.duration_min) || 120) * 60 * 1000;
        const remainSec = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
        if (remainSec === 0) return '已结束 00:00:00';
        const h = String(Math.floor(remainSec / 3600)).padStart(2, '0');
        const m = String(Math.floor((remainSec % 3600) / 60)).padStart(2, '0');
        const s = String(remainSec % 60).padStart(2, '0');
        return `${h}:${m}:${s}`;
    }

    function stopRoomTimers() {
        if (roomCountdownTimer) { clearInterval(roomCountdownTimer); roomCountdownTimer = null; }
        if (roomPollTimer) { clearInterval(roomPollTimer); roomPollTimer = null; }
    }

    function startRoomTimers() {
        stopRoomTimers();
        if (!state.activeRoom) return;
        roomCountdownTimer = setInterval(() => {
            if (!state.activeRoom || !workspaceEl) return;
            const timerEl = workspaceEl.querySelector('#cfrecRoomTimerText');
            if (timerEl) timerEl.textContent = formatCountdownText(state.activeRoom);
        }, 1000);
        roomPollTimer = setInterval(() => {
            if (document.visibilityState === 'visible' && state.activeRoom && state.mode === 'team') {
                refreshRoomStandings(true);
            }
        }, 60 * 1000);
    }

    function fetchRecentSubmissionsForHandle(handle) {
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=50`,
                timeout: 10000,
                onload: function (response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        if (data.status === 'OK' && Array.isArray(data.result)) {
                            resolve(data.result);
                            return;
                        }
                    } catch (_) {}
                    resolve([]);
                },
                onerror: function () { resolve([]); },
                ontimeout: function () { resolve([]); }
            });
        });
    }

    async function refreshRoomStandings(silent = false) {
        if (!state.activeRoom || !Array.isArray(state.activeRoom.problems)) return;
        const members = (state.activeRoom.members && state.activeRoom.members.length > 0)
            ? state.activeRoom.members
            : getActiveTeamRoster();
        if (members.length === 0) return;

        state.roomStandingsLoading = true;
        renderTeamRoster();

        const targetIds = new Set(state.activeRoom.problems.map((p) => String(p.id)));
        const standings = {};
        const results = await Promise.all(members.slice(0, 6).map(async (m) => ({
            member: m,
            subs: await fetchRecentSubmissionsForHandle(m.handle)
        })));

        for (const { member, subs } of results) {
            const earliestByPid = new Map();
            for (const sub of subs) {
                if (sub.verdict !== 'OK' || !sub.problem) continue;
                const pid = `${sub.problem.contestId}${sub.problem.index}`;
                if (!targetIds.has(pid)) continue;
                const ts = Number(sub.creationTimeSeconds) || 0;
                if (!earliestByPid.has(pid) || ts < earliestByPid.get(pid)) {
                    earliestByPid.set(pid, ts);
                }
            }
            for (const [pid, ts] of earliestByPid.entries()) {
                if (!standings[pid]) standings[pid] = { firstBlood: null, solvers: [] };
                const solverObj = {
                    handle: member.handle,
                    avatar: normalizeAvatarUrl(member.avatar),
                    ts
                };
                standings[pid].solvers.push(solverObj);
                if (!standings[pid].firstBlood || ts < standings[pid].firstBlood.ts) {
                    standings[pid].firstBlood = solverObj;
                }
            }
        }

        state.roomStandings = standings;
        state.roomStandingsLoading = false;
        renderTeamRoster();
        renderWorkspaceList();
        if (!silent) {
            const solvedCnt = Object.keys(standings).length;
            showToast(`战况已刷新：全队已 AC ${solvedCnt} / ${state.activeRoom.problems.length} 题`, 'success');
        }
    }

    function saveSkippedIds() {
        try {
            localStorage.setItem(STORAGE_KEY_SKIPPED_IDS, JSON.stringify(state.skippedIds));
        } catch (_) {}
    }

    function recordRecentShown(mode, feedList) {
        const key = normalizeMode(mode);
        const cur = state.recentShownByMode[key] || [];
        const merged = [...cur];
        for (const p of feedList || []) {
            const pid = String(p && p.id ? p.id : '').trim();
            if (!pid) continue;
            const idx = merged.indexOf(pid);
            if (idx >= 0) merged.splice(idx, 1);
            merged.push(pid);
        }
        state.recentShownByMode[key] = merged.slice(-MAX_RECENT_SHOWN_PER_MODE);
        try {
            localStorage.setItem(STORAGE_KEY_RECENT_SHOWN, JSON.stringify(state.recentShownByMode));
        } catch (_) {}
    }

    function saveTeamProfiles(skipCloudPush = false) {
        state.handles = state.teamMembers.map((m) => m.handle).join(',');
        try {
            localStorage.setItem(STORAGE_KEY_TEAM_PROFILES, JSON.stringify(state.teamMembers));
        } catch (_) {}
        if (!skipCloudPush) markPluginWorkspaceDirty();
    }

    function saveSettings(skipCloudPush = false) {
        try {
            localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify({
                mode: state.mode,
                modePrefs: state.modePrefs,
                handles: state.teamMembers.map((m) => m.handle).join(','),
                includeSelfInTeam: state.includeSelfInTeam,
                teamRating: state.teamRating,
                guestTarget: state.guestTarget,
                showSpoilers: state.showSpoilers
            }));
        } catch (_) {}
        if (!skipCloudPush) markPluginWorkspaceDirty();
    }

    function getLoggedInUsername() {
        // 严格限定在顶部导航栏内查找，并且必须存在登出链接，防止未登录时误抓首页/侧边栏其他大佬的 /profile/ 链接
        const header = document.querySelector('#header .lang-chooser') || document.querySelector('#header');
        if (!header) return '';
        const logoutLink = header.querySelector('a[href$="/logout"]');
        if (!logoutLink) return '';
        const container = logoutLink.parentElement || header;
        const profileLink = container.querySelector('a[href^="/profile/"]') || header.querySelector('a[href^="/profile/"]');
        if (!profileLink) return '';
        const href = profileLink.getAttribute('href') || '';
        const match = href.match(/^\/profile\/([^/?#]+)/);
        if (match && match[1]) {
            try {
                return decodeURIComponent(match[1]).trim();
            } catch (_) {
                return match[1].trim();
            }
        }
        return profileLink.textContent.trim();
    }

    function parseGuestTarget(rawVal) {
        const val = String(rawVal || '').trim();
        if (!val) {
            return { username: '', manualRating: DEFAULT_GUEST_RATING };
        }
        if (/^\d{3,4}$/.test(val)) {
            const r = Math.min(3500, Math.max(800, Number(val)));
            return { username: '', manualRating: r };
        }
        return { username: val, manualRating: null };
    }

    function getPersonalIdentityKey() {
        const loggedIn = getLoggedInUsername();
        if (loggedIn) {
            return `user:${loggedIn.toLowerCase()}`;
        }
        const guestVal = state.guestTarget.trim();
        return guestVal ? `guest:${guestVal.toLowerCase()}` : 'guest:default';
    }

    function isValidCacheEntry(entry, mode) {
        if (!entry || !entry.data || !Array.isArray(entry.data.feedList) || entry.data.feedList.length === 0) {
            return false;
        }
        if ((mode === 'personal' || mode === 'upsolve') && entry.identityKey && entry.identityKey !== getPersonalIdentityKey()) {
            return false;
        }
        return true;
    }

    function loadAllCaches() {
        cachedByMode.personal = null;
        cachedByMode.upsolve = null;
        cachedByMode.team = null;
        try {
            const raw = localStorage.getItem(STORAGE_KEY_LAST_DATA);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                if (isValidCacheEntry(parsed.personal, 'personal')) cachedByMode.personal = parsed.personal;
                if (isValidCacheEntry(parsed.upsolve, 'upsolve')) cachedByMode.upsolve = parsed.upsolve;
                if (isValidCacheEntry(parsed.team, 'team')) cachedByMode.team = parsed.team;
            }
        } catch (_) {}
    }

    function getActiveCache(mode = state.mode) {
        const key = normalizeMode(mode);
        const entry = cachedByMode[key];
        return isValidCacheEntry(entry, key) ? entry : null;
    }

    function saveModeCache(mode, data, rating, identityKey, skipCloudPush = false) {
        const key = normalizeMode(mode);
        cachedByMode[key] = {
            data,
            rating,
            identityKey: identityKey || (key === 'team' ? 'team' : getPersonalIdentityKey()),
            updatedAt: Date.now()
        };
        revealedByMode[key].clear();
        try {
            localStorage.setItem(STORAGE_KEY_LAST_DATA, JSON.stringify({
                personal: cachedByMode.personal,
                upsolve: cachedByMode.upsolve,
                team: cachedByMode.team
            }));
        } catch (_) {}
        if (!skipCloudPush) markPluginWorkspaceDirty();
    }

    function formatTime(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function formatSolvedCount(n) {
        const num = Number(n) || 0;
        if (num >= 10000) return `${(num / 1000).toFixed(1)}k`;
        return num.toLocaleString();
    }

    function getRatingTheme(rating) {
        const r = Number(rating) || 0;
        if (r >= 3000) return { fg: '#dc2626', bg: '#fee2e2', label: 'LGM', isLgm: true };
        if (r >= 2400) return { fg: '#dc2626', bg: '#fee2e2', label: 'GM', isLgm: false };
        if (r >= 2100) return { fg: '#c2410c', bg: '#ffedd5', label: 'M', isLgm: false };
        if (r >= 1900) return { fg: '#7e22ce', bg: '#f3e8ff', label: 'CM', isLgm: false };
        if (r >= 1600) return { fg: '#1d4ed8', bg: '#dbeafe', label: 'Exp', isLgm: false };
        if (r >= 1400) return { fg: '#0f766e', bg: '#ccfbf1', label: 'Spec', isLgm: false };
        if (r >= 1200) return { fg: '#15803d', bg: '#dcfce7', label: 'Pupil', isLgm: false };
        return { fg: '#64748b', bg: '#f1f5f9', label: 'Newbie', isLgm: false };
    }

    function normalizeAvatarUrl(url) {
        const u = String(url || '').trim();
        if (!u) return 'https://userpic.codeforces.org/no-avatar.jpg';
        if (u.startsWith('//')) return `https:${u}`;
        return u;
    }

    function normalizeUserProfile(u) {
        if (!u || !u.handle) return null;
        const rating = Number(u.rating);
        const maxRating = Number(u.maxRating);
        return {
            handle: String(u.handle),
            rating: Number.isFinite(rating) && rating > 0 ? Math.round(rating) : 0,
            maxRating: Number.isFinite(maxRating) && maxRating > 0 ? Math.round(maxRating) : 0,
            rank: String(u.rank || 'unrated'),
            maxRank: String(u.maxRank || u.rank || 'unrated'),
            avatar: normalizeAvatarUrl(u.avatar || u.titlePhoto),
            organization: String(u.organization || '').trim(),
            country: String(u.country || '').trim(),
            city: String(u.city || '').trim(),
            contribution: Number.isFinite(Number(u.contribution)) ? Number(u.contribution) : 0,
            friendOfCount: Number.isFinite(Number(u.friendOfCount)) ? Number(u.friendOfCount) : 0,
            fetchedAt: Date.now()
        };
    }

    function formatHandleHtml(handle, rating, rank) {
        const h = String(handle || '');
        const isLgm = Number(rating) >= 3000 || String(rank || '').toLowerCase() === 'legendary grandmaster';
        const theme = getRatingTheme(rating);
        if (isLgm && h.length > 1) {
            return `<span style="color:#0f172a;">${escapeHtml(h[0])}</span><span style="color:#dc2626;">${escapeHtml(h.slice(1))}</span>`;
        }
        return `<span style="color:${rating > 0 ? theme.fg : '#334155'};">${escapeHtml(h)}</span>`;
    }

    function getActiveTeamRoster() {
        const loggedIn = getLoggedInUsername();
        const roster = [];
        const seen = new Set();

        if (loggedIn && state.includeSelfInTeam) {
            const selfEntry = state.selfProfile && state.selfProfile.handle.toLowerCase() === loggedIn.toLowerCase()
                ? state.selfProfile
                : {
                    handle: loggedIn,
                    rating: state.resolvedRating || 0,
                    maxRating: 0,
                    rank: state.resolvedRating ? '' : 'unrated',
                    maxRank: '',
                    avatar: 'https://userpic.codeforces.org/no-avatar.jpg',
                    organization: '',
                    country: '',
                    city: '',
                    contribution: 0,
                    friendOfCount: 0,
                    fetchedAt: 0
                };
            roster.push({ ...selfEntry, isSelf: true });
            seen.add(loggedIn.toLowerCase());
        }

        for (const m of state.teamMembers) {
            const low = m.handle.toLowerCase();
            if (!seen.has(low)) {
                seen.add(low);
                roster.push({ ...m, isSelf: false });
            }
        }
        return roster;
    }

    function getProbColor(prob) {
        if (prob >= 0.65) return '#10b981';
        if (prob >= 0.40) return '#2563eb';
        return '#f59e0b';
    }

    function sanitizeReasonForSpoilerFree(reason) {
        if (!reason) return '';
        const parts = String(reason).split(' | ').map((part) => {
            if (part.includes('估算能力')) {
                const m = part.match(/匹配\s*\d+%\s*攻克率/);
                return m ? `薄弱项${m[0]}` : '薄弱项能力匹配';
            }
            if (part.includes('前置基础巩固')) {
                return '前置基础巩固';
            }
            return part;
        });
        return parts.join(' | ');
    }

    function getSelectedTagList(mode = state.mode) {
        const prefs = getModePrefs(mode);
        return (prefs.tags || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
    }

    function showToast(message, type = 'info') {
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.className = 'cfrec-toast';
            document.body.appendChild(toastEl);
        }
        if (toastTimer) clearTimeout(toastTimer);
        toastEl.textContent = message;
        toastEl.className = `cfrec-toast ${type} show`;
        toastTimer = setTimeout(() => {
            toastEl.classList.remove('show');
        }, 3200);
    }

    // ==================== Codeforces API ====================
    function fetchUserInfoBatch(handles) {
        const clean = (handles || []).map((h) => String(h || '').trim()).filter(Boolean);
        if (clean.length === 0) return Promise.resolve(null);
        const query = clean.map((h) => encodeURIComponent(h)).join(';');
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://codeforces.com/api/user.info?handles=${query}`,
                timeout: 10000,
                onload: function (response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        if (data.status === 'OK' && Array.isArray(data.result)) {
                            resolve(data.result);
                            return;
                        }
                    } catch (_) {}
                    resolve(null);
                },
                onerror: function () { resolve(null); },
                ontimeout: function () { resolve(null); }
            });
        });
    }

    async function fetchHandlesRatingMap(handles, fallbackRating = DEFAULT_GUEST_RATING) {
        const deduped = [];
        const seenLower = new Set();
        for (const raw of handles || []) {
            const h = String(raw || '').trim();
            if (!h) continue;
            const low = h.toLowerCase();
            if (!seenLower.has(low)) {
                seenLower.add(low);
                deduped.push(h);
            }
        }
        const ratingMap = {};
        if (deduped.length === 0) return ratingMap;

        let users = await fetchUserInfoBatch(deduped);
        if (!users && deduped.length > 1) {
            const perUser = await Promise.all(deduped.map((h) => fetchUserInfoBatch([h])));
            users = perUser.filter(Boolean).flat();
        }

        const lowerToRating = new Map();
        if (Array.isArray(users)) {
            for (const u of users) {
                if (u && u.handle) {
                    const r = Number(u.rating);
                    if (Number.isFinite(r) && r > 0) {
                        lowerToRating.set(String(u.handle).toLowerCase(), Math.round(r));
                    }
                }
            }
        }
        for (const h of deduped) {
            ratingMap[h] = lowerToRating.get(h.toLowerCase()) || fallbackRating;
        }
        return ratingMap;
    }

    async function fetchSingleUserRating(username, fallbackRating = DEFAULT_GUEST_RATING) {
        if (!username) return fallbackRating;
        const map = await fetchHandlesRatingMap([username], fallbackRating);
        return map[username] || fallbackRating;
    }

    async function fetchVerifiedProfiles(handles) {
        const deduped = [];
        const seenLower = new Set();
        for (const raw of handles || []) {
            const h = String(raw || '').trim();
            if (!h) continue;
            const low = h.toLowerCase();
            if (!seenLower.has(low)) {
                seenLower.add(low);
                deduped.push(h);
            }
        }
        if (deduped.length === 0) return { found: [], notFound: [] };

        let rawUsers = await fetchUserInfoBatch(deduped);
        if (!rawUsers && deduped.length > 1) {
            const perUser = await Promise.all(deduped.map((h) => fetchUserInfoBatch([h])));
            rawUsers = perUser.filter(Boolean).flat();
        }

        const byLower = new Map();
        if (Array.isArray(rawUsers)) {
            for (const u of rawUsers) {
                const norm = normalizeUserProfile(u);
                if (norm) byLower.set(norm.handle.toLowerCase(), norm);
            }
        }

        const found = [];
        const notFound = [];
        for (const h of deduped) {
            const prof = byLower.get(h.toLowerCase());
            if (prof) {
                found.push(prof);
            } else {
                notFound.push(h);
            }
        }
        return { found, notFound };
    }

    async function ensureSelfProfile() {
        const loggedIn = getLoggedInUsername();
        if (!loggedIn) {
            state.selfProfile = null;
            return null;
        }
        const staleMs = 10 * 60 * 1000;
        if (state.selfProfile &&
            state.selfProfile.handle.toLowerCase() === loggedIn.toLowerCase() &&
            Date.now() - (state.selfProfile.fetchedAt || 0) < staleMs) {
            return state.selfProfile;
        }
        const { found } = await fetchVerifiedProfiles([loggedIn]);
        if (found.length > 0) {
            state.selfProfile = found[0];
            if (found[0].rating > 0) {
                state.resolvedRating = found[0].rating;
            }
            renderTeamRoster();
            renderWorkspaceHeader();
            renderSidebar();
            return state.selfProfile;
        }
        return null;
    }

    async function hydrateLegacyTeamMembers() {
        // 兼容旧版本保存的逗号分隔 handles，或静默刷新过期名片
        const loggedInLower = getLoggedInUsername().toLowerCase();
        const existingLower = new Set(state.teamMembers.map((m) => m.handle.toLowerCase()));
        const legacyHandles = state.handles
            .split(/[,，\s]+/)
            .map((s) => s.trim())
            .filter((h) => h && h.toLowerCase() !== loggedInLower && !existingLower.has(h.toLowerCase()));

        if (legacyHandles.length > 0) {
            const { found } = await fetchVerifiedProfiles(legacyHandles);
            for (const prof of found) {
                if (!state.teamMembers.some((m) => m.handle.toLowerCase() === prof.handle.toLowerCase())) {
                    state.teamMembers.push(prof);
                }
            }
            saveTeamProfiles();
            saveSettings();
            renderTeamRoster();
        }

        const staleMs = 30 * 60 * 1000;
        const staleHandles = state.teamMembers
            .filter((m) => Date.now() - (m.fetchedAt || 0) > staleMs)
            .map((m) => m.handle);
        if (staleHandles.length > 0) {
            const { found } = await fetchVerifiedProfiles(staleHandles);
            const map = new Map(found.map((p) => [p.handle.toLowerCase(), p]));
            state.teamMembers = state.teamMembers.map((m) => map.get(m.handle.toLowerCase()) || m);
            saveTeamProfiles();
            renderTeamRoster();
        }
    }

    async function addTeamMembersByInput(rawInput) {
        const tokens = String(rawInput || '')
            .split(/[,，\s;]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        if (tokens.length === 0) {
            state.teamError = '请输入要添加的 Codeforces Handle';
            renderTeamRoster();
            return;
        }

        const loggedInLower = getLoggedInUsername().toLowerCase();
        const existingLower = new Set(state.teamMembers.map((m) => m.handle.toLowerCase()));
        const toQuery = [];
        const skippedDup = [];

        for (const t of tokens) {
            const low = t.toLowerCase();
            if (low === loggedInLower) {
                if (!state.includeSelfInTeam) {
                    state.includeSelfInTeam = true;
                    saveSettings();
                    ensureSelfProfile();
                } else {
                    skippedDup.push(t);
                }
                continue;
            }
            if (existingLower.has(low)) {
                skippedDup.push(t);
                continue;
            }
            existingLower.add(low);
            toQuery.push(t);
        }

        if (toQuery.length === 0) {
            state.teamError = skippedDup.length > 0 ? `已在队伍中：${skippedDup.join(', ')}` : '';
            renderTeamRoster();
            return;
        }

        state.teamAddLoading = true;
        state.teamError = '';
        renderTeamRoster();

        const { found, notFound } = await fetchVerifiedProfiles(toQuery);
        state.teamAddLoading = false;

        for (const prof of found) {
            if (!state.teamMembers.some((m) => m.handle.toLowerCase() === prof.handle.toLowerCase())) {
                state.teamMembers.push(prof);
            }
        }
        if (found.length > 0) {
            saveTeamProfiles();
            saveSettings();
            const addInput = workspaceEl && workspaceEl.querySelector('#cfrecAddMemberInput');
            if (addInput && notFound.length === 0) {
                addInput.value = '';
            } else if (addInput && notFound.length > 0) {
                addInput.value = notFound.join(', ');
            }
            showToast(`已验证并添加 ${found.map((p) => p.handle).join(', ')}`, 'success');
        }

        if (notFound.length > 0) {
            state.teamError = `未找到 CF 用户：${notFound.join(', ')}（请检查 Handle 拼写）`;
        } else {
            state.teamError = '';
        }
        renderTeamRoster();
    }

    function removeTeamMember(handle) {
        const low = String(handle || '').toLowerCase();
        const loggedInLower = getLoggedInUsername().toLowerCase();
        if (loggedInLower && low === loggedInLower) {
            state.includeSelfInTeam = false;
            saveSettings();
            renderTeamRoster();
            return;
        }
        state.teamMembers = state.teamMembers.filter((m) => m.handle.toLowerCase() !== low);
        saveTeamProfiles();
        saveSettings();
        renderTeamRoster();
    }

    // ==================== 前端分流：由用户浏览器直连 CF API 提取轻量画像摘要 ====================
    function normalizeExactTitleJs(title) {
        return String(title || '').trim().replace(/\s+/g, ' ').toLowerCase();
    }

    function normalizeBaseTitleJs(title) {
        let s = normalizeExactTitleJs(title);
        if (!s || !s.endsWith(')')) return s;
        const lp = s.lastIndexOf('(');
        if (lp > 0) {
            const inside = s.slice(lp + 1, -1);
            if (inside.includes('version') || inside === 'easy' || inside === 'medium' ||
                inside === 'hard' || inside === 'extreme' || inside === 'simplified' ||
                inside.includes('div.') || inside.includes('part ')) {
                s = s.slice(0, lp).replace(/[\s\-:]+$/, '');
            }
        }
        return s;
    }

    function getActivePersonalHandle() {
        const loggedIn = getLoggedInUsername();
        if (loggedIn) return loggedIn;
        const parsed = parseGuestTarget(state.guestTarget);
        return parsed.username || '';
    }

    function fetchClientProfileSummary(handle, forceRefresh = false) {
        const clean = String(handle || '').trim();
        if (!clean) return Promise.resolve(null);
        const key = clean.toLowerCase();
        const cached = clientProfileCache.get(key);
        if (!forceRefresh && cached && Date.now() - cached.ts < CLIENT_PROFILE_TTL_MS) {
            return Promise.resolve(cached.profile);
        }
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://codeforces.com/api/user.status?handle=${encodeURIComponent(clean)}`,
                timeout: 15000,
                onload: function (response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        if (data.status !== 'OK' || !Array.isArray(data.result)) {
                            resolve(null);
                            return;
                        }
                        const nowSec = Math.floor(Date.now() / 1000);
                        const recentWindowSec = 30 * 24 * 3600;
                        // 与 v10.0 C++ 后端一致：90 天半衰期动态衰减 + 1A 速度质量加权 + 提交错因（TLE / Early WA / Late WA）统计
                        const halfLifeDays = 90.0;
                        const minWeight = 0.25;
                        const calcWeight = (ts) => {
                            if (!ts || ts <= 0) return 0.7;
                            const ageDays = Math.max(0, (nowSec - ts) / 86400);
                            return Math.max(minWeight, Math.exp(-Math.LN2 * ageDays / halfLifeDays));
                        };

                        const solvedIds = new Set();
                        const attemptedIds = new Set();
                        const participatedContests = new Set();
                        const solvedExactTitles = new Set();
                        const solvedBaseMax = {};
                        const solvedTimestamps = {};
                        const recentSolvedIds = [];
                        const solvedTagCounts = {};
                        const attemptedTagSets = {};
                        const failedOnlyTagSets = {};
                        const recentTagCounts = {};
                        const tagSolvedObs = {};
                        const tagFailedObs = {};
                        const probAgg = new Map();

                        for (const sub of data.result) {
                            const prob = sub && sub.problem;
                            if (!prob || !prob.contestId || !prob.index) continue;
                            const pid = `${prob.contestId}${prob.index}`;
                            const rating = Number(prob.rating) || 0;
                            const tags = Array.isArray(prob.tags) ? prob.tags : [];
                            const ctime = Number(sub.creationTimeSeconds) || 0;
                            const relSec = Number(sub.relativeTimeSeconds);
                            const ptype = sub.author && sub.author.participantType;
                            const isContestSub = ptype === 'CONTESTANT' || ptype === 'VIRTUAL' || ptype === 'OUT_OF_COMPETITION';
                            if (isContestSub) {
                                participatedContests.add(Number(prob.contestId));
                            }

                            let agg = probAgg.get(pid);
                            if (!agg) {
                                agg = {
                                    rating,
                                    name: prob.name || '',
                                    tags,
                                    solved: false,
                                    latestTs: ctime,
                                    firstAcTs: 0,
                                    inContestAc: false,
                                    bestContestRelSec: -1,
                                    waTotal: 0,
                                    tleCount: 0,
                                    earlyWaCount: 0,
                                    lateWaCount: 0,
                                    maxPassedTests: 0,
                                    nonAcTimes: []
                                };
                                probAgg.set(pid, agg);
                            } else {
                                if (rating > agg.rating) agg.rating = rating;
                                if (ctime > agg.latestTs) agg.latestTs = ctime;
                            }

                            if (sub.verdict === 'OK') {
                                if (!agg.solved) {
                                    agg.solved = true;
                                    if (recentSolvedIds.length < 15) recentSolvedIds.push(pid);
                                }
                                if (ctime > 0 && (agg.firstAcTs === 0 || ctime < agg.firstAcTs)) {
                                    agg.firstAcTs = ctime;
                                }
                                if (isContestSub) {
                                    agg.inContestAc = true;
                                    if (Number.isFinite(relSec) && relSec >= 0 && relSec < 100000000 &&
                                        (agg.bestContestRelSec < 0 || relSec < agg.bestContestRelSec)) {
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
                                if (ctime > 0 && agg.nonAcTimes.length < 20) agg.nonAcTimes.push(ctime);
                            }
                        }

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
                            for (const t of agg.tags) {
                                if (agg.tleCount > 0) tagTleCounts[t] = (tagTleCounts[t] || 0) + agg.tleCount;
                                if (agg.earlyWaCount > 0) tagEarlyWaCounts[t] = (tagEarlyWaCounts[t] || 0) + agg.earlyWaCount;
                                if (agg.lateWaCount > 0) tagLateWaCounts[t] = (tagLateWaCounts[t] || 0) + agg.lateWaCount;
                            }
                            if (!agg.solved && agg.waTotal > 0) {
                                attemptedProblemVerdicts[pid] = {
                                    attempts: agg.waTotal,
                                    max_passed_tests: agg.maxPassedTests,
                                    has_tle: agg.tleCount > 0,
                                    has_early_wa: agg.earlyWaCount > 0,
                                    has_late_wa: agg.lateWaCount > 0
                                };
                            }
                            if (agg.solved) {
                                solvedIds.add(pid);
                                if (agg.firstAcTs > 0) solvedTimestamps[pid.toUpperCase()] = agg.firstAcTs;
                                if (agg.name) {
                                    const exactT = normalizeExactTitleJs(agg.name);
                                    if (exactT) solvedExactTitles.add(exactT);
                                    const baseT = normalizeBaseTitleJs(agg.name);
                                    if (baseT && (!(baseT in solvedBaseMax) || agg.rating > solvedBaseMax[baseT])) {
                                        solvedBaseMax[baseT] = agg.rating;
                                    }
                                }
                                let waBefore = 0;
                                if (agg.firstAcTs > 0 && agg.nonAcTimes.length) {
                                    for (const ts of agg.nonAcTimes) {
                                        if (ts <= agg.firstAcTs) waBefore += 1;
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
                                const w = Math.round(Math.min(1.5, Math.max(0.15, calcWeight(refTs) * qMult)) * 1000) / 1000;
                                const isRecent = refTs > 0 && (nowSec - refTs) <= recentWindowSec;
                                for (const t of agg.tags) {
                                    solvedTagCounts[t] = (solvedTagCounts[t] || 0) + 1;
                                    if (!attemptedTagSets[t]) attemptedTagSets[t] = new Set();
                                    attemptedTagSets[t].add(pid);
                                    if (isRecent) recentTagCounts[t] = (recentTagCounts[t] || 0) + 1;
                                    if (agg.rating > 0) {
                                        if (!tagSolvedObs[t]) tagSolvedObs[t] = [];
                                        tagSolvedObs[t].push([agg.rating, w]);
                                    }
                                }
                            } else {
                                attemptedIds.add(pid);
                                const struggleMult = Math.min(1.35, 1.0 + 0.12 * Math.max(0, agg.waTotal - 1));
                                const w = Math.round(Math.min(1.45, Math.max(0.2, calcWeight(agg.latestTs) * struggleMult)) * 1000) / 1000;
                                for (const t of agg.tags) {
                                    if (!attemptedTagSets[t]) attemptedTagSets[t] = new Set();
                                    attemptedTagSets[t].add(pid);
                                    if (!failedOnlyTagSets[t]) failedOnlyTagSets[t] = new Set();
                                    failedOnlyTagSets[t].add(pid);
                                    if (agg.rating > 0) {
                                        if (!tagFailedObs[t]) tagFailedObs[t] = [];
                                        tagFailedObs[t].push([agg.rating, w]);
                                    }
                                }
                            }
                        }

                        const attemptedTagCounts = {};
                        for (const [t, s] of Object.entries(attemptedTagSets)) attemptedTagCounts[t] = s.size;
                        const failedOnlyTagCounts = {};
                        for (const [t, s] of Object.entries(failedOnlyTagSets)) failedOnlyTagCounts[t] = s.size;

                        const profile = {
                            handle: clean,
                            solved_ids: Array.from(solvedIds),
                            attempted_ids: Array.from(attemptedIds),
                            participated_contests: Array.from(participatedContests),
                            solved_exact_titles: Array.from(solvedExactTitles),
                            solved_base_title_max_rating: solvedBaseMax,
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
                            attempted_problem_verdicts: attemptedProblemVerdicts
                        };
                        clientProfileCache.set(key, { ts: Date.now(), profile });

                        // 若是当前个人账号，同步更新本地 AC / 尝试状态集合并静默触发 7 日延迟 AC 归因
                        const activeHandle = getActivePersonalHandle();
                        if (activeHandle && activeHandle.toLowerCase() === key) {
                            state.userSolvedSet = solvedIds;
                            state.userAttemptedSet = attemptedIds;
                            state.lastStatusSyncTs = Date.now();
                            maybePluginAttributeDelayedAc(clean, solvedTimestamps);
                        }
                        resolve(profile);
                    } catch (_) {
                        resolve(null);
                    }
                },
                onerror: function () { resolve(null); },
                ontimeout: function () { resolve(null); }
            });
        });
    }

    async function syncUserSubmissionStatus(force = false, silent = true) {
        const handle = getActivePersonalHandle();
        if (!handle) return;
        if (!force && Date.now() - state.lastStatusSyncTs < 30 * 1000) return;
        const prof = await fetchClientProfileSummary(handle, force);
        if (prof) {
            state.userSolvedSet = new Set(prof.solved_ids || []);
            state.userAttemptedSet = new Set(prof.attempted_ids || []);
            state.lastStatusSyncTs = Date.now();
            renderSidebar();
            renderWorkspaceList();
            renderSimilarSidebar();
            if (!silent) {
                showToast(`已同步 ${handle} 最新做题状态（累计 AC ${state.userSolvedSet.size} 题）`, 'success');
            }
        }
    }

    // ==================== 推荐请求 ====================
    async function buildFeedRequestContext(reqMode, overrideCount = null, extraExcludeIds = [], includeRecentHistory = true) {
        const prefs = getModePrefs(reqMode);
        const loggedInUsername = getLoggedInUsername();
        const tags = getSelectedTagList(reqMode);
        const rawTeamRating = state.teamRating.trim();

        let effectiveUsername = loggedInUsername;
        let rating = DEFAULT_GUEST_RATING;
        let memberRatings = null;
        let teamHandlesPayload = [];
        let teamStatusSummary = '';

        if (reqMode === 'team') {
            if (loggedInUsername && state.includeSelfInTeam && !state.selfProfile) {
                await ensureSelfProfile();
            }
            const roster = getActiveTeamRoster();
            teamHandlesPayload = roster.map((m) => m.handle);
            if (!state.includeSelfInTeam) {
                effectiveUsername = '';
            }

            if (/^\d{3,4}$/.test(rawTeamRating)) {
                rating = Math.min(3500, Math.max(800, Number(rawTeamRating)));
                teamStatusSummary = `团队统一目标 Rating ${rating}`;
            } else if (roster.length > 0) {
                memberRatings = {};
                const missingHandles = roster.filter((m) => !m.fetchedAt).map((m) => m.handle);
                const fetchedMap = missingHandles.length > 0
                    ? await fetchHandlesRatingMap(missingHandles, DEFAULT_GUEST_RATING)
                    : {};
                for (const m of roster) {
                    const r = m.rating > 0 ? m.rating : (fetchedMap[m.handle] || DEFAULT_GUEST_RATING);
                    memberRatings[m.handle] = r;
                }
                const sortedRatings = Object.values(memberRatings).sort((a, b) => a - b);
                rating = sortedRatings[Math.floor(sortedRatings.length / 2)] || DEFAULT_GUEST_RATING;
                teamStatusSummary = `按队员分段配题 (${sortedRatings.join(' / ')})`;
            } else {
                rating = DEFAULT_GUEST_RATING;
                teamStatusSummary = `团队默认分段 ${rating}`;
            }
        } else if (loggedInUsername) {
            rating = await fetchSingleUserRating(loggedInUsername, DEFAULT_GUEST_RATING);
        } else {
            const parsed = parseGuestTarget(state.guestTarget);
            effectiveUsername = parsed.username;
            if (parsed.username) {
                rating = await fetchSingleUserRating(parsed.username, DEFAULT_GUEST_RATING);
            } else {
                rating = parsed.manualRating || DEFAULT_GUEST_RATING;
            }
        }

        const excludeSet = new Set(state.skippedIds);
        if (includeRecentHistory) {
            for (const pid of (state.recentShownByMode[reqMode] || [])) {
                excludeSet.add(pid);
            }
        }
        for (const pid of extraExcludeIds || []) {
            if (pid) excludeSet.add(pid);
        }

        const endpoint = reqMode === 'team'
            ? '/HttpService/TeamFeed'
            : (reqMode === 'upsolve' ? '/HttpService/Upsolve' : '/HttpService/Echo');
        const payload = {
            username: effectiveUsername,
            rating,
            count: overrideCount || prefs.count,
            difficulty_mode: prefs.difficultyMode,
            tags,
            use_analyzed_tags: true,
            exclude_special: true,
            exclude_interactive: Boolean(prefs.excludeInteractive),
            min_contest_id: prefs.recentOnly ? RECENT_CONTEST_ID_THRESHOLD : 0,
            exclude_ids: Array.from(excludeSet),
            bookmarked_ids: (state.bookmarks || []).map((b) => String(b.id || '')).filter(Boolean).slice(0, 120),
            skipped_ids: (state.skippedIds || []).slice(0, 200)
        };
        if (reqMode === 'team') {
            payload.handles = teamHandlesPayload;
            if (memberRatings && Object.keys(memberRatings).length > 0) {
                payload.member_ratings = memberRatings;
            }
            // 前端分流：由用户浏览器直连 CF 拉取队员提交摘要（最多前 4 人），避免云服务器单 IP 被 CF 限流
            if (teamHandlesPayload.length > 0) {
                const toFetch = teamHandlesPayload.slice(0, 4);
                const profs = await Promise.all(toFetch.map((h) => fetchClientProfileSummary(h)));
                const cpMap = {};
                profs.forEach((p, idx) => {
                    if (p) cpMap[toFetch[idx]] = p;
                });
                if (Object.keys(cpMap).length > 0) {
                    payload.client_profiles = cpMap;
                }
            }
        } else if (effectiveUsername) {
            const cp = await fetchClientProfileSummary(effectiveUsername);
            if (cp) {
                payload.client_profile = cp;
            }
        }

        return {
            endpoint,
            payload,
            rating,
            effectiveUsername,
            teamStatusSummary
        };
    }

    function postBackendFeed(endpoint, payload) {
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: 'POST',
                url: `${getBackendUrl()}${endpoint}`,
                headers: { 'Content-Type': 'application/json' },
                timeout: 15000,
                data: JSON.stringify(payload),
                onload: function (response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        if (response.status === 200) {
                            resolve({ ok: true, data });
                        } else {
                            resolve({ ok: false, error: `服务错误: HTTP ${response.status}` });
                        }
                    } catch (_) {
                        resolve({ ok: false, error: '响应数据解析失败' });
                    }
                },
                onerror: function () {
                    resolve({ ok: false, error: '连接后端失败，请检查服务是否启动' });
                },
                ontimeout: function () {
                    resolve({ ok: false, error: '请求超时，请检查后端服务状态' });
                }
            });
        });
    }

    async function fetchRecommendations(silent = false, targetMode = state.mode) {
        const reqMode = normalizeMode(targetMode);
        const prefs = getModePrefs(reqMode);
        const currentSeq = ++requestSeqByMode[reqMode];
        state.loadingByMode[reqMode] = true;
        renderLoadingStates();

        const reqCtx = await buildFeedRequestContext(reqMode, null, [], true);
        if (currentSeq !== requestSeqByMode[reqMode]) return;

        if (reqMode === 'personal' || reqMode === 'upsolve') {
            state.resolvedRating = reqCtx.rating;
        }

        let res = await postBackendFeed(reqCtx.endpoint, reqCtx.payload);
        if (currentSeq !== requestSeqByMode[reqMode]) return;

        // 若因近期防重历史把窄筛选池耗尽导致返回不足，自动清空本模式近期历史并重试一次（仍保留永久跳过列表）
        const hadRecent = (state.recentShownByMode[reqMode] || []).length > 0;
        if (res.ok && hadRecent && ((res.data.feedList || []).length < prefs.count)) {
            state.recentShownByMode[reqMode] = [];
            try {
                localStorage.setItem(STORAGE_KEY_RECENT_SHOWN, JSON.stringify(state.recentShownByMode));
            } catch (_) {}
            const retryPayload = { ...reqCtx.payload, exclude_ids: [...state.skippedIds] };
            const retryRes = await postBackendFeed(reqCtx.endpoint, retryPayload);
            if (currentSeq !== requestSeqByMode[reqMode]) return;
            if (retryRes.ok && (retryRes.data.feedList || []).length > (res.data.feedList || []).length) {
                res = retryRes;
            }
        }

        state.loadingByMode[reqMode] = false;
        if (res.ok) {
            const identityKey = reqMode === 'team' ? 'team' : getPersonalIdentityKey();
            saveModeCache(reqMode, res.data, reqCtx.rating, identityKey);
            recordRecentShown(reqMode, res.data.feedList || []);
            if (reqMode === 'personal' && res.data && res.data.request_id) {
                lastPluginRecMeta = {
                    request_id: String(res.data.request_id || ''),
                    experiment_id: String(res.data.experiment_id || 'rec_v3_gbdt_dyn_irt'),
                    bucket: String(res.data.experiment_bucket || 'B'),
                };
                reportPluginExperimentImpressions(lastPluginRecMeta, reqCtx.effectiveUsername, res.data.feedList || []);
            }
            const who = reqMode === 'team'
                ? reqCtx.teamStatusSummary
                : (reqMode === 'upsolve'
                    ? (reqCtx.effectiveUsername ? `${reqCtx.effectiveUsername} 赛后补题` : '赛后补题')
                    : (reqCtx.effectiveUsername ? `${reqCtx.effectiveUsername} (${reqCtx.rating})` : `未登录 · Rating ${reqCtx.rating}`));
            if (!silent) {
                showToast(`${who} · 推荐已更新`, 'success');
            }
        } else if (!silent) {
            showToast(res.error || '请求失败', 'error');
        }
        renderAll();
    }

    async function replaceSolvedProblemsInCurrentFeed() {
        const reqMode = normalizeMode(state.mode);
        const activeCache = getActiveCache(reqMode);
        const currentList = (activeCache && activeCache.data && Array.isArray(activeCache.data.feedList))
            ? [...activeCache.data.feedList]
            : [];
        const solvedIndices = [];
        currentList.forEach((p, idx) => {
            if (state.userSolvedSet.has(String(p.id || ''))) solvedIndices.push(idx);
        });
        if (solvedIndices.length === 0) return;

        const currentIds = currentList.map((p) => String(p.id || '')).filter(Boolean);
        const reqCtx = await buildFeedRequestContext(reqMode, solvedIndices.length, currentIds, true);
        const res = await postBackendFeed(reqCtx.endpoint, reqCtx.payload);
        const fresh = (res.ok && res.data && Array.isArray(res.data.feedList)) ? res.data.feedList : [];

        let replacedCnt = 0;
        for (let k = solvedIndices.length - 1; k >= 0; k--) {
            const idx = solvedIndices[k];
            const rep = fresh[k];
            if (rep) {
                currentList[idx] = rep;
                replacedCnt++;
            } else {
                currentList.splice(idx, 1);
            }
        }
        if (fresh.length > 0) recordRecentShown(reqMode, fresh);
        const nextData = { ...(activeCache ? activeCache.data : {}), feedList: currentList };
        saveModeCache(reqMode, nextData, activeCache ? activeCache.rating : reqCtx.rating, activeCache ? activeCache.identityKey : null);
        showToast(`已替换 ${solvedIndices.length} 道已 AC 题（补入 ${replacedCnt} 道新题）`, 'success');
        renderAll();
    }

    async function fetchProfileDiagnosis(force = false) {
        const handle = getActivePersonalHandle();
        if (!handle) {
            state.profileDiagData = null;
            renderProfileDrawer();
            return;
        }
        if (!force && state.profileDiagData && state.profileDiagData.username &&
            state.profileDiagData.username.toLowerCase() === handle.toLowerCase()) {
            renderProfileDrawer();
            return;
        }
        state.profileDiagLoading = true;
        renderProfileDrawer();

        const [rating, clientProf] = await Promise.all([
            fetchSingleUserRating(handle, DEFAULT_GUEST_RATING),
            fetchClientProfileSummary(handle, force)
        ]);
        const payload = { username: handle, rating };
        if (clientProf) payload.client_profile = clientProf;

        const res = await postBackendFeed('/HttpService/Profile', payload);
        state.profileDiagLoading = false;
        if (res.ok && res.data) {
            state.profileDiagData = res.data;
        } else {
            showToast(res.error || '加载能力诊断失败', 'error');
        }
        renderProfileDrawer();
    }

    function detectCurrentProblemId() {
        const path = window.location.pathname || '';
        let m = path.match(/^\/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)/i);
        if (m) return `${m[1]}${m[2].toUpperCase()}`;
        m = path.match(/^\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)/i);
        if (m) return `${m[1]}${m[2].toUpperCase()}`;
        return '';
    }

    async function fetchSimilarProblemsForCurrentPage(force = false) {
        const pid = detectCurrentProblemId();
        state.similarProblemId = pid;
        if (!pid) return;
        state.similarLoading = true;
        renderSimilarSidebar();

        const handle = getActivePersonalHandle();
        const rating = handle ? await fetchSingleUserRating(handle, DEFAULT_GUEST_RATING) : DEFAULT_GUEST_RATING;
        const payload = {
            problem_id: pid,
            username: handle,
            rating,
            count: 5,
            exclude_ids: state.skippedIds
        };
        if (handle) {
            const cp = await fetchClientProfileSummary(handle, force);
            if (cp) payload.client_profile = cp;
        }
        const res = await postBackendFeed('/HttpService/Similar', payload);
        state.similarLoading = false;
        state.similarList = (res.ok && res.data && Array.isArray(res.data.feedList)) ? res.data.feedList : [];
        renderSimilarSidebar();
    }

    async function skipAndReplaceProblem(pid, btnEl) {
        const cleanPid = String(pid || '').trim();
        if (!cleanPid) return;
        const reqMode = normalizeMode(state.mode);

        if (!state.skippedIds.includes(cleanPid)) {
            state.skippedIds.push(cleanPid);
            saveSkippedIds();
            ensureCloudToken().then(() => requestCloudApi('POST', '/api/v1/skips', { problem_ids: [cleanPid] }));
        }
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = '补题中...';
        }

        const activeCache = getActiveCache(reqMode);
        const currentList = (activeCache && activeCache.data && Array.isArray(activeCache.data.feedList))
            ? [...activeCache.data.feedList]
            : [];
        const currentIds = currentList.map((p) => String(p.id || '')).filter(Boolean);

        // 向后端申请 1 道不与当前列表/近期历史/跳过列表重复的新题原地补位
        const reqCtx = await buildFeedRequestContext(reqMode, 1, currentIds, true);
        let res = await postBackendFeed(reqCtx.endpoint, reqCtx.payload);
        if (res.ok && (!res.data.feedList || res.data.feedList.length === 0)) {
            const retryPayload = {
                ...reqCtx.payload,
                exclude_ids: Array.from(new Set([...currentIds, ...state.skippedIds]))
            };
            res = await postBackendFeed(reqCtx.endpoint, retryPayload);
        }

        const idx = currentList.findIndex((p) => String(p.id || '') === cleanPid);
        const replacement = res.ok && res.data && Array.isArray(res.data.feedList) && res.data.feedList[0]
            ? res.data.feedList[0]
            : null;

        if (idx >= 0) {
            if (replacement) {
                currentList[idx] = replacement;
                recordRecentShown(reqMode, [replacement]);
                showToast(`已跳过 ${cleanPid}，补换 ${replacement.id} · ${replacement.title}`, 'info');
            } else {
                currentList.splice(idx, 1);
                showToast(`已跳过 ${cleanPid}（当前条件下暂无更多备选）`, 'info');
            }
            const nextData = { ...(activeCache ? activeCache.data : {}), feedList: currentList };
            saveModeCache(reqMode, nextData, activeCache ? activeCache.rating : reqCtx.rating, activeCache ? activeCache.identityKey : null);
        }
        renderAll();
    }

    function switchMode(newMode) {
        const next = normalizeMode(newMode);
        if (state.mode === next) return;
        state.mode = next;
        saveSettings();
        renderAll();
        if ((next === 'personal' || (next === 'upsolve' && getActivePersonalHandle())) &&
            !getActiveCache(next) && !isModeLoading(next)) {
            fetchRecommendations(true, next);
        }
    }

    // ==================== 视图切换（主工作台） ====================
    function openWorkspace() {
        if (!workspaceEl) return;
        const pageContent = document.getElementById('pageContent');
        if (pageContent && workspaceEl.parentElement === pageContent) {
            Array.from(pageContent.children).forEach((child) => {
                if (child !== workspaceEl) {
                    child.classList.add('cfrec-hidden-orig');
                }
            });
            workspaceEl.classList.remove('modal-mode');
        } else {
            workspaceEl.classList.add('modal-mode');
        }
        state.isWorkspaceOpen = true;
        workspaceEl.classList.add('open');
        if (navItemEl) navItemEl.classList.add('cfrec-nav-active');
        syncControlsToDOM();
        renderWorkspaceHeader();
        renderWorkspaceList();

        if (state.mode === 'personal' && !getActiveCache('personal') && !isModeLoading('personal')) {
            fetchRecommendations(false, 'personal');
        }
    }

    function closeWorkspace() {
        if (!workspaceEl) return;
        const pageContent = document.getElementById('pageContent');
        if (pageContent) {
            Array.from(pageContent.children).forEach((child) => {
                child.classList.remove('cfrec-hidden-orig');
            });
        }
        state.isWorkspaceOpen = false;
        workspaceEl.classList.remove('open');
        if (navItemEl) navItemEl.classList.remove('cfrec-nav-active');
        if (window.location.hash === '#cf-recommend') {
            try {
                history.replaceState(null, '', window.location.pathname + window.location.search);
            } catch (_) {}
        }
    }

    function toggleWorkspace() {
        if (state.isWorkspaceOpen) {
            closeWorkspace();
        } else {
            openWorkspace();
        }
    }

    // ==================== 渲染：右侧栏紧凑卡片 ====================
    function buildSidebarCard() {
        const sidebar = document.getElementById('sidebar');
        if (!sidebar || document.getElementById('cfrecSidebarCard')) return;

        sidebarEl = document.createElement('div');
        sidebarEl.id = 'cfrecSidebarCard';
        sidebarEl.className = 'cfrec-root cfrec-sidebar-card';
        sidebarEl.innerHTML = `
            <div class="cfrec-sb-header">
                <div class="cfrec-sb-title-wrap">
                    <span class="cfrec-sb-icon">${ICONS.sparkle}</span>
                    <span class="cfrec-sb-title">CF 推题助手</span>
                    <span id="cfrecSbBadge" class="cfrec-sb-badge"></span>
                </div>
                <div class="cfrec-sb-actions">
                    <button id="cfrecSbRefresh" class="cfrec-icon-btn" title="换一批推荐">${ICONS.refresh}</button>
                    <button id="cfrecSbExpand" class="cfrec-icon-btn" title="在站内展开完整面板 (Alt+R)">${ICONS.expand}</button>
                </div>
            </div>
            <div class="cfrec-sb-tabs" id="cfrecSbTabs">
                <button type="button" class="cfrec-sb-tab" data-sb-mode="personal">个人</button>
                <button type="button" class="cfrec-sb-tab" data-sb-mode="upsolve">补题</button>
                <button type="button" class="cfrec-sb-tab" data-sb-mode="team">团队</button>
                <button type="button" class="cfrec-sb-tab" data-sb-mode="bookmarks">补题本</button>
            </div>
            <div id="cfrecSbList" class="cfrec-sb-list"></div>
            <div class="cfrec-sb-footer">
                <button id="cfrecSbOpenWorkspace" class="cfrec-sb-open-btn" type="button">
                    ${ICONS.expand}
                    <span>站内展开</span>
                </button>
                <a id="cfrecSbOpenWeb" class="cfrec-sb-open-btn primary" href="${escapeHtml(getBackendUrl())}/" target="_blank" rel="noopener">
                    <span>网页版</span>
                    ${ICONS.external}
                </a>
            </div>
        `;

        sidebar.insertBefore(sidebarEl, sidebar.firstChild);

        sidebarEl.querySelectorAll('#cfrecSbTabs .cfrec-sb-tab').forEach((tab) => {
            tab.addEventListener('click', (e) => {
                e.preventDefault();
                switchMode(tab.getAttribute('data-sb-mode'));
            });
        });
        sidebarEl.querySelector('#cfrecSbRefresh').addEventListener('click', (e) => {
            e.preventDefault();
            if (state.mode === 'bookmarks') {
                syncCloudUserData(true).then(() => showToast('已从云端刷新补题本与题单', 'success'));
            } else {
                fetchRecommendations(false, state.mode);
            }
        });
        sidebarEl.querySelector('#cfrecSbExpand').addEventListener('click', (e) => {
            e.preventDefault();
            toggleWorkspace();
        });
        sidebarEl.querySelector('#cfrecSbOpenWorkspace').addEventListener('click', (e) => {
            e.preventDefault();
            openWorkspace();
        });
    }

    function renderSidebar() {
        if (!sidebarEl) return;
        const badgeEl = sidebarEl.querySelector('#cfrecSbBadge');
        const listEl = sidebarEl.querySelector('#cfrecSbList');
        const refreshBtn = sidebarEl.querySelector('#cfrecSbRefresh');
        const loading = isModeLoading(state.mode);
        const activeCache = getActiveCache(state.mode);

        sidebarEl.querySelectorAll('#cfrecSbTabs .cfrec-sb-tab').forEach((tab) => {
            tab.classList.toggle('active', tab.getAttribute('data-sb-mode') === state.mode);
        });

        if (refreshBtn) {
            refreshBtn.classList.toggle('cfrec-spinning', loading);
            refreshBtn.disabled = loading;
        }

        const loggedIn = getLoggedInUsername();
        if (state.mode === 'bookmarks') {
            badgeEl.className = 'cfrec-sb-badge';
            badgeEl.textContent = `${state.bookmarks.length} 题`;
        } else if (state.mode === 'team') {
            badgeEl.className = 'cfrec-sb-badge team';
            const rosterCnt = getActiveTeamRoster().length;
            badgeEl.textContent = rosterCnt > 0 ? `${rosterCnt} 人队` : '团队';
        } else if (state.mode === 'upsolve') {
            badgeEl.className = 'cfrec-sb-badge';
            badgeEl.textContent = '赛后补题';
        } else if (loggedIn) {
            badgeEl.className = 'cfrec-sb-badge';
            const r = state.resolvedRating || (activeCache && activeCache.rating);
            badgeEl.textContent = r ? `${r}` : loggedIn;
        } else {
            badgeEl.className = 'cfrec-sb-badge guest';
            const parsed = parseGuestTarget(state.guestTarget);
            badgeEl.textContent = parsed.username || `未登录 ${parsed.manualRating || DEFAULT_GUEST_RATING}`;
        }

        if (loading && state.mode !== 'bookmarks') {
            listEl.innerHTML = Array.from({ length: 3 }).map(() => `
                <div style="padding:8px;display:flex;flex-direction:column;gap:6px;">
                    <div class="cfrec-skel-line" style="width:82%;"></div>
                    <div class="cfrec-skel-line" style="width:48%;height:9px;"></div>
                </div>
            `).join('');
            return;
        }

        const list = state.mode === 'bookmarks'
            ? (state.bookmarks || [])
            : ((activeCache && activeCache.data && activeCache.data.feedList) || []);
        if (list.length === 0) {
            const emptyHint = state.mode === 'bookmarks'
                ? '补题本还是空的，收藏的题目会和网页版自动同步'
                : (state.mode === 'team'
                    ? '暂无团队题单，展开面板拉人或点右上角生成'
                    : '点击右上角刷新或打开网页版获取推荐');
            listEl.innerHTML = `
                <div class="cfrec-sb-empty">
                    ${emptyHint}
                </div>
            `;
            return;
        }

        const shown = list.slice(0, 5);
        listEl.innerHTML = shown.map((p) => {
            const theme = getRatingTheme(p.rating);
            const pid = String(p.id || '');
            const isAc = state.userSolvedSet.has(pid);
            const isTry = !isAc && state.userAttemptedSet.has(pid);
            const statusMark = isAc
                ? '<span style="color:#16a34a;font-weight:700;margin-right:3px;">✓</span>'
                : (isTry ? '<span style="color:#d97706;font-weight:700;margin-right:3px;">⚡</span>' : '');
            const probText = typeof p.solve_prob === 'number' && p.solve_prob > 0
                ? `攻克 ${Math.round(p.solve_prob * 100)}%`
                : '';
            return `
                <a class="cfrec-sb-item" href="${escapeHtml(p.url)}" target="_blank" rel="noopener" title="${escapeHtml(`${pid} · ${p.title}`)}">
                    <div class="cfrec-sb-item-main">
                        <div class="cfrec-sb-item-title">
                            ${statusMark}<span class="cfrec-sb-item-id">${escapeHtml(pid)}</span>${escapeHtml(p.title)}
                        </div>
                        <div class="cfrec-sb-item-sub">
                            ${probText ? `<span>${probText}</span>` : ''}
                            <span>AC ${escapeHtml(formatSolvedCount(p.solved))}</span>
                        </div>
                    </div>
                    <span class="cfrec-rating-pill compact" style="color:${theme.fg};background:${theme.bg};">
                        ${escapeHtml(p.rating)}
                    </span>
                </a>
            `;
        }).join('');
    }

    // ==================== 渲染：题目页侧边栏“同类相似题”卡片 ====================
    function buildSimilarSidebarCard() {
        const pid = detectCurrentProblemId();
        if (!pid) return;
        const sidebar = document.getElementById('sidebar');
        if (!sidebar || document.getElementById('cfrecSimilarCard')) return;

        state.similarProblemId = pid;
        similarSidebarEl = document.createElement('div');
        similarSidebarEl.id = 'cfrecSimilarCard';
        similarSidebarEl.className = 'cfrec-root cfrec-sidebar-card';
        similarSidebarEl.innerHTML = `
            <div class="cfrec-sb-header">
                <div class="cfrec-sb-title-wrap">
                    <span class="cfrec-sb-icon" style="background:#f5f3ff;color:#6d28d9;">${ICONS.link}</span>
                    <span class="cfrec-sb-title">同类相似题</span>
                    <span class="cfrec-sb-badge team">${escapeHtml(pid)}</span>
                </div>
                <div class="cfrec-sb-actions">
                    <button id="cfrecCurBmBtn" class="cfrec-icon-btn" title="一键同步当前题到云端补题本">${isBookmarked(pid) ? ICONS.starFilled : ICONS.star}</button>
                    <button id="cfrecSimRefresh" class="cfrec-icon-btn" title="刷新相似题">${ICONS.refresh}</button>
                </div>
            </div>
            <div id="cfrecSimList" class="cfrec-sb-list"></div>
        `;

        if (sidebarEl && sidebarEl.parentElement === sidebar) {
            sidebar.insertBefore(similarSidebarEl, sidebarEl.nextSibling);
        } else {
            sidebar.insertBefore(similarSidebarEl, sidebar.firstChild);
        }

        const curBmBtn = similarSidebarEl.querySelector('#cfrecCurBmBtn');
        if (curBmBtn) {
            curBmBtn.addEventListener('click', async (e) => {
                e.preventDefault();
                await toggleBookmarkProblem(extractCurrentProblemMeta(pid));
                curBmBtn.innerHTML = isBookmarked(pid) ? ICONS.starFilled : ICONS.star;
                curBmBtn.title = isBookmarked(pid) ? '已在云端补题本（点击移出）' : '一键同步当前题到云端补题本';
            });
        }

        similarSidebarEl.querySelector('#cfrecSimRefresh').addEventListener('click', (e) => {
            e.preventDefault();
            fetchSimilarProblemsForCurrentPage(true);
        });
    }

    function renderSimilarSidebar() {
        if (!similarSidebarEl) return;
        const curBmBtn = similarSidebarEl.querySelector('#cfrecCurBmBtn');
        if (curBmBtn && state.similarProblemId) {
            const bm = isBookmarked(state.similarProblemId);
            curBmBtn.innerHTML = bm ? ICONS.starFilled : ICONS.star;
            curBmBtn.style.color = bm ? '#d97706' : '';
            curBmBtn.title = bm ? '已在云端补题本（点击移出）' : '一键同步当前题到云端补题本';
        }
        const listEl = similarSidebarEl.querySelector('#cfrecSimList');
        const refreshBtn = similarSidebarEl.querySelector('#cfrecSimRefresh');
        if (refreshBtn) {
            refreshBtn.classList.toggle('cfrec-spinning', state.similarLoading);
            refreshBtn.disabled = state.similarLoading;
        }
        if (state.similarLoading) {
            listEl.innerHTML = Array.from({ length: 3 }).map(() => `
                <div style="padding:8px;display:flex;flex-direction:column;gap:6px;">
                    <div class="cfrec-skel-line" style="width:84%;"></div>
                    <div class="cfrec-skel-line" style="width:52%;height:9px;"></div>
                </div>
            `).join('');
            return;
        }
        const list = state.similarList || [];
        if (list.length === 0) {
            listEl.innerHTML = `<div class="cfrec-sb-empty">暂无 ${escapeHtml(state.similarProblemId)} 的离线相似题记录</div>`;
            return;
        }
        listEl.innerHTML = list.map((p) => {
            const theme = getRatingTheme(p.rating);
            const pid = String(p.id || '');
            const isAc = state.userSolvedSet.has(pid);
            const simMatch = String(p.reason || '').match(/相似度\s*(\d+%)/);
            const simText = simMatch ? `相似 ${simMatch[1]}` : '';
            const probText = typeof p.solve_prob === 'number' && p.solve_prob > 0
                ? `攻克 ${Math.round(p.solve_prob * 100)}%`
                : '';
            return `
                <a class="cfrec-sb-item" href="${escapeHtml(p.url)}" target="_blank" rel="noopener" title="${escapeHtml(`${pid} · ${p.title}`)}">
                    <div class="cfrec-sb-item-main">
                        <div class="cfrec-sb-item-title">
                            ${isAc ? '<span style="color:#16a34a;font-weight:700;margin-right:3px;">✓</span>' : ''}<span class="cfrec-sb-item-id">${escapeHtml(pid)}</span>${escapeHtml(p.title)}
                        </div>
                        <div class="cfrec-sb-item-sub">
                            ${simText ? `<span style="color:#6d28d9;font-weight:600;">${simText}</span>` : ''}
                            ${probText ? `<span>${probText}</span>` : ''}
                        </div>
                    </div>
                    <span class="cfrec-rating-pill compact" style="color:${theme.fg};background:${theme.bg};">
                        ${escapeHtml(p.rating)}
                    </span>
                </a>
            `;
        }).join('');
    }

    // ==================== 渲染：主内容区宽敞工作台 ====================
    function buildWorkspace() {
        if (document.getElementById('cfrecWorkspace')) return;

        workspaceEl = document.createElement('div');
        workspaceEl.id = 'cfrecWorkspace';
        workspaceEl.className = 'cfrec-root cfrec-workspace';
        workspaceEl.innerHTML = `
            <div class="cfrec-hero">
                <div class="cfrec-hero-left">
                    <div class="cfrec-logo">${ICONS.sparkle}</div>
                    <div>
                        <div class="cfrec-hero-title-row">
                            <h2 class="cfrec-hero-title">CF 刷题助手</h2>
                            <span id="cfrecIdentityPill" class="cfrec-identity-pill guest"></span>
                        </div>
                        <div id="cfrecHeroSub" class="cfrec-hero-sub"></div>
                    </div>
                </div>
                <div class="cfrec-hero-right">
                    <a id="cfrecOpenWebAppBtn" class="cfrec-ghost-btn" href="${escapeHtml(getBackendUrl())}/" target="_blank" rel="noopener" title="前往完整网页版（题单与补题本实时同步）">
                        <span>网页版</span>
                        ${ICONS.external}
                    </a>
                    <button id="cfrecSyncStatusBtn" class="cfrec-ghost-btn" title="同步最新 CF 提交记录，刷新已 AC 状态">
                        ${ICONS.check}
                        <span>同步 AC</span>
                    </button>
                    <button id="cfrecProfileDiagBtn" class="cfrec-ghost-btn" title="查看各专题强弱分布">
                        ${ICONS.radar}
                        <span>能力诊断</span>
                    </button>
                    <button id="cfrecFeedbackBtn" class="cfrec-ghost-btn" title="提交问题反馈（自动附带状态快照）">
                        <span>反馈</span>
                    </button>
                    <button id="cfrecSettingsBtn" class="cfrec-ghost-btn" title="账号绑定与设置">
                        ${ICONS.settings}
                        <span>设置</span>
                    </button>
                    <button id="cfrecCloseWorkspaceBtn" class="cfrec-ghost-btn" title="返回原页面 (Esc)">
                        ${ICONS.back}
                        <span>返回</span>
                    </button>
                </div>
            </div>

            <div id="cfrecProfileDrawer" class="cfrec-profile-drawer"></div>

            <div id="cfrecFeedbackDrawer" class="cfrec-settings-drawer" style="flex-direction:column;align-items:stretch;">
                <div class="cfrec-settings-row" style="justify-content:space-between;">
                    <span><strong>问题反馈</strong>（提交时自动附带当前脱敏状态快照，方便定位问题）</span>
                    <select id="cfrecFbCategory" class="cfrec-input" style="padding:4px 8px;font-size:12px;">
                        <option value="bug">功能故障</option>
                        <option value="recommend">推荐不准</option>
                        <option value="ui">界面体验</option>
                        <option value="feature">功能建议</option>
                        <option value="other">其他</option>
                    </select>
                </div>
                <textarea id="cfrecFbMessage" class="cfrec-input" rows="3" maxlength="2000" style="width:100%;resize:vertical;" placeholder="说说你遇到了什么问题或建议（支持直接 Ctrl+V 粘贴截图）..."></textarea>
                <div class="cfrec-settings-row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <input id="cfrecFbFileInput" type="file" accept="image/png,image/jpeg,image/webp" multiple style="display:none;" />
                        <button type="button" id="cfrecFbPickImgBtn" class="cfrec-ghost-btn" style="font-size:12px;">+ 上传截图（或直接 Ctrl+V 粘贴，最多 3 张）</button>
                        <div id="cfrecFbShots" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
                    </div>
                </div>
                <div class="cfrec-settings-row" style="justify-content:space-between;">
                    <input id="cfrecFbContact" type="text" class="cfrec-input" style="flex:1;min-width:180px;" placeholder="CF 用户名或联系方式（选填）" />
                    <button type="button" id="cfrecFbCancelBtn" class="cfrec-ghost-btn">收起</button>
                    <button type="button" id="cfrecFbSubmitBtn" class="cfrec-primary-btn">提交反馈</button>
                </div>
            </div>

            <div id="cfrecSettingsDrawer" class="cfrec-settings-drawer">
                <div class="cfrec-settings-row">
                    <span><strong>后端地址</strong>（默认 http://122.51.68.31）：</span>
                    <input id="cfrecBackendInput" type="text" value="${escapeHtml(getBackendUrl())}" placeholder="http://122.51.68.31" />
                    <button id="cfrecSaveBackendBtn" class="cfrec-ghost-btn">保存地址</button>
                    <span id="cfrecSkippedMeta" style="color:#64748b;"></span>
                    <button id="cfrecClearSkippedBtn" class="cfrec-ghost-btn">清空跳过列表</button>
                </div>
                <div class="cfrec-settings-row" id="cfrecCeAuthBox"></div>
                <div class="cfrec-settings-row">
                    <span><strong>专属 API Key</strong>（退出不失效，默认隐藏）：</span>
                    <div class="cfrec-secret-wrap">
                        <input id="cfrecCloudTokenInput" type="password" value="${escapeHtml(state.apiKey || '')}" placeholder="绑定后显示专属密钥，或粘贴 cfk_... 导入登录" autocomplete="off" spellcheck="false" />
                        <button type="button" id="cfrecToggleTokenVis" class="cfrec-secret-eye" title="显示密钥">${ICONS.eye}</button>
                    </div>
                    <button type="button" id="cfrecCopyTokenBtn" class="cfrec-ghost-btn">${ICONS.copy} 复制密钥</button>
                    <button type="button" id="cfrecImportTokenBtn" class="cfrec-ghost-btn">导入密钥并同步</button>
                </div>
            </div>

            <div class="cfrec-controls-card">
                <div class="cfrec-ctrl-row">
                    <div class="cfrec-ctrl-group">
                        <div class="cfrec-segmented" id="cfrecModeSeg">
                            <button type="button" class="cfrec-seg-btn" data-mode="personal">${ICONS.user} 个人推荐</button>
                            <button type="button" class="cfrec-seg-btn" data-mode="upsolve">${ICONS.upsolve} 赛后补题</button>
                            <button type="button" class="cfrec-seg-btn" data-mode="team">${ICONS.users} 团队训练</button>
                            <button type="button" class="cfrec-seg-btn" data-mode="bookmarks">${ICONS.star} 补题本 <span id="cfrecBmTabCount"></span></button>
                        </div>
                        <div class="cfrec-segmented" id="cfrecDiffSeg">
                            <button type="button" class="cfrec-seg-btn" data-diff="easy">热身 ~75%</button>
                            <button type="button" class="cfrec-seg-btn" data-diff="moderate">上分 ~55%</button>
                            <button type="button" class="cfrec-seg-btn" data-diff="hard">突破 ~30%</button>
                        </div>
                        <div class="cfrec-segmented" id="cfrecCountSeg">
                            <button type="button" class="cfrec-seg-btn" data-count="4">4 题</button>
                            <button type="button" class="cfrec-seg-btn" data-count="6">6 题</button>
                            <button type="button" class="cfrec-seg-btn" data-count="8">8 题</button>
                        </div>
                    </div>
                    <button type="button" id="cfrecRefreshBtn" class="cfrec-primary-btn">
                        ${ICONS.refresh}
                        <span>换一批</span>
                    </button>
                </div>

                <div id="cfrecGuestRow" class="cfrec-context-row">
                    <input id="cfrecGuestInput" class="cfrec-input" style="flex:1;min-width:220px;" type="text" placeholder="未登录可选：输入目标 Rating（如 1400）或 CF Handle，留空默认 1100" />
                    <div id="cfrecGuestPresets" class="cfrec-preset-chips">
                        ${GUEST_PRESET_RATINGS.map((r) => `<button type="button" class="cfrec-mini-chip" data-preset="${r}">${r}</button>`).join('')}
                    </div>
                </div>

                <div id="cfrecTeamRow" class="cfrec-context-row cfrec-team-panel">
                    <div class="cfrec-team-top-row">
                        <div class="cfrec-add-member-wrap">
                            <input id="cfrecAddMemberInput" class="cfrec-input" style="flex:1;min-width:160px;" type="text" placeholder="输入队友 Handle（回车校验并添加，支持逗号批量）" />
                            <button type="button" id="cfrecAddMemberBtn" class="cfrec-add-btn">
                                ${ICONS.plus}
                                <span>添加队员</span>
                            </button>
                        </div>
                        <input id="cfrecTeamRatingInput" class="cfrec-input" style="flex:1;min-width:190px;" type="text" placeholder="可选：统一目标 Rating（留空按各队员实力配题）" />
                    </div>
                    <div id="cfrecTeamError" class="cfrec-team-error"></div>
                    <div class="cfrec-roster-bar">
                        <div id="cfrecAvatarRoster" class="cfrec-avatar-roster"></div>
                        <div id="cfrecRosterSummary" class="cfrec-roster-summary"></div>
                    </div>
                    <div id="cfrecRoomBar" class="cfrec-room-bar"></div>
                </div>

                <div id="cfrecBmToolbar" class="cfrec-bm-toolbar">
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                        <span>★ 云端补题本（写完笔记失焦或回车自动保存）</span>
                        <span id="cfrecBmAuthStatus"></span>
                    </div>
                    <div class="cfrec-segmented" id="cfrecBmFilterSeg">
                        <button type="button" class="cfrec-seg-btn" data-bm-filter="all">全部</button>
                        <button type="button" class="cfrec-seg-btn" data-bm-filter="todo">待补题</button>
                        <button type="button" class="cfrec-seg-btn" data-bm-filter="ac">已 AC</button>
                    </div>
                </div>

                <div class="cfrec-tags-toolbar">
                    <div class="cfrec-hot-tags">
                        <input id="cfrecTagsInput" class="cfrec-input" style="width:185px;padding:5px 9px;font-size:12px;" type="text" placeholder="筛选 Tag（逗号分隔）" />
                        <div id="cfrecHotTagChips" style="display:flex;flex-wrap:wrap;gap:5px;">
                            ${HOT_TAGS.map((t) => `<button type="button" class="cfrec-tag-chip" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}
                        </div>
                    </div>
                    <div class="cfrec-filter-switches">
                        <button type="button" id="cfrecRecentOnlyBtn" class="cfrec-filter-pill" title="仅推荐 Contest ID ≥ 1500 的近年新题，避开远古画风老题">仅看近年新题</button>
                        <button type="button" id="cfrecNoInteractiveBtn" class="cfrec-filter-pill" title="过滤掉交互题 (interactive)">排除交互题</button>
                        <label class="cfrec-switch-wrap" title="开启后隐藏算法标签与剧透提示，模拟真实比赛读题">
                            <input id="cfrecSpoilerFreeToggle" type="checkbox" />
                            <span class="cfrec-switch"></span>
                            <span>防剧透</span>
                        </label>
                    </div>
                </div>
            </div>

            <div id="cfrecAcBanner" class="cfrec-ac-banner">
                <span id="cfrecAcBannerText"></span>
                <button type="button" id="cfrecReplaceAcBtn" class="cfrec-ac-replace-btn">一键把已 AC 题换成新题</button>
            </div>

            <div id="cfrecProblemGrid" class="cfrec-grid"></div>
        `;

        const pageContent = document.getElementById('pageContent');
        if (pageContent) {
            pageContent.insertBefore(workspaceEl, pageContent.firstChild);
        } else {
            document.body.appendChild(workspaceEl);
        }

        bindWorkspaceEvents();
        syncControlsToDOM();
    }

    function bindWorkspaceEvents() {
        workspaceEl.querySelector('#cfrecCloseWorkspaceBtn').addEventListener('click', closeWorkspace);

        workspaceEl.querySelector('#cfrecSyncStatusBtn').addEventListener('click', () => {
            syncUserSubmissionStatus(true, false);
        });

        const profileDiagBtn = workspaceEl.querySelector('#cfrecProfileDiagBtn');
        profileDiagBtn.addEventListener('click', () => {
            state.profileDrawerOpen = !state.profileDrawerOpen;
            profileDiagBtn.classList.toggle('active', state.profileDrawerOpen);
            if (state.profileDrawerOpen) {
                fetchProfileDiagnosis(false);
            } else {
                renderProfileDrawer();
            }
        });

        workspaceEl.querySelector('#cfrecReplaceAcBtn').addEventListener('click', () => {
            replaceSolvedProblemsInCurrentFeed();
        });

        const fbBtn = workspaceEl.querySelector('#cfrecFeedbackBtn');
        const fbDrawer = workspaceEl.querySelector('#cfrecFeedbackDrawer');
        if (fbBtn && fbDrawer) {
            const fbShots = [];
            const fbShotsWrap = workspaceEl.querySelector('#cfrecFbShots');
            const fbFileIn = workspaceEl.querySelector('#cfrecFbFileInput');
            const compressTmShot = (file) => new Promise((resolve, reject) => {
                if (!file || !/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')) {
                    reject(new Error('仅支持 PNG/JPG/WebP 截图'));
                    return;
                }
                const rd = new FileReader();
                rd.onerror = () => reject(new Error('读取图片失败'));
                rd.onload = () => {
                    const img = new Image();
                    img.onerror = () => reject(new Error('解析图片失败'));
                    img.onload = () => {
                        const maxSide = 1440;
                        let w = img.naturalWidth || img.width;
                        let h = img.naturalHeight || img.height;
                        if (w > maxSide || h > maxSide) {
                            const s = maxSide / Math.max(w, h);
                            w = Math.max(1, Math.round(w * s));
                            h = Math.max(1, Math.round(h * s));
                        }
                        const cv = document.createElement('canvas');
                        cv.width = w;
                        cv.height = h;
                        cv.getContext('2d').drawImage(img, 0, 0, w, h);
                        let dataUrl = cv.toDataURL('image/webp', 0.82);
                        if (!dataUrl.startsWith('data:image/webp')) dataUrl = cv.toDataURL('image/jpeg', 0.84);
                        resolve(dataUrl);
                    };
                    img.src = String(rd.result || '');
                };
                rd.readAsDataURL(file);
            });
            const renderTmShots = () => {
                if (!fbShotsWrap) return;
                fbShotsWrap.innerHTML = fbShots.map((url, idx) => `
                    <span style="position:relative;display:inline-block;width:54px;height:40px;border:1px solid #cbd5e1;border-radius:4px;overflow:hidden;">
                        <img src="${url}" style="width:100%;height:100%;object-fit:cover;display:block;" />
                        <button type="button" data-rm-shot="${idx}" style="position:absolute;top:0;right:0;border:0;background:rgba(0,0,0,0.7);color:#fff;font-size:11px;line-height:14px;width:15px;height:15px;cursor:pointer;padding:0;">&times;</button>
                    </span>
                `).join('');
                fbShotsWrap.querySelectorAll('[data-rm-shot]').forEach((b) => {
                    b.addEventListener('click', () => {
                        fbShots.splice(Number(b.dataset.rmShot), 1);
                        renderTmShots();
                    });
                });
            };
            const addTmShotFiles = async (files) => {
                for (const f of Array.from(files || [])) {
                    if (fbShots.length >= 3) { showToast('最多附带 3 张截图', 'info'); break; }
                    try {
                        fbShots.push(await compressTmShot(f));
                        renderTmShots();
                    } catch (err) {
                        showToast((err && err.message) || '截图处理失败', 'error');
                    }
                }
            };
            const pickBtn = workspaceEl.querySelector('#cfrecFbPickImgBtn');
            if (pickBtn && fbFileIn) {
                pickBtn.addEventListener('click', () => fbFileIn.click());
                fbFileIn.addEventListener('change', () => {
                    if (fbFileIn.files && fbFileIn.files.length) addTmShotFiles(fbFileIn.files);
                    fbFileIn.value = '';
                });
            }
            fbDrawer.addEventListener('paste', (e) => {
                const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
                const imgs = items.filter((it) => it.kind === 'file' && /^image\//i.test(it.type)).map((it) => it.getAsFile()).filter(Boolean);
                if (imgs.length) {
                    e.preventDefault();
                    addTmShotFiles(imgs);
                    showToast(`已粘贴 ${imgs.length} 张截图`, 'success');
                }
            });
            fbBtn.addEventListener('click', () => {
                const open = !fbDrawer.classList.contains('open');
                fbDrawer.classList.toggle('open', open);
                fbBtn.classList.toggle('active', open);
                const cIn = workspaceEl.querySelector('#cfrecFbContact');
                if (open && cIn && !cIn.value) {
                    cIn.value = state.verifiedHandle || getActivePersonalHandle() || '';
                }
            });
            workspaceEl.querySelector('#cfrecFbCancelBtn').addEventListener('click', () => {
                fbDrawer.classList.remove('open');
                fbBtn.classList.remove('active');
            });
            workspaceEl.querySelector('#cfrecFbSubmitBtn').addEventListener('click', async () => {
                const msgEl = workspaceEl.querySelector('#cfrecFbMessage');
                const msg = (msgEl ? msgEl.value : '').trim();
                if (msg.length < 2) {
                    showToast('请简单描述一下遇到的问题', 'error');
                    return;
                }
                const subBtn = workspaceEl.querySelector('#cfrecFbSubmitBtn');
                subBtn.disabled = true;
                subBtn.textContent = '提交中...';
                const activeCache = getActiveCache(state.mode);
                const snap = {
                    client: {
                        source: 'tampermonkey',
                        version: '6.3',
                        url: window.location.href,
                        backend_url: getBackendUrl(),
                        captured_at: new Date().toISOString()
                    },
                    identity: {
                        cf_logged_in: getLoggedInUsername(),
                        verified_handle: state.verifiedHandle || '',
                        is_verified: Boolean(state.isVerified),
                        has_token: Boolean(state.cloudToken),
                        resolved_rating: state.resolvedRating || 0
                    },
                    active_mode: state.mode,
                    prefs: state.modePrefs,
                    state_summary: {
                        active_ids: ((activeCache && activeCache.data && activeCache.data.feedList) || []).slice(0, 12).map((p) => ({
                            id: p.id,
                            rating: p.rating || 0,
                            solve_prob: p.solve_prob || 0
                        })),
                        team_members: state.teamMembers.map((m) => ({ handle: m.handle, rating: m.rating || 0 })),
                        active_room_code: (state.activeRoom && state.activeRoom.code) || '',
                        bookmarks_count: state.bookmarks.length,
                        skips_count: state.skippedIds.length,
                        solved_set_size: state.userSolvedSet.size,
                        workspace_updated_at: state.workspaceUpdatedAt || 0
                    }
                };
                const res = await requestCloudApi('POST', '/api/v1/feedback', {
                    category: workspaceEl.querySelector('#cfrecFbCategory').value || 'bug',
                    message: msg,
                    contact: (workspaceEl.querySelector('#cfrecFbContact').value || '').trim(),
                    cf_handle: state.verifiedHandle || getActivePersonalHandle() || '',
                    client_source: 'tampermonkey',
                    page_url: window.location.href,
                    snapshot: snap,
                    screenshots: fbShots.slice(0, 3)
                }, Boolean(state.cloudToken));
                subBtn.disabled = false;
                subBtn.textContent = '提交反馈';
                if (!res.ok || !res.data || !res.data.ok) {
                    showToast(res.error || '提交反馈失败，请稍后重试', 'error');
                    return;
                }
                if (msgEl) msgEl.value = '';
                fbShots.length = 0;
                renderTmShots();
                fbDrawer.classList.remove('open');
                fbBtn.classList.remove('active');
                const attHint = res.data.attachment_count ? `，含 ${res.data.attachment_count} 张截图` : '';
                showToast(`感谢反馈！已记录（编号 ${res.data.feedback_id}${attHint}）`, 'success');
            });
        }

        const settingsBtn = workspaceEl.querySelector('#cfrecSettingsBtn');
        const settingsDrawer = workspaceEl.querySelector('#cfrecSettingsDrawer');
        settingsBtn.addEventListener('click', () => {
            state.settingsOpen = !state.settingsOpen;
            settingsBtn.classList.toggle('active', state.settingsOpen);
            settingsDrawer.classList.toggle('open', state.settingsOpen);
        });

        workspaceEl.querySelector('#cfrecSaveBackendBtn').addEventListener('click', () => {
            const val = workspaceEl.querySelector('#cfrecBackendInput').value.trim();
            if (val) {
                localStorage.setItem(STORAGE_KEY_BACKEND, val);
                showToast('已保存后端服务地址', 'success');
            }
        });

        workspaceEl.querySelector('#cfrecClearSkippedBtn').addEventListener('click', () => {
            state.skippedIds = [];
            saveSkippedIds();
            ensureCloudToken().then(() => requestCloudApi('DELETE', '/api/v1/skips'));
            syncControlsToDOM();
            showToast('已清空本地与云端跳过列表', 'success');
        });

        const tokenInputEl = workspaceEl.querySelector('#cfrecCloudTokenInput');
        const toggleTokenVisBtn = workspaceEl.querySelector('#cfrecToggleTokenVis');
        if (tokenInputEl) {
            tokenInputEl.addEventListener('input', () => {
                state.tokenInputDirty = true;
            });
        }
        if (toggleTokenVisBtn && tokenInputEl) {
            toggleTokenVisBtn.addEventListener('click', () => {
                const show = tokenInputEl.type === 'password';
                tokenInputEl.type = show ? 'text' : 'password';
                toggleTokenVisBtn.innerHTML = show ? ICONS.eyeOff : ICONS.eye;
                toggleTokenVisBtn.title = show ? '隐藏密钥' : '显示密钥';
            });
        }

        workspaceEl.querySelector('#cfrecCopyTokenBtn').addEventListener('click', () => {
            const val = (state.apiKey || (tokenInputEl ? tokenInputEl.value : '') || '').trim();
            if (!val) {
                showToast('请先完成 CF 账号绑定后再复制专属 API Key', 'info');
                return;
            }
            copyTextReliable(val, '已复制专属 API Key');
        });

        workspaceEl.querySelector('#cfrecImportTokenBtn').addEventListener('click', async () => {
            const rawVal = tokenInputEl ? tokenInputEl.value : '';
            const val = String(rawVal || '').trim().replace(/^["']|["']$/g, '');
            if (val.length < 16) {
                showToast('请输入有效的专属 API Key (cfk_...)', 'error');
                return;
            }
            const importBtn = workspaceEl.querySelector('#cfrecImportTokenBtn');
            if (importBtn) {
                importBtn.disabled = true;
                importBtn.textContent = '登录中...';
            }
            const loginRes = await requestCloudApi('POST', '/api/v1/auth/login-key', {
                key: val,
                device_label: 'tampermonkey',
                session_mode: 'long',
                ttl_days: 0,
                remember_device: false
            }, false);
            if (importBtn) {
                importBtn.disabled = false;
                importBtn.textContent = '导入密钥并同步';
            }
            if (!loginRes.ok || !loginRes.data || !loginRes.data.token) {
                if (loginRes.status === 401 || loginRes.status === 400) {
                    showToast((loginRes.data && loginRes.data.detail) || '密钥无效或已重置，请核对后重试', 'error');
                } else {
                    showToast(`连接云端失败（当前后端：${getBackendUrl()}），请确认后端地址为 ${DEFAULT_BACKEND_URL}`, 'error');
                }
                return;
            }

            state.cloudToken = loginRes.data.token;
            state.apiKey = loginRes.data.api_key || val;
            state.verifiedHandle = loginRes.data.verified_handle || '';
            state.isVerified = Boolean(loginRes.data.is_verified);
            state.workspaceUpdatedAt = 0;
            state.tokenInputDirty = false;
            writePersist(STORAGE_KEY_CLOUD_TOKEN, state.cloudToken);
            writePersist(STORAGE_KEY_CLOUD_VERIFIED, state.isVerified ? '1' : '0');
            if (tokenInputEl) {
                tokenInputEl.value = state.apiKey;
                tokenInputEl.type = 'password';
                if (toggleTokenVisBtn) {
                    toggleTokenVisBtn.innerHTML = ICONS.eye;
                    toggleTokenVisBtn.title = '显示密钥';
                }
            }
            await syncCloudUserData(true);
            const who = state.verifiedHandle ? `（${state.verifiedHandle}）` : '';
            showToast(`已通过专属密钥登录${who}，同步 ${state.bookmarks.length} 道补题本与当前题单`, 'success');
        });

        workspaceEl.querySelectorAll('#cfrecBmFilterSeg .cfrec-seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.bookmarkFilter = btn.getAttribute('data-bm-filter') || 'all';
                syncControlsToDOM();
                renderWorkspaceList();
            });
        });

        workspaceEl.querySelector('#cfrecRecentOnlyBtn').addEventListener('click', () => {
            const prefs = getModePrefs();
            prefs.recentOnly = !prefs.recentOnly;
            saveSettings();
            syncControlsToDOM();
        });

        workspaceEl.querySelector('#cfrecNoInteractiveBtn').addEventListener('click', () => {
            const prefs = getModePrefs();
            prefs.excludeInteractive = !prefs.excludeInteractive;
            saveSettings();
            syncControlsToDOM();
        });

        // Mode 切换（个人与团队数据完全隔离）
        workspaceEl.querySelectorAll('#cfrecModeSeg .cfrec-seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                switchMode(btn.getAttribute('data-mode'));
            });
        });

        // 难度档位切换（按当前模式独立保存）
        workspaceEl.querySelectorAll('#cfrecDiffSeg .cfrec-seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                getModePrefs().difficultyMode = btn.getAttribute('data-diff');
                saveSettings();
                syncControlsToDOM();
            });
        });

        // 题量切换（按当前模式独立保存）
        workspaceEl.querySelectorAll('#cfrecCountSeg .cfrec-seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                getModePrefs().count = Number(btn.getAttribute('data-count')) || (state.mode === 'team' ? 6 : 4);
                saveSettings();
                syncControlsToDOM();
            });
        });

        // 换一批按钮
        workspaceEl.querySelector('#cfrecRefreshBtn').addEventListener('click', () => {
            saveSettings();
            fetchRecommendations();
        });

        // 输入框联动 & 回车即刷新
        const guestInput = workspaceEl.querySelector('#cfrecGuestInput');
        guestInput.addEventListener('input', () => {
            state.guestTarget = guestInput.value;
            saveSettings();
            syncGuestPresetChips();
            renderWorkspaceHeader();
        });
        guestInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') fetchRecommendations();
        });

        workspaceEl.querySelectorAll('#cfrecGuestPresets .cfrec-mini-chip').forEach((chip) => {
            chip.addEventListener('click', () => {
                const r = chip.getAttribute('data-preset');
                state.guestTarget = state.guestTarget.trim() === r ? '' : r;
                guestInput.value = state.guestTarget;
                saveSettings();
                syncGuestPresetChips();
                renderWorkspaceHeader();
                fetchRecommendations();
            });
        });

        const addMemberInput = workspaceEl.querySelector('#cfrecAddMemberInput');
        const addMemberBtn = workspaceEl.querySelector('#cfrecAddMemberBtn');
        addMemberBtn.addEventListener('click', () => {
            addTeamMembersByInput(addMemberInput.value);
        });
        addMemberInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                addTeamMembersByInput(addMemberInput.value);
            }
        });
        addMemberInput.addEventListener('input', () => {
            if (state.teamError) {
                state.teamError = '';
                renderTeamRoster();
            }
        });

        const teamRatingInput = workspaceEl.querySelector('#cfrecTeamRatingInput');
        teamRatingInput.addEventListener('input', () => {
            state.teamRating = teamRatingInput.value;
            saveSettings();
            renderTeamRoster();
        });
        teamRatingInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') fetchRecommendations();
        });

        const tagsInput = workspaceEl.querySelector('#cfrecTagsInput');
        tagsInput.addEventListener('input', () => {
            getModePrefs().tags = tagsInput.value;
            saveSettings();
            syncHotTagChips();
        });
        tagsInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') fetchRecommendations();
        });

        workspaceEl.querySelectorAll('#cfrecHotTagChips .cfrec-tag-chip').forEach((chip) => {
            chip.addEventListener('click', () => {
                const tag = chip.getAttribute('data-tag');
                const current = getSelectedTagList();
                const idx = current.indexOf(tag);
                if (idx >= 0) {
                    current.splice(idx, 1);
                } else {
                    current.push(tag);
                }
                const joined = current.join(', ');
                getModePrefs().tags = joined;
                tagsInput.value = joined;
                saveSettings();
                syncHotTagChips();
            });
        });

        // 防剧透开关（checked = 防剧透开启 = !state.showSpoilers）
        const spoilerFreeToggle = workspaceEl.querySelector('#cfrecSpoilerFreeToggle');
        spoilerFreeToggle.addEventListener('change', () => {
            state.showSpoilers = !spoilerFreeToggle.checked;
            saveSettings();
            renderWorkspaceList();
        });
    }

    function syncGuestPresetChips() {
        if (!workspaceEl) return;
        const cur = state.guestTarget.trim();
        workspaceEl.querySelectorAll('#cfrecGuestPresets .cfrec-mini-chip').forEach((chip) => {
            chip.classList.toggle('active', chip.getAttribute('data-preset') === cur);
        });
    }

    function syncHotTagChips() {
        if (!workspaceEl) return;
        const selected = new Set(getSelectedTagList());
        workspaceEl.querySelectorAll('#cfrecHotTagChips .cfrec-tag-chip').forEach((chip) => {
            chip.classList.toggle('active', selected.has(chip.getAttribute('data-tag')));
        });
    }

    function syncControlsToDOM() {
        if (!workspaceEl) return;
        const loggedIn = getLoggedInUsername();
        const prefs = getModePrefs();

        workspaceEl.querySelectorAll('#cfrecModeSeg .cfrec-seg-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-mode') === state.mode);
        });
        workspaceEl.querySelectorAll('#cfrecDiffSeg .cfrec-seg-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-diff') === prefs.difficultyMode);
        });
        workspaceEl.querySelectorAll('#cfrecCountSeg .cfrec-seg-btn').forEach((btn) => {
            btn.classList.toggle('active', Number(btn.getAttribute('data-count')) === prefs.count);
        });

        workspaceEl.querySelector('#cfrecGuestRow').classList.toggle('visible', !loggedIn && (state.mode === 'personal' || state.mode === 'upsolve'));
        workspaceEl.querySelector('#cfrecTeamRow').classList.toggle('visible', state.mode === 'team');
        const bmToolbar = workspaceEl.querySelector('#cfrecBmToolbar');
        if (bmToolbar) bmToolbar.classList.toggle('visible', state.mode === 'bookmarks');
        const tagsToolbar = workspaceEl.querySelector('.cfrec-tags-toolbar');
        if (tagsToolbar) tagsToolbar.style.display = state.mode === 'bookmarks' ? 'none' : 'flex';
        const diffSeg = workspaceEl.querySelector('#cfrecDiffSeg');
        if (diffSeg) diffSeg.style.display = state.mode === 'bookmarks' ? 'none' : 'inline-flex';
        const countSeg = workspaceEl.querySelector('#cfrecCountSeg');
        if (countSeg) countSeg.style.display = state.mode === 'bookmarks' ? 'none' : 'inline-flex';

        const bmCountEl = workspaceEl.querySelector('#cfrecBmTabCount');
        if (bmCountEl) bmCountEl.textContent = state.bookmarks.length > 0 ? `(${state.bookmarks.length})` : '';
        workspaceEl.querySelectorAll('#cfrecBmFilterSeg .cfrec-seg-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-bm-filter') === state.bookmarkFilter);
        });
        const tokenInput = workspaceEl.querySelector('#cfrecCloudTokenInput');
        if (tokenInput && !state.tokenInputDirty && document.activeElement !== tokenInput) {
            tokenInput.value = state.isVerified ? (state.apiKey || '') : '';
        }

        const guestInput = workspaceEl.querySelector('#cfrecGuestInput');
        if (guestInput.value !== state.guestTarget) guestInput.value = state.guestTarget;
        const teamRatingInput = workspaceEl.querySelector('#cfrecTeamRatingInput');
        if (teamRatingInput.value !== state.teamRating) teamRatingInput.value = state.teamRating;
        const tagsInput = workspaceEl.querySelector('#cfrecTagsInput');
        if (tagsInput.value !== prefs.tags) tagsInput.value = prefs.tags;

        workspaceEl.querySelector('#cfrecSpoilerFreeToggle').checked = !state.showSpoilers;
        const recentOnlyBtn = workspaceEl.querySelector('#cfrecRecentOnlyBtn');
        if (recentOnlyBtn) recentOnlyBtn.classList.toggle('active', Boolean(prefs.recentOnly));
        const noInteractiveBtn = workspaceEl.querySelector('#cfrecNoInteractiveBtn');
        if (noInteractiveBtn) noInteractiveBtn.classList.toggle('active', Boolean(prefs.excludeInteractive));
        const skippedMeta = workspaceEl.querySelector('#cfrecSkippedMeta');
        if (skippedMeta) {
            skippedMeta.textContent = `已跳过 ${state.skippedIds.length} 题`;
        }
        syncGuestPresetChips();
        syncHotTagChips();
        renderTeamRoster();
        renderCeAuthBox();
    }

    function renderTeamRoster() {
        if (!workspaceEl) return;
        const rosterEl = workspaceEl.querySelector('#cfrecAvatarRoster');
        const summaryEl = workspaceEl.querySelector('#cfrecRosterSummary');
        const errorEl = workspaceEl.querySelector('#cfrecTeamError');
        const addBtn = workspaceEl.querySelector('#cfrecAddMemberBtn');

        if (addBtn) {
            addBtn.disabled = state.teamAddLoading;
            addBtn.querySelector('span').textContent = state.teamAddLoading ? '校验中...' : '添加队员';
        }
        if (errorEl) {
            errorEl.textContent = state.teamError || '';
            errorEl.classList.toggle('visible', Boolean(state.teamError));
        }

        const roster = getActiveTeamRoster();
        const loggedIn = getLoggedInUsername();

        if (roster.length === 0) {
            rosterEl.innerHTML = `<span class="cfrec-roster-empty">还没有队员，在上方输入 CF Handle 并回车添加（自动校验头像与 Rating）</span>`;
        } else {
            rosterEl.innerHTML = roster.map((m) => {
                const theme = getRatingTheme(m.rating);
                const ringColor = m.rating > 0 ? theme.fg : '#94a3b8';
                const ratingText = m.rating > 0 ? String(m.rating) : 'Unrated';
                const maxTheme = getRatingTheme(m.maxRating || m.rating);
                const profileUrl = `https://codeforces.com/profile/${encodeURIComponent(m.handle)}`;
                const rankLabel = m.rank || (m.rating > 0 ? theme.label : 'Unrated');
                const locParts = [m.organization, m.city, m.country].filter(Boolean);
                const metaLine = locParts.length > 0
                    ? `<div class="cfrec-mc-meta" title="${escapeHtml(locParts.join(' · '))}">${ICONS.building}<span>${escapeHtml(locParts.join(' · '))}</span></div>`
                    : '';
                const selfBadge = m.isSelf ? `<span class="cfrec-avatar-self-tag">我</span>` : '';
                const removeBtnTitle = m.isSelf ? '本次组单不包含自己' : `移出 ${m.handle}`;

                return `
                    <div class="cfrec-member-slot" style="--cfrec-ring-color:${ringColor};">
                        <a class="cfrec-avatar-link" href="${profileUrl}" target="_blank" rel="noopener" title="${escapeHtml(m.handle)} (${ratingText})">
                            <img class="cfrec-avatar-img" src="${escapeHtml(m.avatar)}" alt="${escapeHtml(m.handle)}" onerror="this.onerror=null;this.src='https://userpic.codeforces.org/no-avatar.jpg';" />
                            ${selfBadge}
                            <span class="cfrec-avatar-rating" style="color:${theme.fg};background:${theme.bg};">${escapeHtml(ratingText)}</span>
                        </a>
                        <button type="button" class="cfrec-avatar-remove" data-remove-handle="${escapeHtml(m.handle)}" title="${escapeHtml(removeBtnTitle)}">&times;</button>

                        <div class="cfrec-member-card">
                            <div class="cfrec-mc-header">
                                <a href="${profileUrl}" target="_blank" rel="noopener">
                                    <img class="cfrec-mc-avatar" src="${escapeHtml(m.avatar)}" alt="${escapeHtml(m.handle)}" onerror="this.onerror=null;this.src='https://userpic.codeforces.org/no-avatar.jpg';" />
                                </a>
                                <div class="cfrec-mc-identity">
                                    <a class="cfrec-mc-handle" href="${profileUrl}" target="_blank" rel="noopener">
                                        ${formatHandleHtml(m.handle, m.rating, m.rank)}
                                    </a>
                                    <div>
                                        <span class="cfrec-mc-rank" style="color:${theme.fg};background:${theme.bg};">${escapeHtml(rankLabel)}</span>
                                    </div>
                                </div>
                            </div>
                            <div class="cfrec-mc-stats">
                                <div>
                                    <div class="cfrec-mc-stat-val" style="color:${m.rating > 0 ? theme.fg : '#64748b'};">${m.rating > 0 ? m.rating : '—'}</div>
                                    <div class="cfrec-mc-stat-lbl">当前 Rating</div>
                                </div>
                                <div>
                                    <div class="cfrec-mc-stat-val" style="color:${m.maxRating > 0 ? maxTheme.fg : '#64748b'};">${m.maxRating > 0 ? m.maxRating : '—'}</div>
                                    <div class="cfrec-mc-stat-lbl">历史最高</div>
                                </div>
                                <div>
                                    <div class="cfrec-mc-stat-val">${m.friendOfCount || 0}</div>
                                    <div class="cfrec-mc-stat-lbl">好友数</div>
                                </div>
                            </div>
                            ${metaLine}
                            <div class="cfrec-mc-footer">
                                <a class="cfrec-mc-profile-btn" href="${profileUrl}" target="_blank" rel="noopener">
                                    <span>查看 CF 主页</span>${ICONS.external}
                                </a>
                                <button type="button" class="cfrec-mc-remove-btn" data-remove-handle="${escapeHtml(m.handle)}">
                                    ${ICONS.trash}<span>${m.isSelf ? '暂不计入' : '移出队伍'}</span>
                                </button>
                            </div>
                        </div>
                    </div>
                `;
            }).join('');

            rosterEl.querySelectorAll('.cfrec-member-slot').forEach((slot) => {
                slot.addEventListener('mouseenter', () => {
                    const card = slot.querySelector('.cfrec-member-card');
                    if (!card) return;
                    const rect = slot.getBoundingClientRect();
                    card.classList.toggle('align-right', rect.left + 286 > window.innerWidth - 12);
                });
            });

            rosterEl.querySelectorAll('[data-remove-handle]').forEach((btn) => {
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    removeTeamMember(btn.getAttribute('data-remove-handle'));
                });
            });
        }

        const ratingsSorted = roster
            .map((m) => (m.rating > 0 ? m.rating : DEFAULT_GUEST_RATING))
            .sort((a, b) => a - b);
        const manualR = /^\d{3,4}$/.test(state.teamRating.trim())
            ? Math.min(3500, Math.max(800, Number(state.teamRating.trim())))
            : null;

        const summaryText = roster.length > 0
            ? (manualR
                ? `${roster.length} 人小队 · 统一目标 ${manualR}`
                : `${roster.length} 人小队 · 分槽 ${ratingsSorted.join(' / ')}`)
            : '';

        const selfToggleHtml = loggedIn
            ? `<label class="cfrec-self-toggle" title="勾选后自动把你当前登录的账号加入团队名单">
                   <input id="cfrecIncludeSelfCb" type="checkbox" ${state.includeSelfInTeam ? 'checked' : ''} />
                   <span>包含自己 (${escapeHtml(loggedIn)})</span>
               </label>`
            : '';

        summaryEl.innerHTML = `${summaryText ? `<span>${escapeHtml(summaryText)}</span>` : ''}${selfToggleHtml}`;
        const selfCb = summaryEl.querySelector('#cfrecIncludeSelfCb');
        if (selfCb) {
            selfCb.addEventListener('change', () => {
                state.includeSelfInTeam = selfCb.checked;
                saveSettings();
                if (state.includeSelfInTeam) {
                    ensureSelfProfile();
                }
                renderTeamRoster();
            });
        }

        const roomBar = workspaceEl.querySelector('#cfrecRoomBar');
        if (roomBar) {
            if (state.activeRoom && state.activeRoom.code) {
                const rm = state.activeRoom;
                const totalP = (rm.problems || []).length;
                const solvedP = Object.keys(state.roomStandings || {}).length;
                roomBar.innerHTML = `
                    <div class="cfrec-room-active-banner">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <span class="cfrec-room-code-pill">${ICONS.trophy} 房间 ${escapeHtml(rm.code)}</span>
                            <button type="button" id="cfrecCopyRoomCodeBtn" class="cfrec-ghost-btn" style="padding:4px 8px;font-size:11px;">${ICONS.copy} 复制码</button>
                            <button type="button" id="cfrecCopyRoomWebUrlBtn" class="cfrec-ghost-btn" style="padding:4px 8px;font-size:11px;">复制网页直链</button>
                            <span class="cfrec-room-timer">${ICONS.clock} <span id="cfrecRoomTimerText">${escapeHtml(formatCountdownText(rm))}</span></span>
                            <span style="font-weight:700;">全队进度 ${solvedP} / ${totalP}</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            ${!rm.started_at ? `<button type="button" id="cfrecStartRoomBtn" class="cfrec-add-btn" style="padding:4px 10px;">开始 2h 计时</button>` : ''}
                            <button type="button" id="cfrecRefreshStandingsBtn" class="cfrec-ghost-btn" style="padding:4px 9px;font-size:11px;" ${state.roomStandingsLoading ? 'disabled' : ''}>${state.roomStandingsLoading ? '拉取中...' : '刷新战况'}</button>
                            <button type="button" id="cfrecLeaveRoomBtn" class="cfrec-ghost-btn" style="padding:4px 9px;font-size:11px;color:#b91c1c;">退出房间</button>
                        </div>
                    </div>
                `;
                roomBar.querySelector('#cfrecCopyRoomCodeBtn').addEventListener('click', () => {
                    try { navigator.clipboard.writeText(rm.code); } catch (_) {}
                    showToast(`已复制房间码 ${rm.code}，发给队友即可同步题单`, 'success');
                });
                roomBar.querySelector('#cfrecCopyRoomWebUrlBtn').addEventListener('click', () => {
                    const shareUrl = `${getBackendUrl()}/?room=${encodeURIComponent(rm.code)}`;
                    try { navigator.clipboard.writeText(shareUrl); } catch (_) {}
                    showToast(`已复制网页版直链（免装插件可直接打开）：${shareUrl}`, 'success');
                });
                const startBtn = roomBar.querySelector('#cfrecStartRoomBtn');
                if (startBtn) startBtn.addEventListener('click', startActiveRoomCountdown);
                roomBar.querySelector('#cfrecRefreshStandingsBtn').addEventListener('click', () => refreshRoomStandings(false));
                roomBar.querySelector('#cfrecLeaveRoomBtn').addEventListener('click', leaveActiveRoom);
            } else {
                roomBar.innerHTML = `
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <button type="button" id="cfrecCreateRoomBtn" class="cfrec-add-btn">
                            ${ICONS.trophy}
                            <span>创建 6 位模拟赛房间</span>
                        </button>
                        <span style="font-size:11.5px;color:#64748b;">生成短码发群里，队友输入即同步同一套题 + 首杀追踪</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <input id="cfrecJoinRoomInput" class="cfrec-input" style="width:130px;padding:5px 9px;font-size:12px;text-transform:uppercase;" maxlength="10" placeholder="输入房间码" />
                        <button type="button" id="cfrecJoinRoomBtn" class="cfrec-ghost-btn" style="padding:5px 10px;">加入房间</button>
                    </div>
                `;
                roomBar.querySelector('#cfrecCreateRoomBtn').addEventListener('click', createTeamContestRoom);
                const joinInput = roomBar.querySelector('#cfrecJoinRoomInput');
                roomBar.querySelector('#cfrecJoinRoomBtn').addEventListener('click', () => joinTeamContestRoom(joinInput.value));
                joinInput.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') joinTeamContestRoom(joinInput.value);
                });
            }
        }
    }

    function buildRadarSvg(tagsList, baseRating) {
        const coreAxes = [
            { key: 'dp', label: 'DP' },
            { key: 'greedy', label: '贪心' },
            { key: 'graphs', label: '图论' },
            { key: 'trees', label: '树' },
            { key: 'data structures', label: '数据结构' },
            { key: 'binary search', label: '二分' },
            { key: 'math', label: '数学' },
            { key: 'constructive algorithms', label: '构造' }
        ];
        const map = new Map((tagsList || []).map((t) => [t.tag, t]));
        const cx = 115;
        const cy = 112;
        const maxR = 72;
        const minRating = Math.max(800, baseRating - 450);
        const maxRating = Math.min(3500, baseRating + 450);
        const norm = (val) => Math.max(0.12, Math.min(1.0, (val - minRating) / Math.max(1, maxRating - minRating)));

        const angleOf = (i) => -Math.PI / 2 + (2 * Math.PI * i) / coreAxes.length;
        const pt = (r, i) => [cx + r * Math.cos(angleOf(i)), cy + r * Math.sin(angleOf(i))];

        const rings = [0.33, 0.66, 1.0].map((frac) => {
            const pts = coreAxes.map((_, i) => pt(maxR * frac, i).map((v) => v.toFixed(1)).join(',')).join(' ');
            return `<polygon points="${pts}" fill="none" stroke="#e2e8f0" stroke-width="1"/>`;
        }).join('');

        const baseFrac = norm(baseRating);
        const basePts = coreAxes.map((_, i) => pt(maxR * baseFrac, i).map((v) => v.toFixed(1)).join(',')).join(' ');
        const spokes = coreAxes.map((_, i) => {
            const [x, y] = pt(maxR, i);
            return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>`;
        }).join('');

        const dataPts = coreAxes.map((ax, i) => {
            const info = map.get(ax.key);
            const theta = info ? info.theta : Math.max(800, baseRating - 100);
            return pt(maxR * norm(theta), i).map((v) => v.toFixed(1)).join(',');
        }).join(' ');

        const labels = coreAxes.map((ax, i) => {
            const [x, y] = pt(maxR + 18, i);
            const info = map.get(ax.key);
            const fill = info && info.struggled ? '#dc2626' : '#475569';
            return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="${fill}">${ax.label}</text>`;
        }).join('');

        return `
            <svg viewBox="0 0 230 224" width="224" height="218" style="display:block;">
                ${rings}
                ${spokes}
                <polygon points="${basePts}" fill="none" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="3,3"/>
                <polygon points="${dataPts}" fill="rgba(37, 99, 235, 0.2)" stroke="#2563eb" stroke-width="2"/>
                ${labels}
            </svg>
            <div style="font-size:11px;color:#64748b;margin-top:-2px;">虚线 = 当前全局 Rating (${baseRating})</div>
        `;
    }

    function renderProfileDrawer() {
        if (!workspaceEl) return;
        const drawer = workspaceEl.querySelector('#cfrecProfileDrawer');
        if (!drawer) return;
        drawer.classList.toggle('open', state.profileDrawerOpen);
        if (!state.profileDrawerOpen) return;

        const handle = getActivePersonalHandle();
        if (!handle) {
            drawer.innerHTML = `<div style="font-size:12.5px;color:#64748b;text-align:center;padding:12px;">请先登录 Codeforces 账号，或在下方输入指定 Handle 后查看分 Tag MAP-IRT 能力诊断。</div>`;
            return;
        }
        if (state.profileDiagLoading) {
            drawer.innerHTML = `<div style="font-size:12.5px;color:#64748b;text-align:center;padding:16px;">正在基于时间衰减 MAP-IRT 计算 ${escapeHtml(handle)} 的各算法维度能力...</div>`;
            return;
        }
        const diag = state.profileDiagData;
        if (!diag || !Array.isArray(diag.tags)) {
            drawer.innerHTML = `<div style="font-size:12.5px;color:#64748b;text-align:center;padding:12px;">暂无诊断数据，请稍后重试。</div>`;
            return;
        }

        const radarSvg = buildRadarSvg(diag.tags, diag.rating || 1100);
        const barsHtml = diag.tags.slice(0, 14).map((t) => {
            const pct = Math.max(8, Math.min(100, Math.round(((t.theta - 800) / (3200 - 800)) * 100)));
            const barColor = t.struggled ? '#dc2626' : (t.delta >= 40 ? '#10b981' : (t.delta <= -80 ? '#f59e0b' : '#2563eb'));
            const deltaStr = t.delta >= 0 ? `+${t.delta}` : `${t.delta}`;
            const preHint = t.struggled && Array.isArray(t.prereqs) && t.prereqs.length > 0
                ? `前置建议: ${t.prereqs.slice(0, 2).join(', ')}`
                : `已 AC ${t.solved} 题`;
            const errBadge = formatMistakeBadge(t.dominant_error);
            return `
                <div class="cfrec-tag-bar-item ${t.struggled ? 'struggled' : ''}" data-diag-tag="${escapeHtml(t.tag)}" title="点击立即生成 ${escapeHtml(t.tag)} 专项补强题单">
                    <div class="cfrec-tag-bar-top">
                        <span class="cfrec-tag-bar-name">${escapeHtml(t.tag)}${t.struggled ? ' <span class="cfrec-struggle-badge">卡壳</span>' : ''}${errBadge}</span>
                        <span class="cfrec-tag-bar-score" style="color:${barColor};">${t.theta} (${deltaStr})</span>
                    </div>
                    <div class="cfrec-tag-bar-track">
                        <div class="cfrec-tag-bar-fill" style="width:${pct}%;background:${barColor};"></div>
                    </div>
                    <div class="cfrec-tag-bar-meta">
                        <span>${escapeHtml(preHint)}</span>
                        <span>点此专练 →</span>
                    </div>
                </div>
            `;
        }).join('');

        const errDiag = diag.error_diagnostics || {};
        const totalErrs = (Number(errDiag.tle) || 0) + (Number(errDiag.early_wa) || 0) + (Number(errDiag.late_wa) || 0);
        const errSummaryChip = totalErrs > 0
            ? `<span style="margin-left:8px;padding:2px 8px;border-radius:999px;background:#f1f5f9;color:#334155;font-size:11px;">错因分布：TLE ${errDiag.tle || 0} · 边界WA ${errDiag.early_wa || 0} · 反例WA ${errDiag.late_wa || 0}</span>`
            : '';

        drawer.innerHTML = `
            <div class="cfrec-prof-header">
                <div class="cfrec-prof-title">${ICONS.radar}<span>${escapeHtml(diag.username || handle)} · 分 Tag MAP-IRT 能力与错因诊断</span></div>
                <div class="cfrec-prof-summary">
                    全局 Rating <strong>${diag.rating}</strong> · 累计 AC <strong>${diag.total_solved}</strong> 题 · 参赛 <strong>${diag.participated_contests}</strong> 场${errSummaryChip}
                    <button type="button" id="cfrecRefreshDiagBtn" class="cfrec-ghost-btn" style="margin-left:8px;padding:3px 8px;font-size:11px;">重新计算</button>
                </div>
            </div>
            <div class="cfrec-prof-body">
                <div class="cfrec-radar-wrap">${radarSvg}</div>
                <div class="cfrec-tag-bars">${barsHtml}</div>
            </div>
        `;

        drawer.querySelector('#cfrecRefreshDiagBtn').addEventListener('click', () => {
            fetchProfileDiagnosis(true);
        });
        drawer.querySelectorAll('[data-diag-tag]').forEach((el) => {
            el.addEventListener('click', () => {
                const tag = el.getAttribute('data-diag-tag');
                state.mode = 'personal';
                state.modePrefs.personal.tags = tag;
                saveSettings();
                syncControlsToDOM();
                fetchRecommendations(false, 'personal');
                showToast(`已切换至 ${tag} 专项补强训练`, 'info');
            });
        });
    }

    function renderWorkspaceHeader() {
        if (!workspaceEl) return;
        const pillEl = workspaceEl.querySelector('#cfrecIdentityPill');
        const subEl = workspaceEl.querySelector('#cfrecHeroSub');
        const refreshBtn = workspaceEl.querySelector('#cfrecRefreshBtn');
        const loading = isModeLoading(state.mode);
        const activeCache = getActiveCache(state.mode);

        if (refreshBtn) {
            refreshBtn.style.display = state.mode === 'bookmarks' ? 'none' : 'inline-flex';
            refreshBtn.disabled = loading;
            refreshBtn.classList.toggle('cfrec-spinning', loading);
            const btnText = state.mode === 'team'
                ? '生成团队题单'
                : (state.mode === 'upsolve' ? '换一批补题' : '换一批');
            refreshBtn.querySelector('span').textContent = loading ? '推荐中...' : btnText;
        }

        const loggedIn = getLoggedInUsername();
        const personalCache = getActiveCache('personal');
        const r = state.resolvedRating || (personalCache && personalCache.rating);

        if (loggedIn) {
            pillEl.className = 'cfrec-identity-pill logged-in';
            pillEl.innerHTML = `<span class="cfrec-status-dot"></span><span>${escapeHtml(loggedIn)}${r && state.mode !== 'team' ? ` · Rating ${r}` : ''}</span>`;
        } else {
            pillEl.className = 'cfrec-identity-pill guest';
            const parsed = parseGuestTarget(state.guestTarget);
            let label = `未登录 · 默认 ${DEFAULT_GUEST_RATING}`;
            if (parsed.username) {
                label = `未登录 · 指定 ${parsed.username}`;
            } else if (state.guestTarget.trim() && parsed.manualRating) {
                label = `未登录 · 目标 ${parsed.manualRating}`;
            }
            pillEl.innerHTML = `<span class="cfrec-status-dot"></span><span>${escapeHtml(label)}</span>`;
        }

        const modeDesc = state.mode === 'team'
            ? '按队员各自水平搭配梯度题单，支持 6 位房间码与网页版同步'
            : (state.mode === 'upsolve'
                ? '从你近期打过的比赛里挑出还没 AC 且值得补的题'
                : '根据你的做题记录和各专题水平挑题，已与网页版实时同步');
        const modeLabel = state.mode === 'team' ? '团队题单' : (state.mode === 'upsolve' ? '补题单' : '个人题单');
        const timePart = activeCache && activeCache.updatedAt
            ? `<span>${modeLabel}更新于 ${formatTime(activeCache.updatedAt)}</span>`
            : '';
        const loginLink = !loggedIn
            ? `<a href="/enter" style="color:#2563eb;font-weight:600;">去登录 CF 账号 ↗</a>`
            : '';
        subEl.innerHTML = `<span>${modeDesc}</span>${timePart}${loginLink}`;
    }

    function renderWorkspaceList() {
        if (!workspaceEl) return;
        const gridEl = workspaceEl.querySelector('#cfrecProblemGrid');
        const acBanner = workspaceEl.querySelector('#cfrecAcBanner');
        const acBannerText = workspaceEl.querySelector('#cfrecAcBannerText');
        const loading = isModeLoading(state.mode);
        const prefs = getModePrefs(state.mode);
        const activeCache = getActiveCache(state.mode);
        const revealedSet = revealedByMode[normalizeMode(state.mode)];

        if (loading) {
            if (acBanner) acBanner.classList.remove('visible');
            gridEl.innerHTML = Array.from({ length: prefs.count }).map(() => `
                <div class="cfrec-skeleton-card">
                    <div style="display:flex;justify-content:space-between;gap:12px;">
                        <div class="cfrec-skel-line" style="width:68%;height:16px;"></div>
                        <div class="cfrec-skel-line" style="width:58px;height:22px;border-radius:999px;"></div>
                    </div>
                    <div class="cfrec-skel-line" style="width:100%;height:8px;"></div>
                    <div class="cfrec-skel-line" style="width:86%;height:28px;"></div>
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                        <div class="cfrec-skel-line" style="width:45%;height:20px;"></div>
                        <div class="cfrec-skel-line" style="width:74px;height:28px;border-radius:8px;"></div>
                    </div>
                </div>
            `).join('');
            return;
        }

        const list = state.mode === 'bookmarks'
            ? state.bookmarks.filter((p) => {
                const isAc = state.userSolvedSet.has(String(p.id || ''));
                if (state.bookmarkFilter === 'todo') return !isAc;
                if (state.bookmarkFilter === 'ac') return isAc;
                return true;
            })
            : ((activeCache && activeCache.data && activeCache.data.feedList) || []);

        if (list.length === 0) {
            if (acBanner) acBanner.classList.remove('visible');
            if (state.mode === 'bookmarks') {
                gridEl.innerHTML = `<div class="cfrec-empty-state">补题本里还没有题目：在任意推荐卡片点击 <strong>☆</strong> 即可云端收藏并记录补题笔记！</div>`;
                return;
            }
            const msg = state.mode === 'team'
                ? '还没有生成团队训练题单：先在上方添加队友（或确认队伍成员），再点击右上角“生成团队题单”。'
                : (state.mode === 'upsolve'
                    ? (getActivePersonalHandle()
                        ? '暂无可补的赛时未 AC 题（或者还未同步提交），点击下方按钮刷新。'
                        : '赛后补题需要知道你的 CF Handle：请先登录，或在上方输入你的 Handle 后再点补题。')
                    : '暂无个人推荐题目，可以尝试放宽 Tag 筛选或点击右上角“换一批”。');
            gridEl.innerHTML = `
                <div class="cfrec-empty-state">
                    <div style="margin-bottom:10px;">${msg}</div>
                    <button type="button" id="cfrecEmptyFetchBtn" class="cfrec-primary-btn" style="margin:0 auto;">
                        ${ICONS.refresh}
                        <span>${state.mode === 'team' ? '立即生成团队题单' : (state.mode === 'upsolve' ? '扫描可补题目' : '获取个人推荐')}</span>
                    </button>
                </div>
            `;
            const emptyBtn = gridEl.querySelector('#cfrecEmptyFetchBtn');
            if (emptyBtn) {
                emptyBtn.addEventListener('click', () => fetchRecommendations(false, state.mode));
            }
            return;
        }

        const acCount = state.mode === 'bookmarks'
            ? 0
            : list.filter((p) => state.userSolvedSet.has(String(p.id || ''))).length;
        if (acBanner && acBannerText) {
            acBanner.classList.toggle('visible', acCount > 0);
            if (acCount > 0) {
                acBannerText.textContent = `🎉 当前题单你已 AC 了 ${acCount} / ${list.length} 题！`;
            }
        }

        const globalShowTags = state.showSpoilers;

        gridEl.innerHTML = list.map((problem) => {
            const pid = String(problem.id || '');
            const showTags = globalShowTags || revealedSet.has(pid);
            const theme = getRatingTheme(problem.rating);
            const isAc = state.userSolvedSet.has(pid);
            const isTry = !isAc && state.userAttemptedSet.has(pid);
            const cardCls = isAc ? 'cfrec-card is-solved' : (isTry ? 'cfrec-card is-attempted' : 'cfrec-card');
            const verdictHtml = isAc
                ? `<span class="cfrec-verdict-pill ac">${ICONS.check} 已 AC</span>`
                : (isTry ? `<span class="cfrec-verdict-pill try">⚡ 尝试中</span>` : '');

            const hasProb = typeof problem.solve_prob === 'number' && problem.solve_prob > 0;
            const probPct = hasProb ? Math.min(100, Math.max(1, Math.round(problem.solve_prob * 100))) : 0;
            const probColor = getProbColor(problem.solve_prob || 0.5);

            const probHtml = hasProb ? `
                <div class="cfrec-prob-block">
                    <div class="cfrec-prob-header">
                        <span>预计攻克率 <span class="cfrec-prob-val" style="color:${probColor};">${probPct}%</span></span>
                        <span>AC ${escapeHtml(formatSolvedCount(problem.solved))}</span>
                    </div>
                    <div class="cfrec-prob-track">
                        <div class="cfrec-prob-fill" style="width:${probPct}%;background:${probColor};"></div>
                    </div>
                </div>
            ` : `
                <div class="cfrec-prob-header">
                    <span>通过人数 AC ${escapeHtml(formatSolvedCount(problem.solved))}</span>
                </div>
            `;

            const displayReason = showTags
                ? problem.reason
                : sanitizeReasonForSpoilerFree(problem.reason);
            const reasonHtml = displayReason ? `
                <div class="cfrec-reason">
                    <span class="cfrec-reason-icon">${ICONS.compass}</span>
                    <span>${escapeHtml(displayReason)}</span>
                </div>
            ` : '';

            const officialTags = (problem.tag || []);
            const analyzedTags = (problem.analyzed_tag || []).filter((t) => !officialTags.includes(t));
            const totalTagCnt = officialTags.length + analyzedTags.length;

            let tagsHtml = '';
            if (showTags) {
                const badges = officialTags.map((t) => `<span class="cfrec-tag-pill">${escapeHtml(t)}</span>`)
                    .concat(analyzedTags.map((t) => `<span class="cfrec-tag-pill analyzed" title="离线分类器预测标签">${escapeHtml(t)}</span>`))
                    .join('');
                const hideBtn = !globalShowTags
                    ? `<button type="button" class="cfrec-peek-btn" data-toggle-pid="${escapeHtml(pid)}">${ICONS.eyeOff} 隐藏</button>`
                    : '';
                tagsHtml = `${badges || '<span style="font-size:11px;color:#94a3b8;">无官方标签</span>'}${hideBtn}`;
            } else if (totalTagCnt > 0) {
                tagsHtml = `<button type="button" class="cfrec-peek-btn" data-toggle-pid="${escapeHtml(pid)}">${ICONS.eye} 偷看标签 (${totalTagCnt})</button>`;
            } else {
                tagsHtml = '<span style="font-size:11px;color:#94a3b8;">无标签</span>';
            }

            const starred = isBookmarked(pid);
            const roomStat = (state.mode === 'team' && state.activeRoom && state.roomStandings)
                ? state.roomStandings[pid]
                : null;
            const fbHtml = roomStat && roomStat.firstBlood
                ? `<div class="cfrec-fb-row">
                       <span>🏆 首杀</span>
                       <img class="cfrec-fb-avatar" src="${escapeHtml(roomStat.firstBlood.avatar)}" alt="${escapeHtml(roomStat.firstBlood.handle)}" />
                       <span>${escapeHtml(roomStat.firstBlood.handle)}</span>
                       ${roomStat.solvers.length > 1 ? `<span style="margin-left:auto;color:#b45309;">共 ${roomStat.solvers.length} 人 AC</span>` : ''}
                   </div>`
                : '';
            const noteHtml = state.mode === 'bookmarks'
                ? `<input type="text" class="cfrec-note-box" data-note-pid="${escapeHtml(pid)}" value="${escapeHtml(problem.note || '')}" placeholder="写点补题思路或复盘笔记（回车或失焦自动云端保存）" />`
                : '';

            return `
                <div class="${cardCls}" data-card-url="${escapeHtml(problem.url)}">
                    <div class="cfrec-card-top">
                        <div class="cfrec-card-title-wrap">
                            ${verdictHtml}<span class="cfrec-pid-badge">${escapeHtml(pid)}</span>
                            <a class="cfrec-card-title" href="${escapeHtml(problem.url)}" target="_blank" rel="noopener">${escapeHtml(problem.title)}</a>
                        </div>
                        <span class="cfrec-rating-pill" style="color:${theme.fg};background:${theme.bg};" title="${theme.label}">
                            <span class="cfrec-rating-dot"></span>${escapeHtml(problem.rating)}
                        </span>
                    </div>
                    ${fbHtml}
                    ${probHtml}
                    ${reasonHtml}
                    ${noteHtml}
                    <div class="cfrec-card-bottom">
                        <div class="cfrec-card-tags">${tagsHtml}</div>
                        <div class="cfrec-card-actions">
                            <button type="button" class="cfrec-star-btn ${starred ? 'starred' : ''}" data-star-pid="${escapeHtml(pid)}" title="${starred ? '移出云端补题本' : '收藏到云端补题本'}">
                                ${starred ? ICONS.starFilled : ICONS.star}
                            </button>
                            ${state.mode !== 'bookmarks' ? `<button type="button" class="cfrec-skip-btn" data-skip-pid="${escapeHtml(pid)}" title="跳过此题并补换一道新题（后续不再推荐）">${ICONS.skip}<span>跳过</span></button>` : ''}
                            <a class="cfrec-solve-btn" href="${escapeHtml(problem.url)}" target="_blank" rel="noopener">
                                <span>去做题</span>${ICONS.external}
                            </a>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        gridEl.querySelectorAll('.cfrec-card[data-card-url]').forEach((card) => {
            card.addEventListener('click', (e) => {
                if (e.target.closest('a, button, input, textarea, select, .cfrec-card-actions')) return;
                const sel = window.getSelection ? window.getSelection().toString() : '';
                if (sel) return;
                const pidEl = card.querySelector('.cfrec-pid-badge');
                if (state.mode === 'personal' && pidEl) reportPluginExperimentEvent('click', pidEl.textContent.trim());
                const u = card.getAttribute('data-card-url');
                if (u) window.open(u, '_blank', 'noopener,noreferrer');
            });
        });
        gridEl.querySelectorAll('.cfrec-card-title, .cfrec-solve-btn').forEach((link) => {
            link.addEventListener('click', () => {
                const card = link.closest('.cfrec-card');
                const pidEl = card && card.querySelector('.cfrec-pid-badge');
                if (state.mode === 'personal' && pidEl) reportPluginExperimentEvent('click', pidEl.textContent.trim());
            });
        });

        gridEl.querySelectorAll('.cfrec-peek-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const pid = btn.getAttribute('data-toggle-pid');
                if (!pid) return;
                if (revealedSet.has(pid)) {
                    revealedSet.delete(pid);
                } else {
                    revealedSet.add(pid);
                }
                renderWorkspaceList();
            });
        });

        gridEl.querySelectorAll('.cfrec-star-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const pid = btn.getAttribute('data-star-pid');
                const prob = list.find((p) => String(p.id) === String(pid));
                if (prob) toggleBookmarkProblem(prob);
            });
        });

        gridEl.querySelectorAll('.cfrec-note-box').forEach((input) => {
            const pid = input.getAttribute('data-note-pid');
            input.addEventListener('blur', () => saveBookmarkNote(pid, input.value));
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    input.blur();
                }
            });
        });

        gridEl.querySelectorAll('.cfrec-skip-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const pid = btn.getAttribute('data-skip-pid');
                skipAndReplaceProblem(pid, btn);
            });
        });
    }

    function renderLoadingStates() {
        renderSidebar();
        renderWorkspaceHeader();
        renderWorkspaceList();
    }

    function renderAll() {
        syncControlsToDOM();
        renderSidebar();
        renderWorkspaceHeader();
        renderWorkspaceList();
    }

    // ==================== 顶部导航栏入口 ====================
    function mountNavEntry() {
        const menuList = document.querySelector('.main-menu-list');
        if (menuList && !document.getElementById('cfrecNavLink')) {
            navItemEl = document.createElement('li');
            navItemEl.className = 'cfrec-nav-item';
            navItemEl.innerHTML = `<a href="#cf-recommend" id="cfrecNavLink" title="打开 CF 智能训练工作台 (Alt+R)"><span class="cfrec-nav-dot"></span>Recommend</a>`;
            menuList.appendChild(navItemEl);
            navItemEl.querySelector('#cfrecNavLink').addEventListener('click', (e) => {
                e.preventDefault();
                toggleWorkspace();
            });
            return;
        }

        // 兜底：若某些特殊页面无顶部主菜单，放一个右下角轻巧按钮
        if (!menuList && !document.getElementById('cfrecFallbackFab')) {
            const fab = document.createElement('button');
            fab.id = 'cfrecFallbackFab';
            fab.className = 'cfrec-fallback-fab';
            fab.innerHTML = `${ICONS.sparkle}<span>智能推题</span>`;
            fab.addEventListener('click', toggleWorkspace);
            document.body.appendChild(fab);
        }
    }

    // ==================== 初始化 ====================
    function init() {
        if (document.getElementById('cfrecWorkspace')) return;
        loadSavedSettings();
        loadAllCaches();
        const personalCache = getActiveCache('personal');
        if (personalCache && personalCache.rating) {
            state.resolvedRating = personalCache.rating;
        }

        mountNavEntry();
        buildSidebarCard();
        buildSimilarSidebarCard();
        buildWorkspace();
        renderAll();

        // 后台拉取当前登录账号名片、做题 AC 状态、云端工作台/补题本/跳过、相似题
        ensureSelfProfile();
        hydrateLegacyTeamMembers();
        syncUserSubmissionStatus(false, true);
        syncCloudUserData(true).then(() => {
            // 若同步完云端仍无个人题单，再静默预拉一批
            if (!getActiveCache('personal') && !isModeLoading('personal')) {
                fetchRecommendations(true, 'personal');
            }
        });
        if (state.activeRoom) {
            startRoomTimers();
            refreshRoomStandings(true);
        }
        if (detectCurrentProblemId()) {
            fetchSimilarProblemsForCurrentPage(false);
        }

        // 切回 CF 标签页时同步最新 AC 状态与网页版云端题单/补题本
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                syncUserSubmissionStatus(false, true);
                syncCloudUserData(false);
            }
        });

        // 快捷键：Alt+R 切换工作台，Esc 返回原页面
        document.addEventListener('keydown', (e) => {
            if (e.altKey && (e.key === 'r' || e.key === 'R')) {
                e.preventDefault();
                toggleWorkspace();
            } else if (e.key === 'Escape' && state.isWorkspaceOpen) {
                closeWorkspace();
            }
        });

        // 1v1 好友对战主动提交上报（检测到交题或出评测结果立刻通知后端核验，秒级同步且大幅降低 CF API 频率）
        initDuelSubmitWatcher();

        // 若带 #cf-recommend 锚点直接打开工作台
        if (window.location.hash === '#cf-recommend') {
            openWorkspace();
        }
    }

    function initDuelSubmitWatcher() {
        const ACTIVE_CACHE_KEY = 'cfrec_tm_active_duels_v1';
        const SENT_SIG_KEY = 'cfrec_tm_duel_sent_sigs_v1';
        const PENDING_SUB_KEY = 'cfrec_tm_pending_duel_sub_v1';
        let activeDuels = [];
        let activePidSet = new Set();

        const getSentMap = () => {
            try { return JSON.parse(sessionStorage.getItem(SENT_SIG_KEY) || '{}') || {}; } catch (_) { return {}; }
        };
        const markSent = (sig) => {
            try {
                const m = getSentMap();
                m[sig] = Date.now();
                const keys = Object.keys(m);
                if (keys.length > 40) delete m[keys[0]];
                sessionStorage.setItem(SENT_SIG_KEY, JSON.stringify(m));
            } catch (_) {}
        };
        const wasSent = (sig) => Boolean(getSentMap()[sig]);

        const loadActiveDuels = async (force = false) => {
            const tok = readPersist(STORAGE_KEY_CLOUD_TOKEN, '').trim();
            if (!tok || readPersist(STORAGE_KEY_CLOUD_VERIFIED, '') !== '1') return [];
            if (!force) {
                try {
                    const cached = JSON.parse(sessionStorage.getItem(ACTIVE_CACHE_KEY) || 'null');
                    if (cached && Date.now() - cached.ts < 20000 && Array.isArray(cached.items)) {
                        activeDuels = cached.items;
                        activePidSet = new Set(activeDuels.flatMap((d) => (d.problem_ids || []).map((x) => String(x).toUpperCase())));
                        return activeDuels;
                    }
                } catch (_) {}
            }
            const res = await requestCloudApi('GET', '/api/v1/duels/my-active', null, true, tok);
            if (res.ok && res.data && Array.isArray(res.data.active)) {
                activeDuels = res.data.active;
                activePidSet = new Set(activeDuels.flatMap((d) => (d.problem_ids || []).map((x) => String(x).toUpperCase())));
                try { sessionStorage.setItem(ACTIVE_CACHE_KEY, JSON.stringify({ ts: Date.now(), items: activeDuels })); } catch (_) {}
            }
            return activeDuels;
        };

        const pushDuelSignal = async (pid, subId, verdict) => {
            const tok = readPersist(STORAGE_KEY_CLOUD_TOKEN, '').trim();
            if (!tok) return;
            const sig = `${subId || 0}:${pid || ''}:${verdict || 'SUBMIT'}`;
            if (wasSent(sig)) return;
            markSent(sig);
            await requestCloudApi('POST', '/api/v1/duels/notify-submit', {
                problem_id: pid || '',
                submission_id: Number(subId) || 0,
                verdict: verdict || ''
            }, true, tok);
        };

        // 1. 监听代码提交表单（包括题面右侧快速提交与 /submit 页）
        document.addEventListener('submit', (e) => {
            const form = e.target;
            if (!form || form.tagName !== 'FORM') return;
            const act = String(form.getAttribute('action') || '');
            const idxInput = form.querySelector('[name="submittedProblemIndex"], [name="submittedProblemCode"]');
            if (!act.includes('/submit') && !idxInput) return;

            let pid = detectCurrentProblemId() || '';
            if (!pid && idxInput) {
                const rawVal = String(idxInput.value || '').trim().toUpperCase();
                if (/^\d+[A-Z]\d*$/.test(rawVal)) {
                    pid = rawVal;
                } else {
                    const m = window.location.pathname.match(/\/contest\/(\d+)/i);
                    if (m && rawVal) pid = `${m[1]}${rawVal}`;
                }
            }
            if (pid) {
                try {
                    sessionStorage.setItem(PENDING_SUB_KEY, JSON.stringify({ pid: pid.toUpperCase(), ts: Date.now() }));
                } catch (_) {}
            }
            if (activeDuels.length > 0 && (!pid || activePidSet.has(pid.toUpperCase()))) {
                pushDuelSignal(pid.toUpperCase(), 0, 'SUBMIT');
            }
        }, true);

        // 2. 在 /my、/status、/submissions 页监听实时判题结果变化，出结果 1 秒内秒报后端核验
        const scanStatusTable = () => {
            if (!activeDuels.length) return false;
            const table = document.querySelector('.status-frame-datatable');
            if (!table) return false;
            const rows = table.querySelectorAll('tr[data-submission-id]');
            let sawTesting = false;
            for (let i = 0; i < Math.min(rows.length, 8); i++) {
                const tr = rows[i];
                const subId = Number(tr.getAttribute('data-submission-id')) || 0;
                const probLink = tr.querySelector('td[data-problemid] a, td.status-small a[href*="/problem/"]');
                if (!probLink) continue;
                const href = String(probLink.getAttribute('href') || '');
                const m = href.match(/\/(?:contest|problemset\/problem)\/(\d+)\/(?:problem\/)?([A-Za-z0-9]+)/i);
                if (!m) continue;
                const pid = `${m[1]}${m[2]}`.toUpperCase();
                if (!activePidSet.has(pid)) continue;

                const vWrap = tr.querySelector('.submissionVerdictWrapper');
                const vAttr = String((vWrap && vWrap.getAttribute('submissionverdict')) || '').toUpperCase();
                const vText = String((vWrap && vWrap.textContent) || '').trim();
                const isPending = !vAttr || vAttr === 'TESTING' || /running|queue/i.test(vText);
                if (isPending) {
                    sawTesting = true;
                } else if (subId > 0) {
                    pushDuelSignal(pid, subId, vAttr || 'DONE');
                }
            }
            return sawTesting;
        };

        const path = window.location.pathname || '';
        const isStatusPage = /\/(my|status|submissions)(\/|$)/i.test(path);
        const isProblemOrSubmit = /\/(problemset\/problem|contest\/\d+|submit)/i.test(path);
        if (!isStatusPage && !isProblemOrSubmit) return;

        let hasRecentSub = false;
        try {
            const p = JSON.parse(sessionStorage.getItem(PENDING_SUB_KEY) || 'null');
            if (p && Date.now() - Number(p.ts || 0) < 120000) hasRecentSub = true;
        } catch (_) {}

        loadActiveDuels(isStatusPage && hasRecentSub).then((items) => {
            if (!items.length || !isStatusPage) return;
            const stillTesting = scanStatusTable();
            if (stillTesting || hasRecentSub) {
                const table = document.querySelector('.status-frame-datatable');
                if (table && typeof MutationObserver === 'function') {
                    const obs = new MutationObserver(() => {
                        const pending = scanStatusTable();
                        if (!pending && !hasRecentSub) obs.disconnect();
                    });
                    obs.observe(table, { childList: true, subtree: true, attributes: true, characterData: true });
                    setTimeout(() => obs.disconnect(), 40000);
                }
                // 补充 3 秒 / 8 秒双保险扫描，兼容 CF 静默局部刷新
                setTimeout(scanStatusTable, 3000);
                setTimeout(scanStatusTable, 8500);
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
