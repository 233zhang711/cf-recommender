// ==UserScript==
// @name         Codeforces Smart Recommender
// @namespace    http://tampermonkey.net/
// @version      3.4
// @description  原生融入 Codeforces 导航栏与侧边栏的现代简洁智能推题工作台（前端分流防限流、防重复换批、单题跳过补换、团队头像名片）
// @author       cf-recommender
// @match        https://codeforces.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      122.51.68.31
// @connect      127.0.0.1
// @connect      localhost
// @connect      codeforces.com
// ==/UserScript==

(function () {
    'use strict';

    const DEFAULT_BACKEND_URL = 'http://122.51.68.31';
    const DEFAULT_GUEST_RATING = 1100;
    const STORAGE_KEY_BACKEND = 'cf_like_backend_url';
    const CLIENT_PROFILE_TTL_MS = 5 * 60 * 1000;
    const clientProfileCache = new Map();
    const STORAGE_KEY_LAST_DATA = 'cf_like_last_recommendations_v3';
    const STORAGE_KEY_SETTINGS = 'cf_like_panel_settings_v2';
    const STORAGE_KEY_TEAM_PROFILES = 'cf_like_team_profiles_v1';
    const STORAGE_KEY_SKIPPED_IDS = 'cf_like_skipped_ids_v1';
    const STORAGE_KEY_RECENT_SHOWN = 'cf_like_recent_shown_v1';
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
        skip: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
    };

    GM_addStyle(`
        :root {
            --cfrec-font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
            --cfrec-bg: #ffffff;
            --cfrec-surface: #f8fafc;
            --cfrec-border: #e2e8f0;
            --cfrec-border-hover: #cbd5e1;
            --cfrec-text: #0f172a;
            --cfrec-text-sub: #475569;
            --cfrec-text-muted: #94a3b8;
            --cfrec-primary: #2563eb;
            --cfrec-primary-hover: #1d4ed8;
            --cfrec-primary-soft: #eff6ff;
            --cfrec-radius-lg: 14px;
            --cfrec-radius-md: 10px;
            --cfrec-radius-sm: 7px;
            --cfrec-shadow: 0 1px 3px rgba(15, 23, 42, 0.05), 0 4px 14px rgba(15, 23, 42, 0.04);
            --cfrec-shadow-hover: 0 8px 24px -6px rgba(15, 23, 42, 0.12), 0 2px 6px rgba(15, 23, 42, 0.05);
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
            color: #1d4ed8 !important;
            font-weight: 600 !important;
        }
        .main-menu-list li.cfrec-nav-item a:hover {
            color: #1e40af !important;
        }
        .main-menu-list li.cfrec-nav-item.cfrec-nav-active {
            border-bottom: 3px solid #2563eb !important;
        }
        .cfrec-nav-dot {
            width: 6px;
            height: 6px;
            border-radius: 999px;
            background: #2563eb;
            display: inline-block;
            box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.2);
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

        /* ==================== 右侧栏紧凑推荐卡片 ==================== */
        .cfrec-sidebar-card {
            background: var(--cfrec-bg);
            border: 1px solid var(--cfrec-border);
            border-radius: var(--cfrec-radius-md);
            margin-bottom: 1.2em;
            overflow: hidden;
            box-shadow: var(--cfrec-shadow);
            color: var(--cfrec-text);
        }
        .cfrec-sb-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 10px 12px;
            background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
            border-bottom: 1px solid var(--cfrec-border);
        }
        .cfrec-sb-title-wrap {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
        }
        .cfrec-sb-icon {
            width: 22px;
            height: 22px;
            border-radius: 6px;
            background: var(--cfrec-primary-soft);
            color: var(--cfrec-primary);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        .cfrec-sb-title {
            font-size: 13px;
            font-weight: 700;
            color: var(--cfrec-text);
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
            grid-template-columns: 1fr 1fr;
            gap: 3px;
            padding: 6px 8px 2px;
            background: #ffffff;
        }
        .cfrec-sb-tab {
            border: none;
            background: #f1f5f9;
            color: var(--cfrec-text-sub);
            font-size: 11px;
            font-weight: 600;
            padding: 4px 6px;
            border-radius: 6px;
            cursor: pointer;
            transition: all 0.14s;
        }
        .cfrec-sb-tab:hover {
            color: var(--cfrec-text);
        }
        .cfrec-sb-tab.active {
            background: #eff6ff;
            color: #1d4ed8;
            box-shadow: inset 0 0 0 1px #bfdbfe;
        }
        .cfrec-sb-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 7px 8px;
            border-radius: 8px;
            border: 1px solid transparent;
            background: #ffffff;
            transition: background 0.15s, border-color 0.15s, transform 0.15s;
            color: inherit !important;
        }
        .cfrec-sb-item:hover {
            background: var(--cfrec-surface);
            border-color: var(--cfrec-border);
            transform: translateX(2px);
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
            padding: 8px 10px 10px;
            border-top: 1px solid #f1f5f9;
        }
        .cfrec-sb-open-btn {
            width: 100%;
            padding: 7px 10px;
            border-radius: 8px;
            border: 1px solid #dbeafe;
            background: var(--cfrec-primary-soft);
            color: var(--cfrec-primary);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 5px;
            transition: background 0.15s, color 0.15s, border-color 0.15s;
        }
        .cfrec-sb-open-btn:hover {
            background: var(--cfrec-primary);
            color: #ffffff;
            border-color: var(--cfrec-primary);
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

        /* 顶部 Hero 栏 */
        .cfrec-hero {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 16px 20px;
            background: linear-gradient(135deg, #ffffff 0%, #f8fafc 60%, #eff6ff 100%);
            border: 1px solid var(--cfrec-border);
            border-radius: var(--cfrec-radius-lg);
            margin-bottom: 14px;
            box-shadow: var(--cfrec-shadow);
        }
        .cfrec-hero-left {
            display: flex;
            align-items: center;
            gap: 12px;
            min-width: 0;
        }
        .cfrec-logo {
            width: 40px;
            height: 40px;
            border-radius: 11px;
            background: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);
            color: #ffffff;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            box-shadow: 0 4px 12px rgba(37, 99, 235, 0.28);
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
            padding: 7px 16px;
            border: none;
            border-radius: 9px;
            background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
            color: #ffffff;
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
            box-shadow: 0 2px 8px rgba(37, 99, 235, 0.28);
            transition: transform 0.12s, box-shadow 0.15s, opacity 0.15s;
            white-space: nowrap;
        }
        .cfrec-primary-btn:hover {
            transform: translateY(-1px);
            box-shadow: 0 4px 14px rgba(37, 99, 235, 0.36);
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
            border: 1px solid var(--cfrec-border);
            border-radius: var(--cfrec-radius-lg);
            padding: 15px 16px;
            display: flex;
            flex-direction: column;
            gap: 10px;
            box-shadow: var(--cfrec-shadow);
            transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
        }
        .cfrec-card:hover {
            transform: translateY(-2px);
            border-color: #bfdbfe;
            box-shadow: var(--cfrec-shadow-hover);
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
    `);

    // ==================== 状态管理 ====================
    const state = {
        mode: 'personal',           // 'personal' | 'team'
        modePrefs: {
            personal: { difficultyMode: 'moderate', count: 4, tags: '', excludeInteractive: false, recentOnly: false },
            team: { difficultyMode: 'moderate', count: 6, tags: '', excludeInteractive: false, recentOnly: false }
        },
        handles: '',                // 兼容保留，自动由 teamMembers 同步
        teamMembers: [],            // 已验证队员完整名片列表
        includeSelfInTeam: true,    // 已登录时是否把当前账号包含进队伍
        selfProfile: null,          // 当前已登录用户的 CF 个人名片
        teamAddLoading: false,
        teamError: '',
        teamRating: '',
        guestTarget: '',
        showSpoilers: false,
        resolvedRating: null,
        skippedIds: [],             // 用户主动跳过/不想做的题目 ID（持久忽略）
        recentShownByMode: { personal: [], team: [] },  // 最近已展示题号队列，防换批重复
        loadingByMode: { personal: false, team: false },
        isWorkspaceOpen: false,
        settingsOpen: false
    };

    let navItemEl = null;
    let sidebarEl = null;
    let workspaceEl = null;
    let toastEl = null;
    let toastTimer = null;
    const cachedByMode = { personal: null, team: null };
    const requestSeqByMode = { personal: 0, team: 0 };
    const revealedByMode = { personal: new Set(), team: new Set() };

    function getModePrefs(mode = state.mode) {
        return mode === 'team' ? state.modePrefs.team : state.modePrefs.personal;
    }

    function isModeLoading(mode = state.mode) {
        return Boolean(state.loadingByMode[mode === 'team' ? 'team' : 'personal']);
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
        return (localStorage.getItem(STORAGE_KEY_BACKEND) || DEFAULT_BACKEND_URL).replace(/\/+$/, '');
    }

    function loadSavedSettings() {
        try {
            const rawV2 = localStorage.getItem(STORAGE_KEY_SETTINGS);
            const rawLegacy = !rawV2 ? localStorage.getItem('cf_like_panel_settings_v1') : null;
            const parsed = JSON.parse(rawV2 || rawLegacy || '{}');
            if (parsed.mode === 'personal' || parsed.mode === 'team') state.mode = parsed.mode;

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
                    if (Array.isArray(parsed.team)) state.recentShownByMode.team = parsed.team;
                }
            }
        } catch (_) {}
    }

    function saveSkippedIds() {
        try {
            localStorage.setItem(STORAGE_KEY_SKIPPED_IDS, JSON.stringify(state.skippedIds));
        } catch (_) {}
    }

    function recordRecentShown(mode, feedList) {
        const key = mode === 'team' ? 'team' : 'personal';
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

    function saveTeamProfiles() {
        state.handles = state.teamMembers.map((m) => m.handle).join(',');
        try {
            localStorage.setItem(STORAGE_KEY_TEAM_PROFILES, JSON.stringify(state.teamMembers));
        } catch (_) {}
    }

    function saveSettings() {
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
        if (mode === 'personal' && entry.identityKey && entry.identityKey !== getPersonalIdentityKey()) {
            return false;
        }
        return true;
    }

    function loadAllCaches() {
        cachedByMode.personal = null;
        cachedByMode.team = null;
        try {
            const raw = localStorage.getItem(STORAGE_KEY_LAST_DATA);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                if (isValidCacheEntry(parsed.personal, 'personal')) {
                    cachedByMode.personal = parsed.personal;
                }
                if (isValidCacheEntry(parsed.team, 'team')) {
                    cachedByMode.team = parsed.team;
                }
            }
        } catch (_) {}
    }

    function getActiveCache(mode = state.mode) {
        const key = mode === 'team' ? 'team' : 'personal';
        const entry = cachedByMode[key];
        return isValidCacheEntry(entry, key) ? entry : null;
    }

    function saveModeCache(mode, data, rating, identityKey) {
        const key = mode === 'team' ? 'team' : 'personal';
        cachedByMode[key] = {
            data,
            rating,
            identityKey: identityKey || (key === 'personal' ? getPersonalIdentityKey() : 'team'),
            updatedAt: Date.now()
        };
        revealedByMode[key].clear();
        try {
            localStorage.setItem(STORAGE_KEY_LAST_DATA, JSON.stringify({
                personal: cachedByMode.personal,
                team: cachedByMode.team
            }));
        } catch (_) {}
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

    function fetchClientProfileSummary(handle) {
        const clean = String(handle || '').trim();
        if (!clean) return Promise.resolve(null);
        const key = clean.toLowerCase();
        const cached = clientProfileCache.get(key);
        if (cached && Date.now() - cached.ts < CLIENT_PROFILE_TTL_MS) {
            return Promise.resolve(cached.profile);
        }
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `https://codeforces.com/api/user.status?handle=${encodeURIComponent(clean)}&from=1&count=1500`,
                timeout: 10000,
                onload: function (response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        if (data.status !== 'OK' || !Array.isArray(data.result)) {
                            resolve(null);
                            return;
                        }
                        const nowSec = Math.floor(Date.now() / 1000);
                        const recentWindowSec = 30 * 24 * 3600;
                        const halfLifeDays = 180.0;
                        const minWeight = 0.25;
                        const calcWeight = (ts) => {
                            if (!ts || ts <= 0) return 0.7;
                            const ageDays = Math.max(0, (nowSec - ts) / 86400);
                            return Math.round(Math.max(minWeight, Math.exp(-Math.LN2 * ageDays / halfLifeDays)) * 1000) / 1000;
                        };

                        const solvedIds = new Set();
                        const solvedExactTitles = new Set();
                        const solvedBaseMax = {};
                        const recentSolvedIds = [];
                        const solvedTagCounts = {};
                        const attemptedTagCounts = {};
                        const failedOnlyTagCounts = {};
                        const recentTagCounts = {};
                        const tagSolvedObs = {};
                        const tagFailedObs = {};
                        const attemptedMap = new Map();

                        for (const sub of data.result) {
                            const prob = sub && sub.problem;
                            if (!prob || !prob.contestId || !prob.index) continue;
                            const pid = `${prob.contestId}${prob.index}`;
                            const rating = Number(prob.rating) || 0;
                            const tags = Array.isArray(prob.tags) ? prob.tags : [];
                            const ctime = Number(sub.creationTimeSeconds) || 0;
                            const weight = calcWeight(ctime);
                            const isRecent = ctime > 0 && (nowSec - ctime) <= recentWindowSec;

                            if (!attemptedMap.has(pid)) {
                                attemptedMap.set(pid, { rating, weight, tags });
                            }

                            if (sub.verdict === 'OK' && !solvedIds.has(pid)) {
                                solvedIds.add(pid);
                                if (prob.name) {
                                    const exactT = normalizeExactTitleJs(prob.name);
                                    if (exactT) solvedExactTitles.add(exactT);
                                    const baseT = normalizeBaseTitleJs(prob.name);
                                    if (baseT) {
                                        if (!(baseT in solvedBaseMax) || rating > solvedBaseMax[baseT]) {
                                            solvedBaseMax[baseT] = rating;
                                        }
                                    }
                                }
                                if (recentSolvedIds.length < 15) {
                                    recentSolvedIds.push(pid);
                                }
                                for (const t of tags) {
                                    solvedTagCounts[t] = (solvedTagCounts[t] || 0) + 1;
                                    if (rating > 0) {
                                        if (!tagSolvedObs[t]) tagSolvedObs[t] = [];
                                        tagSolvedObs[t].push([rating, weight]);
                                    }
                                    if (isRecent) {
                                        recentTagCounts[t] = (recentTagCounts[t] || 0) + 1;
                                    }
                                }
                            }
                        }

                        for (const [pid, meta] of attemptedMap.entries()) {
                            for (const t of meta.tags) {
                                attemptedTagCounts[t] = (attemptedTagCounts[t] || 0) + 1;
                            }
                            if (!solvedIds.has(pid)) {
                                for (const t of meta.tags) {
                                    failedOnlyTagCounts[t] = (failedOnlyTagCounts[t] || 0) + 1;
                                    if (meta.rating > 0) {
                                        if (!tagFailedObs[t]) tagFailedObs[t] = [];
                                        tagFailedObs[t].push([meta.rating, meta.weight]);
                                    }
                                }
                            }
                        }

                        const profile = {
                            handle: clean,
                            solved_ids: Array.from(solvedIds),
                            solved_exact_titles: Array.from(solvedExactTitles),
                            solved_base_title_max_rating: solvedBaseMax,
                            recent_solved_ids: recentSolvedIds,
                            solved_tag_counts: solvedTagCounts,
                            attempted_tag_counts: attemptedTagCounts,
                            failed_only_tag_counts: failedOnlyTagCounts,
                            recent_tag_counts: recentTagCounts,
                            tag_solved_obs: tagSolvedObs,
                            tag_failed_obs: tagFailedObs
                        };
                        clientProfileCache.set(key, { ts: Date.now(), profile });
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

        const endpoint = reqMode === 'team' ? '/HttpService/TeamFeed' : '/HttpService/Echo';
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
            exclude_ids: Array.from(excludeSet)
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
        const reqMode = targetMode === 'team' ? 'team' : 'personal';
        const prefs = getModePrefs(reqMode);
        const currentSeq = ++requestSeqByMode[reqMode];
        state.loadingByMode[reqMode] = true;
        renderLoadingStates();

        const reqCtx = await buildFeedRequestContext(reqMode, null, [], true);
        if (currentSeq !== requestSeqByMode[reqMode]) return;

        if (reqMode === 'personal') {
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
            const identityKey = reqMode === 'personal' ? getPersonalIdentityKey() : 'team';
            saveModeCache(reqMode, res.data, reqCtx.rating, identityKey);
            recordRecentShown(reqMode, res.data.feedList || []);
            const who = reqMode === 'team'
                ? reqCtx.teamStatusSummary
                : (reqCtx.effectiveUsername ? `${reqCtx.effectiveUsername} (${reqCtx.rating})` : `未登录 · Rating ${reqCtx.rating}`);
            if (!silent) {
                showToast(`${who} · 推荐已更新`, 'success');
            }
        } else if (!silent) {
            showToast(res.error || '请求失败', 'error');
        }
        renderAll();
    }

    async function skipAndReplaceProblem(pid, btnEl) {
        const cleanPid = String(pid || '').trim();
        if (!cleanPid) return;
        const reqMode = state.mode === 'team' ? 'team' : 'personal';

        if (!state.skippedIds.includes(cleanPid)) {
            state.skippedIds.push(cleanPid);
            saveSkippedIds();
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
        const next = newMode === 'team' ? 'team' : 'personal';
        if (state.mode === next) return;
        state.mode = next;
        saveSettings();
        renderAll();
        if (next === 'personal' && !getActiveCache('personal') && !isModeLoading('personal')) {
            fetchRecommendations(true, 'personal');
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
                    <span class="cfrec-sb-title">智能推题</span>
                    <span id="cfrecSbBadge" class="cfrec-sb-badge"></span>
                </div>
                <div class="cfrec-sb-actions">
                    <button id="cfrecSbRefresh" class="cfrec-icon-btn" title="换一批推荐">${ICONS.refresh}</button>
                    <button id="cfrecSbExpand" class="cfrec-icon-btn" title="在主区展开完整工作台 (Alt+R)">${ICONS.expand}</button>
                </div>
            </div>
            <div class="cfrec-sb-tabs" id="cfrecSbTabs">
                <button type="button" class="cfrec-sb-tab" data-sb-mode="personal">个人题单</button>
                <button type="button" class="cfrec-sb-tab" data-sb-mode="team">团队题单</button>
            </div>
            <div id="cfrecSbList" class="cfrec-sb-list"></div>
            <div class="cfrec-sb-footer">
                <button id="cfrecSbOpenWorkspace" class="cfrec-sb-open-btn">
                    ${ICONS.expand}
                    <span>打开训练工作台</span>
                </button>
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
            fetchRecommendations(false, state.mode);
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
        if (state.mode === 'team') {
            badgeEl.className = 'cfrec-sb-badge team';
            const rosterCnt = getActiveTeamRoster().length;
            badgeEl.textContent = rosterCnt > 0 ? `${rosterCnt} 人队` : '团队';
        } else if (loggedIn) {
            badgeEl.className = 'cfrec-sb-badge';
            const r = state.resolvedRating || (activeCache && activeCache.rating);
            badgeEl.textContent = r ? `${r}` : loggedIn;
        } else {
            badgeEl.className = 'cfrec-sb-badge guest';
            const parsed = parseGuestTarget(state.guestTarget);
            badgeEl.textContent = parsed.username || `未登录 ${parsed.manualRating || DEFAULT_GUEST_RATING}`;
        }

        if (loading) {
            listEl.innerHTML = Array.from({ length: 3 }).map(() => `
                <div style="padding:8px;display:flex;flex-direction:column;gap:6px;">
                    <div class="cfrec-skel-line" style="width:82%;"></div>
                    <div class="cfrec-skel-line" style="width:48%;height:9px;"></div>
                </div>
            `).join('');
            return;
        }

        const list = (activeCache && activeCache.data && activeCache.data.feedList) || [];
        if (list.length === 0) {
            const emptyHint = state.mode === 'team'
                ? '暂无团队题单，打开工作台拉人或点右上角生成'
                : '点击右上角刷新或下方按钮获取今日推荐';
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
            const probText = typeof p.solve_prob === 'number' && p.solve_prob > 0
                ? `攻克 ${Math.round(p.solve_prob * 100)}%`
                : '';
            return `
                <a class="cfrec-sb-item" href="${escapeHtml(p.url)}" target="_blank" rel="noopener" title="${escapeHtml(`${p.id} · ${p.title}`)}">
                    <div class="cfrec-sb-item-main">
                        <div class="cfrec-sb-item-title">
                            <span class="cfrec-sb-item-id">${escapeHtml(p.id)}</span>${escapeHtml(p.title)}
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
                            <h2 class="cfrec-hero-title">CF 智能训练工作台</h2>
                            <span id="cfrecIdentityPill" class="cfrec-identity-pill guest"></span>
                        </div>
                        <div id="cfrecHeroSub" class="cfrec-hero-sub"></div>
                    </div>
                </div>
                <div class="cfrec-hero-right">
                    <button id="cfrecSettingsBtn" class="cfrec-ghost-btn" title="后端服务配置">
                        ${ICONS.settings}
                        <span>服务设置</span>
                    </button>
                    <button id="cfrecCloseWorkspaceBtn" class="cfrec-ghost-btn" title="返回原页面 (Esc)">
                        ${ICONS.back}
                        <span>返回页面</span>
                    </button>
                </div>
            </div>

            <div id="cfrecSettingsDrawer" class="cfrec-settings-drawer">
                <span><strong>后端接口地址</strong>（默认 http://122.51.68.31）：</span>
                <input id="cfrecBackendInput" type="text" value="${escapeHtml(getBackendUrl())}" placeholder="http://122.51.68.31" />
                <button id="cfrecSaveBackendBtn" class="cfrec-ghost-btn">保存地址</button>
                <span id="cfrecSkippedMeta" style="margin-left:auto;color:#64748b;"></span>
                <button id="cfrecClearSkippedBtn" class="cfrec-ghost-btn">清空跳过列表</button>
            </div>

            <div class="cfrec-controls-card">
                <div class="cfrec-ctrl-row">
                    <div class="cfrec-ctrl-group">
                        <div class="cfrec-segmented" id="cfrecModeSeg">
                            <button type="button" class="cfrec-seg-btn" data-mode="personal">${ICONS.user} 个人推荐</button>
                            <button type="button" class="cfrec-seg-btn" data-mode="team">${ICONS.users} 团队训练</button>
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
            syncControlsToDOM();
            showToast('已清空永久跳过列表', 'success');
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

        workspaceEl.querySelector('#cfrecGuestRow').classList.toggle('visible', !loggedIn && state.mode === 'personal');
        workspaceEl.querySelector('#cfrecTeamRow').classList.toggle('visible', state.mode === 'team');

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
    }

    function renderWorkspaceHeader() {
        if (!workspaceEl) return;
        const pillEl = workspaceEl.querySelector('#cfrecIdentityPill');
        const subEl = workspaceEl.querySelector('#cfrecHeroSub');
        const refreshBtn = workspaceEl.querySelector('#cfrecRefreshBtn');
        const loading = isModeLoading(state.mode);
        const activeCache = getActiveCache(state.mode);

        if (refreshBtn) {
            refreshBtn.disabled = loading;
            refreshBtn.classList.toggle('cfrec-spinning', loading);
            refreshBtn.querySelector('span').textContent = loading ? '推荐中...' : (state.mode === 'team' ? '生成团队题单' : '换一批');
        }

        const loggedIn = getLoggedInUsername();
        const personalCache = getActiveCache('personal');
        const r = state.resolvedRating || (personalCache && personalCache.rating);

        if (loggedIn) {
            pillEl.className = 'cfrec-identity-pill logged-in';
            pillEl.innerHTML = `<span class="cfrec-status-dot"></span><span>${escapeHtml(loggedIn)}${r && state.mode === 'personal' ? ` · Rating ${r}` : ''}</span>`;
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
            ? '团队模拟赛组单 · 与个人题单完全隔离，全队已 AC 去重并按队员实力配槽'
            : '基于 MAP-IRT 分 Tag 能力建模与双路召回，实时匹配目标攻克率';
        const timePart = activeCache && activeCache.updatedAt
            ? `<span>${state.mode === 'team' ? '团队题单' : '个人题单'}更新于 ${formatTime(activeCache.updatedAt)}</span>`
            : '';
        const loginLink = !loggedIn
            ? `<a href="/enter" style="color:#2563eb;font-weight:600;">去登录 CF 账号 ↗</a>`
            : '';
        subEl.innerHTML = `<span>${modeDesc}</span>${timePart}${loginLink}`;
    }

    function renderWorkspaceList() {
        if (!workspaceEl) return;
        const gridEl = workspaceEl.querySelector('#cfrecProblemGrid');
        const loading = isModeLoading(state.mode);
        const prefs = getModePrefs(state.mode);
        const activeCache = getActiveCache(state.mode);
        const revealedSet = revealedByMode[state.mode === 'team' ? 'team' : 'personal'];

        if (loading) {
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

        const list = (activeCache && activeCache.data && activeCache.data.feedList) || [];
        if (list.length === 0) {
            const msg = state.mode === 'team'
                ? '还没有生成团队训练题单：先在上方添加队友（或确认队伍成员），再点击右上角“生成团队题单”。'
                : '暂无个人推荐题目，可以尝试放宽 Tag 筛选或点击右上角“换一批”。';
            gridEl.innerHTML = `
                <div class="cfrec-empty-state">
                    <div style="margin-bottom:10px;">${msg}</div>
                    <button type="button" id="cfrecEmptyFetchBtn" class="cfrec-primary-btn" style="margin:0 auto;">
                        ${ICONS.refresh}
                        <span>${state.mode === 'team' ? '立即生成团队题单' : '获取个人推荐'}</span>
                    </button>
                </div>
            `;
            const emptyBtn = gridEl.querySelector('#cfrecEmptyFetchBtn');
            if (emptyBtn) {
                emptyBtn.addEventListener('click', () => fetchRecommendations(false, state.mode));
            }
            return;
        }

        const globalShowTags = state.showSpoilers;

        gridEl.innerHTML = list.map((problem) => {
            const pid = String(problem.id || '');
            const showTags = globalShowTags || revealedSet.has(pid);
            const theme = getRatingTheme(problem.rating);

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

            return `
                <div class="cfrec-card">
                    <div class="cfrec-card-top">
                        <div class="cfrec-card-title-wrap">
                            <span class="cfrec-pid-badge">${escapeHtml(pid)}</span>
                            <a class="cfrec-card-title" href="${escapeHtml(problem.url)}" target="_blank" rel="noopener">${escapeHtml(problem.title)}</a>
                        </div>
                        <span class="cfrec-rating-pill" style="color:${theme.fg};background:${theme.bg};" title="${theme.label}">
                            <span class="cfrec-rating-dot"></span>${escapeHtml(problem.rating)}
                        </span>
                    </div>
                    ${probHtml}
                    ${reasonHtml}
                    <div class="cfrec-card-bottom">
                        <div class="cfrec-card-tags">${tagsHtml}</div>
                        <div class="cfrec-card-actions">
                            <button type="button" class="cfrec-skip-btn" data-skip-pid="${escapeHtml(pid)}" title="跳过此题并补换一道新题（后续不再推荐）">
                                ${ICONS.skip}<span>跳过</span>
                            </button>
                            <a class="cfrec-solve-btn" href="${escapeHtml(problem.url)}" target="_blank" rel="noopener">
                                <span>去做题</span>${ICONS.external}
                            </a>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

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
        buildWorkspace();
        renderAll();

        // 后台拉取当前登录账号名片 & 兼容迁移旧版队友 handles
        ensureSelfProfile();
        hydrateLegacyTeamMembers();

        // 快捷键：Alt+R 切换工作台，Esc 返回原页面
        document.addEventListener('keydown', (e) => {
            if (e.altKey && (e.key === 'r' || e.key === 'R')) {
                e.preventDefault();
                toggleWorkspace();
            } else if (e.key === 'Escape' && state.isWorkspaceOpen) {
                closeWorkspace();
            }
        });

        // 若个人模式没有同身份缓存，静默预拉个人题单（团队题单保持独立，等待用户拉人后生成）
        if (!personalCache) {
            fetchRecommendations(true, 'personal');
        }

        // 若带 #cf-recommend 锚点直接打开工作台
        if (window.location.hash === '#cf-recommend') {
            openWorkspace();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
