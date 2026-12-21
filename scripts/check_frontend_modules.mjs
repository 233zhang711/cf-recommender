#!/usr/bin/env node
/**
 * 前端原生 ES Modules、CSS 清单、油猴脚本与运维看板全量静态+动态完整性检查脚本（供本地与 GitHub Actions CI 使用）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const WEB = path.join(REPO, 'web');
const JS_DIR = path.join(WEB, 'js');
const CSS_DIR = path.join(WEB, 'css');

let failures = 0;
function fail(msg) {
    console.error(`[FAIL] ${msg}`);
    failures++;
}
function ok(msg) {
    console.log(`[OK]   ${msg}`);
}

// 1. Check all web/js/*.js syntax & parse exports/imports
const jsFiles = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js')).sort();
if (jsFiles.length < 5) fail(`Expected modular web/js/*.js files, found only ${jsFiles.length}`);

const exportsByFile = new Map();
const importsByFile = new Map();

for (const file of jsFiles) {
    const full = path.join(JS_DIR, file);
    try {
        execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
    } catch (err) {
        fail(`Syntax error in web/js/${file}: ${err.stderr ? err.stderr.toString() : err.message}`);
        continue;
    }
    const src = fs.readFileSync(full, 'utf8');
    const exps = new Set();
    for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm)) {
        exps.add(m[1]);
    }
    exportsByFile.set(file, exps);

    const imps = [];
    for (const m of src.matchAll(/^import\s*\{([\s\S]*?)\}\s*from\s*'\.\/([^']+)';/gm)) {
        const names = m[1].split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.split(/\s+as\s+/)[0].trim());
        imps.push({ target: m[2], names });
    }
    importsByFile.set(file, imps);
}

for (const [file, imps] of importsByFile.entries()) {
    for (const { target, names } of imps) {
        if (!exportsByFile.has(target)) {
            fail(`web/js/${file} imports missing module ./${target}`);
            continue;
        }
        const targetExps = exportsByFile.get(target);
        for (const sym of names) {
            if (!targetExps.has(sym)) {
                fail(`web/js/${file} imports "${sym}" from ./${target}, which does not export it`);
            }
        }
    }
}
ok(`Verified ES module syntax & cross-module import/export graph across ${jsFiles.length} modules`);

// 2. Dynamic V8 ES module evaluation (catches TDZ & circular init bugs!)
const noopStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = {
    location: { pathname: '/', search: '', hash: '', href: 'http://localhost/' },
    addEventListener: () => {},
    matchMedia: () => ({ matches: false }),
    innerWidth: 1440,
};
globalThis.localStorage = noopStorage;
globalThis.sessionStorage = noopStorage;
globalThis.document = {
    documentElement: { setAttribute: () => {}, style: {} },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    visibilityState: 'visible',
};

// Note: import every module except main.js (which invokes init() on DOM) to test full module graph initialization
for (const file of jsFiles.filter((f) => f !== 'main.js')) {
    try {
        await import(pathToFileURL(path.join(JS_DIR, file)).href);
    } catch (err) {
        fail(`Runtime module evaluation failed for web/js/${file}: ${err.stack || err.message}`);
    }
}
ok(`V8 evaluated all ${jsFiles.length - 1} library ES modules cleanly (0 TDZ / init errors)`);

// 3. Check web/styles.css manifest & web/css/*.css
const stylesManifest = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8');
const cssImports = [...stylesManifest.matchAll(/@import\s+url\('\.\/css\/([^'?]+)/g)].map((m) => m[1]);
if (cssImports.length < 5) fail(`web/styles.css should import modular CSS files, found ${cssImports.length}`);
for (const cf of cssImports) {
    const full = path.join(CSS_DIR, cf);
    if (!fs.existsSync(full) || fs.statSync(full).size < 100) {
        fail(`Missing or empty CSS module referenced in styles.css: web/css/${cf}`);
    }
}
ok(`Verified CSS manifest (${cssImports.length} modules in web/css/)`);

// 4. Check web/index.html wiring
const indexHtml = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
if (!indexHtml.includes('type="module"') || !indexHtml.includes('./js/main.js')) {
    fail('web/index.html must load ./js/main.js with type="module"');
}
if (indexHtml.includes('btnOpenExpModal')) {
    fail('web/index.html must not expose btnOpenExpModal to regular users');
}
ok('Verified web/index.html module entry and user-facing hygiene');

// 5. Check web/ops.html inline script syntax
const opsHtml = fs.readFileSync(path.join(WEB, 'ops.html'), 'utf8');
const opsScript = opsHtml.match(/<script>([\s\S]*?)<\/script>/);
if (!opsScript) {
    fail('web/ops.html missing inline script block');
} else {
    try {
        new Function(opsScript[1]);
        ok('Verified web/ops.html inline JS syntax');
    } catch (err) {
        fail(`web/ops.html inline JS syntax error: ${err.message}`);
    }
}

// 6. Check Tampermonkey userscript JS/codeforces.js
const userScriptPath = path.join(REPO, 'JS', 'codeforces.js');
try {
    execFileSync(process.execPath, ['--check', userScriptPath], { stdio: 'pipe' });
    ok('Verified JS/codeforces.js syntax');
} catch (err) {
    fail(`Syntax error in JS/codeforces.js: ${err.stderr ? err.stderr.toString() : err.message}`);
}

if (failures > 0) {
    console.error(`\nFrontend module check FAILED with ${failures} error(s).`);
    process.exit(1);
}
console.log('\nAll frontend modules, CSS, ops console, and userscript checks PASSED.');
