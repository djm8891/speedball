(() => {
    'use strict';

    const installationKey = Symbol.for('local.speedballlegends.esp.installed');
    if (window[installationKey]) return;
    Object.defineProperty(window, installationKey, { value: true });

    const PLAYER_RECORD_EXPIRY_MS = 250;
    const PLAYER_FREE_STANCE = 0;
    const PLAYER_OUT_STANCE = 6;
    const BOUNCE_STATUS = { NONE: 0, METER: 1, CHECK: 2 };
    const MAX_OVERLAY_PIXEL_RATIO = 2;
    const BOT_NAME_COLOR = '#ff69b4';
    const MIN_VERTICAL_FOV = 35;
    const MAX_VERTICAL_FOV = 110;
    const HUD_SETTINGS_STORAGE_KEY = 'speedball.overlay.settings.v1';
    const GAME_GRAPHICS_STORAGE_KEY = 'sbl.gfx';
    const GAME_FRAME_LIMITS = [30, 60, 144, 240, 0];
    const jerseyNamesByCanvas = new WeakMap();
    const chamUniformsByMaterial = new WeakMap();
    const chamMaterialRefs = new Set();
    const chamMaterialRegistry = new FinalizationRegistry(ref => chamMaterialRefs.delete(ref));
    const chamGearVariants = new WeakMap();
    const chamGearSourceByVariant = new WeakMap();
    const impactAimByCamera = new WeakMap();
    // Asset hashes and exports verified against the captured and current builds.
    const IMPACT_DOT_BUILDS = {
        '/assets/index-C4g25ZRV.js': { camera: 'd2', ball: 'aU', step: 'bc', hit: 'cm', chop: 'eo', offAim: 'er' },
        '/assets/index-CAcxJrwm.js': { camera: 'd2', ball: 'aU', step: 'bc', hit: 'cm', chop: 'eo', offAim: 'er' },
        '/assets/index-Dqc_4d7w.js': { camera: 'd5', ball: 'aV', step: 'be', hit: 'cn', chop: 'es', offAim: 'ev' }
    };
    let impactDotRuntime = null;
    let impactDotRuntimeRequested = false;
    let panicModeActive = false;
    const matchTelemetry = observeMatchTelemetry();

    hookJerseyNameRendering();

    const HUD_DEFAULTS = {
        // Aim
        aimPreview: false,
        enemyTrajectories: false,
        teamTrajectories: false,
        trajectoryArcColor: '#ffff00',
        trajectoryArcWidth: 1.5,
        trajectoryEndCrosshair: true,
        trajectoryEndCrosshairSize: 16,
        impactDotColor: '#ff0000',
        impactDotSize: 6,

        // ESP
        enemyBoxes: true,
        enemyNames: true,
        teamBoxes: true,
        teamNames: true,
        style: 'full',
        thickness: 2,
        nameSize: 13,

        redteam: '#ffff00',
        blueteam: '#00ffff',
        playerNameColor: '#ffffff',

        // Chams
        enemyChams: false,
        teamChams: false,
        selfChams: false,
        redModelColor: '#ffff00',
        blueModelColor: '#00ffff',
        modelTintTransparency: 0,

        // Counter
        enemyCounter: true,
        teamCounter: true,
        position: 13,

        // Camera
        fovOverride: false,
        fov: 70,

        // Settings
        showAnalytics: true,
        menuShortcut: 'key:Ctrl+F8',
        panicShortcut: 'key:Ctrl+F10'
    };

    const settings = { ...HUD_DEFAULTS };

    try {
        const saved = JSON.parse(localStorage.getItem(HUD_SETTINGS_STORAGE_KEY)) || {};
        const savedMenuShortcut = saved.menuShortcut ?? (saved.menuHotkey === 'key:Insert' ? undefined : saved.menuHotkey);
        const menuShortcut = saved.panicShortcut === undefined && savedMenuShortcut === 'key:Ctrl+F10'
            ? HUD_DEFAULTS.menuShortcut
            : savedMenuShortcut;
        const legacy = {
            enemyChams: saved.modelTint,
            teamChams: saved.modelTint,
            aimPreview: saved.impactDot === true || saved.trajectoryArc === true,
            enemyTrajectories: saved.playerTrajectories,
            teamTrajectories: saved.playerTrajectories,
            enemyBoxes: saved.boxes,
            enemyNames: saved.showNames,
            teamBoxes: saved.boxes !== false && saved.showTeam !== false,
            teamNames: saved.showNames !== false && (saved.showTeamNames ?? saved.showTeam) !== false,
            enemyCounter: saved.counter,
            teamCounter: saved.counter
        };

        for (const key of Object.keys(HUD_DEFAULTS)) {
            const value = key === 'menuShortcut' ? menuShortcut : (saved[key] ?? legacy[key]);

            if (typeof value !== typeof HUD_DEFAULTS[key]) continue;
            if (key === 'style' && !['full', 'corners', 'filled'].includes(value)) continue;
            if (typeof HUD_DEFAULTS[key] === 'string' && HUD_DEFAULTS[key].startsWith('#') &&
                !/^#[0-9a-f]{6}$/i.test(value)) continue;
            if (key === 'position' && !(value >= 0 && value <= 90)) continue;
            if (key === 'thickness' && !(value >= 1 && value <= 8)) continue;
            if (key === 'nameSize' && !(Number.isInteger(value) && value >= 10 && value <= 32)) continue;
            if (key === 'modelTintTransparency' && !(Number.isInteger(value) && value >= 0 && value <= 100)) continue;
            if (key === 'fov' && !(Number.isInteger(value) && value >= MIN_VERTICAL_FOV && value <= MAX_VERTICAL_FOV)) continue;
            if (key === 'impactDotSize' && !(Number.isInteger(value) && value >= 2 && value <= 24)) continue;
            if (key === 'trajectoryArcWidth' && !(Number.isInteger(value * 2) && value >= 0.5 && value <= 8)) continue;
            if (key === 'trajectoryEndCrosshairSize' && !(Number.isInteger(value) && value >= 8 && value <= 36)) continue;
            if ((key === 'menuShortcut' || key === 'panicShortcut') &&
                !/^(?:key:.{1,64}|mouse:(?:[0-9]|[12][0-9]|3[01]))$/u.test(value)) continue;

            settings[key] = key === 'position' ? Math.max(1, value) : value;
        }
    } catch {}

    if (settings.panicShortcut === settings.menuShortcut) {
        settings.panicShortcut = settings.menuShortcut === HUD_DEFAULTS.panicShortcut ? 'key:Ctrl+F7' : HUD_DEFAULTS.panicShortcut;
    }

    function hookJerseyNameRendering() {
        if (typeof CanvasRenderingContext2D === 'undefined') return;
        const context = CanvasRenderingContext2D.prototype;
        const fillText = context.fillText;

        context.fillText = function (text, x, y, maxWidth) {
            const result = Reflect.apply(fillText, this, arguments);
            if (
                maxWidth !== 320 ||
                x !== 0 || y !== 0 ||
                this.textBaseline !== 'middle' ||
                typeof text !== 'string' || text.length > 20
            ) {
                return result;
            }

            const canvas = this.canvas;
            if (canvas.isConnected || canvas.height === 0 || Math.abs(canvas.width - canvas.height * 2) > 1) return result;

            // The jersey atlas paints the name in the back panel, at the
            // upper-center anchor. The transform is normalized to the atlas size.
            const matrix = this.getTransform();
            const anchorX = matrix.e / canvas.width;
            const anchorY = matrix.f / canvas.height;

            if (Math.abs(anchorX - 0.375) < 0.001 && anchorY > 0.16 && anchorY < 0.30) {
                const name = text.trim();

                if (name && name !== 'LEGENDS') {
                    jerseyNamesByCanvas.set(canvas, name);
                } else {
                    jerseyNamesByCanvas.delete(canvas);
                }
            }

            return result;
        };
    }

    function readGameGraphicsSettings() {
        const saved = localStorage.getItem(GAME_GRAPHICS_STORAGE_KEY);
        if (saved === null) {
            const legacyEffects = localStorage.getItem('sbl.post');
            if (legacyEffects === 'off' || legacyEffects === 'low' || legacyEffects === 'high') {
                throw new Error('Legacy graphics settings');
            }

            const xboxOverride = new URLSearchParams(location.search).get('xbox');
            const lowMem = xboxOverride === '1' || xboxOverride === 'true' ||
                (xboxOverride !== '0' && xboxOverride !== 'false' && /\bXbox\b/i.test(navigator.userAgent));
            return { v: 1, preset: 'auto', lowMem, fpsCap: 0 };
        }

        const graphics = JSON.parse(saved);
        if (!graphics || Array.isArray(graphics) || graphics.v !== 1) {
            throw new Error('Unsupported graphics settings');
        }
        return graphics;
    }

    function mountHudMenu() {
        const host = document.createElement('div');
        host.style.cssText =
            'all:initial;position:fixed;top:10px;right:10px;z-index:2147483647';

        const root = host.attachShadow({ mode: 'open' });

        root.innerHTML = `
            <style>
                :host { color-scheme: dark }
                button, section {
                    font: 14px system-ui;
                    color: #f5f7fb;
                    background: #19232e;
                    border: 1px solid #718094;
                    border-radius: 8px;
                }
                button {
                    padding: 7px 10px;
                    cursor: pointer;
                }
                button:focus-visible {
                    outline: 2px solid #a8c8ff;
                    outline-offset: 2px;
                }
                #menu-button {
                    display: block;
                    margin-left: auto;
                    user-select: none;
                }
                #panel {
                    box-sizing: border-box;
                    margin-top: 6px;
                    padding: 10px;
                    width: min(270px, calc(100vw - 20px));
                    max-height: 70vh;
                    overflow: auto;
                }
                [role="tablist"] {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 4px;
                    padding: 3px;
                    background: #101820;
                    border-radius: 7px;
                }
                [role="tab"] {
                    flex: 1 1 auto;
                    padding-inline: 6px;
                    background: transparent;
                    border-color: transparent;
                }
                [role="tab"][aria-selected="true"] {
                    background: #324862;
                    border-color: #718da9;
                }
                [role="tabpanel"] { padding: 8px 2px }
                .setting-row {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 6px 0;
                }
                input[type=range] { width: 85px; margin-left: auto }
                .range-value { min-width: 3ch; text-align: right; font-variant-numeric: tabular-nums }
                footer {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 6px 10px;
                    padding-top: 9px;
                    border-top: 1px solid #435368;
                }
                #config-status { font-size: 12px; color: #c4d5eb }

                :host {
                    --theme-ink: #fff8ec;
                    --theme-muted: #ccb8aa;
                    --theme-gold: #ffc369;
                    --theme-red: #ee5c4d;
                    --theme-edge: #664535;
                    --theme-field: #211817;
                    --theme-width: min(clamp(320px, 24vw, 380px), calc(100vw - 20px));
                    color-scheme: dark;
                }
                #menu-button, #panel {
                    box-sizing: border-box;
                    width: var(--theme-width);
                    color: var(--theme-ink);
                    border: 1px solid var(--theme-edge);
                    font: 500 15px/1.4 system-ui, sans-serif;
                    box-shadow: 0 12px 32px #1007038c, 0 2px 5px #10070370;
                }
                #menu-button {
                    display: grid;
                    grid-template-columns: auto minmax(0, 1fr) auto;
                    align-items: center;
                    gap: 10px;
                    padding: 8px 12px 8px 8px;
                    text-align: left;
                    border-radius: 13px;
                    border-top-color: var(--theme-red);
                    background: linear-gradient(110deg, #46201e, #251b19 55%, #201816);
                }
                #menu-button, #panel { position: relative; z-index: 1; }
                #menu-backdrop {
                    position: fixed;
                    inset: 0;
                    background: rgba(0, 0, 0, 0.95);
                }
                #menu-backdrop[hidden] { display: none; }
                #menu-button:hover { border-color: var(--theme-gold); }
                #menu-button:focus-visible, #panel :focus-visible {
                    outline: 2px solid var(--theme-gold);
                    outline-offset: 2px;
                }
                .hud-logo {
                    display: block;
                    width: clamp(36px, 3vw, 48px);
                    height: auto;
                    aspect-ratio: 1;
                    object-fit: contain;
                }
                .hud-title {
                    display: grid;
                    gap: 1px;
                    min-width: 0;
                    overflow-wrap: anywhere;
                }
                .hud-title strong {
                    font-size: clamp(16px, 1.3vw, 20px);
                    font-weight: 800;
                    letter-spacing: .025em;
                }
                .hud-title small {
                    color: var(--theme-muted);
                    font-size: 12px;
                }
                .hud-action { display: flex; align-items: center; gap: 8px; }
                .hud-action kbd {
                    border: 1px solid var(--theme-edge);
                    border-radius: 5px;
                    padding: 2px 5px;
                    color: var(--theme-gold);
                    font: 600 11px/1.4 ui-monospace, monospace;
                }
                #analytics-strip {
                    grid-column: 1 / -1;
                    display: grid;
                    grid-template-columns: repeat(4, minmax(0, 1fr));
                    gap: 8px;
                    border-top: 1px solid var(--theme-edge);
                    padding: 7px 2px 1px;
                }
                #analytics-strip[hidden] { display: none; }
                .analytics-item { display: grid; gap: 1px; }
                .analytics-item small {
                    color: var(--theme-muted);
                    font: 650 10px/1.3 system-ui, sans-serif;
                    letter-spacing: .06em;
                    text-transform: uppercase;
                }
                .analytics-item strong {
                    color: var(--theme-ink);
                    font: 600 12px/1.25 ui-monospace, monospace;
                    font-variant-numeric: tabular-nums;
                    white-space: nowrap;
                }
                .hud-chevron {
                    width: 7px;
                    height: 7px;
                    margin-bottom: 3px;
                    border-right: 2px solid var(--theme-gold);
                    border-bottom: 2px solid var(--theme-gold);
                    transform: rotate(45deg);
                }
                :host(.hud-open) {
                    --theme-width: min(1170px, calc(100vw - 20px));
                }
                :host(.hud-open) #menu-button {
                    min-height: 72px;
                    grid-template-columns: auto minmax(0, 1fr) auto auto;
                    grid-template-areas: 'logo title analytics action';
                    gap: 16px;
                    padding: 10px 17px;
                    border-radius: 14px 14px 0 0;
                    border-color: var(--theme-edge);
                    border-top-color: var(--theme-red);
                    background: linear-gradient(110deg, #2b1c18, #1b1412 70%);
                    box-shadow: none;
                }
                :host(.hud-open) .hud-logo { grid-area: logo; width: 48px; }
                :host(.hud-open) .hud-title { grid-area: title; }
                :host(.hud-open) .hud-title strong { font-size: clamp(18px, 2vw, 24px); }
                :host(.hud-open) .hud-action { grid-area: action; gap: 16px; }
                :host(.hud-open) #analytics-strip {
                    grid-area: analytics;
                    grid-template-columns: repeat(4, max-content);
                    gap: 14px;
                    padding: 0 15px 0 0;
                    border: 0;
                    border-right: 1px solid var(--theme-edge);
                }
                :host(.hud-open) .analytics-item strong { color: var(--theme-gold); }
                :host(.hud-open) .hud-chevron {
                    position: relative;
                    width: 14px;
                    height: 14px;
                    margin: 0;
                    border: 0;
                    transform: none;
                }
                :host(.hud-open) .hud-chevron::before, :host(.hud-open) .hud-chevron::after {
                    content: '';
                    position: absolute;
                    top: 6px;
                    left: 0;
                    width: 14px;
                    height: 2px;
                    background: var(--theme-ink);
                    transform: rotate(45deg);
                }
                :host(.hud-open) .hud-chevron::after { transform: rotate(-45deg); }
                #panel {
                    display: grid;
                    grid-template-columns: clamp(150px, 16vw, 192px) minmax(0, 1fr);
                    align-items: start;
                    margin-top: 0;
                    padding: 0;
                    min-height: min(480px, 60dvh);
                    max-height: calc(100dvh - 102px);
                    border-top: 0;
                    border-radius: 0 0 14px 14px;
                    background: linear-gradient(145deg, #2c1b19, #1b1514 72%);
                    scrollbar-color: var(--theme-edge) #211716;
                    overscroll-behavior: contain;
                }
                #panel[hidden], #panel [hidden] { display: none; }
                #panel [role="tablist"] {
                    position: sticky;
                    top: 0;
                    align-self: stretch;
                    display: flex;
                    flex-direction: column;
                    justify-content: start;
                    gap: 5px;
                    padding: 15px 10px;
                    border: 0;
                    border-right: 1px solid var(--theme-edge);
                    border-radius: 0;
                    background: linear-gradient(180deg, #221815, #181110);
                }
                #panel [role="tab"] {
                    display: flex;
                    flex: none;
                    align-items: center;
                    gap: 10px;
                    min-height: 41px;
                    padding: 7px 10px;
                    border: 1px solid transparent;
                    border-radius: 7px;
                    color: var(--theme-muted);
                    font: 650 14px/1.2 system-ui, sans-serif;
                    text-align: left;
                }
                #panel [role="tab"]:hover { color: var(--theme-ink); background: #2c211c; }
                #panel [role="tab"][aria-selected="true"] {
                    color: var(--theme-ink);
                    border-color: #694730;
                    background: linear-gradient(100deg, #573520, #38231a);
                    box-shadow: inset 3px 0 var(--theme-gold);
                }
                .tab-icon {
                    width: 20px;
                    color: var(--theme-gold);
                    font-size: 19px;
                    font-variant-emoji: text;
                    text-align: center;
                }
                #hud-workspace {
                    display: grid;
                    grid-template-columns: minmax(0, 1fr);
                    align-items: start;
                    gap: 15px;
                    padding: 17px;
                    min-width: 0;
                }
                #hud-workspace.has-preview { grid-template-columns: minmax(0, 1fr) minmax(225px, .96fr); }
                #panel [role="tabpanel"] { max-width: 650px; padding: 0; min-width: 0; }
                .panel-title { margin: 0 0 13px; font-size: 23px; line-height: 1.15; }
                .option-card {
                    padding: 0 13px 4px;
                    border: 1px solid var(--theme-edge);
                    border-radius: 10px;
                    background: linear-gradient(145deg, #2b201b, #211917);
                    overflow: hidden;
                }
                .option-card + .option-card { margin-top: 12px; }
                .card-title {
                    margin: 0 -13px 3px;
                    padding: 8px 13px;
                    border-bottom: 1px solid var(--theme-edge);
                    background: linear-gradient(105deg, #432c21, #32241e);
                    font-size: 14px;
                    font-weight: 750;
                }
                .hud-preview {
                    min-width: 0;
                    margin-top: 39px;
                    background: #171210;
                }
                .hud-preview .card-title { margin-bottom: 0; }
                .preview-canvas {
                    display: block;
                    width: 100%;
                    height: clamp(270px, 44dvh, 440px);
                    background: radial-gradient(ellipse at 50% 82%, #39271f, #1c1513 53%, #171210 79%);
                }
                #panel .setting-row {
                    min-height: 30px;
                    padding: 7px 0;
                    border-bottom: 1px solid #4a322c;
                }
                #panel .setting-row:last-child { border-bottom: 0; }
                #panel input { accent-color: var(--theme-gold); }
                #panel input[type="checkbox"] {
                    position: relative;
                    appearance: none;
                    box-sizing: border-box;
                    flex: 0 0 35px;
                    width: 35px;
                    height: 21px;
                    margin: 0;
                    border: 1px solid #8b6654;
                    border-radius: 99px;
                    background: #3b2620;
                    cursor: pointer;
                }
                #panel input[type="checkbox"]::before {
                    content: '';
                    position: absolute;
                    top: 3px;
                    left: 3px;
                    width: 13px;
                    height: 13px;
                    border-radius: 50%;
                    background: #e1cdbe;
                }
                #panel input[type="checkbox"]:checked {
                    border-color: var(--theme-gold);
                    background: var(--theme-gold);
                }
                #panel input[type="checkbox"]:checked::before {
                    background: #50251a;
                    transform: translateX(14px);
                }
                #panel input[type="range"] { width: clamp(62px, 8vw, 112px); min-width: 0; }
                #panel .range-value { min-width: 4ch; color: var(--theme-gold); white-space: nowrap; }
                #panel select, #panel input[type="color"] {
                    min-height: 33px;
                    border: 1px solid var(--theme-edge);
                    border-radius: 7px;
                    color: var(--theme-ink);
                    background: var(--theme-field);
                    cursor: pointer;
                }
                #panel select { padding: 4px 7px; font: inherit; }
                #panel input[type="color"] { width: 52px; padding: 3px; }
                #panel footer { padding-top: 11px; border-top: 1px solid var(--theme-edge); }
                #reset-config, #apply-frame-limit {
                    padding: 7px 10px;
                    color: var(--theme-ink);
                    border-color: var(--theme-edge);
                    background: #33211c;
                }
                #reset-config:hover, #apply-frame-limit:enabled:hover { border-color: var(--theme-red); background: #4a2520; }
                #apply-frame-limit:disabled { opacity: .55; cursor: default; }
                #game-frame-limit-value { min-width: 9ch; }
                #game-frame-limit-status { color: var(--theme-muted); font-size: 12px; }
                #config-status { color: var(--theme-muted); }
                .hotkey-divider {
                    border: 0;
                    border-top: 1px solid var(--theme-edge);
                    margin: 0;
                }
                .hotkey-row {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 7px 0;
                }
                .hotkey-row button {
                    padding: 5px 8px;
                    color: var(--theme-gold);
                    background: var(--theme-field);
                    border-color: var(--theme-edge);
                    overflow-wrap: anywhere;
                }
                .hotkey-row button:hover, .hotkey-row button[aria-pressed="true"] {
                    border-color: var(--theme-gold);
                }
                #hotkey-status { color: var(--theme-muted); font-size: 12px; }
                #hotkey-status:not(:empty) { margin: 6px 0 0; }
                @media (max-width: 850px) {
                    #hud-workspace.has-preview { grid-template-columns: minmax(0, 1fr); }
                    .hud-preview { margin-top: 0; }
                }
                @media (max-width: 680px) {
                    :host(.hud-open) #menu-button {
                        grid-template-columns: auto minmax(0, 1fr) auto;
                        grid-template-areas: 'logo title action' 'analytics analytics analytics';
                        min-height: 0;
                        gap: 7px 10px;
                        padding: 7px 10px;
                    }
                    :host(.hud-open) .hud-logo { width: 36px; }
                    :host(.hud-open) #analytics-strip {
                        grid-template-columns: repeat(4, minmax(0, 1fr));
                        gap: 4px;
                        border: 0;
                        border-top: 1px solid var(--theme-edge);
                        padding: 5px 0 0;
                    }
                    #panel { grid-template-columns: minmax(0, 1fr); max-height: calc(100dvh - 119px); }
                    #panel [role="tablist"] {
                        z-index: 1;
                        flex-flow: row wrap;
                        gap: 3px;
                        padding: 6px;
                        border: 0;
                        border-bottom: 1px solid var(--theme-edge);
                    }
                    #panel [role="tab"] { flex: 1 0 auto; justify-content: center; min-height: 33px; padding: 4px 6px; font-size: 12px; }
                    .tab-icon { display: none; }
                    #hud-workspace { padding: 10px; }
                    .panel-title { font-size: 20px; }
                }
                @media (max-width: 305px) {
                    .hud-action kbd { display: none; }
                    #analytics-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
                    #hud-workspace { padding: 7px; }
                    #panel .setting-row { font-size: 13px; }
                }
                @media (forced-colors: active) {
                    #panel input[type="checkbox"] { appearance: auto; }
                    #panel input[type="checkbox"]::before { content: none; }
                }
            </style>

            <div id="menu-backdrop" hidden aria-hidden="true"></div>
            <button type="button" id="menu-button" aria-expanded="false" aria-controls="panel">
                <img class="hud-logo" src="data:image/webp;base64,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"
                    alt="" width="128" height="128" draggable="false">
                <span class="hud-title">
                    <strong>SpeedBall Legends</strong>
                    <small>ESP Plus v2.0</small>
                </span>
                <span class="hud-action" aria-hidden="true">
                    <kbd id="menu-hotkey">Ctrl+F8</kbd><span class="hud-chevron"></span>
                </span>
                <span id="analytics-strip" hidden aria-hidden="true">
                    <span class="analytics-item"><small>FPS</small><strong id="analytics-fps">—</strong></span>
                    <span class="analytics-item"><small>Ping</small><strong id="analytics-ping">—</strong></span>
                    <span class="analytics-item"><small>Frame</small><strong id="analytics-frame">—</strong></span>
                    <span class="analytics-item"><small>Jitter</small><strong id="analytics-jitter">—</strong></span>
                </span>
            </button>

            <section id="panel" hidden aria-label="ESP Settings">
                <div role="tablist" aria-label="Settings tabs">
                    <button type="button" role="tab" id="aim-tab"
                        aria-controls="aim-panel" aria-selected="true"><span class="tab-icon" aria-hidden="true">⊕</span>Aim</button>
                    <button type="button" role="tab" id="boxes-tab" tabindex="-1"
                        aria-controls="boxes-panel" aria-selected="false"><span class="tab-icon" aria-hidden="true">◎</span>ESP</button>
                    <button type="button" role="tab" id="chams-tab" tabindex="-1"
                        aria-controls="chams-panel" aria-selected="false"><span class="tab-icon" aria-hidden="true">◇</span>Chams</button>
                    <button type="button" role="tab" id="counter-tab" tabindex="-1"
                        aria-controls="counter-panel" aria-selected="false"><span class="tab-icon" aria-hidden="true">▥</span>Counter</button>
                    <button type="button" role="tab" id="camera-tab" tabindex="-1"
                        aria-controls="camera-panel" aria-selected="false"><span class="tab-icon" aria-hidden="true">▣</span>Camera</button>
                    <button type="button" role="tab" id="settings-tab" tabindex="-1"
                        aria-controls="settings-panel" aria-selected="false"><span class="tab-icon" aria-hidden="true">⚙︎</span>Settings</button>
                </div>

                <div id="hud-workspace" class="has-preview">
                    <div role="tabpanel" id="aim-panel" aria-labelledby="aim-tab">
                        <h2 class="panel-title">Aim</h2>
                        <div class="option-card">
                            <h3 class="card-title">Trajectory</h3>
                            <div class="setting-row">
                                <span id="aimPreview-label">Aim Preview</span>
                                <input type="checkbox" name="aimPreview" aria-labelledby="aimPreview-label">
                            </div>
                            <div class="setting-row">
                                <span id="enemyTrajectories-label">Enemy Trajectories</span>
                                <input type="checkbox" name="enemyTrajectories" aria-labelledby="enemyTrajectories-label">
                            </div>
                            <div class="setting-row">
                                <span id="teamTrajectories-label">Team Trajectories</span>
                                <input type="checkbox" name="teamTrajectories" aria-labelledby="teamTrajectories-label">
                            </div>
                            <div class="setting-row">
                                <span id="trajectoryArcColor-label">Arc Color</span>
                                <input type="color" name="trajectoryArcColor" aria-labelledby="trajectoryArcColor-label">
                            </div>
                            <div class="setting-row">
                                <span id="trajectoryArcWidth-label">Arc Line Width</span>
                                <input type="range" name="trajectoryArcWidth" aria-labelledby="trajectoryArcWidth-label" min="0.5" max="8" step="0.5">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                        </div>
                        <div class="option-card">
                            <h3 class="card-title">Endpoint</h3>
                            <div class="setting-row">
                                <span id="trajectoryEndCrosshair-label">End Crosshair</span>
                                <input type="checkbox" name="trajectoryEndCrosshair" aria-labelledby="trajectoryEndCrosshair-label">
                            </div>
                            <div class="setting-row">
                                <span id="trajectoryEndCrosshairSize-label">Crosshair Size</span>
                                <input type="range" name="trajectoryEndCrosshairSize" aria-labelledby="trajectoryEndCrosshairSize-label" min="8" max="36">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                            <div class="setting-row">
                                <span id="impactDotColor-label">Impact Dot Color</span>
                                <input type="color" name="impactDotColor" aria-labelledby="impactDotColor-label">
                            </div>
                            <div class="setting-row">
                                <span id="impactDotSize-label">Impact Dot Size</span>
                                <input type="range" name="impactDotSize" aria-labelledby="impactDotSize-label" min="2" max="24">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                        </div>
                    </div>

                    <div role="tabpanel" id="boxes-panel" aria-labelledby="boxes-tab" hidden>
                        <h2 class="panel-title">ESP</h2>
                        <div class="option-card">
                            <h3 class="card-title">Players</h3>
                            <div class="setting-row">
                                <span id="enemyBoxes-label">Enemy Boxes</span>
                                <input type="checkbox" name="enemyBoxes" aria-labelledby="enemyBoxes-label">
                            </div>
                            <div class="setting-row">
                                <span id="enemyNames-label">Enemy Names</span>
                                <input type="checkbox" name="enemyNames" aria-labelledby="enemyNames-label">
                            </div>
                            <div class="setting-row">
                                <span id="teamBoxes-label">Team Boxes</span>
                                <input type="checkbox" name="teamBoxes" aria-labelledby="teamBoxes-label">
                            </div>
                            <div class="setting-row">
                                <span id="teamNames-label">Team Names</span>
                                <input type="checkbox" name="teamNames" aria-labelledby="teamNames-label">
                            </div>
                        </div>
                        <div class="option-card">
                            <h3 class="card-title">Box Style</h3>
                            <div class="setting-row">
                                <span id="style-label">Box Style</span>
                                <select name="style" aria-labelledby="style-label">
                                    <option value="full">Full</option>
                                    <option value="corners">Corners</option>
                                    <option value="filled">Filled</option>
                                </select>
                            </div>
                            <div class="setting-row">
                                <span id="thickness-label">Line Width</span>
                                <input type="range" name="thickness" aria-labelledby="thickness-label" min="1" max="8">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                            <div class="setting-row">
                                <span id="nameSize-label">Name Size</span>
                                <input type="range" name="nameSize" aria-labelledby="nameSize-label" min="10" max="32">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                        </div>
                        <div class="option-card">
                            <h3 class="card-title">Colors</h3>
                            <div class="setting-row">
                                <span id="redteam-label">Red Team Color</span>
                                <input type="color" name="redteam" aria-labelledby="redteam-label">
                            </div>
                            <div class="setting-row">
                                <span id="blueteam-label">Blue Team Color</span>
                                <input type="color" name="blueteam" aria-labelledby="blueteam-label">
                            </div>
                            <div class="setting-row">
                                <span id="playerNameColor-label">Player Name Color</span>
                                <input type="color" name="playerNameColor" aria-labelledby="playerNameColor-label">
                            </div>
                        </div>
                    </div>

                    <div role="tabpanel" id="chams-panel" aria-labelledby="chams-tab" hidden>
                        <h2 class="panel-title">Chams</h2>
                        <div class="option-card">
                            <h3 class="card-title">Model Colors</h3>
                            <div class="setting-row">
                                <span id="enemyChams-label">Enemy Chams</span>
                                <input type="checkbox" name="enemyChams" aria-labelledby="enemyChams-label">
                            </div>
                            <div class="setting-row">
                                <span id="teamChams-label">Team Chams</span>
                                <input type="checkbox" name="teamChams" aria-labelledby="teamChams-label">
                            </div>
                            <div class="setting-row">
                                <span id="selfChams-label">Self Chams</span>
                                <input type="checkbox" name="selfChams" aria-labelledby="selfChams-label">
                            </div>
                            <div class="setting-row">
                                <span id="redModelColor-label">Red Team Color</span>
                                <input type="color" name="redModelColor" aria-labelledby="redModelColor-label">
                            </div>
                            <div class="setting-row">
                                <span id="blueModelColor-label">Blue Team Color</span>
                                <input type="color" name="blueModelColor" aria-labelledby="blueModelColor-label">
                            </div>
                            <div class="setting-row">
                                <span id="modelTintTransparency-label">Transparency</span>
                                <input type="range" name="modelTintTransparency" aria-labelledby="modelTintTransparency-label" min="0" max="100">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                        </div>
                    </div>

                    <div role="tabpanel" id="counter-panel" aria-labelledby="counter-tab" hidden>
                        <h2 class="panel-title">Counter</h2>
                        <div class="option-card">
                            <h3 class="card-title">Remaining Players</h3>
                            <div class="setting-row">
                                <span id="enemyCounter-label">Enemy Counter</span>
                                <input type="checkbox" name="enemyCounter" aria-labelledby="enemyCounter-label">
                            </div>
                            <div class="setting-row">
                                <span id="teamCounter-label">Team Counter</span>
                                <input type="checkbox" name="teamCounter" aria-labelledby="teamCounter-label">
                            </div>
                            <div class="setting-row">
                                <span id="position-label">Vertical Position</span>
                                <input type="range" name="position" aria-labelledby="position-label" min="1" max="90">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                        </div>
                    </div>

                    <div role="tabpanel" id="camera-panel" aria-labelledby="camera-tab" hidden>
                        <h2 class="panel-title">Camera</h2>
                        <div class="option-card">
                            <h3 class="card-title">Field of View</h3>
                            <div class="setting-row">
                                <span id="fovOverride-label">FOV Override</span>
                                <input type="checkbox" name="fovOverride" aria-labelledby="fovOverride-label">
                            </div>
                            <div class="setting-row">
                                <span id="fov-label">Vertical FOV</span>
                                <input type="range" name="fov" aria-labelledby="fov-label" min="${MIN_VERTICAL_FOV}" max="${MAX_VERTICAL_FOV}">
                                <span class="range-value" aria-hidden="true"></span>
                            </div>
                        </div>
                    </div>

                    <div role="tabpanel" id="settings-panel" aria-labelledby="settings-tab" hidden>
                        <h2 class="panel-title">Settings</h2>
                        <div class="option-card">
                            <h3 class="card-title">HUD</h3>
                            <div class="setting-row">
                                <span id="showAnalytics-label">Show Analytics</span>
                                <input type="checkbox" name="showAnalytics" aria-labelledby="showAnalytics-label">
                            </div>
                        </div>
                        <div class="option-card">
                            <h3 class="card-title">Hotkeys</h3>
                            <div class="hotkey-row">
                                <span id="hotkey-label">Menu Hotkey</span>
                                <button type="button" id="bind-hotkey" aria-pressed="false"
                                    aria-labelledby="hotkey-label bind-hotkey">Ctrl+F8</button>
                            </div>
                            <hr class="hotkey-divider">
                            <div class="hotkey-row">
                                <span id="panic-hotkey-label">Panic Mode</span>
                                <button type="button" id="bind-panic-hotkey" aria-pressed="false"
                                    aria-labelledby="panic-hotkey-label bind-panic-hotkey">Ctrl+F10</button>
                            </div>
                            <div id="hotkey-status" role="status"></div>
                        </div>
                        <div class="option-card">
                            <h3 class="card-title">Performance</h3>
                            <div class="setting-row">
                                <span id="game-frame-limit-label">Game Frame Limit</span>
                                <input type="range" id="game-frame-limit" min="0" max="${GAME_FRAME_LIMITS.length - 1}" step="1"
                                    aria-labelledby="game-frame-limit-label">
                                <span id="game-frame-limit-value" class="range-value" aria-hidden="true"></span>
                            </div>
                            <div class="hotkey-row">
                                <span id="game-frame-limit-status" role="status"></span>
                                <button type="button" id="apply-frame-limit" disabled>Apply &amp; Reload</button>
                            </div>
                        </div>
                        <div class="option-card">
                            <h3 class="card-title">Configuration</h3>
                            <footer>
                                <button type="button" id="reset-config">Reset Config</button>
                                <span id="config-status" role="status"></span>
                            </footer>
                        </div>
                    </div>

                    <aside id="aim-preview" class="option-card hud-preview" aria-labelledby="aim-preview-label">
                        <h3 class="card-title" id="aim-preview-label">Aim Preview</h3>
                        <canvas id="aim-preview-canvas" class="preview-canvas" aria-label="Sample trajectories and endpoint markers with the selected Aim settings"></canvas>
                    </aside>
                    <aside id="player-preview" class="option-card hud-preview" aria-labelledby="player-preview-label" hidden>
                        <h3 class="card-title" id="player-preview-label">Player Preview</h3>
                        <canvas id="player-preview-canvas" class="preview-canvas" aria-label="Sample paintball player with the selected overlay settings"></canvas>
                    </aside>
                </div>
            </section>
        `;

        const panel = root.getElementById('panel');
        const button = root.getElementById('menu-button');
        const tabList = root.querySelector('[role="tablist"]');
        const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'));
        const controls = root.querySelectorAll('input[name], select[name]');
        const gameFrameLimit = root.getElementById('game-frame-limit');
        const gameFrameLimitValue = root.getElementById('game-frame-limit-value');
        const gameFrameLimitStatus = root.getElementById('game-frame-limit-status');
        const applyFrameLimit = root.getElementById('apply-frame-limit');
        const configStatus = root.getElementById('config-status');
        const shortcutButtons = {
            menuShortcut: root.getElementById('bind-hotkey'),
            panicShortcut: root.getElementById('bind-panic-hotkey')
        };
        const hotkeyBadge = root.getElementById('menu-hotkey');
        const hotkeyStatus = root.getElementById('hotkey-status');
        const backdrop = root.getElementById('menu-backdrop');
        const previews = createHudPreviews(root, panel);
        const capturedMouseButtons = new Set();
        const capturedKeys = new Set();

        let bindingHotkey = null;
        let pendingModifier = null;
        let focusedBeforeMenu = null;
        let pointerBeforeMenu = null;
        let gamePauseWasOpen = false;
        let hudPointerReleasePending = false;
        let gamePointerStateNeedsSync = false;
        let nativeStatsClickTarget = null;
        let savedGameFrameLimit = null;

        function updateGameFrameLimitDisplay() {
            const cap = GAME_FRAME_LIMITS[gameFrameLimit.valueAsNumber];
            const label = cap === 0 ? 'Unlimited' : `${cap} FPS`;
            gameFrameLimitValue.textContent = label;
            gameFrameLimit.setAttribute('aria-valuetext', label);
            applyFrameLimit.disabled = gameFrameLimit.disabled || cap === savedGameFrameLimit;
        }

        function syncGameFrameLimit() {
            try {
                const { fpsCap = 0 } = readGameGraphicsSettings();
                const index = GAME_FRAME_LIMITS.indexOf(fpsCap);
                if (index < 0) throw new Error('Unsupported game frame limit');
                if (fpsCap !== savedGameFrameLimit) gameFrameLimit.valueAsNumber = index;
                savedGameFrameLimit = fpsCap;
                gameFrameLimit.disabled = false;
                gameFrameLimitStatus.textContent = 'Unlimited follows the browser’s refresh rate.';
                updateGameFrameLimitDisplay();
            } catch {
                savedGameFrameLimit = null;
                gameFrameLimit.disabled = true;
                gameFrameLimitValue.textContent = '—';
                applyFrameLimit.disabled = true;
                gameFrameLimitStatus.textContent = 'Use the game’s Video options to set its frame limit.';
            }
        }

        gameFrameLimit.addEventListener('input', updateGameFrameLimitDisplay);
        applyFrameLimit.addEventListener('click', () => {
            const fpsCap = GAME_FRAME_LIMITS[gameFrameLimit.valueAsNumber];
            if (fpsCap === undefined || fpsCap === savedGameFrameLimit) return;

            try {
                const graphics = readGameGraphicsSettings();
                graphics.fpsCap = fpsCap;
                localStorage.setItem(GAME_GRAPHICS_STORAGE_KEY, JSON.stringify(graphics));
            } catch {
                gameFrameLimitStatus.textContent = 'Could not save the game frame limit.';
                return;
            }

            location.reload();
        });

        function keepOnScreen() {
            if (panel.hidden) {
                host.style.right = '10px';
                host.style.top = '10px';
                return;
            }

            const { width, height } = host.getBoundingClientRect();
            const viewport = document.documentElement;
            host.style.right = Math.max(0, (viewport.clientWidth - width) / 2) + 'px';
            host.style.top = Math.max(0, (viewport.clientHeight - height) / 2) + 'px';
        }

        window.addEventListener('resize', keepOnScreen);

        function releasePointerForHud() {
            if (!document.pointerLockElement || hudPointerReleasePending) return;

            hudPointerReleasePending = true;
            document.exitPointerLock();
        }

        function syncGamePointerState() {
            if (!gamePointerStateNeedsSync || !panel.hidden || document.pointerLockElement) return;

            gamePointerStateNeedsSync = false;
            document.dispatchEvent(new Event('pointerlockchange'));
        }

        function setMenuOpen(open) {
            panel.hidden = !open;
            backdrop.hidden = !open;
            host.classList.toggle('hud-open', open);
            button.setAttribute('aria-expanded', String(open));
            keepOnScreen();
            previews.draw();

            if (open) {
                if (!root.getElementById('settings-panel').hidden) syncGameFrameLimit();
                focusedBeforeMenu = document.activeElement;
                pointerBeforeMenu = document.pointerLockElement;
                gamePauseWasOpen = Boolean(document.querySelector('.gm-pause:not([hidden])'));

                // The game's blur handler clears its held input state.
                window.dispatchEvent(new Event('blur'));
                releasePointerForHud();
                tabs.find(tab => tab.tabIndex === 0)?.focus({ preventScroll: true });
                return;
            }

            bindingHotkey = null;
            pendingModifier = null;
            hotkeyStatus.textContent = '';
            syncHotkeys();

            const previousFocus = focusedBeforeMenu;
            const previousPointer = pointerBeforeMenu;
            focusedBeforeMenu = null;
            pointerBeforeMenu = null;
            if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });

            if (!previousPointer?.isConnected) {
                syncGamePointerState();
                return;
            }
            const pause = document.querySelector('.gm-pause:not([hidden])');
            if (pause) {
                syncGamePointerState();
                if (!gamePauseWasOpen) pause.querySelector('[data-a="resume"]')?.click();
                return;
            }

            if (!document.pointerLockElement) {
                try {
                    Promise.resolve(previousPointer.requestPointerLock()).catch(syncGamePointerState);
                } catch {
                    syncGamePointerState();
                }
            }
        }

        function toggle() {
            if (!panicModeActive) setMenuOpen(panel.hidden);
        }

        function togglePanicMode() {
            panicModeActive = !panicModeActive;
            if (panicModeActive) {
                if (!panel.hidden) setMenuOpen(false);
                host.style.display = 'none';
                hidePlayerOverlay();
                if (activeOverlayScene) applyVerticalFovOverride(activeOverlayScene, activeOverlayScene.camera);
            } else {
                host.style.display = '';
                keepOnScreen();
            }
            refreshChamColors();
            analytics.sync();
        }

        document.addEventListener('pointerlockchange', event => {
            if (hudPointerReleasePending && !document.pointerLockElement) {
                hudPointerReleasePending = false;
                if (!panel.hidden) {
                    // The game opens Pause on unlock. Defer only the HUD's own release.
                    gamePointerStateNeedsSync = true;
                    event.stopImmediatePropagation();
                    return;
                }
            }

            gamePointerStateNeedsSync = false;
            if (!panel.hidden) releasePointerForHud();
        }, true);

        document.addEventListener('pointerlockerror', () => {
            hudPointerReleasePending = false;
            syncGamePointerState();
        });

        button.addEventListener('click', toggle);

        function selectTab(selectedTab) {
            for (const tab of tabs) {
                const selected = tab === selectedTab;
                tab.setAttribute('aria-selected', String(selected));
                tab.tabIndex = selected ? 0 : -1;
                root.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
            }

            panel.scrollTop = 0;
            if (selectedTab.id === 'settings-tab') syncGameFrameLimit();
            previews.selectTab(selectedTab.id);
            keepOnScreen();
        }

        for (const tab of tabs) {
            tab.addEventListener('click', () => selectTab(tab));
        }

        tabList.addEventListener('keydown', event => {
            const index = tabs.indexOf(event.target);
            if (index < 0) return;

            let next;

            switch (event.key) {
                case 'ArrowLeft':
                case 'ArrowUp':
                    next = (index + tabs.length - 1) % tabs.length;
                    break;
                case 'ArrowRight':
                case 'ArrowDown':
                    next = (index + 1) % tabs.length;
                    break;
                case 'Home':
                    next = 0;
                    break;
                case 'End':
                    next = tabs.length - 1;
                    break;
                default:
                    return;
            }

            event.preventDefault();
            selectTab(tabs[next]);
            tabs[next].focus();
        });

        function showRangeValue(input) {
            const suffix = {
                position: '%', nameSize: ' px', fov: '°', impactDotSize: ' px',
                trajectoryArcWidth: ' px', trajectoryEndCrosshairSize: ' px', modelTintTransparency: '%'
            };
            const display = input.value + (suffix[input.name] ?? '');
            input.nextElementSibling.textContent = display;
            input.setAttribute('aria-valuetext', display);
        }

        function syncControl(input) {
            if (input.type === 'checkbox') {
                input.checked = settings[input.name];
            } else {
                input.value = settings[input.name];
            }

            if (input.type === 'range') showRangeValue(input);
        }

        function saveSettings() {
            try {
                localStorage.setItem(HUD_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
            } catch {}
        }

        function hotkeyLabel(binding) {
            if (binding.startsWith('mouse:')) {
                const index = Number(binding.slice(6));
                const labels = ['Left Click', 'Middle Click', 'Right Click', 'Mouse Back', 'Mouse Forward'];
                return labels[index] ?? `Mouse ${index + 1}`;
            }

            const code = binding.slice(4);
            return code === ' ' ? 'Space' : code.replace(/(^|\+)(?:Key|Digit)([A-Z0-9])$/, '$1$2');
        }

        function syncHotkeys() {
            hotkeyBadge.textContent = hotkeyLabel(settings.menuShortcut);
            for (const [key, shortcutButton] of Object.entries(shortcutButtons)) {
                const isBinding = bindingHotkey === key;
                shortcutButton.textContent = isBinding ? 'Cancel' : hotkeyLabel(settings[key]);
                shortcutButton.setAttribute('aria-pressed', String(isBinding));
            }
        }

        function finishHotkeyBinding(binding) {
            pendingModifier = null;
            const otherKey = bindingHotkey === 'menuShortcut' ? 'panicShortcut' : 'menuShortcut';
            if (settings[otherKey] === binding) {
                hotkeyStatus.textContent = 'That shortcut is in use. Press a different key or mouse button.';
                keepOnScreen();
                return;
            }

            settings[bindingHotkey] = binding;
            bindingHotkey = null;
            hotkeyStatus.textContent = '';
            syncHotkeys();
            saveSettings();
            keepOnScreen();
        }

        for (const [key, shortcutButton] of Object.entries(shortcutButtons)) {
            shortcutButton.addEventListener('click', () => {
                bindingHotkey = bindingHotkey === key ? null : key;
                pendingModifier = null;
                hotkeyStatus.textContent = bindingHotkey ? 'Press a key, key combination, or mouse button.' : '';
                syncHotkeys();
                keepOnScreen();
            });
        }

        syncHotkeys();

        const analytics = createHudAnalytics(root, button => {
            nativeStatsClickTarget = button;

            try {
                button.click();
            } finally {
                nativeStatsClickTarget = null;
            }
        });
        analytics.sync();
        if (settings.aimPreview || hasPlayerTrajectories()) loadImpactDotRuntime();

        for (const input of controls) {
            const key = input.name;
            syncControl(input);
            input.addEventListener('focus', () => previews.selectSetting(key));

            input.addEventListener('input', () => {
                configStatus.textContent = '';

                if (input.type === 'checkbox') {
                    settings[key] = input.checked;
                } else if (input.type === 'range') {
                    settings[key] = input.valueAsNumber;
                    showRangeValue(input);
                } else {
                    settings[key] = input.value;
                }

                if (key === 'showAnalytics') {
                    analytics.sync();
                    keepOnScreen();
                }
                if (['aimPreview', 'enemyTrajectories', 'teamTrajectories'].includes(key) && input.checked) loadImpactDotRuntime();
                if (['enemyChams', 'teamChams', 'selfChams', 'redModelColor', 'blueModelColor', 'modelTintTransparency'].includes(key)) {
                    refreshChamColors();
                }
                previews.selectSetting(key);
            });

            input.addEventListener('change', saveSettings);
        }

        root.getElementById('reset-config').addEventListener('click', () => {
            try {
                localStorage.removeItem(HUD_SETTINGS_STORAGE_KEY);
            } catch {
                configStatus.textContent = 'Could not clear saved settings.';
                keepOnScreen();
                return;
            }

            Object.assign(settings, HUD_DEFAULTS);
            controls.forEach(syncControl);
            analytics.sync();
            refreshChamColors();
            previews.draw();
            bindingHotkey = null;
            pendingModifier = null;
            hotkeyStatus.textContent = '';
            syncHotkeys();
            configStatus.textContent = 'Defaults restored.';
            keepOnScreen();
        });

        function isHudInput(event) {
            const path = event.composedPath();
            return path.includes(panel) || path.includes(button);
        }

        function consumeHotkeyEvent(event) {
            if (event.cancelable) event.preventDefault();
            event.stopImmediatePropagation();
        }

        function keyboardCode(event) {
            const code = event.code || event.key;
            return code && code !== 'Unidentified' ? code : null;
        }

        function isModifier(code) {
            return /^(?:Control|Alt|Shift|Meta)(?:Left|Right)?$/.test(code);
        }

        function keyboardBinding(event, code) {
            if (isModifier(code)) return `key:${code}`;

            const parts = [];
            if (event.ctrlKey) parts.push('Ctrl');
            if (event.altKey) parts.push('Alt');
            if (event.shiftKey) parts.push('Shift');
            if (event.metaKey) parts.push('Meta');
            parts.push(code);
            return `key:${parts.join('+')}`;
        }

        function hotkeyAction(binding, allowMenu = true) {
            if (settings.panicShortcut === binding) return togglePanicMode;
            return allowMenu && !panicModeActive && settings.menuShortcut === binding ? toggle : null;
        }

        function moveMenuFocus(event) {
            const focusable = [button, ...panel.querySelectorAll('button, input, select')]
                .filter(element => element.tabIndex >= 0 && !element.disabled && element.getClientRects().length);
            const current = focusable.indexOf(root.activeElement);
            const next = current < 0
                ? (event.shiftKey ? focusable.length - 1 : 0)
                : (current + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;

            consumeHotkeyEvent(event);
            focusable[next]?.focus({ preventScroll: true });
        }

        window.addEventListener('keydown', event => {
            const code = keyboardCode(event);

            if (code && !event.repeat && !event.isComposing) {
                const binding = keyboardBinding(event, code);

                if (bindingHotkey) {
                    capturedKeys.add(code);
                    consumeHotkeyEvent(event);
                    if (isModifier(code)) {
                        pendingModifier = code;
                    } else {
                        finishHotkeyBinding(binding);
                    }
                    return;
                }

                const target = event.composedPath()[0];
                const editing = target?.isContentEditable || target?.matches?.('input, textarea, select');

                const action = hotkeyAction(binding, !panel.hidden || !editing);
                if (action) {
                    capturedKeys.add(code);
                    consumeHotkeyEvent(event);
                    action();
                    return;
                }
            }

            if (code && capturedKeys.has(code)) {
                consumeHotkeyEvent(event);
            } else if (!panel.hidden) {
                if (event.key === 'Tab') {
                    moveMenuFocus(event);
                } else if (!isHudInput(event)) {
                    consumeHotkeyEvent(event);
                }
            }
        }, true);

        window.addEventListener('keyup', event => {
            const code = keyboardCode(event);
            const captured = code && capturedKeys.delete(code);

            if (bindingHotkey && code && code === pendingModifier) {
                consumeHotkeyEvent(event);
                finishHotkeyBinding(`key:${code}`);
            } else if (captured || (!panel.hidden && !isHudInput(event))) {
                consumeHotkeyEvent(event);
            }
        }, true);

        window.addEventListener('mousedown', event => {
            if (!Number.isInteger(event.button) || event.button < 0 || event.button > 31) return;
            capturedMouseButtons.delete(event.button);

            const path = event.composedPath();
            const binding = `mouse:${event.button}`;
            const action = !path.includes(host) && hotkeyAction(binding);

            if (bindingHotkey) {
                if (event.button === 0 && Object.values(shortcutButtons).some(shortcutButton => path.includes(shortcutButton))) return;

                capturedMouseButtons.add(event.button);
                consumeHotkeyEvent(event);
                finishHotkeyBinding(binding);
            } else if (action) {
                capturedMouseButtons.add(event.button);
                consumeHotkeyEvent(event);
                action();
            } else if (!panel.hidden && !isHudInput(event)) {
                capturedMouseButtons.add(event.button);
                consumeHotkeyEvent(event);
            }
        }, true);

        function guardMouseEvent(event) {
            if (event.type === 'click' && nativeStatsClickTarget &&
                event.target === nativeStatsClickTarget && !event.isTrusted) return;

            const captured = capturedMouseButtons.has(event.button);
            const outside = !isHudInput(event);
            if (captured || (!panel.hidden && outside)) consumeHotkeyEvent(event);

            if (event.type === 'click' || event.type === 'auxclick') {
                capturedMouseButtons.delete(event.button);
            }
        }

        for (const type of ['pointerup', 'mouseup', 'click', 'auxclick', 'contextmenu']) {
            window.addEventListener(type, guardMouseEvent, true);
        }

        window.addEventListener('pointerdown', event => {
            if (event.pointerType === 'mouse') capturedMouseButtons.delete(event.button);
            const isMouseHotkey = event.pointerType === 'mouse' &&
                hotkeyAction(`mouse:${event.button}`) && !isHudInput(event);

            if (isMouseHotkey || (!panel.hidden && !isHudInput(event))) {
                // Let the corresponding mousedown reach the hotkey handler.
                event.stopImmediatePropagation();
            }
        }, true);

        for (const type of ['pointermove', 'mousemove', 'wheel', 'touchstart', 'touchmove', 'touchend']) {
            window.addEventListener(type, event => {
                if (!panel.hidden && !isHudInput(event)) consumeHotkeyEvent(event);
            }, { capture: true, passive: false });
        }

        for (const type of [
            'pointerdown', 'pointerup', 'pointermove', 'pointercancel',
            'mousedown', 'mouseup', 'mousemove', 'click', 'auxclick', 'contextmenu',
            'keydown', 'keyup', 'wheel', 'touchstart', 'touchmove', 'touchend',
            'beforeinput', 'input', 'change'
        ]) {
            host.addEventListener(type, event => event.stopPropagation());
        }

        function mount() {
            (document.fullscreenElement || document.body).appendChild(host);
            keepOnScreen();
        }

        mount();
        document.addEventListener('fullscreenchange', mount);
    }

    function createHudPreviews(root, panel) {
        const workspace = root.getElementById('hud-workspace');
        const panes = Object.fromEntries(['aim', 'player'].map(key => {
            const canvas = root.getElementById(`${key}-preview-canvas`);
            return [key, { element: root.getElementById(`${key}-preview`), canvas, context: canvas.getContext('2d') }];
        }));
        const image = new Image();
        const aimImage = new Image();
        let activePane = 'aim';
        let sample = 'enemy';

        function localTeamIsBlue() {
            const team = activeOverlayScene?.local?.character.team;
            return team == null || Number(team) === 1;
        }

        function draw() {
            if (panel.hidden || !activePane) return;

            const { canvas, context } = panes[activePane];
            const { clientWidth: panelWidth, clientHeight: panelHeight } = canvas;
            if (!context || !panelWidth || !panelHeight) return;

            const scale = Math.min(MAX_OVERLAY_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1));
            const pixelWidth = Math.round(panelWidth * scale);
            const pixelHeight = Math.round(panelHeight * scale);
            if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
            if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
            context.setTransform(scale, 0, 0, scale, 0, 0);
            context.clearRect(0, 0, panelWidth, panelHeight);

            if (activePane === 'player') {
                if (image.naturalWidth) drawPlayerPreview(context, panelWidth, panelHeight);
                return;
            }

            drawHudAimPreview(context, panelWidth, panelHeight, aimImage);
        }

        function drawPlayerPreview(context, panelWidth, panelHeight) {
            const isLocal = sample === 'self';
            const isEnemy = sample === 'enemy';
            const localIsBlue = localTeamIsBlue();
            const isBlue = isEnemy ? !localIsBlue : localIsBlue;
            const showName = !isLocal && (isEnemy ? settings.enemyNames : settings.teamNames);
            const showBox = !isLocal && (isEnemy ? settings.enemyBoxes : settings.teamBoxes);
            const aspect = image.naturalWidth / image.naturalHeight;
            const bodyHeight = Math.min(panelHeight - 65, (panelWidth - 34) / aspect);
            if (bodyHeight <= 0) return;

            const bodyWidth = bodyHeight * aspect;
            const x = (panelWidth - bodyWidth) / 2;
            const y = (panelHeight - bodyHeight) / 2 + 8;
            context.drawImage(image, x, y, bodyWidth, bodyHeight);

            const tint = getChamTintStrength(sample);
            if (tint > 0) {
                context.save();
                context.globalCompositeOperation = 'source-atop';
                context.globalAlpha = tint;
                context.fillStyle = getChamColor(isBlue);
                context.fillRect(x, y, bodyWidth, bodyHeight);
                context.restore();
            }

            if (showBox) strokePlayerBox(context, x - 5, y - 4, bodyWidth + 10, bodyHeight + 8, getTeamOverlayColor(isBlue));
            if (showName) {
                context.font = `bold ${settings.nameSize}px system-ui, sans-serif`;
                context.textAlign = 'center';
                context.textBaseline = 'bottom';
                context.lineJoin = 'round';
                context.lineWidth = 3;
                context.strokeStyle = '#000000';
                context.fillStyle = settings.playerNameColor;
                context.strokeText('PLAYER', panelWidth / 2, y - 8, panelWidth - 16);
                context.fillText('PLAYER', panelWidth / 2, y - 8, panelWidth - 16);
            }
        }

        image.addEventListener('load', () => draw(), { once: true });
        image.src = 'data:image/webp;base64,UklGRuxoAABXRUJQVlA4WAoAAAAQAAAA6QAAQwIAQUxQSMovAAABHAVt2zA1f9y7CCJiAtK1BUWepGo6W/XH/79qK9m2/cZau4MU6UYMRBFpsBUTPRS7C9vjEA+x9fDQy/Y47K5D9MDOAwU7UBFBOqU7d7Fr7Tm+v9/6Y801Y4yx1p1/RMQEUK1tW7at+J8ajRQJh2hKhVqzm1Ptvc46T0fEBND/P2Gibe8Djxh/+fVXn31Yn4oEESml/i+Gykh2GnXds98sWru9rrG5uWHHoo/vGdejkOj/YihF1Obof/28JcXMgNYaAIuum/vUad3/LwYl975h+nYNrZGpkZ1RO3Niz/9L0fPWxS0CrTWyMzMYmZL6/ca+/5eh4oLfWwTZOUJpmX9Tn/9rsN9rdcIAwNFDWuZcUJr/lV403wMzx8OAVD3aNd/r/WwVdEaEwswi4sMAmj/aX6l8rudnntbgSCV7Fq29P44ilb9VPO9pjYg4C/sDWvP3PSlvL7ypTscQFpneS23ytuM3aq1hCGdw43UqT+v+o/Y0ADYUAHjRPnmZKpjU6GkYxAC0frQwH6Nhq7QGAI5fRLJh/dB8rOhxrQGwiVkY0Fo/XpiH7bOYAbDRGVg+IP9SVzQCYNOgdfPNKu+q/IDN4wz81Dnv2m8VA2wetK4+kVSedV4D7ID2blF5VuIxtoEz+O0yyq8rp4khCAde1CfP6rU4CgChkBkEPjsPz7MOWBcRQsA/DBpOybNGbWeAo0AYjiR1bp51dI1whBkIAmbmKPSEPGtcA0f6qJ4g68S8KjHkPQ8+IsGeVo4L+KexiXxJqZKzFgHZZF2d3c0CXn1mcb6UuGArtAkLs2m9+Yx8qfS/rAH2F34BNL9YkB9RxSeBTEZQea8kT2o9Tez7uIxUXtR1LsMGBPuigvLjfisYYOMR4tvWedJ+q01DhPJVZZ60958O+KIiT+q3zDQGmDnEV63zpD5LGIBJiOKbtnlS78UhqraxDwf7uk2etPfyQPDd5R/s5z3ypAPWQFu3oFuetN/KQGzJ3C550l7LGUH4Hb91zJO6/RFBNWHmLN+1yZMq3osgfZgZAL9YkCepa5qjqOrD4IZzKV/edzkHSlV6BISs2itfUkXPhjjtlf6oLG+ic5oiaA3vb5Q/jd5mFbD7uDyq7xK2BwBvPCCPav2ZWANAy6xOeROpxP1skdbydnH+RDQhxTbpRxP51Al1FkG3TKR8esA6sQj14/Oq1l+kbWEA20bkU0rdzxbJ/B55FZ3TKJYAkE8q8imioVsswsOJ/KrbvLQ9zZdSfl32qSUAsOPQPCvxiNiieX6vPIvOagQA0wBojZdL8q2eC1gbB5/a8aTyrILHYYXW+LZj3kWjNzAA46DrL1Uq7yp+MgOIihUMgKd2oPyLBs6TDPTiDUeSUpRvK3Xin5xRa9YC0nRHAeXjKnHiz81GAbz2n+0oT1d9XmgxCJBlxxdR3ka9fhWkDW8+XSmVtyl1/AruCnj/KEwk8rnC61J9Gs9RyfyNVEIdVd3ogkRep9SgDanqoZuvShbkdbTfyj4t7x9cnMcRDXylrrpANy+8ppLy9yG/wLcDA0D1rUV5W9dpHKBa8I5x+VrpIy1sevqXnnnaObvYfLzYlpTKv4bOBczjhod7luZbRYOumOVpC4D6P14flV+VTFrfDA22AZJedmIifyo6+IFqBmAJIBvu6p0nJQc/u8ED2FqAuWXeLX1U/qP2e3QtM9h20UvuG6DyG9X3zqVgwEfEIoZg+T/2UvmL6nv7ghbh7MJWA+wtvH1AQX6i9rp7YQsDAawH2Fv9+KBEHtL3lgUtDIAdCkBk9T/7qTyj1y3zUwyAHQtm8Rbe1V/lEb1vntvCANjJEL3knr1VntD24t9SrAGwowHRi27ulQ90veTzWoavqxgAN/8xsWeu6zNpdhPDn90NQKN59k19clm36+d6guxukWAMQGtumXdDl1zV46+/NQsAMNi5IhKMMwBp/vmqLrmo+8Q5LQIA7GIR4QgBQJp/vqpzrml94c8pAcCOjoiZAUjTtyeV5JKio9+vFQBgR4ufSDgGAN720tBEzuj32BYA7PJsEo6RqVff1jFHHPGbhgbnKGYGNFL/G5QLEuNWCADHsbAPRwwAPHuU+wou3CCcD0LmjnSdOmsL51gRiYYhfwx23OjljNwi0THky+5O6/4N6xwT88sVDit/ztPII6RhgnJW4qo6AJxHypIDnDViNQOcPwLgd1o7qs1HAg4vuQuZDVcrJyWuaeQIRCQ2puIMXjLQSfstYnBgEWYxQI5DMTJfKXdQ0eMawSR7DuOMmtMcdNhGgCPhXCeft3GMolbvcBgW4TwQwO7z3KIUnV4DcH4pwswMyC89XKIUtflM8hBhZgZSkxJuOakK4PxDkkD+6O2Uiimcx6DpKpfQcTuQn0jC4C/buYNKJzM4DyUnqBnnkBGbhG3GUOcAZHKpM5IPgi12OhxvGOKMfovZ6vEYgL5dueLyJliVL+Af2jui5C3Oa5C5bYwTFA1cCbtMxwxA3590gFKJW1J2+QAGeGE/UvZRu+kMznMYaLoykVD2jd5iWRIynubP2igH3KbBcQr2tYRXAVsPIeuo8n8Sn5+A1v9MkPVDN3J8+RHwjA7WqZs9xOPQC3gHdh1uXaupkivOvUfjLmXbkE2cg/RjAPJ9O9tu1MgRHFy/gbePsaz80zTAudBZrnRjALhL2XXQBgEbiXchV0nIG9Mz2lulJmk2E2lrCTKg1Iy1qt23aTN0wlgsjyRsOraazXEH6yyBjJj+raNFBU+wDY57PEGmrD3Zou5/iAWO+Sh+vtCeU2tgSJCuKyJjyor+1pS8ijiAQM054WJS/VdrBqyMCbYljJOe3sqWq5vzLtk+xpKy9yUmthMyOO5J2DFwLYMNpQFcZHDIj+2tUDe2gI3tkJxlON55hBV7fC9xIMzPEbhX2XBMFUcOIG/h9Iz2Fqj7GbEgX5HqIy1o/5NEx/kMy4PKvEO2cwycz6R/bmeaUndojjd/kR0jTaOOP6UjkQB5LO5Qph1bzVGKSB6U/qaNYYn7kLfxlmGGdZghEXEejNTVpIwas53zZhEJI68XKWXS9R7yJckMwbM6k0nFb0keh+1HGNVjPmeTfIejaLlNmXRcNfI5ea/MIHU7wE5mIo5iQU8yt+SdNDsZJuIwDN55iEEdfs0mbglMFB7Nlxq072rxExG3fCTADylzDtsZRHIGYzDk/VJzzmviIOIwFmCEOZ3NuRPwY87PeNPBxiRfFCA+ALDu4Ykh0HS2MeWfpQNwPHBKRuF7jekyR4JE7wOnnJLNAAxgyDvFphy0kXPXdmQaMaeLKX/ZDQMAQKd0rtEprc3g7WNM+asHAHExgJqvmnMLeNunzTCCkZpgiHpUDJGvr2vIMbLmovVsiDyqzCh+N23I7gsO2cH4luX7vy4RSRhOf1pqRqc5GRyffN+x92JGfUn6t/aHbAAQRXjZMNwIdWkDmwi03JJoPU1yCqc/Kyt8MKWNAP9vTxP6zhETAF60DxW8aJt2rxfSvgtgBpqvNCB5nwczvPsSSt0Fu9BMHkmo5P2eCQD4x47x9V3MZvCag0nRxc1WOW2lr6cEHb2TzcDu8aTiOqtemwDgqSJSdEwNv0gnIEMaTiFFXWaJIfxIIq7kw9oM3jyalKIxO/m9ztMFYJado0mpwhdMkffLlIqn/GOYAODl0oyjq61KYz/eMZKUogua4oPPN23i2uMXNgDgjaNJKUUXpSx6Zd0JRIr2WiGIi31mtI+r01yGCelprTIS93JuTZ1LRFTwFANxMYB0fHvOEXDcAPTtKrPorbQhDIFrM2j0JgbiYkb6h3Zxdf7DCF55ICmlqM235phB7vIpftzTQGwss7tTvMnrdiM2QDffWaAy+iw2Zcz0k4kM6v211kBs3PxwWTxDV7ABWn/WiXxGbJEcM6XQh0Ys0doAqTozloLHNPwQy8ZjSPmcXMM55qtKv8QtDR7ggxhYPm4VR5fZnCVO6KeLs0xozC2QWR19FO27UGdDHCv3iuOATfCNh5cPJuV3u5dTAF7W108VPuqBDdw+Ko5BW9gHsaRfKcyiHuZcCgAbBmahCxuNqD4yjp7LxACZ14fIp+A5yTU7RmYpeFQDfohj+4g4Wn+TBXFw0/l+VPy6IIcwgJpj/KjTTABgZiAOWd4njuI3snCcwB1ElFH2ds7ZfbIP0aB1WgNgxJP+sjKOsskcCRDmVh+isndyCwMNZ2Q5aINGBnM8/y2KY+ifEXFWIKP5PPLPQU3nZukyBwA4bvmlYwxFz8CfIwYAZlm1b5biN3MMByl6hTWAmIC602MYsl58OFr4Mx4pzJJ8Lhsf0Xh2FrqwESbI520iSz4AX45HZvSh7A+wv48AGs7M1nsex8fMNUdF1np6Ghw9ADAgqw6jrIpu9uIwUv3p2RI3NwNAbHxDZJ1nC8fGDdcmshFd3BiDmRrOzEY9ZjEAxJX+t4qq99JYmAFAlvShoOfWwyeymmEazw9AF1Qb8WFJVKO2cXxYPyiIuq0ly3KYpfmyIOXvCQDE9UfnqK5shgGN5wSp+JDjCpnVu4lUtqLXTZAtQyIqfoPj01pPyqZovxXxjSvPFyiVpexjH8TDTedH1HkOA3HAx5uYRSk6vx5GmSD9Q3tSyq/8UyP4oUQ0QzcjHga09hrODlD0MnSu4Q2DA5S+78Mxy6fl0ZzVAHCc8Fk7KBv1X2LYiGi+MkDBy2kjFveK5h6tOT79VkWACxs0ONfw2+XZ6C4A4Nh3jolAqZK3JISIBEMG1h9D2Qufh/M8AnjVAZTt2F1sAJrGR0GdZzPi0nr3zYUBusxk1+EZUlerbO0+Z20Aboxk4DoDMK8HBRy5GY6zRj6ooOyXNWogNnk2qVS4I3YhhL+ISJAZHYJc1qCRYwCAl/YLsO+f0PGlP6mI4uKm6ISZkcEfl5PKoh6GaUjCy7DzsADlH3JsgPzSMQJ1N+KDd5ui7AUvskEuzpPQIY/g23BqNqWubjZhab9wlHxGwHHxsgEUMPGodhHuZcXucQFonyUcH28aTuHKP0lHx8zI9O5KBKELdpvjLY/9Ng0NoIqehgHVJ0fQ8TcBImJmZMqa/SnwXothQS7XZZfW/HX7IHRqbXxomhBB/1UMjuu14mCFj0HHhnu5ews3YFP9BKWykKI+CyU+vkuFG7adIxURzsJ1p1PI/f6QWJzfeXhHL7zfngIQFb8aFwPyVCGFPr42Ghb2zVjaN4RSY5emzYBHuEorfLUPKQp8cWN8PKU03EWNEfkDgHxYHkod8ptE58oxm9KEuWlyHwo7cI3EN71NqMTdHhBT6m8UjoYsk2U5SVY9PHMI2Zj+ugOFbvWZILbfu4Qq/S/HtmpgmMxhq7l2QXafdZSVw8OpSR4Q1597hdrjRwYQz7vlEbR9U+OCR0GSdDjXgOXD9qFo9JaYGLz54FDdFsSlm6+l8AUT6+Dj9FGuMgc33l0cqv2PAsSD6uNDDVgbk8a6gyMYswbxdF/iGAjYclyoxMOIidF4aagxO2MBND5urUKVvg4dKK/TQeP9yjB0fDXHpW8JdW4TYmq4QoUbuTEjRzLyAmDXiaE6/ywAYpFHVYjCZyUmrNqfQifv93S2qQ8Jw+9Whkk8oOEfWfqt4hC9FsUCQD4uD9dlFmuAPzVj09AwdHJtFkQl0ypDnFwvHCOA1PUU/tRaAOx2jxhAy3Wh9l3FfhzZ921D3MrBRSQQAN4wOFzySc5BDMhrhWHa/SAARw9wmOSL6VAShAGZ0ylcm28YYNd5xpAf2oUpfDkWAPJl62AlH4TjMH90Cdd7cTyYCeCF3cPQlc06pq/DfBQiPGR+93DDNyND8AkiGQCwaq9QA1eGEZEADMicLsEKXoptTudwx1cHsCIDSZaN+4cqezsm3nlkMHUbx/Vt63Bn1sc04xKNLQeHovFVcTAgjyYD0RlNcb1cGO6yZh8eLRBu+6hwlW9ynOD0/O7BRu2SGACuP5PC/y3ll/FEMlg4S9VR4WjYGomBWXafEKzPinRkACCftIngdi9ABj+RDH8AdSdFkLwjFQvzXSpQm28jAwBZN4bCq8cYANj9TxhoOisC2me1xJKeUhyo4vM0A5GlbkpEUPROOjcx8PcoTq7meL6uDNRqWhrRAID80Iki7DAzg3MDh0y/XhCu4gNBPJ+WBuo6iwEgHHyeS0ax/wYGO9+iOZ3DjdzKQCzPJAON3qR1dPxLpyhOqucc6DyM7Bwd7ooUwogE866gwFc0aQAcka4/J4o7kEMkBHtXhvtbSgOIDLxlSCD1IAPgKH34lcJwFZ+mc4lIIMjTyVDn7PZ0iOCQmR0CFb6a5qgBQL5vG26flZILkisJlP6mdagDVmkNILpZHQO1/yE6zpi5R7jxuznHSBBZuXeo4pegdQy867hAw7dILOmp5eFuB3JDlnD1MaFo2EqOA3i8IJuisxs5FtyjQlV+LLniGArebeESF2xAZADkq1ZBLm6KheftR6H3X825hEMw5O3iUFR0TT2A6GbvmY3ogsbooHX1JSrcuQ2IAoYKCfCiXuFo1BboaJDxU9sgR+2MDNrzpu1BKoy6x4vMJ6BqbAR7L4+D3ygK0vFHiWH3tUqFKnkHOYyhU3+PoPJjjqH+fAqqLqyNTk/vRuG6/K51ZD5Bv1oYSqmzdiEaZvDH7QNR+VMeEAnzkqGkwvVdnOPwaWkEZbfvjorXjKSQB66TiNLTylUEZU83RpdPqL4pEQH1WSERya8dwvRfKUA031SSUhS6w+VLJILPlB0TKinK7gsFEc3uFGa/tQwgCvmmgiItnZrOYZsPokj3/C2yuZ3DHLQpA+EQWde5OYzrz4xmj18iW9QtzOidkf3SLpqB6yR3wbs7mm7zOKoVvcMcUwvfCL5rE83Yas5h/N+SSDrNlqjW7h3mpPqImF8oiOYWL3cBmNMtkpLJHNWmgWFOa9BRLRoTgaLKjziX6R1Hk1Lh2n/GkQK8bUiYsTU+HB48vWMU+yxnuADekbpJRaAuq0UUAGRZnzDdv/YAcBSo/3thBMdUIafxG8VKqTDdZiKqmr8WhKEjtnJUvPXkCC5vAudugL9vS6GSNzZqIJL0D20o9GHbI4P82j2Uuku7hDYSYHHvcINX6KhkaZ9QBfd6iAzeTSoEJZ9gwCWaiEgWbBwcquIVz4sKjeeH6j6HY5DZ3cIUTXZMmgOoPSHUX3ZoDXA08mlFmMN3IgY0XxmmYipc8kLAm6gUBd7jc2hEwwAv7RHm9IZYZEaXEF1+z3UyuTTEWbXIjGrN3mEubYkFzderYCO26FwGQBb3ocCVH0kGRwvesH+YiYiHZ3QJdmMq13HticEO2cYAOLJtw0OoxyQeXXd5oMqPkeug71BBip8Ex4mG8SEKJ6dj0VpPbxtk9KYM5DLNb5cGGbyG4+HbQrT/LipkW7dfgOTDWiPn/dE9yDmNQCzyVCLYqK0ch9ae3jkiQOdZjBwjEowBrXedGOSyFAAGopvWKthNHgCONIu3bTQp5TdsC3KMRNJyjzKHNw8NVPKOABwdtNY7jg5wSm0+wO+WBriuBb6RwZsYQFH/JRwVstWdSwmlfP6aykESwR9ds6l/6Ljki7YB1HWNOjbvnkSW5NOSezgsAN4yOFvhqwyA40DV8dmo9SeICP5aa82fVCqlFBFVTkv7cE4HGsZl23MGA+wHIBI8VuCnaOByIBpe8PpuaK01IAu7k1JKEfVYInkAQ1+XbdA6DfZZ9nNKA2EAQH7YI9spNQA4yvqLOk/jLDtGZxmxIy9geUxlGV+Xpf7qYYs4GqwfnO38ZnCU4J2Hq3NroTUA9q7NcnozZ3CuT39S6pd4VGuAGTyrT+VHEgb+tcf6EY1v4CgBXneQ6vErZzCn3y8nn0nsNjaIBJvb2a/Lr9Dw/VdJ8TPxHbo9IvmhY7LoYc9PVuydoZIvppkBdrUdIiJBZOtQIlKKTq3RfrvPUombNDikD28Zmq3XAomGp5QVqPG1WbaNyaA2X6fZ4dZJ1mzg5guIlFJ0S4sfbxhEdHEqFDMAmdU5W/GzHCGgvTsTSTVwbQbA1cf79F2eJ4D/nVCZ93l+8vOeRGO2ciT6gWQ2OnKHRJK6XiUTe3zHPmg6x+f4WgllkpANzMFkWgUppRKPI8urhYr2Xx0Jbx1FATv9no5Ev1GWTBY8Da0zcG1G4m4OjUnWiwgzczYAvGIvSiQSRf8RZOqW60nRJc2I5McOQYpfi2hmZ5Wgcxr85D6lFLWamo4gH5IdAOpOokQy0frzdIbG1pFE6n6OBE8UBKFrvXAMjfk9KEH9l8LvrSKlaMBKzs1R6JaJKplU/ZcKAK15WltSyeclkoazKfC4+mhWDyKlip7SGtCaf+1IisbXIVdxSEDrl0uTBeqkGga01o1XKEXlH6WBMABvPijY4K2McNB1Z5NSNHwDNLTGpiGkkvd50fgehtazeyULk7drQGuNOb1JUY8FAiAYAJnfNVi3hQIgnL5HkaLiZwBorRvGE3X4joEInGAoiWzXCYnC0skCQOvmmxJK0ehtDADM8AMALVOKg5V/lgaAUPx4gkjRvrPSgNaNZxCN3IKIJHbgVSyZoRi65daCwor3fPj7bqQUndMAHwDZtE5dQ8HVfRwKgMaTSSJSdNzqtLCsH0x0WVNkTmzwPomAp5QXFv4fBlgWHUpKKRpfFwIZWD84BI3dFQWwfAhlJg7/cNOu+VcWJYqeRzQhCbKBHQSe2ytBe72ztWHzO0OVUopav5jKYAY4AE9vE2aP71kDCIV/FWQQlQ8c3SNBquNPrMG5N7oto0hR5Yhxg8soU51fAz9mRlbt3ZsIU/BvhOEMWbyPX9ZBq2Af4AoG159NioJ2+UkyOJjW24+h0KP+ZB0BvLsTwU6pcQLM46igb1fBrmgCAM5Edq3faafCqOSEnYhC5vcKdn0KsA1OkdeLKGiHbwUAZyIgLzhYJUKp0geao0DD+YGS/2LthrSYxizCkXzbOtChOxABbz4jkVBhSFGX9zR8g/GXfYJUfCQIJZoBAG9+dzGMixTgZf2yKerz31QEvOvaIqXCEVHvKSkfZCCr/qBLgD4LBWD7qq8sO2Y9Aw7AriOyKNpzSovOCKxRdWsJRd3xPy1aa42QqTuS2Y7cxS7g37tS+RRxgm66LFvh32u9UFqvvbqUou/yjqe9MBoLB2S7JIVQEoYGWt4vT6i72A36PuVHw1d4HkJqrDmjgOLs+tgO7WkdTKceKszyTw7HkpuO2xiaH00m6NKUG/BmsV/hE56nQ2hedUaS4i0+c7H2tNY6gIcFvf1KpkgEQbVpmUBJOr6GAaNEJBQyft3Tr9tchOGWX8YmlIqHaNT3nva01n5ae97OI/z2/M0J2HE4JdXQTS7QWq/dx2/UVq0DaEB2PNKPlKLY93mzyvO8YIf79V7CAMeI7AewoLdKJvZeJoZFCUDrmT0DeFr7aK21N/usIjKz9QVLPE/rDK21x9909Gv7WXQ68dTWiWSy8wwnoPHSZIaiPafDT2vteanPB5Kx6pjfg9RNO4wylVIX10eFPhrPFCaSycoP0tYxoL2byUepIa/tzOLpmpd7k7FK0cBnVzcLa60hv/Qg5UcTmqOKdAV06jpKJgsKn2QXQN4ryyClqOMMzkCq9o/r25AyhpSikgMnvLtJoHX6g7JsBY9xZH0B7DqSEslkYpLWVoiE4IU9fUhRxWfsadazbzqld4KUQaSUIio57L0dwOqTFWUqRe2+EwfwnG6USCTprAYNWMYAqo72I1LnbfYaV/xrX7K14sh77hqWpGzDNgnYduDlIqVUgkZu8jRgXkgAuCkbFR1z22X7FpALlVJ0jcf2I3UVEZGibr97nnUMpN8szOZQpVTRG2kH8I7D/Erf8TztAJm9p5Oo8xwXyMIeGaTU/S0erGPmrcMdRIqGbWMHpt8p8aMLGnQM9Eld7iCl6KJmwD5MoqwHrYMT5LGEc5RSBU+xC2qOytbqf3GsFJGovmjlINrjJwHbDpnXNZu6rRmAMZIZDa8a4KKBa9k6QF4tzEZHbgUAQyQG1J7sopPqwPY3X0oBO81gJ3i3klKuURM9wDpZtV+Q5EPQxsQJ+U+RewqegX2QN0qC0NgqaBd8246cU/kZ28dV4yhw+6+hNeptvKS3c6jrHAYQE7vkq/bB1DUNntYAIhAxCFtHuGfAatinb1bBqNcsHZGYVXeaa4gO2wGArQJvH02BlUrcmXJByzXuGb8bYKsBmd+NVBBSdOhWaIAjNAgA/1M5Z0KzAz6rUGG6zeWIDM74d9I5k1rs048kQhCVfSD2aTxfSG5ViX96GrAHAHT9eRRa3QetLdOefr3ENckH7cP6g8PRxU0u+E+pckzBY55nETL5+3YRjN6uNRCZiAEMjf+UKuWWwic9T9ul8Wgigi6zEJ1kmvFyScIxRU/ZBN/dp1KEhc94ngZiECMeK3QMFT5uHS/qFQWdsiM6zmATUjckXJN8MGWbvFAUScdvtAaASAwF6s8iRW5Vtza1WINMrh1HkapJzT6wBcCuw12j6MLdlqV/bB8NDV4NmwDwyv6uITpyq12sb6KIS15miwBo+aq1e/ou8KySlftHReNq2S59j1KuUSXPtVjFLxdH1ulXsQqbRpAi19DBi2BT7WkUefIR2MOATGtNDk7e3WIRz+kRHZ1Zb1XqBuUgRWO2sUVvlsQwdLNFzBsOIPcqRd3np+1A5iPJGLotYItkXlc3tfnGIu8WirFyatqi9A9tnaRK37eEATRcHEfiX2zTByUOIqUKX7VHV4+Lg65IARyjiMTyVqGbki8ILNF68yhSMRy5MxaJ620nERW8nrYGy/eOZd+VDGQTMezjEjdVTrPo184qjo4zQ4hIII7riwo3DVzNdgAePqqMpXQKdBwsHMvUMuUidW0TLNGe93BBLOr2liCcIcHiTc/tScpBHX9gSxi69nSKhU6oCsTMJnHz35NKueeMOoAtwaL+MfVZpDUCsTmAzOtDSrmm9F22h98oVYpiVGXvIYy5VfX/FQ7a609Ywy1XUUw0yYMlqfJGsXvG1dkjO0eRonhOqLEmZWZHco26RZuDUOn5XSleRQPXsT1Z1Z+Uckv7L9ii6RUxEXWYYRjc2HEYJRwzdAPMCZ9+uyi2gqc1YJqLSv096ZpLGwGwneCHVGx0ZZNF8mErxySfhAbbCTSdT/GP2MjMDGOSq6riJXsrt5R9yLYAvHpfA1p/lGaGSZEr7BpLbm39pSUAIJOLDaAza8Wwy0PDOa75ijVgGvzrTicT232VhhWpQuMFjin9UBCfSAj483d7GEG3wZ6GMx2TeISt0XcrM46utmfH4Y6hU+oADi4iocL7NZ1PZvZcIGALq4qX9HNN36VsCW8fbUjpFGvki1bKMe1/FPM4Q37uZAjd7NnCLxS5psf8UEZmePckTTmxGrDkyUK3KBq8gS1ggLceSqbu8ycA81LFrxS5hej0BrAVMrurMe2/Z0vkgzJya+JhtiT9TrkypejVCESM4LndHNP227QlfF8ioQyhm1t0GBGR+FKoOs4xA1aLJQ1nkzLmL3UaCCcm4JGkW06qZQsA8JqBpMjUEVsQhkWEY68C/7ynW65OwZI5XcjcvVdChzGyCtg0xC23wg7NX7cxqMsctkOj+li3XO+BjUfGW8UGtf7SFl17glvG17OFgNYPJpQ5Ra9Zs/Nwt4zYYknzBDKIbvEswar93NJ7scAG7DycTB67yxL+cU+3tPk6DVjAi3oa1X02ABvwbLFySuHLAsA8mVJsVMHTWtuApgnKKUrdoQE2L3UFmX1yFWzgzSPJLXR5kwUsf+5tWKcfhWGezO2pHHNOA9iC5wsNUze0MGBYSmZ0TLglcbPHxoN3HkWm956bBmDcnwPIrXtMFeMAfqvcODWhAQDMCjde7JhDNhsHYMsRZH6bD6DN41eK3TLRg2GAxoslFtCo1WyezOnmlJK3xDAAWDOcbCy4pUkbx1XHO6X7fDav5YFCZQN1nMrGgZ8qdIiaUA/AMP6pN1mhaMw6hlkArx3mkKHL2TAAW44jW5N3p4wDv1jijIq3BMbJJ2XW0OgdDOM2D3eEohN2Mdhw8GPKniGbDWMA+h/KEcWvM4xjfRPZO3A9A3HhgUxr5QRF/VfY0HSWRb2WCtgoBnhpP0dcVA8Lqg+3qO0MAeLLfWDbIU6g0jehwcZvO9iiVl8JgJgeA7vPd0PfRYBx4K2DrFHU6Xc2jtE8kZQLjqu2YvsQiwauYbDp8O5LKOWA61oANq/mcGuIjq4Gmw7w68UuSDzEYAsbz7TokmYb5Mf25ICi18QK73qL7tE28LpBLij/NA2YB3lAWVP4KtuA1KSEA9rPEBs4/VqRNW2+hHkMyC9dyP5uC+yQLyqt6bXQDlSf6ID91zPYfMhvHawZs1VbwADuS9h3+C42VwIt62vNGfWWyNRK+8ZWG+SPTF47yBJFlzXZMqujfUdXiRXYeog1VzTbMr+bfYfsNI45o+YEay5usISX9LBv+HYLGMDu8dacWG3L0l72DdzMdjSdZ82B62HJ4h72HbCZYUXqIkuIOs0UKzT+6GLfVc2w5DxbVNFLbMmiXtaVf5gGWwg0nGIL0dm7AQuAXcdYd9AGYTu3j7Sn70K2gIGWG62bqNlOWdzTnrL3LJGPyi0rfjdtSfrDMnuST0YCZ9YA4FX7WNbxD1twm7Kn4sPISIJVqP+LZf1WWyI1x5G9XedEl03eFZb1/VPsSC/uZY2igWvYQkDrlsssa/dDGrBiSrFFh2yHJTVjLUs+IQAs8K4ji06oswQLeltGp9QBbL7sPMSmcQ12AK8V29bld7ZiRR+bjq5hO+rPJduTD2rAvPRP7W0atF6skKX9raMxm9h8yJQSmzr9lraC/1NiX6tPxQLcqyxSxZPDVXVouICUdWqStqBlAtlEN2ob+M/9HEBnNBoHNJ5ij1KKjq8VGz5opRxwYoN5vH2EXf2WheoIPFyYcMApjQyzAFnS265W09IWyPNFLrisBWYBkOmt7CFSKvGg2PBxpSL774BZAMBPJG0ior/UGwfwzx3JfvU4AJiDzNTlZHm/FWKcxvL9HFA0mbVpvH20bSVvp2Gc3nGMA9p8xQBgCgBo/mVP2+iSJsC45isd0HNBBhukNR5OWtdvIWuYpp9M2nfUdpiltV4/mpRtBQ95WsNHaAHN01tbl7gXANgkz3uhhOwfvk5rwC8tAVm1t3XtvheTAEBvPZIcWPZfGMbgunHWDd7EJjEAvFnmAjpzd7Z0Ae5L2HZpMwzjbceQEzv9wn6mApBv21pW9Jpooxjy3zI3qInN4MhZw1tHWNZ3McMs3jWWHNn9Z0ZkWQR9T8Kus+vhawzkjTJX0IU1QGQrM2RWV6uKXmGzwNsOI2d2+IYBs7j+HKsGrPRjY2RqK3fQzRpsuLxXZpG6sQWmzezskGvM443DLNrjB/Zhc1BzijsKXkhz/B6g5SZlz9hqZLJJeL3EGb0WiAFPwe+WWpN4ENosALx6oCvUZY2wYF53a1p9JQDARqHleldUfCqAeZuGkrKkzzIGwCYDSH9a4Yj91wCAadh1qDXDtzPApsv6AxxxfoO2Yftoa46ugQXcdJ4bCp6ABtg0XjvQmrF2yIPKCW2/YVggMztaM3qHBYC8W+KEfisYbDzkjSKytf+f5gGQ79o4YegWC4DUFWRt6+msbfimtROGb7VBFvW1Rqm7tQbMm1LkhH1XwTzGQ0l76PBtsAD3Kifs8aMFsuEgske1fpcBGMb1p5ITC57UFjxXaA8pOmwdGydL+rqBxm5lg5EpKw8mqwvubAZgFj9e4IiKyQYBWmtdPSFhF3WangZgEm8aTq4cu1NMAaA9vf32MrJ90C/MgEHycokzyt9KG4Tm2eeUkv17T64TwBTw9iPJnYduFQAGAJCV9+ytlLKPKs6f0SSGAPxauUOKH2kBgA5N08cUkBuIOl2xIC74a150ILm08weep1G7CrxoECmlyJX/ljjgr7XW1Rcqp9ABcz1PV+2pArYfSw4t+yQdn9ael3q+nNyqztzseVW1S6dudEnldBM8LzW9Lym3UOGEjdiVgsa/Es5QqvjNWDhDa6Q+GUDKNVQwbnZStQn8uEvUJMQkadQve6AbkSL37vvHX9kToGUSOYTGbJYYAG/BW3ef1q+AHP3rtz83MVef6JT2n6fj4OVDCsjpv/9n0w89nLLX7wzEsGEYOT15WwvHCfDSg51yQSPiQM2xbttricSkvUkuKXiS42BZN8Bto6pj4/+UuIP2XhoL0r92cFufZemYgFWjXKEUndWIWPjZArcV/huxMKCbznKEUoqu1dEBgDeRHN//O2SRiHjbCIdco8FRZzRf7Do6uSau1fs4gpSis5oYcdSf5jhFQzb6SSQAZOXeriCi4VujYwC1x7tNKTpwnY9EAgC8ZpBDus2V6BioG+e4BA1em4WjBID6twe5o+S/cTB2/8V1ib/W64zIAeDjNs4ofApxcMu1jlMdvkI8DGDjKGf0/D2LSCTyeNJtNGqzjkYkgK4a54xRW/wkovR3bRx3YYOnEY1IFmwYTsoFStH42phW7+W2xD0tngYiYMn0+2oPUsoNVzeB45CqQ51GBU/o+OouU8oFSqnSZ7Vf5I1/cdyTkXE2mdGRSJELqO9SDi4iQQBw6jy3JR/UOip/oPkGRU5Uik6oQigJhpaLnabUnV48gCzpS45UNKklAgmWushtdF3K0+BYvm3rCqJJqWDin4UZ3HCq486sjwUAv1bkjrE74tp5iONGbtYx4V5yZ8WrAAJwBgcEZFV/x3WeCcTAgEwpdQddmAoWHABkVke3qcKXBRwneOMQh/zdiww+P7ZzGlH5e4FEwjHjroQzWn0q8fCyPo7rtZCDcCTpWZ0doWjIRgZHnYFtI5ymaMBqBIq28Ww3KEXXNCOmuhOdRnTA2vjSLxc6omQywPF41zju1Jr4ZPn+pFxAA5ZFB//08wVOU3d48aHlrqQDlCq4o1lnEZFAyMrp79s6rehVNoCXH0TKOqK9FyGLRMQsK/o5bc8ZWURi0PrFUnLgVc0aHAczy7YhTtv7z1DiGwZbjnJA2y84EIfjzN3HOm3oFoSQKBga77Wy75wanY2FQ7F/42lOG7UtS0AR4bAAas61SilFnb+BRrbQQcY7TNHIrRwqUkB+72eRUiqRuLFRm1B/otMO2mgEM+NfRVbRwEWsEV3A1N+Uy/5SZYpsGWdVq1c0MuOCzOzsLip5U7QhzH8cZFFiQg0yObxICN4x2mGdfhOYAvxwoDV0+BJkcpRhUH8KKWeN2MrmaJ5xgCV04ExoABw/0HyRw05rgBkAoLWedUqxFUN+1NqYlpscdnYjm4CsWnbc29aCQ36H1gDYCDyWVMpVV7cwg40BuPGl7sbt+ytrAGAz5M0iZyVfSHNIiYYDaN0yuQMpo1pP1gDAZgLyQ3tntf4+VOTZoHXTnQUmKTq3FkbxxoPJVb2WmcLZoHnVQWRy++mcwQbCv+EC5apRO5gBmOCbAeh7kiYduRMA2ED4a+/OpKtOb2JkZoNvdOyT/rG9SbdoAGwSHil01dnNfgAzI2B0nCHrBhqUfEEANuu+pKtOb2b2CxkDM8DbR5n0ahpsFHafRW5SdOiudDSIaeehBnX8UozSqH+mvXJVxb2bweEYHCMAtPy72JjEpBTMgC/z5ttak7uLh7xYxcIhwDECgOY/+xpT+l+JBSG56psnjy4kp1cc/38mL9HCGRwb/HeMMabNl7Egu1dbVbVj2XtntE2Q+4v2v2Pq2m0bVyxavNEzo/5UY7rMM0BrveuGo44cvVcpkcoBRFS537BB/fv0urQuJvZrucqY/qsZADMjEHyzaK119TGUqVROUIr8j9gVAQAEYB95PGHKmO3I7ofQOrPmRFK+lBOVPw3dFAbZs8DvnWJTLm3UOguYEaXW2vOqTyClKMcqGrASGoAPfLXWGkF1pkwtNabJ83QWQHuezppFa+15esvIHETU6l1PawTUmZ7W2vN0pud5LZ6nm+4vMKXPu9tbWESYM7yWFk9r7Xlaa53F83TLlLakKAcPenMTOJvWXqbOhK/2mnaumvWPDmSoUu2OuvGJ/81bvmlHTX3d2qrmZg/QqWYtIsIsIqwbVzzchxTl5Irjpm7c3axFWIShGxqbardt27Jh7ZyZc2d+N/XVh284ZkCXAjJWEVGyskuvAw858ZzTh59/8x33PfTUs3dMev3DqZ9/9Mn/Pv/fhy8/cOmAQlI5iqjtoJPOnfjoK5Mnv/bqS09eOeGaM4886ojRB/fs2rt7x7bFCSIiZZBSioIqlUgkC5QqLquorKioqCgvK04SkaLcrpKFhQWFRUWJREIRESnfRCKRUEoZFFIpilApRfmiipb+H3RWUDgg/DgAABAWAZ0BKuoARAI+USKORaOhoRKYXmw4BQS0t3CzDxF/FGKA/gH4MfqajOqDegJZd3jDAXf7Z+I3ul8tf4fg/6AYs2NPs81U/E/On/i+Bfzx1F3x9pfgD/oef/Id4eH5n/qdMN/xeXX9g9RfpUekX+sR54hAvwHjQzmyBHtKE9Rn+2/NoENtLZ6Oc5znLLPJiGa201SB4vzCPJMByLXlMH4bBP4hCEIP6wYVDcFXRwk/7dbjSWhAYS+Hn7joWQQ0+qgchRurzXj50E1kWpg8Z519ve+qp6L2DewIfb/rdUu5b0VVVRbnOcb1bnrU0ltC3sC8nhl7d3uCzHhz+IM05De973ve9xiVobM20yeKH9ZrlD7dfud/RdSB5XV8CUJKDg8CLbmhl6CEIPXhFLwJ3EtOlVTShD5nowUUNco5WjeZf318vUOzzqz+o0CPWCcoNwhcjj/i+7FYHrC35rKydgNGipbkvorcANGyLO1Mb19hLRd/3clE9UEsbgdyB+oVf/pedlSAWQh6zNxFD4/7l+on905olAtp00ubGZzpPlcwICy+rORAM57fCCbQEnyqh3tNq8BL3O7A+hZmpzj0vI4ZtHFaQ4bR7OxPiV7BDlZi1pfdQXAmZt8UfuW1eb1BIRbhLZtJLAv5G3LxvzJjQUAsyqFan/IvD9nc1cbERdWelyK+QGkiisbpBUUWne+u9pEI2g0uTjjafNtkuPKfhpZrrHN48O4Yb59UBWPSG2JEcTSgK099x/li2n1h3UrOZHAM9K0tuZFe/2XOZ4Q/mkj6YAYMU5jWujAlFfB/ZzPrUbi/Y5MLj24Q1zwUkpdFdIPmpAf619mFmj/U9F9Bu0uFDTTezEEpss/Z5zgZfT/56xucRINFVrCuSAp1J21Lyp6zdw8Lcu0+OHFziTzA278xKj4wV8z2/3uSYyRWHgTpLcbGgkPLE1mwMrVii6s3HGQ/AAVw07BW2GUBU7JbS+08TuXOzLY8kvY8KD7mPlPvbJkNoCKeN+e4npmOaJKHk2w+J5BnZ8DgZu+acQq9E7ztQNQXNahHHkzQzOjTwWz3aLa+j7+6oDOzAChWBSRrCQidKJpDrK+hYAKYqOpEsi/+uphVLEHVjRswQNkfLyzkjw1cYcFE8cZkqneRi4pfOWU4AXV/cx5Fs6UnmGuSkpsDISp0WVP2cOFKVIeJcK87y3clrEvRe9TAoyqADSzvNez+4FCp0tJ26hcwCBVM0PngTCx3lsTCYEZEk0wei8kFa5MOewLmnZpZh0igO43bnNN14uWb+koHr7IVetaKaViqUuXH+OjVm4I5v5rEFc8Svt3zz7Z/rMoGAgQgPIgmgIbdj6wxddXCTs8hVb0anpXS+XO1DOUq8SlrLjFD7i0jDxyhZmsxz0BHwSCq2vixoqHHlVmyXU5ZV662No6Vg9RmLzDVichUmoEfMjlC/arYfMVVSzO1zdCiRM0QHBBEfveteePtYe4RM/OhHOj05CuyHQ7j9NHwl9GI6eP1j2t0L5j1+/5SrHXS2TikDhKrAGvtDl3AlSiCgG1ZWfQnrU0d4MpuRMg/fNZ4iv9fiIMkdViGWPxdO9yQR+kyNht0TwcC+2q1LNJtvfKsOd+Yokwo0KnENpM432+zmXf28fl2T8cEdBpOmVGHJJ1F9j2kYU3ZLyOo43G6hz8SP2mtEeOYucbpLBLUWa7agevaPpxsXcuQdxlptOXbCHvbyTfMBZsGGM3hThp9rcTIq8onzqpur97x1mhaGX4vF9vdYtvsRN2VvammaLDrcbddsCxkEPc2pdZFWAUPvswofUJrGTmU6wbvXiaO3s9Bh3vDejrn5q2OyDRJ9LMlRplkV7cTrRlANLTJpFNwxq5n7SsIujFJEB1d+C1sqT0XxxzndhtJjdlKBhb7a2f1GBLY5HbC1NHX7irlp9B/aGBy152oQzkz+Jtj/h/4QkvPWymvdTEGgvXK4on3ahY6pFbd0Gvd8cjgiSqrRykkVGhgZKRm1p0+zN+PNThznL3i3KxXFuIMhxuAwqOZZy+DS9AunDlxLClJtIFZRfNIn1rZHztuqbCTRym2lxdOxYy7C1ljvDRC5xKVJ58BKsex0qVnC9KL666/uu0L8r88zVMHDL6CloiBk90z4Fc5yzvlz5WzTP12TOmzNC2CNHaa7nWqi5SbE9+NAnN+9AGF4jrdfft1xLTlYF3YC53kcAmDSo0CUpLMPoNkUerUPh1uex795Ep2/uUC1xEI1BxonKdtpHISDmVYdj9CIzMGkjFwGk6/lVg7dSbzWcRMxOusqcP1CDsRd2yflP7s2Dlyr1eRrwBCo44KJCIAFgNG0fYsQgU76eeMxWg3BSUs03d7JDiTIs0d+1IVRq/3TiwWa1iIL4mu0RXGEwzIPCg6q6x/b3yShCq6o1X9aUcLvVV1icu+HzH+W+jO/52LXI7SWfaiAnqPw2zFROqadS2+bSaotmKh491de1FeuhAA/t9DwOXwOBY9iLUW+7sL6iyuzKHkKJh22zC3Oxjv5JX9JsEnMlltexzluzLS/6APeefgrfTwW++dMCdY+UnPgLE9W9eUlrd+Ktq5J+J7I66qGEPHYcEu4qrH9oN3/GNFj4/1ERRZxV2bWKxVAl35aoJ2P636VM3b3EYv6nvaj3lTIo1pum6suRA1tJWBOi4HyWlpM32Rxn6wRD093SJfx4iEk26BcTMI5PVlDrU8yy77vfO1FqtnO6bFbJ6B4bHElHBmfce4w/VUBr+V9zq8RxQM5LmhwIl/vwAp7IIiD8OVk6XX5efSLro01eRJBp+Rc2EgddLU4lx12AyoAiW83YxDa1C4ykiLPHJ5XimFxqYpYvsc9wn9FRSTSmiGQko+Jlp/5kUFPTFInQTb3Nz0aySEbDZyjE7UInPeUIO4nEGZ9eiBT5+9Ajz+sYX5Xafn1PK9RpGgwlyrkPVRoJm5OUwcOicNUVk8Famgmm+7BPujlQAA/q4PLp4MXGQmFimTPP9gVIddbS4bynZNjulsZym6d5x/3ZCs3ihHPpM/DR057al6CnPRlg91frotAEW4+mE/asREWf+bV/FwCU+D0nyQ1GiVTeUqlxJ9CKLAlJdul1HnR9n+THS++wvAhXK0yl34FnxUwn+nikQTfn29hdnvFoXZP76IXQJrHVjU1lqwwTSr2J+PHoomQkJOjvTHJZ4ebHNc8IrFJGWF5BpDtHnly2405eVQ0k7wroXsd2e0t7QdtyUWbS9DCuyx8dKNBQHjpTtn9/RTA2/aW969UCtMnalfUCHLPCVjUjt+fLtmVWXsBeoWwaQNtSp4MsPnSff1HgvSS3qMBxMRs6VDrl+clG3mJQ6DyeLP3iEJubrxYJ0Ea4tfvFF3v5224OFpirMBysDwQQ7t1ie1Vv++flJjsDmui/m/6LuuBxcAXv8T8U2QamxbNFzFl7ps59WQFyGKaJmlWhs4u9YOi4CPNcW/zuqAIGfpFUXLNH6yRPYSoQu8Jj9JCkNNKGvr+o6lQW8sspEwsPPQKXdUXnW8p0dwnNSrzw61jDSZFSMquAmDEB678MKoMavGO92zhgggfADPPDW20KcdiCrWwsFXBhgn3zT0Mbxqx4vpJAm/Uc+Fmi4OH1vGALNVZO7IXGhx/5e85mDF/d9AttNIc/ebXlweyiKBNAE5YcXo83t2Re4qbOWO86/nLb3p+ko0urG7JcMAJ/x8htPEGCJL9zmgqvVu8IqND6GDcthrrLPIHY1/N9PvT85szQe3anv6tU92LjeeSa6NKtqv5r8qBNIyMo3wB8T5rPvMHAP5x9nSNiFsts8oeC94jYzoCTTGbatSgSqbIEMBPH02SObdEkTYob/ykrPeOMQmg+r0F6YOgaFlYefPTZ2Wc7dfFrTlvD/QkVikn7NzyVMQGp8bXO8ocW10ZRwU9qyd1+j+kXRRWIW9YW+/ZzxSTQygfqGnY2TaxVRWl5WQUe9oAPiHElUaNX8PGpblTQk9YSX5s1ahBseJIxJ80R4vyG+5sb6x9jdnke/cHJ2MAkwv/cxPeSVIgDbEdIPNzSgPcfFXcLLeyoAIhooo5SrD9anI6k9DHCYkHUkemh9L3aJU1T+r3VmlTzTVNL4AEKbd+qFb9SsdgZ8j712BTjszK+7XPXHC8ZrJPGNKv+DXss0/PduhgEDeRBF3JD9ZjZkrwLK53jqwqPGksXf2k3/3QE6VgMo+8pZLuIkeBC+tvnjPA9MU+0UYy31l+J9//SCvAaJ+8f08OxPdOZ5xHjiwe9Z4ZVet20pugt+q0yRRHKfkplWY6JvQFfY3/Aeme3lD8YrsvDCFCZK6tvhnP8XkPRqwuftIG5jh9eirDZAV+JbaPfKabqz/8XR9e/bMrc60MvYGfoDMnWooX0C5+K4UANSYRS3q4wmDSZxIkgyTUc3dtcBhGBfn7wp25cbdi9uj9EetLhd82AwVxLLFlLl0pQ+p2OI79B81+C93i1mUuutPG6H0EaALCz2wwd4DD7ppC+8KyTcpGxvLoOfxiADI+h3ZoQCVdWfdoQf1Vi+emp/ie8N7kArS6t3/2gSFp5GED++Dwfwpi98OVxJIeF6xNdorIg8joGI7XpHtwOUFeJu2FHAOoYk9B44432pkRoANB+QS55sqfSeJGFcDHkeNk9PBW7sP2DyGhV8G5freKWrTQwZ5xEyVmhP7MSiFM9RQR3VROHNjHf80EDDISHRXLnlgVY02/0BoULXS/j/Es/f/KL3huMzpR80zhhbIlUywxBBaw0Hka7oj7sVgmyYsyYVpuP1VH5O0oq3EFVGjY8I0cemApAuXjnw6e0hkeysVLK50VZ+JP+ALZf1V4IryaN/sn+jODqNJtmrI6/KkQulbgGigwz8clnPMJxTrZI1hDkOCAv8j9SxDRVlvsqjR8Y8Ng7npDI7r7j/sxvaa2xfMYZKffR3BC3dP5kvYUJr/rOR42QWAuRbjyw8hxt1+zRIFmkJwIxp0H9QdUZycbnS2VTjGUw30gZAetExPFEwt8KiNSKCjLDy5KCAPUfGEDX8JPx7rvjfbu2eSYnjY34+xHfv4q/Zkd9R5Kn2bZcU+lqD8xGKvrdXt+26KoVwEGjfJJJXuBt2pLPMKeIm3weomX5ZR+uYRZ4dLf4F3kOM7X2cFh9HkXKRGaaZjadVcqgEiV3RYmNO9jSGWyl0suB0F6eXaKPyZ5YoRMtrUAzw9YAdmYqGZi/A5gkXJ+P/QLz+k6xd++FTGzbs16iO9bQdZ+4m6zEYiZrQpLG6w/EUJI4SQPwkY9kbLr5DQETlkgGJPep5gjOwKEwnX1gxjncsQ0hPRclvvfjIVfFlecZit98ESHWYa9Lg9Rx91ixItaUTFUVGZuxH1O/CLIeMxzEAgy2swJ2qpT4G4dRdrVkMv/fd86kmBsJNiSa/J4nVzVhjyXVYyGlzftlV0OXrxwXdxl05E7TEvEuQGHBlZ5ajZKVcCPLBRHk/w5ilMVOwwmG9X2Hh84b6JwXr/3t8Gq4o8bTOuCyTqptF9aBVft2BX8OYLt9EPeILOcfu+R8DKrRd7Dh+LUfaeAkoefFTR1hRrcZlWujpGMlPMbC+CYINZdOQMIcPA+SSPUkHA3wHLEwe6j2qdCVvFvE5uY9ysXrDRpm4bVbbiPr/ATLPTN9rIyA1mT1MJTSUiocLZw66byt9t7Boyc3XEltKOzeknIqiQFER2xoMYLFSdawTxWJNN0QyyxAPTYvunhih6MRJ8pxzagC2a+Xz2ywY7pS7Oe6AebkBi/GCEzLrhGOyVVYuof9vDviNgWvdHUZ0+r6/VkvcTnRC3vz/cvTUXb6zBE+Q+6D9IwQWRUmvUWe3J9fBgqcSuunRw72d5Qkbl/+w7ZxRgIyfDtfK+GR5uOOFjgv9qtNG/scmurgdxNd8O7adjNhrKbezLoQdO4L+FsI60hxfMy1d+8JV+O2SAaKFPHnmLYaegWw31MgJv25DmT9K6z33hMCyfmfI0t71C35NkPqlCDEu5L+1xBe7Bbd0zNJr+iy4KLxmWJaAOP1uZTJa5KWRJT7nVG2jLc8eVQQ2g7XNW8zNY6N51FzTuetaXq5wHZdHURIuyL/XprxqXMGTWGCeLuXBK9Z8Fpjdj3fR1w0DBw51b6oFQVDsPFEyC8QyFmXKhY+2mlWO4xwfGNxXJH480Hrh9lukGJQPAnsqPM14zIUMWoY/HkJvBzZAoQHKfdsuRvdImoFdYuaBzGoEgyu7w8kWy7N8kyWpnHNHjs8B9o/JEURB2U+ViVfHNNi51mj5pufj5BpZbgUhodOJ82f4pBxQpK4dkFr32Nh+v7om0bVhSxGoDs+M0TfBlHVPIO+B4uVp8r/mKiYddOGUvibJcZ52Hy6Y6az1oYB1uLTMzReS3p1Od5k0ZzHafhWcpZHe2fevOIVZbWbbOFBlRrCbsg+kKzlz5AoQH3FlU6tmz2vCKzPljkajhArVHKpD7/WWcrEUbREXoCtBBrIB/IpbKE59Ua/DXXSBbv8IobXiI+6P6VWEPDyX+wqZPaW/LCC5U1mCkbgAAEOH/2ksWbpbEx/0hRQfmtvpgkZ0q6j/V0auhvwR4tKnP1kVUlNtsrrwskn+9X44uR6tIhi1IMFRco4wVZBDPLy53D50dA7zPUae7YrvFFiVDypF/NI5uX4QDnHlQ0N6wiZc1hbJzkxoIAbIN9Hv6ZmbTmtQkWODHOX5su7qzUeHfahVTsRZaFVG77CPQI8+jMeH8DaX8C0TNJBlcdNCUY5MyBTvJ6XKIbGnmDkLdrWJyl6rLsNbQWkurxIYTBdfWtawF3C9J3qjAgxGoI+vaAtG1oNjPkozQP+JvJLLLAL+0T5l5wp7/JODkj1Y5YdPaYcyN4Cjvv1NiBXiw2NKvCvYNaAnGeL9ZVbAY1FI54+e8l4EKgLoOZg7XBw+pqQ0WW2ywVR5aMn9xqg6KDf2e7YmcZipZKdhgaTPNuApFkk8WxUDbC1Nx/2sILj5bkkgUZomUXpf2luXYSUbif9Puotala+9RFNXhZVH4YNunCsivcBW5gxOnZNpxQZloAQylo0YRjkfNby+aFIEIvqB2Csh53w/iNLxd0BmTdnu7oT9u9wH053JbU05OwJ1OjPUz3FkNb5oF9nG5jGnAPSmUL2OqIRbktZNm3smEENJKt9nqsYMyelhHeS+A4BOqSkAlPY8zCxmvVswKefyq6HmASthiDSAphkkhPVcmfvFqpz4ZvfRhxX5ecY5VNkgeYNEUarG3xonMGJsQhNfpmyq7rL8WOj2WgbO5HPAt82lo5uDu9Z+gz40f5VY6wa8lK9rRDidCWADQm5OIIWPPr1iH5Vc0ggnm+qXKu+agYmyVGJAx359FmOzCZ7F/PJ3hiAi1EQb8jGQGhLBybuQe5NwhUHghfCjbDXxpfqpwNaM/1W6/SSqtgK1Og5nFwT6OcGhFrZgz/crd8PbCE/OYcEM66o7YqPuiP/kR9KtIu4+UpDvclArSKqjHopZiP8GtlHF8d0OGm4XxURRKCEJvmCRUPw+DyfRhaceLQZwE1FjTqC4Joz9thjdMrSjo+UpeVmbl9FY21iHiJCVSj5pdE29wV5CkXxboyvEoNfwMGrnar0yXcGk8PYnqqLWzwDgmKHy1H9L/4NcNnppTyWp6dmM64FXGz/yDcObYrrr4tWsqfZH73hng843fp2dMrMXompW05wrRpuSvwYhvonQu7LvqjmOKVIRmzhsMRYh6kXKy/uQTWDY8zrt1CBdB2NIj1aIJmhLta/uDPO08WkWnXcWaicgtOaiDbxlT7c3MGMzylMZm/bNuoBLDHxQ/bzMLtMZ0GFvb4jnEQoxwdYNVUnJl6BX/bbJ41WTRr5RPpPEHH816HoAXk4/1upZWvHX8q/AKVPZ7e0mhdto/fIZIpQhiVwoSl1CmjKUYMnVC8cLsHq9WJo0epDWVn7ggtNWgZ1ASEI8ePjyTHtlUQFbz48x5fVg1lY9To7uFW9u3t+TM2CNBlgRomCq44ejM8s+LIHoTYjA4lGyBRay5cX+ywNnvktimEiGoIEgpVJ3MCX6vJnY7hQQJfVkNcM7WPTd3QeDRXXZKi071TrnNFamW8OlMaUTgguCsugJOEbWAKkR/wqs0gzHnQNjWm5ZrxobW8Kg/Cq95w8YESE4QNYeh+Cdrs56AWMPSAC17g/Ae2nYbS+DBbvHvqf2CWfI9KOW2laLeLDJd+k7kgoOS8wo2t6vIg6oHrEIYZtJ5olkiGiN/NPjhNCyGt/pDu3KaRIH20xtZ+/9+eaSdjczrXKenafUKQOrEHXBye5168dTwBnFTHciX/IWM3XsOB46Ode64i34Ntodqu0bzegDSVhXlU0DRIMj54CQeyQgy/NTJvb2pNku0nsLfT8fLOjYKbxW1aBjKkFc7KiKwa5WLxVGuy/KFG3iMp1OvF528fo7AoaVfrYMBNcWwmuZtHksXIEukyKkU1vL7T+jvAslgXnYfbp9rCUy2Et0CIOAdkE6eMbmDD20+75t77/iw3LHYEDo5lu/UZnky4QF1wCjQtgxYSwr7/ftb8dGuDE22BJozw4V+tYQPO9Fhs+6m51fpZAitltwLEayfur7qxuhUOivJTbAmYEjTbAT0Te5i7SxXqyyJnSIOCdbwkM1vzBcukEZnCMs/8PcqPFwUMAOKEbadDW4LQSVIVFWku4dgMV8IfdqVolLev9JF1u1WJdVBbZs53uQ0IYWyrJT8c+/8ATzwHrakLkpNdtMMR2zKGgMEJiA20fxprwKZ9cjRJ5nxLC5z2rcGs/QcnsOjHvM5oQ0cfDtU1xREKVlmbGFgCFcKSzht15AMjlm03nPLFZIDuW/pDXtcwciSs8GjhXqJ/NM8lDNOfVpuMP/YqLwCjDEk7qININmQEeQAk2/0h5sEjuBb7shEoyzzBGSSN8Ij1GarSsWYBii5izt1RrHA6WLKymhF1t6ACfkuq7GEg5c4DgpUVoRNfNDVrn2gej5ujiSfqHKoSYz4pgg0e5mVkzcHoqqwXzwsmLzBXnxM5uCqxONIWNEsvPB84Q5J9mZ4Nh4xU67SDSzcFBEcSrajWvX2LEqqwtjMHKkQWhYHZNTo7wHwgNxSTU99WcSGQTwiqJxyb+FosmCuQKySpW2PZxgS13gWQVqkxMiup5/S2T+fORAmG6cGUqTq1pbz6UXA4jcEoumDckQXvETd0mRchrAziwK+WAtvdmThn0GXAJOg2JToCK/Sg+1v8l9uUSXIOljE6QlG+P5TI7mWbw/tfEw3WUB23vJc3ox0LGkI/NM2ind/vQM+V0miOOTa8Acs4YR7NY8sc3g6XnM7bjBuvwSi2TGW3Yj3g/fgupQGBZOUfCGOulbvT82cOqYEQwKEf2KvkGr2oFEmrK7j+Vw5G4rhOnksqS50IOrj1vFShAjQ+ArijeIuASZw5HrTjWnlvp4ff9Xh3IXm7p5ghhtyIUmJkGbcp9bHZKnw8S0UcXoS1xawxjGgZ2/AYmcChYoQGmKy9T74E95i4wuuuJCTQPZKmQuoQLmFKAW71VTI8qV2+jYM3yknULzpiEcnTarPQwsTkXFiNjoJ1gVrgaChPU3SrfB1vjsIPsoUGLKb+tvuoQNvqcvz3bzAHRwy+g0uhAiO7X6rHmwkvNNjf56QCy9w1YHXjlfaOiV2WSgjdlbJgRTFJEm3X0RZNxg6vDW49lh8q1jpsyS0xXY7Jz1WUaHmahJbytlNX90nmhEtcEzUBy945qW05cWcldLLdgY1kP++lN01PM41+qrmxvg/08+kqfqWwgu/PlKeF5XjC8bDMicEL1YLNpzU0ggpYo7ELLY6E4TkhKiUlZAnmaBwmRIQKf4kx28MskZuMzozEyGVpN+QrSf2xGPT6N3KQL1CB0ZX8e6nZZgyVUaSHgcQ3mOYST+/GvZsY/unFX9oA8+flaD/c6OfmTUuZTdPV3JuHAJPZj0EPf15g+IIy9Q0FnXFe/h4Xrg/JUtpw52QJeIfR6Ppm/1Yh+MP+jqy1uNpyh2f4wGQsy73ZOkSBdaSbAM7ag/lvSmV/7YB5hJ/Qmb9c2dAteYihwJ2VStL/n6+Jv7IbKaLL14sl0ycuWSMvYIx0pB0IKN7iSiEmddkCPMo71i/Cv8IvT8rnPuovBgd4Dicveyf9q5lKC3AJTT5STGfp2Ne7yPNh/ia8g/OUaR4dnAtwryvGIKcYDxzVVqCqvhN6l7PP4t/SewsX7bR9x1JQO+qZvYqfXkOfx6e9ET4N/+WjWC7L5zt3Knl08ajarAssR6cQalcmFsiY4uiEU3LaruTAIt7aZZQWyYqbF+STc1NykQYJKNBt6yPiGWzPMBLuL0k3rgYkGABr6JJ+lCkMLQXAJXDrH0JzSTmhsCgAzovfO8Ss88Qc9vFibwhXv7Pm42Ke2no/sh5HLfHH2LSFEb6Hbxb4Wjc5eYkV8Jgss7GjLOCJFvmz0ui/7jwcPGm0D3dyTVA0nvMbeJJw5FB2XGCKb/LLT6WosuOksabVVo4kfvfkbDO05kR8lBs8PPz6529Z2a9rfsVVq9sK/2bBj/15R8h3ZcbahHJhCM1qvvN3DZSdWT2kJ/+Jj7E4i/E/+QOurOhoupaXwze4rC+t3CuvIjcu+LG3WK0zaOCfi6p/CNYHa4E1Xi4qsdR2OJI9sObVC7C/yTk6KCq9mytnO78N5tEI6dfCT5x2EIo8MeY50+6+G8mkHEGKjwIIDW1rUfJ/zl1aYWDtvs2wZS3qna6cQlhRuPClNagTZ8k/DKDURaw/2bR1QFESRLYI9+nYUwvBDbh+p6hm44N+vw/ARTog29KyXMtWpToqxuV4d9T5ZXmYqLiFk5HaD56VYqvZL2XdHXDICnn2Vu8sWyVf59ODbJbL6Hv1F1o7MEG4NMjkStlgfiLcJZhUGKLgztqFjTIaQZoEdVQ7UZYOcXjCiAbywSfILJgrkJqjpFumd9+qB96R5Shq4QAkiQ7lCm4w1Anf8fi739ViRtkk5H5U3wcPlZJmaW+UZwMDCgpTTnn859qr8izv8Jku/toU+EFznsRDoN3BLvK/eS+Hed4oGObxDTujWazgDT1jhx1xhi1tnuIpZZYY3gMgZWxzXUGvC6gAZF5op+0IWGFraBw8Zg7gcJEu3GwU7veObMcHeYciXaiEmeSM1HM012nIpxtoJFPuk4P/MRmjYitG1sWre/C9BHBmavgfNtLZm3rxW06tvhxmE5ut93slHxJuUT4linHCdotraeSUuyUFSnBgxjCDXQQfHaZO6FjtMU7HLtWrk1w7uqcm0VOu06XGFaBORM1buZz7iCt4plqWKsPcJmn2ipH+xiRu+OGBO7otUskEVn8zoXVPUZP9UZzENrDMY+6MG2JEBrAxrXkKYdriOJ3JoESTfa4vqojqmTW7+lHoAAAf7Dd4+FbURcG44Cv34ATvTQlnr8G2ba+q7RY0NvMqLa1w3dRj1wLlcnky+vHao8KQkttibJ6e3VLoQuBySoBkBlGf3CalxYVM48JTO1AXxEIxcPuBPQw2huT7W3KoAnzWJ35scCnyTXDMnhf47gnFofBd4lv5d0eY/GDE9dqCnuF91Ua1uooD3HFVxVSyTBf7SVq6fGvi2+0gcIM7pbW8HrZIAmzCjW+W+BUWxDZePKj3SLu6rEQC0jn/pv3hdmZ2gz7xbjjrlFFoKBtBxe1DzBm7tKtrM0CT20ZBZOx3NnkP4lvHJ58aV3fUs6WNWsDbKMjdz5WAsWdvppGqAL5vhtjbhQ+XMyC0qXX/Gv2SyXVyBc67LPxBvhmbyrFeRqBKu72NbIoF72gHD7PxZkw6tTT1n8fBcanOjMHrlsP51eOI8Z5bMwjSEF5gCcFYC+l+7KfQQGBLQkpJj8aBPsPxBbiBTSRMS7h1ATLzBC9RdTZMCRMDHjVrZg4HWilwvJrqyQ9ldDmVlA7asPHZWlicZnlBuezExaNozq9q5hxgfAHYP+tam2VE9DeRkT3YtrvRbDpKQC2ziUYm0WCtKBdMIqQYt4mFNAjFzslrK9dkbcf04etQKul4kGOuY/rzWXmK2YHAzY8weh0KqHYELRFsGXOygBzupZifFfls7+q9P1GMV8r91aXdz6eHLhDq2XLBz4fUSRHaIetXI9iKzfVpihQaDGl+97nEAiOdm4/NFulOjV5h8RNwVQnw3kGffQypxRZlj9JyEO1IbJIIgnFUuizUOFCI06WwVSVddRD72sbbFxXjBl8ZdWbl9ILhZk9QTJ3r5Z1hcYrECRvt0hR0caSh+/ZvnaJ56xcKdJAGfIchCYMyk3lPqBGQ01lqNJQj2UoyzoqdFHePcwpZFf9BDWYkjaS4fK37VbLvTILDKyoLeC4YIJ2AP9ax7JX10KHYd9abNLx9Nuu0vtHoKZ0KwkierKYgxQlo023Fta//IOsaNeeLD62Mf+2y0qUzX/16V8SEBBPv8Oq7G5TB6bHoTSCTropC0kgHLAmtEZlJ2PeBSpL9Yy4mGDRDxtKRF8UyLAQEzCZhb6wOyg+LBTXNYeygALoYk/2VSgtTSlxeIxCsksRL05n5coj7L0qu0S6PZGGFhiydOTiq3U/8opwDaNxwacaMlSTzqhfpeDBQaVALrFSYN+3i5DlodD9LBX7aISm9Eco6p4EHRj/pAexIdxTZ7kIwu+rOokrCMx+5/1MEhFGiZPjbwYGYO50clhsjsTYKRKez9Ebza/PzGXWXXum98wGynwunPcM3MIvUoZI+ErafHVwN2OzzEVpSadjAFxOU7sbxJYCQA31lXRlGi2lj+QUCUDAzbzDTIhtVlHaOGXu5lOF3mLxfuiT462PMT4qzyucO2tJbakclKg3oNVkUSk8cSDIsmEBodnkKl+6bVqkHpuHcVZMPX2dETjFKM83fb5GYVZSM/wihKKizrBsN2m8gy1FxFyW8Aie0ciTUUuHMqlbSMK2gqSzOM0jZp9FweDP7pms5NPmGy9t8L6Wit6BugZo1YspZTUGCpwyI2VmeMbDmyS4Ur/lbzVRVfnX3zGckrK1UZSv+lI4AEDlm/wB55ommaSfzLO+N1UlPq9pmsx291phc+aKYno2QHrz1OORF2Gyo9BMEAEvXHfXt+41MFMErjKIlgfBA/+HfOrMS12bhJVN8iJ4XPU/T3Z4l6FUUOGYBGkftYbc8SB5QJnoMF32zyBP1mh0ee6T9nIxdExOnQ0xogXtyPhS9i01+NLSSp5SmVJbGZIJUe66SLRAI65NtjtSRKr6VPisVvKlQUV87vs0H2NFAkwxP8X3s4zP1CbgX+gCuAb9T1UwBrxvzFBvjPRnE7rO4OIz4hGxXsV5KbrFwQQ6PTxrHFbgEyLAaJ+gdstwW+0dlrNYCLrqgWNiidukdrRD6xrlgXaLTu4SuU0UvthI7ftbD1RD5zcEQySXmezaU+0eFhZQmSY8u1YvVNZJz49CAfKcTJoOB/7z7E2HTQjCosU6BqT+6tX+DFeGhHohzTNraPpesG/SFhcTJoAJj8AZSkSZE4jMx6/5CRC+Hryq/yXhaZwdDItANQWpiJhFphwp2JJnJqHN0THCO9vhNc7h2UgVm22ldEqLeMVU1qOO2SYWuGD79fmBrXB3B+FUHx3Rkg2vL9MipE5i0/idlvkN9E5rOJJ+T4mzUEHG8KpND+eNqMPSAhoBk/5TbgRZp6JexfbSHaKs77L5pCDPZP+lG6oIyu6pQibHQbUqxdjIVvyszqHR+CuNmizLQa5/Of+R/HXQAH9GmHe1RyqHo28Oy13O8h6uJovPnAf90Dg1YpNv0OdGJVk4Hr2AIjAGeitNZ0lHFc1xUDlg1NGGDFYEROhFG0CYrwv1TPckb0v5zbYrkiCpra03s5frsE7NJ6u7/wjq9l/gTRMMPB+gOyoYBHCGRH/zf4JdQyHNKFWrLUFssgs3I7jO2hx0viyKWjRDj0+X8SFMenX5IQ1P7+nAAQfQlVtjT+1NmSiaHoIeEukabdEHR3Fr8FjugQ2hc5IL04nlObmVP63YXKr/DZy9EY67M82O4/N8mYm6GQvEWOjEikLxrTa1uhSvtYLUmHt95Kp1cbjuo2w0hQAI7ECy0DXn9MiaIuNdkAyaXbebLdNxDOpjTs5QEvRiNGIMVa3z2CPQfaTYO2jTqX15rMaKB3MyGVIqZ8gk1hszJr4uasNlu5I/nWI5lsxQlE0xirgLiyUz1FFwAnA+mwhgjxNOm4leHp6Js/wvOZw7Uvxuhq7jctCg7JXp2xND8rERNPpccfRZjQZ1mLVkBc6lbq1MjZZW87DHhPgKD8k+HVPTqRDbPe7zoL/kbAQQoDvGTpNG0SEpCjacpwdctxP2glBZlgFCl0U6IEdckMarHoA2ZU3oQnGN0MJBPKUPhFDG7PYf7n9ijzr7wsNLysj101F7LMEPDZE2mlyhUy9yR1miGXKTvjiUQiQBIIQGvol62I/35BE7+UVJUSnLlCcelMcRtIpUzBjoIqk2Yo8wRaJqlQbiJez17n5p109r/yy5Iu5yk+SOr+goAJYpcZcXrPNZayOkesOQOTbxFYkLoUpMSHhuKmzNCqpO9aKHMO8wPqyxkPhwt5JT8rJJ0wxtT8913lWZ0/nog3ZHOnWoHQHjDTzOhJQSgVM3OnQx9vusOQQ8KaHe2bz5Icvj5RIkZ77Rz3uoUwbeCLQcbj+nNtzi+plwcgwegsknmy4SEGT02mTP47m0JO4tMXWD0zK63zyoxdvIXLviKLyregKM/FDWZr6v1CoUtGS33sojj5vfpqlsphtKTnwTbp94n55RNcYPoynR6LNlHN4p0LDFcwMBTYPjG2I0aqid+whcvWohavKq3BgNvOinkKJoauk8wg32PCxj1nNekQqBQM+4KJhSciy+GCG9wEY7YSrC7wApoK+fMo5RKAJtZoLldbUp0lUjdX8cDMTXBXdOE2MayttPG2wtRKvU9SXNqyc1E3N7tPmf86iZ183RTvsWNqrTkZMAfo+QiXDVoicvAXdqYoacPtCpwy9obeKY3bmE45zrYc9WjFOQ6lscYXqNRE/VzUr2D4sgTXZUZX+G0xyBHpQPrfK+Tkil0X0KxDtCbxhayYPPU8s83fft+c4jFRNOuplvypTPaHvuBMV4SqOGSIRllzlyQQrHuF1115qwORiER8GE/tLVBvpbCeOoQRM8ni6/LBd355SmBRSnluEXJt7lBRDjqGfVEjQA3bs5J6Xgbenrg0ozLyx4YPD/j5WppjoTNcnmg5CVLx1MISMLpBjnps161H3gKkhLA3sRCjLKfDsHKRwHj5SxJivfTUkDR0hPWjLB4Zilqz88GlmFA345iW5GlaLd6w62okFgu1Z5GuCulkqTTwiCRiXW2TAeENneHdcG5mtIPwaal/2M15PogSp1ojP9mD7oivw3EtJUXeM1c7lLRrQOw0V4gwdjN4mEK95aXFb2BlIqaySgE6Jl1S1kMlEJLDGMH8wR20w7xYMbAceX9gi7FQpDSBGUlepF13Q2rbhX86BKTAOH9Ie5DRGWXpIlhBp07o9IA5wYBcCA70Urd+BaFeGNYKUZixB2hMsCnqhoVcoXi0tOL30A8kbf7aI0ZKvcgXiaRdpO6sf88SHVy1K7oMzKIi2lO27KtO8I8h+D0crwqlRbIIWTMbx2wSbYZQlwag0i7H61S6khuUbzrwLt613NVdnWhb/i4PWpMPhBSl3pJ0wCMh/2LgDMq3ftYp1GA7bsgxdCOMVQ/mESmC9iWZ7KzZbWDI7e1mbQ4fUzSRVWIBfL5R5dqyGnPUS4XHcYmJLShpAKqp9J/GtAA82V63QIChAFi4fAeML/17ZANVDbhIA4CRt74DPsA2eOK0xwQW+/GZRt6D8wPZSME9TXpCQy2XNBQtuYv5ry6Cxdw1gMZDp6lb971jrg/U0EgxPhgJYaooZ2ZeBEYnYtWddtR+sKHO1A9ch0Jtu/MUmD+huryrXvdQZvQ2tmufA4RMgTI4uey85OHVpMbBV38uj1HaQ2jaQfa/2a04ZQiZ7MN7RucCAJW8o559aRJjzgHBvtLh1qgS7IHWo6jJCmDVjPu7XVE3AFj2J1wK/15mahOf0Bci+QWyARWhfIkN63/h9G0D6jEX0bqNjAcOePlOUyYrcHurnUX3EYiFOPszFOK/dKZon/LFYhNompdazaw72WFRlg1rqWoOfsrUg02uLFto9iiRYcNY5fr+XBJLpamBAjTzMOJeKm6cI9l9FueLUHS6vnE5bC3L5R5QbRjBqa70KDD/oK2tdAZf7Qb5y7qTaumr90UUjcfs/iyfh7GqLvtU3Slaxo/02VPDEZYy92JEJ0MBCIK7AVHEzy5I57kxiJ9fX3LQuNx2+LqlSRdvLgxs+1w0URQ+XUiiqn9MNZaMcJ3sLhG1t4mXa6uEJ3bsDW4De1+YPEdpLCiDD3wujsuHifZrAk8cIxEWf8Q5kQSoam0tQiv0uf6s1Ycn3CoLd5wat7nO79zLdAvX+2Zc0NHOG0TKo7QzH9i5g7I1IzBa0kRamI5soEIT9YdeQvnEbur04xdl66ylQwkw8B8fhECo54UJbLuOx+FeBD4uJDPn0p58CogK4RrTAY7k11MyPjee44cPiOYfG1NR4T0eyVToaMBzLmzfj1jXlHpOZ8mt5F7AAWpOth60TBF3OtnLBQpHeBozDNE4fPmcUBgp1J6igsD8CnpHxoqGa1XLmYxWobe1e1z2cZQ3Hg2bx5P+QrxxXwp0xYUO2FKK1NBAdOMfH3c8j198NVX+zrzx2k/ZHy8Tse7oDINIsp0QjUbFER2a6aAJTFTtZEl6ZOsgaGC79hhKBVcSfKwT2jeKCUs45on9gk61AwqCXfDhtFl5Nes9K2wIP6ZnStoAKIiKIuWVOJgVgJ41qTR2KR5e9jmhs7Z0+iD2Ug8AvbyP/9CZd0MB53PR/VER9EqOkr0jAG7XbUrip9BUAN9tjA3nET9afmE2vHl637RXnQPjIWkSBHP6jlHYv0z+2NDI6e+E8Pp0HTMRdjXh/smo/dG7GQzuUE1BJGOhhTyC5AO5MbXPAQfgNaq8QsJIZxFxHDP9/HCp085z00QU1YfyaiQ5oL+/RvoYvUhM3pC7c3/ZxJ4PrJHhcHP85PveyAa4cAQDJPwfUwE0yd/m1Yi6hVUeowFZOQ3/aDwoxLdnmuu0nderJENFUn1IDF6xKYC0sNyfz0ybDUjid3Ln8WJPdWNrVoFVcuCOd5ocJ2Iag+Km0kU+m1Db2B2BCgSFMb+czcHttfkFBdLQZtR2JM+P8DSjDjAgUzUIjJdMjwTaaEQHKNWBDCB+oeuGfZDGnFGlflS3fzgUv6qnYqnX3rpugWajgBX+lirmYzf1LpPGLf64fG7j8z/xMs2A1T//2rwZDK69C7Ik7AItJepS8a+TBl9MSAnBOTM0wVI0BZxcwHIi549iUIMeCUIXoyhW6TYnmejlbd55Q0XI7cCCSNJfPP12jDQvl/7YbeGbofiUxkOAZnUd2JJ7nXCPj4evi3ugajMdLLGPd44JANxSzhfeK6HdlxVx9ZkLEePFSBZ3zeflnJ1Afa8u/IsRGC+rA6cQz+/ab/xT+BT13bRcv437QvVBArSZTvGLNrZHRSZgccPeCTak6Vi0y8w1arD3XYTCjSzkrgiGiRuopzEEY5+r8njU0PMoMcPITxYltUqFU1v3Sf//ieQMq+sL7wRr/ZkQqNh9OpgTC3E1+cpp7bCgQU8idzeddyLXOczOe0tc4QoxSxDFu0D306T9zysw8IU3j20juPUqfL86+7gg+f6k0gMwXdpivL+/uDgMRZoIIflf5cV5ReQIKWyFtSQTCXPlTY3UVcikZF7c8bKisNoXggqloFPpBRaZ3pD2Nb9/DhW4u0WvJNzq3qg+Icwq5UjCvPQEwL/S4vE2OcutoJBStMsOBdc6u7XwUp0Sp5GPcHO1pogHG6oMhNh+O7DbKhhF+J8HlmiEaoB05MZDg8vvvEY4WUJUel6pee+YH5XvWVsDr5n+NOlfgIMAEHIiteZZMQCVKzLpgFGl7rM+JDQfp7Pc63AyF5n5y/YF70+uoIZzXCdNa/56qgbIbaWRNpMhCsynBo0vqcaNJbqwNZObsjbk4yrGPEj22LH/Y2o/l6HcxlvM0NVcvC/vz+mVjjAGZgzMQuyjn1BjXVoS99UNkuyYd6pTio/m8W2qI3ErIW2DR1IlOFb2eStrvV4atBSB7YGi7vfmcSaoiN6fpY80W4rUdCopj8o+8mI11D5h4fwEJKf6/25KVD7tF8HW1L4nFhKbHEye6O6wbCUp4u06OMlb4USuvPYbQSa6X9R/y8dZdduHwUQ1OjBTRkr+AY2lE4cwqcUNHI6TqDwIRY1gbenhpKugasjo3l1s8FTOzSnVR+37ExhaTBTuvLiPqHYR9oJggvUpXDLIvhUNj+Djwr94Yd2Uvk/a6TT5UfDSimf/ZY3qpT9e94KSipUja37vBsMYFvGNDDUrJ8JBYkhCvvfScEkVqdgC19XAYQTMgE6cY45I8C+GRx1SFarr0P/JTY8+dRQs0zA3+eIj9yfM2Yoc2iUvPF6aMv8QDX3QxvL1A8f2H14Y+9rZN4t48BnHgQlAGhqcD5SYBrclsOK1TNWrHRBG6GHCynFfuAtsuIa/iBU8IrGX+vhVKo74HqYsGKM6pMs/wlUuft95r5pJBjiupaow2AZS1crHiKoJir8RsOaGjzZUPEfVDEBzM4YKuDuyHq6vwf3bjmZagXBiWS2E7MfxC/BbKYwveZz2kUaPjr22ljJzU4NefvOXSee2mSxINHCDghC8l4ajVQCvQEGC/wkfQRbG7USklPkjDL1TKL7sHGfS/JHpbXlVi9Mc+weeWbGs1CNlKQ+m6nV0Z0D9K3lGI+McQRH1WpgDM9SARiH8xXjzDaSvJZZf+rM3gkktxIKsB/rd5+aZpypijSP/G9GehnpSjGhGv/jLIATCQrf7Oy/SDOgrIwCXC8B77M4oncXd1hDn0LMWU6A5sLEVQlo/deYDc8TRAzNe00Js85N+r/xo98zcvvO56cJJyv0/HaWMRv0HWbbz9Eh/aY16y0vWlNgw5ys0QsTXAzcQx93XRGdKDGcuXqolr41lqTtSRAavODNhZWSAS0uxyyTcATO6+wIT27sa8JqDZ+a8RDtWlm/iXs8whU6MzPiYaF7K+qJ0kkyUrpSj7Btom077cOjvJShmemIbmtyEMw8d+jVMba+LpXuN4qNcHm4qZAZRuC63UNtChazn60wBfGfvw1EbzAcT9WGHhEV9UuwKvrisbYfQ9GB2nJI9UdTU4Is+QrZ3Dd25GPHmfF/q8CsoE9PjDqNJGZMg0I2UQZL2O7zyPv1NIP0L6nIRiuKDS5TF/d3eFP493upT0C9W2drL4cG+h1WtS+sggRX26b/QIbhb1Rjl/i18Uk217OIVnLQX5iRCUTtX6PjUYLPZQe1ZoR4Xh7WcpalegPBRr5UAAA';
        aimImage.addEventListener('load', () => draw(), { once: true });
        aimImage.src = 'data:image/webp;base64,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';
        const resizeObserver = new ResizeObserver(() => draw());
        for (const { canvas } of Object.values(panes)) resizeObserver.observe(canvas);

        return {
            draw,
            selectSetting(key) {
                if (activePane === 'player') {
                    if (['enemyBoxes', 'enemyNames', 'enemyChams'].includes(key)) sample = 'enemy';
                    if (['teamBoxes', 'teamNames', 'teamChams'].includes(key)) sample = 'team';
                    if (key === 'selfChams') sample = 'self';
                    if (key === 'redteam' || key === 'redModelColor') sample = localTeamIsBlue() ? 'enemy' : 'team';
                    if (key === 'blueteam' || key === 'blueModelColor') sample = localTeamIsBlue() ? 'team' : 'enemy';
                }
                draw();
            },
            selectTab(tabId) {
                const tabPreviews = {
                    'aim-tab': 'aim', 'boxes-tab': 'player', 'chams-tab': 'player'
                };
                activePane = tabPreviews[tabId] ?? null;
                for (const [key, { element }] of Object.entries(panes)) element.hidden = key !== activePane;
                workspace.classList.toggle('has-preview', activePane !== null);
                if (tabId === 'boxes-tab' && sample === 'self') sample = 'team';
                draw();
            }
        };
    }

    function drawHudAimPreview(context, width, height, image) {
        if (!image.naturalWidth) return;

        const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
        const imageWidth = image.naturalWidth * scale;
        const imageHeight = image.naturalHeight * scale;
        const left = (width - imageWidth) / 2;
        const top = (height - imageHeight) / 2;
        context.drawImage(image, left, top, imageWidth, imageHeight);
        if (!settings.aimPreview) return;

        // Keep the sample's artwork and shot anchors in the same coordinate system.
        const muzzleX = left + imageWidth * 0.475;
        const muzzleY = top + imageHeight * 0.500;
        const targetX = left + imageWidth * 0.800;
        const targetY = top + imageHeight * 0.431;
        const controlX = (muzzleX + targetX) / 2;
        const controlY = muzzleY - (controlX - muzzleX) * 0.58;

        context.save();
        context.lineCap = 'round';
        context.beginPath();
        context.moveTo(muzzleX, muzzleY);
        // The quadratic leaves along the barrel and bends downward the whole way.
        context.quadraticCurveTo(controlX, controlY, targetX, targetY);
        strokeTrajectoryPath(context);
        context.restore();

        drawTrajectoryEndpoint(context, targetX, targetY, settings.impactDotSize / 2);
    }

    if (document.body) {
        mountHudMenu();
    } else {
        document.addEventListener('DOMContentLoaded', mountHudMenu, { once: true });
    }

    function observeMatchTelemetry() {
        let board = null;
        let matchId = null;
        let localSlot = null;
        let ping = null;
        let localWeaponModifiers = null;
        let counterMatch = null;
        const botSlots = new Set();
        const state = {
            get value() { return board?.isConnected ? ping : null; },
            get counterMatch() { return board?.isConnected ? counterMatch : null; },
            isBot(slot) { return Boolean(board?.isConnected && botSlots.has(slot)); },
            getWeaponModifiers(slot) {
                return board?.isConnected && localSlot >= 0 && slot === localSlot ? localWeaponModifiers : null;
            },
            onUpdate: null
        };

        function readWeaponModifiers(mods) {
            localWeaponModifiers = {
                speed: Number.isFinite(mods?.speed) && mods.speed > 0 ? mods.speed : 1,
                first: Number.isFinite(mods?.first) && mods.first > 0 ? mods.first : 1
            };
        }

        function readRoster(roster) {
            botSlots.clear();
            counterMatch.slots.clear();
            counterMatch.revision++;

            for (const player of roster) {
                if (!Number.isInteger(player?.slot) || player.slot < 0) continue;
                counterMatch.slots.add(player.slot);
                if (player.bot === true) botSlots.add(player.slot);
            }
        }

        function publish(value) {
            if (ping === value) return;

            ping = value;
            state.onUpdate?.(value);
        }

        // The game parses its match messages before it renders the scoreboard.
        // Observe those parsed values without depending on the match transport.
        const nativeParse = JSON.parse;
        JSON.parse = function parse(text, reviver) {
            const message = nativeParse.call(this, text, reviver);
            if (!message || typeof message !== 'object') return message;

            const type = message.t;
            try {
                if (type === 'welcome' && message.matchId != null &&
                    Number.isInteger(message.slot) && Array.isArray(message.roster)) {
                    const currentBoard = document.querySelector('.gm .gm-board');

                    if (currentBoard && (board !== currentBoard ||
                        matchId !== message.matchId || localSlot !== message.slot)) {
                        board = currentBoard;
                        matchId = message.matchId;
                        localSlot = message.slot;
                        counterMatch = { slots: new Set(), revision: 0 };
                        publish(null);
                    }

                    if (currentBoard) {
                        readRoster(message.roster);
                        readWeaponModifiers(message.mods);
                    }
                } else if ((type === 'mods' || (type === 'build' && message.mods)) &&
                    board?.isConnected && localSlot >= 0) {
                    readWeaponModifiers(message.mods);
                } else if (type === 'roster' && board?.isConnected && Array.isArray(message.roster)) {
                    readRoster(message.roster);
                } else if (type === 'stats' && board?.isConnected && localSlot >= 0 && Array.isArray(message.rows)) {
                    for (let i = 0; i < message.rows.length; i++) {
                        const row = message.rows[i];
                        if (row?.slot !== localSlot) continue;
                        const ms = row.ms;
                        publish(Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null);
                        break;
                    }
                }
            } catch {
                // Optional HUD telemetry must never interrupt the game's parser.
            }
            return message;
        };

        return state;
    }

    function createHudAnalytics(root, clickNetSetting) {
        const strip = root.getElementById('analytics-strip');
        const fpsOutput = root.getElementById('analytics-fps');
        const pingOutput = root.getElementById('analytics-ping');
        const frameOutput = root.getElementById('analytics-frame');
        const jitterOutput = root.getElementById('analytics-jitter');

        let animation = null;
        let sampleStart = null;
        let frames = 0;
        let netPanel = null;
        let nativeFpsPanel = null;
        let activatedNet = null;
        let nextNetAttempt = 0;
        let readingsTimer = null;
        let pendingFps = 0;
        let pendingSampleTime = 0;

        function releaseNetStats() {
            if (!activatedNet) return;

            const { panel, button, visibility, priority, sawReading } = activatedNet;
            activatedNet = null;

            if (panel.isConnected && button.isConnected && (!panel.hidden || !sawReading)) {
                clickNetSetting(button);
            }

            if (visibility) panel.style.setProperty('visibility', visibility, priority);
            else panel.style.removeProperty('visibility');
        }

        function readNetStats(now) {
            const current = netPanel?.isConnected ? netPanel : document.querySelector('.gm .gm-net');

            if (current !== netPanel) {
                releaseNetStats();
                netPanel = current;
                nextNetAttempt = 0;
            }

            if (netPanel?.hidden && !activatedNet && now >= nextNetAttempt) {
                nextNetAttempt = now + 1500;
                const button = netPanel.closest('.gm')?.querySelector('button[data-set="net"]');

                if (button) {
                    clickNetSetting(button);

                    // The game's switch updates its label even before the next stats sample.
                    if (button.textContent.trim().toLowerCase() === 'on' || !netPanel.hidden) {
                        activatedNet = {
                            panel: netPanel,
                            button,
                            visibility: netPanel.style.getPropertyValue('visibility'),
                            priority: netPanel.style.getPropertyPriority('visibility'),
                            sawReading: false
                        };

                        netPanel.style.setProperty('visibility', 'hidden', 'important');
                    }
                }
            }

            if (!netPanel || netPanel.hidden) return '';
            if (activatedNet?.panel === netPanel) activatedNet.sawReading = true;
            return netPanel.textContent;
        }

        function setReading(output, reading) {
            if (output.textContent !== reading) output.textContent = reading;
        }

        function updatePing(value) {
            setReading(pingOutput, value === null ? '—' : `${value} ms`);
        }

        function updateReadings(browserFps, now) {
            const net = readNetStats(now);
            if (!nativeFpsPanel?.isConnected || nativeFpsPanel.hidden) {
                nativeFpsPanel = document.querySelector('.gm .gm-fps:not([hidden])');
            }
            const nativeFps = nativeFpsPanel?.textContent ?? '';
            const timing = nativeFps.match(/(\d+)\s+FPS\s*·\s*([\d.]+)\s*ms/i);
            const networkFps = net.match(/·\s*(\d+)\s+fps\s*$/i);
            const fps = Number(timing?.[1] ?? networkFps?.[1] ?? browserFps);
            const frameMs = timing ? Number(timing[2]) : 1000 / fps;
            const latency = net.match(/^ping\s+(\d+)\s*ms\s+jitter\s+([\d.]+)\s*ms/im);
            const offline = /^local\s*·/im.test(net);
            const hasNetworkSample = Boolean(latency && !offline && Number(latency[1]) > 0);
            const ping = matchTelemetry.value;
            const boardPing = ping === null ? document.querySelector(
                '.gm-board:not([hidden]) .row.me[data-slot] .stat.ping'
            )?.textContent.trim() : null;

            setReading(fpsOutput, fps > 0 ? String(Math.round(fps)) : '—');
            setReading(frameOutput, fps > 0 && Number.isFinite(frameMs) ? `${frameMs.toFixed(1)} ms` : '—');
            updatePing(ping ?? (/^\d+$/.test(boardPing ?? '') ? Number(boardPing) : null));
            setReading(jitterOutput, hasNetworkSample ? `${latency[2]} ms` : '—');
        }

        function publishReadings() {
            readingsTimer = null;
            updateReadings(pendingFps, pendingSampleTime);
        }

        function sample(now) {
            if (sampleStart === null || now - sampleStart > 2000) {
                sampleStart = now;
                frames = 0;
            } else {
                frames++;
                const elapsed = now - sampleStart;

                if (elapsed >= 600) {
                    pendingFps = frames * 1000 / elapsed;
                    pendingSampleTime = now;
                    if (readingsTimer === null) readingsTimer = setTimeout(publishReadings, 0);
                    sampleStart = now;
                    frames = 0;
                }
            }

            animation = requestAnimationFrame(sample);
        }

        return {
            sync() {
                const showAnalytics = settings.showAnalytics && !panicModeActive;
                strip.hidden = !showAnalytics;

                if (showAnalytics) {
                    matchTelemetry.onUpdate = updatePing;
                    updatePing(matchTelemetry.value);
                    if (animation === null) animation = requestAnimationFrame(sample);
                    return;
                }

                matchTelemetry.onUpdate = null;
                if (animation !== null) cancelAnimationFrame(animation);
                if (readingsTimer !== null) clearTimeout(readingsTimer);
                animation = null;
                readingsTimer = null;
                sampleStart = null;
                frames = 0;
                releaseNetStats();
                netPanel = null;
                nativeFpsPanel = null;
                nextNetAttempt = 0;

                for (const output of [fpsOutput, pingOutput, frameOutput, jitterOutput]) {
                    setReading(output, '—');
                }
            }
        };
    }

    function getChamTintStrength(group) {
        const enabled = group === 'enemy' ? settings.enemyChams : group === 'team' ? settings.teamChams : settings.selfChams;
        return !panicModeActive && enabled
            ? (100 - settings.modelTintTransparency) / 100
            : 0;
    }

    function getChamColor(isBlue) {
        return isBlue ? settings.blueModelColor : settings.redModelColor;
    }

    function refreshChamColors() {
        for (const ref of chamMaterialRefs) {
            const material = ref.deref();
            if (!material) {
                chamMaterialRefs.delete(ref);
                continue;
            }
            const tint = chamUniformsByMaterial.get(material);
            if (!tint) continue;
            tint.strength.value = getChamTintStrength(tint.group);
            tint.color.value.set(getChamColor(tint.isBlue));
        }
    }

    function attachChamShader(material, isBlue, group) {
        if (!material?.color?.isColor) return;

        const current = chamUniformsByMaterial.get(material);
        if (current) {
            if (current.isBlue !== isBlue || current.group !== group) {
                current.isBlue = isBlue;
                current.group = group;
                current.color.value.set(getChamColor(isBlue));
                current.strength.value = getChamTintStrength(group);
            }
            return;
        }

        const tint = {
            isBlue,
            group,
            color: { value: material.color.clone().set(getChamColor(isBlue)) },
            strength: { value: getChamTintStrength(group) }
        };
        const compile = material.onBeforeCompile;
        const cacheKey = material.customProgramCacheKey;

        // Change only the final RGB output of the native material.
        material.onBeforeCompile = function (shader, renderer) {
            compile.call(this, shader, renderer);

            const output = '#include <opaque_fragment>';
            if (!shader.fragmentShader.includes(output)) return;

            shader.uniforms.sblModelTint = tint.color;
            shader.uniforms.sblModelTintStrength = tint.strength;
            shader.fragmentShader = `
uniform vec3 sblModelTint;
uniform float sblModelTintStrength;
` + shader.fragmentShader.replace(output, `
if (sblModelTintStrength > 0.0) {
    outgoingLight = mix(outgoingLight, sblModelTint, sblModelTintStrength);
    diffuseColor.a = mix(diffuseColor.a, 1.0, sblModelTintStrength);
}
${output}`).replace('#include <fog_fragment>', `
if (sblModelTintStrength < 1.0) {
    #include <fog_fragment>
}
`);
        };
        material.customProgramCacheKey = function () {
            return cacheKey.call(this) + '|sbl-model-tint';
        };
        const ref = new WeakRef(material);
        chamMaterialRefs.add(ref);
        chamMaterialRegistry.register(material, ref, ref);
        material.addEventListener('dispose', () => {
            chamUniformsByMaterial.delete(material);
            chamMaterialRefs.delete(ref);
            chamMaterialRegistry.unregister(ref);
        });
        chamUniformsByMaterial.set(material, tint);
        material.needsUpdate = true;
    }

    function getChamGearMaterial(original, isBlue, group) {
        let variants = chamGearVariants.get(original);
        if (!variants) {
            variants = new Map();
            chamGearVariants.set(original, variants);
            original.addEventListener('dispose', () => {
                for (const variant of variants.values()) variant.dispose();
                variants.clear();
                chamGearVariants.delete(original);
            });
        }

        const variantKey = (group === 'enemy' ? 0 : group === 'team' ? 2 : 4) + Number(isBlue);
        let material = variants.get(variantKey);
        if (!material) {
            material = original.clone();
            material.onBeforeCompile = original.onBeforeCompile.bind(original);
            material.customProgramCacheKey = original.customProgramCacheKey.bind(original);
            attachChamShader(material, isBlue, group);
            chamGearSourceByVariant.set(material, original);
            variants.set(variantKey, material);
        }
        return material;
    }

    function attachPlayerChamTint(character, localTeam) {
        if (!(settings.enemyChams || settings.teamChams || settings.selfChams) && chamMaterialRefs.size === 0) return;
        if (!character.isLocal && localTeam == null) return;

        const isBlue = Number(character.team) === 1;
        const isTeammate = isBlue === (Number(localTeam) === 1);
        const group = character.isLocal ? 'self' : (isTeammate ? 'team' : 'enemy');
        const tintPlayer = getChamTintStrength(group) > 0;
        const body = character.rigged?.body?.material;
        if (tintPlayer || chamUniformsByMaterial.has(body)) attachChamShader(body, isBlue, group);
        if (character.bodyMat !== body && (tintPlayer || chamUniformsByMaterial.has(character.bodyMat))) {
            attachChamShader(character.bodyMat, isBlue, group);
        }
        const headband = character.headband?.material;
        if (tintPlayer || chamUniformsByMaterial.has(headband)) attachChamShader(headband, isBlue, group);

        const meshes = character.meshes;
        if (!meshes) return;
        for (let index = 0; index < meshes.length; index++) {
            const mesh = meshes[index];
            const current = mesh.material;
            const source = chamGearSourceByVariant.get(current);
            const original = source ?? current;
            if (!tintPlayer) {
                if (source) mesh.material = original;
                continue;
            }

            // Keep gear variants independent across teams and Chams toggles.
            if (original === character.bodyMat || !original?.userData?.cel ||
                !original.color?.isColor || original.userData.shadowOnly || original.userData.hullScale) continue;

            const tint = source && chamUniformsByMaterial.get(current);
            if (tint && tint.group === group && tint.isBlue === isBlue) continue;
            const material = getChamGearMaterial(original, isBlue, group);
            if (material !== current) mesh.material = material;
        }
    }

    const PLAYER_MODEL_NAME_PATTERN = /^character-(red|blue)-/;
    const overlayStateByScene = new WeakMap();
    const hookedPlayerPrototypes = new WeakSet();
    const overlayRecordsByPlayer = new WeakMap();

    let overlayCanvas, overlayContext, gameCanvas, gameCanvasParent, activeOverlayScene;
    let lastOverlayDrawTime = -Infinity;
    let overlayExpiryTimer = null;
    let overlayGeometryDirty = true;
    let overlayGeometryValid = false;
    let width = 0, height = 0, pixelRatio = 1;
    let overlayFontRevision = 0;

    function invalidateOverlayGeometry() {
        overlayGeometryDirty = true;
    }

    const overlaySizeObserver = new ResizeObserver(invalidateOverlayGeometry);
    const overlayLayoutObserver = new MutationObserver(records => {
        for (const { type, target, attributeName, oldValue } of records) {
            if (type === 'childList' || target.getAttribute(attributeName) !== oldValue) {
                invalidateOverlayGeometry();
                return;
            }
        }
    });
    const overlayAttributeOptions = { attributes: true, attributeOldValue: true, attributeFilter: ['style', 'class', 'hidden'] };
    const overlayParentOptions = { ...overlayAttributeOptions, childList: true };

    function watchOverlayCanvas(canvas) {
        const parent = canvas?.parentElement;
        if (gameCanvas === canvas && gameCanvasParent === parent) return;
        overlaySizeObserver.disconnect();
        overlayLayoutObserver.disconnect();
        gameCanvas = canvas;
        gameCanvasParent = parent;
        invalidateOverlayGeometry();
        if (!canvas) return;

        overlaySizeObserver.observe(canvas);
        overlayLayoutObserver.observe(canvas, overlayAttributeOptions);
        if (parent) overlaySizeObserver.observe(parent);
        for (let element = parent; element; element = element.parentElement) {
            overlayLayoutObserver.observe(element, element === parent ? overlayParentOptions : overlayAttributeOptions);
        }
    }

    window.addEventListener('resize', invalidateOverlayGeometry, { passive: true });
    window.addEventListener('scroll', invalidateOverlayGeometry, { capture: true, passive: true });
    window.visualViewport?.addEventListener('resize', invalidateOverlayGeometry, { passive: true });
    window.visualViewport?.addEventListener('scroll', invalidateOverlayGeometry, { passive: true });
    document.fonts?.addEventListener('loadingdone', () => { overlayFontRevision++; });

    const nativeMapSet = Map.prototype.set;

    const detectPlayerModelOnMapSet = function (key, value) {
        const result = Reflect.apply(nativeMapSet, this, arguments);

        if (
            key && value &&
            value.root === key &&
            typeof key.name === 'string' &&
            PLAYER_MODEL_NAME_PATTERN.test(key.name) &&
            Array.isArray(value.boneWorld) &&
            value.deps?.scene?.isScene &&
            value.deps?.view?.isCamera &&
            typeof value.update === 'function'
        ) {
            const proto = Object.getPrototypeOf(value);

            if (
                hookPlayerModelUpdates(proto) &&
                Map.prototype.set === detectPlayerModelOnMapSet
            ) {
                Map.prototype.set = nativeMapSet;
            }
        }

        return result;
    };

    Map.prototype.set = detectPlayerModelOnMapSet;

    function hookPlayerModelUpdates(proto) {
        if (hookedPlayerPrototypes.has(proto)) return true;

        const update = proto.update;
        if (typeof update !== 'function') return false;

        const wrapped = function (pose, state, dt) {
            const result = Reflect.apply(update, this, arguments);

            if (
                !this.disposed &&
                !this.referee &&
                !this.only &&
                !this.dev &&
                this.deps?.scene?.isScene &&
                this.deps?.view?.isCamera &&
                pose?.spheres?.length >= 40 &&
                state
            ) {
                try {
                    refreshPlayerOverlayRecord(this, pose, state);
                } catch (_) {}
            }

            return result;
        };

        try {
            proto.update = wrapped;
            if (proto.update !== wrapped) return false;

            hookedPlayerPrototypes.add(proto);
            return true;
        } catch (_) {
            return false;
        }
    }

    function applyVerticalFovOverride(entry, camera) {
        if (!camera.isPerspectiveCamera || !Number.isFinite(camera.fov)) return;

        if (panicModeActive || !settings.fovOverride) {
            if (entry.appliedFov === null) return;

            if (camera.fov === entry.appliedFov && camera.fov !== entry.nativeFov) {
                camera.fov = entry.nativeFov;
                camera.updateProjectionMatrix();
            }

            entry.appliedFov = null;
            return;
        }

        // The game can set a new FOV for aim, movement, or spectating.
        if (camera.fov !== entry.appliedFov) entry.nativeFov = camera.fov;

        if (camera.fov !== settings.fov) {
            camera.fov = settings.fov;
            camera.updateProjectionMatrix();
        }

        entry.appliedFov = camera.fov;
    }

    function refreshPlayerOverlayRecord(character, pose, state) {
        const scene = character.deps.scene;
        let entry = overlayStateByScene.get(scene);

        if (!entry) {
            entry = {
                camera: character.deps.view,
                players: [],
                counterPlayers: new Map(),
                counterMatch: null,
                remaining: {
                    dirty: true, rosterRevision: -1, localIsBlue: null, team: -1, enemies: -1,
                    teamText: '', enemyText: '', font: '', fontSize: 0, fontRevision: -1,
                    measuredTeamText: '', measuredEnemyText: '', teamWidth: 0, enemyWidth: 0
                },
                local: null,
                nativeFov: null,
                appliedFov: null,
                trajectoryScreen: null,
                impactPreview: null
            };

            overlayStateByScene.set(scene, entry);

            const previousBeforeRender = scene.onBeforeRender;

            scene.onBeforeRender = function (renderer, renderedScene, camera) {
                if (typeof previousBeforeRender === 'function') {
                    Reflect.apply(previousBeforeRender, this, arguments);
                }

                if (camera === entry.camera && renderedScene === scene) {
                    applyVerticalFovOverride(entry, camera);
                }
            };

            const previous = scene.onAfterRender;

            scene.onAfterRender = function (renderer, renderedScene, camera) {
                if (typeof previous === 'function') {
                    Reflect.apply(previous, this, arguments);
                }

                if (camera === entry.camera && renderedScene === scene) {
                    try {
                        drawPlayerOverlay(entry, renderer, camera);
                    } catch (_) {
                        hidePlayerOverlay();
                    }
                }
            };
        }

        let record = overlayRecordsByPlayer.get(character);

        if (!record) {
            record = {
                entry,
                character,
                spheres: null,
                alive: false,
                time: 0,
                slot: -1,
                previewReadyStance: false,
                impactPose: null,
                impactState: null,
                trajectoryPreview: null,
                nameFontSize: 0,
                nameFontRevision: -1,
                measuredName: '',
                nameWidth: 0,
                playerIndex: -1
            };

            overlayRecordsByPlayer.set(character, record);
        } else if (record.entry !== entry) {
            removeOverlayPlayer(record.entry, record);
            if (record.entry.local === record) record.entry.local = null;
            record.entry = entry;
        }

        if (record.playerIndex < 0) {
            record.playerIndex = entry.players.length;
            entry.players.push(record);
        }

        record.spheres = pose.spheres;
        record.slot = state.id;
        record.alive = state.alive === 1 || state.alive === true;
        record.time = performance.now();
        updateCounterPlayer(entry, state, Number(character.team) === 1);

        if (character.isLocal) {
            entry.local = record;
            record.previewReadyStance = record.alive && (Boolean(state.sprint) ||
                (record.previewReadyStance && state.st === PLAYER_FREE_STANCE && state.carry > 0.35));
        }
        if (character.isLocal ? settings.aimPreview : hasPlayerTrajectories()) {
            record.impactPose = pose;
            record.impactState = state;
        }

        attachPlayerChamTint(character, entry.local?.character.team);
    }

    function removeOverlayPlayer(entry, record) {
        if (record.playerIndex < 0) return;
        const players = entry.players;
        for (let index = record.playerIndex + 1; index < players.length; index++) {
            const next = players[index];
            next.playerIndex = index - 1;
            players[index - 1] = next;
        }
        players.pop();
        record.playerIndex = -1;
    }

    function updateCounterPlayer(entry, state, isBlueTeam) {
        const counterMatch = matchTelemetry.counterMatch;
        if (entry.counterMatch !== counterMatch) {
            entry.counterPlayers.clear();
            entry.counterMatch = counterMatch;
            entry.remaining.dirty = true;
        }

        const slot = state.id;
        if (!Number.isInteger(slot) || slot < 0) return;

        const bouncePending = state.bnc === BOUNCE_STATUS.METER || state.bnc === BOUNCE_STATUS.CHECK;
        if (state.alive === 1 || state.alive === true || bouncePending) {
            if (entry.counterPlayers.get(slot) !== isBlueTeam) {
                entry.counterPlayers.set(slot, isBlueTeam);
                entry.remaining.dirty = true;
            }
        } else if ((state.alive === 0 || state.alive === false) &&
            state.st === PLAYER_OUT_STANCE && state.bnc === BOUNCE_STATUS.NONE) {
            if (entry.counterPlayers.delete(slot)) entry.remaining.dirty = true;
        }
    }

    function countRemainingPlayers(entry, localIsBlue) {
        const remaining = entry.remaining;
        const rosterRevision = entry.counterMatch?.revision ?? -1;
        if (!remaining.dirty && remaining.rosterRevision === rosterRevision && remaining.localIsBlue === localIsBlue) {
            return remaining;
        }

        let team = 0;
        let enemies = 0;
        const roster = entry.counterMatch?.slots;
        for (const [slot, isBlueTeam] of entry.counterPlayers) {
            if (roster && !roster.has(slot)) {
                entry.counterPlayers.delete(slot);
            } else if (isBlueTeam === localIsBlue) {
                team++;
            } else {
                enemies++;
            }
        }
        if (remaining.team !== team) remaining.teamText = `Team remaining: ${team}`;
        if (remaining.enemies !== enemies) remaining.enemyText = `Enemies remaining: ${enemies}`;
        remaining.team = team;
        remaining.enemies = enemies;
        remaining.localIsBlue = localIsBlue;
        remaining.rosterRevision = rosterRevision;
        remaining.dirty = false;
        return remaining;
    }

    function hidePlayerOverlay() {
        if (overlayCanvas && overlayCanvas.style.visibility !== 'hidden') {
            overlayCanvas.style.visibility = 'hidden';
        }
    }

    function prepareOverlayCanvas(canvas) {
        if (!canvas?.isConnected || !document.body) {
            if (canvas === gameCanvas) {
                watchOverlayCanvas(null);
                activeOverlayScene = null;
            }
            hidePlayerOverlay();
            return false;
        }

        if (gameCanvas !== canvas || gameCanvasParent !== canvas.parentElement) watchOverlayCanvas(canvas);
        const dpr = Math.min(MAX_OVERLAY_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1));
        if (!overlayGeometryDirty && dpr === pixelRatio && (!overlayCanvas || overlayCanvas.isConnected)) {
            return overlayGeometryValid;
        }
        overlayGeometryDirty = false;
        overlayGeometryValid = false;

        const fullscreen = document.fullscreenElement;

        if (
            fullscreen &&
            (fullscreen === canvas || !fullscreen.contains(canvas))
        ) {
            hidePlayerOverlay();
            return false;
        }

        const parent = fullscreen || document.body;
        const rect = canvas.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) {
            hidePlayerOverlay();
            return false;
        }

        if (!overlayCanvas) {
            overlayCanvas = document.createElement('canvas');
            overlayCanvas.setAttribute('aria-hidden', 'true');

            overlayCanvas.style.cssText = [
                'position:fixed',
                'left:0',
                'top:0',
                'width:0',
                'height:0',
                'pointer-events:none',
                'z-index:2147483647',
                'background:transparent',
                'visibility:hidden'
            ].join(';');

            overlayContext = overlayCanvas.getContext('2d', { alpha: true });

            if (!overlayContext) {
                overlayCanvas = null;
                invalidateOverlayGeometry();
                return false;
            }
        }

        if (overlayCanvas.parentNode !== parent) {
            parent.appendChild(overlayCanvas);
        }

        const pw = Math.max(1, Math.round(rect.width * dpr));
        const ph = Math.max(1, Math.round(rect.height * dpr));

        const resized = overlayCanvas.width !== pw || overlayCanvas.height !== ph;
        const scaleChanged = resized || width !== rect.width || height !== rect.height;
        if (overlayCanvas.width !== pw) overlayCanvas.width = pw;
        if (overlayCanvas.height !== ph) overlayCanvas.height = ph;

        if (
            width !== rect.width ||
            height !== rect.height ||
            pixelRatio !== dpr
        ) {
            overlayCanvas.style.width = `${rect.width}px`;
            overlayCanvas.style.height = `${rect.height}px`;
        }

        const left = `${rect.left}px`;
        const top = `${rect.top}px`;

        if (overlayCanvas.style.left !== left) overlayCanvas.style.left = left;
        if (overlayCanvas.style.top !== top) overlayCanvas.style.top = top;

        width = rect.width;
        height = rect.height;
        pixelRatio = dpr;

        if (scaleChanged) overlayContext.setTransform(pw / width, 0, 0, ph / height, 0, 0);
        overlayGeometryValid = true;
        return true;
    }

    function expireOverlay() {
        const delay = PLAYER_RECORD_EXPIRY_MS - (performance.now() - lastOverlayDrawTime);
        if (delay > 0) {
            overlayExpiryTimer = setTimeout(expireOverlay, delay);
            return;
        }
        overlayExpiryTimer = null;
        hidePlayerOverlay();
        if (gameCanvas && !gameCanvas.isConnected) {
            watchOverlayCanvas(null);
            activeOverlayScene = null;
        }
    }

    const PLAYER_BODY_SPHERE_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 14, 15];
    const box = new Float64Array(4);
    const playerNameFonts = Array.from({ length: 23 }, (_, index) =>
        `bold ${index + 10}px system-ui, "Noto Sans CJK SC", "Noto Sans CJK JP", "Microsoft YaHei", "Yu Gothic", sans-serif`
    );
    const filledBlueBox = { color: '', fill: '' };
    const filledRedBox = { color: '', fill: '' };

    function projectPlayerBounds(spheres, camera) {
        const v = camera.matrixWorldInverse.elements;
        const p = camera.projectionMatrix.elements;

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const index of PLAYER_BODY_SPHERE_INDICES) {
            const offset = index * 4;
            if (offset + 3 >= spheres.length) continue;

            const x = spheres[offset];
            const y = spheres[offset + 1];
            const z = spheres[offset + 2];
            const r = spheres[offset + 3];

            if (!Number.isFinite(x + y + z + r) || !(r > 0 && r < 2)) {
                continue;
            }

            const vx = v[0] * x + v[4] * y + v[8] * z + v[12];
            const vy = v[1] * x + v[5] * y + v[9] * z + v[13];
            const vz = v[2] * x + v[6] * y + v[10] * z + v[14];
            const depth = -vz;

            if (
                depth <= Math.max(camera.near || 0.05, r) ||
                depth > (camera.far || 720)
            ) {
                continue;
            }

            const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15];
            if (!(cw > 0)) continue;

            const nx = (p[0] * vx + p[4] * vy + p[8] * vz + p[12]) / cw;
            const ny = (p[1] * vx + p[5] * vy + p[9] * vz + p[13]) / cw;
            const sx = (nx + 1) * width * 0.5;
            const sy = (1 - ny) * height * 0.5;
            const nearDepth = Math.max(depth - r, camera.near || 0.05);
            const rx = Math.abs(p[0]) * r / nearDepth * width * 0.5;
            const ry = Math.abs(p[5]) * r / nearDepth * height * 0.5;

            minX = Math.min(minX, sx - rx);
            maxX = Math.max(maxX, sx + rx);
            minY = Math.min(minY, sy - ry);
            maxY = Math.max(maxY, sy + ry);
        }

        if (
            !Number.isFinite(minX + minY + maxX + maxY) ||
            maxX < 0 || maxY < 0 ||
            minX > width || minY > height
        ) {
            return false;
        }

        const pad = 2;
        box[0] = Math.max(0, minX - pad);
        box[1] = Math.max(0, minY - pad);
        box[2] = Math.min(width, maxX + pad) - box[0];
        box[3] = Math.min(height, maxY + pad) - box[1];

        return box[2] >= 2 && box[3] >= 3;
    }

    function getTeamOverlayColor(isBlueTeam) {
        return isBlueTeam ? settings.blueteam : settings.redteam;
    }

    function drawPlayerBox(color) {
        const x = box[0], top = box[1], width = box[2], height = box[3];
        strokePlayerBox(overlayContext, x, top, width, height, color);
    }

    function strokePlayerBox(context, x, top, width, height, color) {
        context.beginPath();

        if (settings.style === 'corners') {
            const dx = width / 4;
            const dy = Math.min(height / 4, dx);

            for (let side = 0; side < 2; side++) {
                const startX = x + side * width;
                const endX = startX + (side ? -dx : dx);

                for (let edge = 0; edge < 2; edge++) {
                    const startY = top + edge * height;

                    context.moveTo(endX, startY);
                    context.lineTo(startX, startY);
                    context.lineTo(startX, startY + (edge ? -dy : dy));
                }
            }
        } else {
            context.rect(x, top, width, height);

            if (settings.style === 'filled') {
                const palette = color === settings.blueteam ? filledBlueBox : filledRedBox;
                if (palette.color !== color) {
                    palette.color = color;
                    palette.fill = color + '38';
                }
                context.fillStyle = palette.fill;
                context.fill();
            }
        }

        context.strokeStyle = '#000000';
        context.lineWidth = settings.thickness + 3;
        context.stroke();

        context.strokeStyle = color;
        context.lineWidth = settings.thickness;
        context.stroke();
    }

    function drawPlayerName(record, name, isBot) {
        const fontSize = settings.nameSize;
        const padding = 4;
        if (width <= padding * 2 || height < fontSize + padding * 2) return;

        overlayContext.save();
        overlayContext.font = playerNameFonts[fontSize - 10];
        overlayContext.textAlign = 'center';
        overlayContext.textBaseline = 'top';
        overlayContext.lineJoin = 'round';
        overlayContext.lineWidth = 3;
        overlayContext.strokeStyle = '#000000';
        overlayContext.fillStyle = isBot ? BOT_NAME_COLOR : settings.playerNameColor;

        const maxWidth = Math.min(fontSize * 16, width - padding * 2);
        if (record.measuredName !== name || record.nameFontSize !== fontSize || record.nameFontRevision !== overlayFontRevision) {
            record.measuredName = name;
            record.nameFontSize = fontSize;
            record.nameFontRevision = overlayFontRevision;
            record.nameWidth = overlayContext.measureText(name).width;
        }
        const halfWidth = Math.min(record.nameWidth, maxWidth) / 2;
        const center = Math.max(
            padding + halfWidth,
            Math.min(width - padding - halfWidth, box[0] + box[2] / 2)
        );
        const top = Math.max(padding, box[1] - fontSize - 8);

        overlayContext.strokeText(name, center, top, maxWidth);
        overlayContext.fillText(name, center, top, maxWidth);
        overlayContext.restore();
    }

    function hasPlayerTrajectories() {
        return settings.enemyTrajectories || settings.teamTrajectories;
    }

    function resolveImpactDotExports(game, pathname) {
        const known = IMPACT_DOT_BUILDS[pathname];
        if (known) {
            return {
                camera: game[known.camera], ball: game[known.ball], hit: game[known.hit], step: game[known.step],
                stepSeconds: game.X, scaleMuzzle: game.ar, isMuzzleOffAim: game[known.offAim], chop: game[known.chop]
            };
        }

        // Match the native contracts when a new bundle hash or minified export name changes.
        const values = [...new Set(Object.values(game))];
        const objects = values.filter(value => value && typeof value === 'object');
        const functions = values.filter(value => typeof value === 'function');
        const unique = (candidates, predicate) => {
            const matches = candidates.filter(predicate);
            return matches.length === 1 ? matches[0] : undefined;
        };
        const functionSources = functions.filter(fn => fn.length === 3 || fn.length === 5)
            .map(fn => ({ fn, source: Function.prototype.toString.call(fn) }));
        const findFunction = (arity, pattern) => unique(functionSources,
            ({ fn, source }) => fn.length === arity && pattern(source))?.fn;
        const hitFields = ['NONE', 'GROUND', 'SOLID', 'PLAYER', 'GONE'];
        const stepSeconds = 1 / 60;

        return {
            camera: unique(functions, fn => typeof Object.getOwnPropertyDescriptor(fn.prototype ?? {}, 'aimRay')?.value === 'function'),
            ball: unique(objects, value => ['ballSpeed', 'ballDrag', 'ballRadius', 'gravity', 'maxBallLife']
                .every(key => Number.isFinite(value[key]))),
            hit: unique(objects, value => hitFields.every(key => Number.isInteger(value[key])) &&
                new Set(hitFields.map(key => value[key])).size === hitFields.length),
            step: findFunction(5, source => ['.ballDrag', '.gravity', '.segHit(', '.solidNormal(', '.bounces', '.maxBallLife']
                .every(token => source.includes(token))),
            stepSeconds: values.includes(stepSeconds) ? stepSeconds : undefined,
            scaleMuzzle: findFunction(5, source => ['.size', '.segHit(', '.x=', '.y=', '.z=']
                .every(token => source.includes(token))),
            isMuzzleOffAim: findFunction(3, source => /\{\s*return\s+[$\w]+\(\s*[$\w]+\s*,\s*[$\w]+\s*,\s*[$\w]+\s*\)\.off\s*;?\s*\}$/u.test(source)),
            chop: unique(objects, value => ['stack', 'chance', 'time', 'spread', 'speed']
                .every(key => Number.isFinite(value[key])))
        };
    }

    async function loadImpactDotRuntime() {
        if (impactDotRuntimeRequested) return;
        impactDotRuntimeRequested = true;

        const scripts = Array.from(document.querySelectorAll('script[type="module"][src]'));
        const candidates = scripts.map(script => new URL(script.src, location.href)).filter(
            url => url.origin === location.origin && /^\/assets\/index-[A-Za-z0-9_-]+\.js$/u.test(url.pathname)
        );
        const source = candidates.find(url => Object.hasOwn(IMPACT_DOT_BUILDS, url.pathname)) ??
            (candidates.length === 1 ? candidates[0] : null);
        if (!source) {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', () => {
                    impactDotRuntimeRequested = false;
                    if (settings.aimPreview || hasPlayerTrajectories()) loadImpactDotRuntime();
                }, { once: true });
                return;
            }
            console.warn('[SpeedBall HUD] Could not find the game bundle for Aim Preview.');
            return;
        }

        try {
            const game = await import(source.href);
            const { camera, ball, hit, step, stepSeconds, scaleMuzzle, isMuzzleOffAim, chop } =
                resolveImpactDotExports(game, source.pathname);
            const cameraPrototype = camera?.prototype;
            const nativeAimRay = cameraPrototype?.aimRay;
            if (typeof nativeAimRay !== 'function' || typeof step !== 'function' ||
                !Number.isFinite(ball?.ballSpeed) || ball.ballSpeed <= 0 ||
                !Number.isFinite(ball?.maxBallLife) || ball.maxBallLife <= 0 ||
                !Number.isFinite(stepSeconds) || stepSeconds <= 0 ||
                !Number.isInteger(hit?.SOLID) || !Number.isInteger(hit?.GROUND) ||
                typeof scaleMuzzle !== 'function' || typeof isMuzzleOffAim !== 'function') {
                const missing = Object.entries({ camera, ball, hit, step, stepSeconds, scaleMuzzle, isMuzzleOffAim })
                    .filter(([, value]) => value === undefined).map(([key]) => key);
                throw new Error(missing.length ? 'Missing projectile exports: ' + missing.join(', ') : 'Unexpected projectile exports');
            }

            cameraPrototype.aimRay = function (field, targets, targetCount) {
                const result = Reflect.apply(nativeAimRay, this, arguments);
                if ((settings.aimPreview || hasPlayerTrajectories()) &&
                    this.cam?.isPerspectiveCamera && typeof field?.segHit === 'function') {
                    const aim = impactAimByCamera.get(this.cam);
                    if (aim) {
                        aim.field = field;
                        aim.targets = targets;
                        aim.targetCount = targetCount;
                    } else {
                        impactAimByCamera.set(this.cam, { field, targets, targetCount });
                    }
                }
                return result;
            };
            impactDotRuntime = {
                ball, hit, step, stepSeconds, scaleMuzzle, isMuzzleOffAim, chopSpeed: chop?.speed ?? 1
            };
        } catch (error) {
            console.warn('[SpeedBall HUD] Could not initialize Aim Preview for ' + source.pathname, error);
        }
    }

    function isPreviewCoordinatesVisible(x, y, z, eye, field, tolerance = 0) {
        const cover = field.segHit(eye[12], eye[13], eye[14], x, y, z);
        return !cover || (1 - cover.t) * Math.hypot(x - eye[12], y - eye[13], z - eye[14]) <= tolerance;
    }

    function createTrajectoryPreview(runtime, usesPlayerCollision) {
        const capacity = Math.ceil(runtime.ball.maxBallLife / runtime.stepSeconds / 2) + 4;
        const preview = {
            field: null, modifiers: null, time: -Infinity, previewReadyStance: false, valid: false,
            length: 0, lastVisible: -1, playerImpact: false,
            points: new Float64Array(capacity * 3),
            visibility: new Uint8Array(capacity),
            muzzle: { x: 0, y: 0, z: 0 },
            ball: {
                id: 0, life: 0, alive: true, bounces: 0,
                x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, px: 0, py: 0, pz: 0
            },
            impact: { kind: 0, bounced: false, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, target: -1, sphere: -1, bunker: -1 },
            collision: null, targets: null, targetCount: 0, eye: null
        };
        if (usesPlayerCollision) preview.collision = makeVisiblePlayerCollision(preview);
        return preview;
    }

    function makeVisiblePlayerCollision(preview) {
        return (_ball, ax, ay, az, bx, by, bz, hit) => {
            const { targets, targetCount, eye, field } = preview;
            const dx = bx - ax, dy = by - ay, dz = bz - az;
            const lengthSquared = dx * dx + dy * dy + dz * dz;
            if (lengthSquared <= 0) return false;

            let first = 1;
            for (let target = 0; target < targetCount; target++) {
                const spheres = targets[target];
                if (!spheres) continue;
                for (let offset = 0; offset + 3 < spheres.length; offset += 4) {
                    const x = ax - spheres[offset], y = ay - spheres[offset + 1], z = az - spheres[offset + 2];
                    const radius = spheres[offset + 3];
                    if (!(radius > 0 && radius < 2)) continue;

                    const along = x * dx + y * dy + z * dz;
                    const outside = x * x + y * y + z * z - radius * radius;
                    const discriminant = along * along - lengthSquared * outside;
                    if (discriminant < 0 || (outside > 0 && along >= 0)) continue;
                    const t = Math.max(0, (-along - Math.sqrt(discriminant)) / lengthSquared);
                    if (!(t < first)) continue;
                    if (!isPreviewCoordinatesVisible(ax + dx * t, ay + dy * t, az + dz * t, eye, field)) continue;

                    first = t;
                    hit.t = t;
                    hit.target = target;
                    hit.sphere = offset / 4;
                }
            }
            return first < 1;
        };
    }

    function predictImpact(local, camera, aim, modifiers, runtime, preview) {
        const { field, targets, targetCount } = aim;
        const pose = local.impactPose;
        const state = local.impactState;
        if (!pose?.muzzle || !pose.gunDir || !pose.head || !state || state.frozen || state.bnc) return false;

        // The native pose keeps a separate aimed muzzle before applying the sprint carry pose.
        const previewReadyStance = local.previewReadyStance;
        const muzzle = previewReadyStance ? (pose.aimedMuzzle ?? pose.muzzle) : pose.muzzle;
        const origin = runtime.scaleMuzzle(field, state.x, state.z, muzzle, preview.muzzle);
        const pocket = pose.pocket;
        if (pocket && field.segHit(pocket.x, pocket.y, pocket.z, muzzle.x, muzzle.y, muzzle.z)) return false;

        const useMuzzleDirection = !previewReadyStance && (state.carry > 0.35 || runtime.isMuzzleOffAim(state, field, pose));
        const pitchCosine = Math.cos(state.aimPitch);
        const directionX = useMuzzleDirection ? pose.gunDir.x : Math.sin(state.aimYaw) * pitchCosine;
        const directionY = useMuzzleDirection ? pose.gunDir.y : Math.sin(state.aimPitch);
        const directionZ = useMuzzleDirection ? pose.gunDir.z : Math.cos(state.aimYaw) * pitchCosine;
        const firstShotMultiplier = state.pullGap + runtime.stepSeconds >= 0.6 ? modifiers.first : 1;
        const speed = runtime.ball.ballSpeed * modifiers.speed * firstShotMultiplier *
            (state.chop > 0 ? runtime.chopSpeed : 1);
        const vx = directionX * speed + (previewReadyStance ? 0 : state.vx);
        const vy = directionY * speed;
        const vz = directionZ * speed + (previewReadyStance ? 0 : state.vz);

        // Use only the current aim candidates supplied by the game for the preview.
        const eye = camera.matrixWorld.elements;
        preview.targets = targets;
        preview.targetCount = Number.isInteger(runtime.hit.PLAYER) && targets && Number.isInteger(targetCount)
            ? Math.min(targetCount, targets.length) : 0;
        preview.eye = eye;
        const collision = preview.targetCount > 0 ? preview.collision : null;
        return simulateTrajectory(preview, origin, vx, vy, vz, eye, field, runtime, collision);
    }

    function appendTrajectoryPoint(preview, x, y, z) {
        const offset = preview.length++ * 3;
        preview.points[offset] = x;
        preview.points[offset + 1] = y;
        preview.points[offset + 2] = z;
    }

    function simulateTrajectory(preview, origin, vx, vy, vz, eye, field, runtime, playerCollision = null) {
        if (!Number.isFinite(origin.x + origin.y + origin.z + vx + vy + vz)) return false;
        const { ball, impact } = preview;
        ball.id = 0;
        ball.life = 0;
        ball.alive = true;
        ball.bounces = 0;
        ball.x = ball.px = origin.x;
        ball.y = ball.py = origin.y;
        ball.z = ball.pz = origin.z;
        ball.vx = vx;
        ball.vy = vy;
        ball.vz = vz;
        impact.kind = 0;
        impact.bounced = false;
        impact.x = impact.y = impact.z = 0;
        impact.nx = impact.nz = 0;
        impact.ny = 1;
        impact.target = impact.sphere = impact.bunker = -1;

        preview.length = 0;
        preview.lastVisible = -1;
        preview.playerImpact = false;
        const maxSteps = Math.ceil(runtime.ball.maxBallLife / runtime.stepSeconds);
        const capacity = Math.ceil(maxSteps / 2) + 4;
        if (preview.visibility.length < capacity) {
            preview.points = new Float64Array(capacity * 3);
            preview.visibility = new Uint8Array(capacity);
        }
        const { points, visibility } = preview;
        appendTrajectoryPoint(preview, origin.x, origin.y, origin.z);

        let impactIndex = -1;
        let endVisible = false;
        for (let tick = 0; tick < maxSteps; tick++) {
            // Retain the final flight segment even when its start falls between display samples.
            const x = ball.x, y = ball.y, z = ball.z;
            const stopped = runtime.step(ball, field, runtime.stepSeconds, playerCollision, impact);
            if (stopped && impact.kind !== runtime.hit.GONE) {
                const playerHit = playerCollision && impact.kind === runtime.hit.PLAYER;
                const surfaceHit = impact.kind === runtime.hit.SOLID || impact.kind === runtime.hit.GROUND;
                if (playerHit || surfaceHit) {
                    const offset = (preview.length - 1) * 3;
                    if (points[offset] !== x || points[offset + 1] !== y || points[offset + 2] !== z) {
                        appendTrajectoryPoint(preview, x, y, z);
                    }
                    impactIndex = preview.length;
                    appendTrajectoryPoint(preview, impact.x, impact.y, impact.z);
                    endVisible = isPreviewCoordinatesVisible(impact.x, impact.y, impact.z, eye, field, playerHit ? 0 : 0.07);
                    preview.playerImpact = Boolean(playerHit && endVisible);
                }
                break;
            }

            if (tick % 2 === 0 || stopped || tick === maxSteps - 1) {
                appendTrajectoryPoint(preview, ball.x, ball.y, ball.z);
            }
            if (stopped) break;
        }

        let lastVisible = -1;
        for (let index = 0; index < preview.length; index++) {
            const offset = index * 3;
            const visible = index === impactIndex ? endVisible :
                isPreviewCoordinatesVisible(points[offset], points[offset + 1], points[offset + 2], eye, field);
            visibility[index] = visible ? 1 : 0;
            if (visible) lastVisible = index;
        }
        if (lastVisible >= 0 && lastVisible < preview.length - 1) {
            const offset = lastVisible * 3;
            let vx = points[offset], vy = points[offset + 1], vz = points[offset + 2];
            let hx = points[offset + 3], hy = points[offset + 4], hz = points[offset + 5];
            for (let step = 0; step < 7; step++) {
                const x = (vx + hx) / 2, y = (vy + hy) / 2, z = (vz + hz) / 2;
                if (isPreviewCoordinatesVisible(x, y, z, eye, field)) {
                    vx = x; vy = y; vz = z;
                } else {
                    hx = x; hy = y; hz = z;
                }
            }
            points[offset + 3] = vx;
            points[offset + 4] = vy;
            points[offset + 5] = vz;
            visibility[++lastVisible] = 1;
        }
        preview.lastVisible = lastVisible;
        return true;
    }

    function projectTrajectoryPoint(points, offset, camera, screen) {
        screen.set(points[offset], points[offset + 1], points[offset + 2]).project(camera);
        return Number.isFinite(screen.x) && Number.isFinite(screen.y) && Math.abs(screen.z) <= 1;
    }

    function drawTrajectoryDepthBoundary(context, points, start, end, camera, screen, viewWidth, viewHeight) {
        const view = camera.matrixWorldInverse.elements;
        const startX = points[start], startY = points[start + 1], startZ = points[start + 2];
        const endX = points[end], endY = points[end + 1], endZ = points[end + 2];
        const startDepth = -(view[2] * startX + view[6] * startY + view[10] * startZ + view[14]);
        const endDepth = -(view[2] * endX + view[6] * endY + view[10] * endZ + view[14]);
        const limit = endDepth < camera.near ? camera.near : camera.far;
        const t = (limit - startDepth) / (endDepth - startDepth);
        if (!(t > 0 && t <= 1)) return;

        screen.set(startX + (endX - startX) * t, startY + (endY - startY) * t,
            startZ + (endZ - startZ) * t).project(camera);
        if (Number.isFinite(screen.x) && Number.isFinite(screen.y)) {
            context.lineTo((screen.x + 1) * viewWidth / 2, (1 - screen.y) * viewHeight / 2);
        }
    }

    function drawTrajectoryArc(context, preview, camera, screen, viewWidth, viewHeight) {
        const { points, visibility, length } = preview;
        context.save();
        context.lineCap = 'round';
        context.lineJoin = 'round';
        context.beginPath();
        let previous = -1;
        for (let index = 0; index < length; index++) {
            const offset = index * 3;
            const visible = visibility[index];
            if (!visible || !projectTrajectoryPoint(points, offset, camera, screen)) {
                if (visible && previous >= 0) {
                    drawTrajectoryDepthBoundary(context, points, previous, offset, camera, screen, viewWidth, viewHeight);
                }
                previous = -1;
                continue;
            }

            const x = (screen.x + 1) * viewWidth / 2;
            const y = (1 - screen.y) * viewHeight / 2;
            if (previous >= 0) context.lineTo(x, y);
            else context.moveTo(x, y);
            previous = offset;
        }

        strokeTrajectoryPath(context);
        context.restore();
    }

    function strokeTrajectoryPath(context) {
        context.strokeStyle = '#171717';
        context.lineWidth = settings.trajectoryArcWidth + 1.5;
        context.stroke();
        context.strokeStyle = settings.trajectoryArcColor;
        context.lineWidth = settings.trajectoryArcWidth;
        context.stroke();
    }

    function drawTrajectoryEndpoint(context, x, y, impactRadius) {
        if (settings.trajectoryEndCrosshair) drawTrajectoryEndCrosshair(context, x, y, impactRadius);
        if (!impactRadius) return;

        context.save();
        context.beginPath();
        context.arc(x, y, impactRadius, 0, Math.PI * 2);
        context.fillStyle = settings.impactDotColor;
        context.strokeStyle = '#171717';
        context.lineWidth = 2;
        context.stroke();
        context.fill();
        context.restore();
    }

    function drawTrajectoryEndCrosshair(context, x, y, impactRadius) {
        const gap = impactRadius ? impactRadius + 2 : 2;
        const reach = Math.max(settings.trajectoryEndCrosshairSize / 2, gap + 2);

        context.save();
        context.lineCap = 'butt';
        context.beginPath();
        context.moveTo(x - reach, y);
        context.lineTo(x - gap, y);
        context.moveTo(x + gap, y);
        context.lineTo(x + reach, y);
        context.moveTo(x, y - reach);
        context.lineTo(x, y - gap);
        context.moveTo(x, y + gap);
        context.lineTo(x, y + reach);
        context.strokeStyle = '#171717';
        context.lineWidth = 3.5;
        context.stroke();
        context.strokeStyle = settings.trajectoryArcColor;
        context.lineWidth = 1.5;
        context.stroke();
        context.restore();
    }

    const remotePreviewMuzzle = { x: 0, y: 0, z: 0 };

    function drawOtherPlayerTrajectory(record, camera, screen, field, now) {
        const pose = record.impactPose;
        const state = record.impactState;
        const character = record.character;
        if (character.visible === false || character.root?.visible === false || !pose?.muzzle || !pose.gunDir || !state) return;

        const runtime = impactDotRuntime;
        const eye = camera.matrixWorld.elements;
        const origin = Number.isFinite(state.x) && Number.isFinite(state.z)
            ? runtime.scaleMuzzle(field, state.x, state.z, pose.muzzle, remotePreviewMuzzle)
            : pose.muzzle;
        if (!Number.isFinite(origin.x + origin.y + origin.z) ||
            !isPreviewCoordinatesVisible(origin.x, origin.y, origin.z, eye, field)) {
            if (record.trajectoryPreview) record.trajectoryPreview.field = null;
            return;
        }

        const preview = record.trajectoryPreview ??= createTrajectoryPreview(runtime, false);
        if (preview.field !== field || now - preview.time >= 1000 / 30) {
            const direction = pose.gunDir;
            const length = Math.hypot(direction.x, direction.y, direction.z);
            if (!(length > 0 && Number.isFinite(length))) return;

            // Use the rendered marker direction and stock speed for other players.
            const speed = runtime.ball.ballSpeed / length;
            const vx = direction.x * speed + (Number.isFinite(state.vx) ? state.vx : 0);
            const vy = direction.y * speed;
            const vz = direction.z * speed + (Number.isFinite(state.vz) ? state.vz : 0);
            preview.field = field;
            preview.time = now;
            preview.valid = simulateTrajectory(preview, origin, vx, vy, vz, eye, field, runtime);
        }

        if (preview.valid) drawTrajectoryArc(overlayContext, preview, camera, screen, width, height);
    }

    function drawImpactPreview(entry, local, camera, now) {
        const aim = impactAimByCamera.get(camera);
        const modifiers = matchTelemetry.getWeaponModifiers(local.slot);
        if (!local.alive || !impactDotRuntime || !aim || !modifiers) {
            if (entry.impactPreview) entry.impactPreview.field = null;
            return;
        }

        // Sample the trajectory at up to 30 Hz, then project it with the current camera every frame.
        const preview = entry.impactPreview ??= createTrajectoryPreview(impactDotRuntime, true);
        if (preview.field !== aim.field || preview.modifiers !== modifiers ||
            preview.previewReadyStance !== local.previewReadyStance ||
            now - preview.time >= 1000 / 30) {
            preview.field = aim.field;
            preview.modifiers = modifiers;
            preview.previewReadyStance = local.previewReadyStance;
            preview.time = now;
            preview.valid = predictImpact(local, camera, aim, modifiers, impactDotRuntime, preview);
            preview.targets = null;
            preview.eye = null;
        }
        if (!preview.valid) return;

        const screen = entry.trajectoryScreen ??= camera.position.clone();
        drawTrajectoryArc(overlayContext, preview, camera, screen, width, height);
        const lastVisible = preview.lastVisible;
        if ((!preview.playerImpact && !settings.trajectoryEndCrosshair) || lastVisible < 0 ||
            !projectTrajectoryPoint(preview.points, lastVisible * 3, camera, screen) ||
            Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1) return;

        const x = (screen.x + 1) * width / 2;
        const y = (1 - screen.y) * height / 2;
        const impactRadius = preview.playerImpact ? settings.impactDotSize / 2 : 0;
        drawTrajectoryEndpoint(overlayContext, x, y, impactRadius);
    }

    function drawPlayerOverlay(entry, renderer, camera) {
        if (panicModeActive) {
            hidePlayerOverlay();
            return;
        }

        const now = performance.now();
        const local = entry.local;
        const counterEnabled = settings.enemyCounter || settings.teamCounter;
        const playerTrajectoriesEnabled = hasPlayerTrajectories();
        const overlayEnabled = settings.enemyBoxes || settings.enemyNames ||
            settings.teamBoxes || settings.teamNames || counterEnabled || settings.aimPreview || playerTrajectoriesEnabled;

        if (
            !overlayEnabled ||
            !local ||
            local.character.disposed ||
            now - local.time > PLAYER_RECORD_EXPIRY_MS ||
            !camera.isPerspectiveCamera ||
            document.hidden
        ) {
            if (activeOverlayScene === entry || !overlayEnabled) hidePlayerOverlay();
            return;
        }

        if (!prepareOverlayCanvas(renderer.domElement)) return;

        activeOverlayScene = entry;
        lastOverlayDrawTime = now;
        if (overlayExpiryTimer === null) overlayExpiryTimer = setTimeout(expireOverlay, PLAYER_RECORD_EXPIRY_MS);
        overlayContext.clearRect(0, 0, width, height);

        const localIsBlue = Number(local.character.team) === 1;
        const trajectoryField = playerTrajectoriesEnabled && impactDotRuntime
            ? impactAimByCamera.get(camera)?.field
            : null;
        const trajectoryScreen = trajectoryField ? (entry.trajectoryScreen ??= camera.position.clone()) : null;

        for (let index = 0; index < entry.players.length; index++) {
            const record = entry.players[index];
            const player = record.character;

            if (player.disposed || now - record.time > PLAYER_RECORD_EXPIRY_MS) {
                removeOverlayPlayer(entry, record);
                index--;
                continue;
            }

            if (!record.alive) continue;

            const playerIsBlue = Number(player.team) === 1;
            const isTeammate = playerIsBlue === localIsBlue;

            if (player.isLocal || !record.spheres) continue;

            const showTrajectory = isTeammate ? settings.teamTrajectories : settings.enemyTrajectories;
            if (trajectoryField && showTrajectory) drawOtherPlayerTrajectory(record, camera, trajectoryScreen, trajectoryField, now);

            const showBox = isTeammate ? settings.teamBoxes : settings.enemyBoxes;
            const showName = isTeammate ? settings.teamNames : settings.enemyNames;
            if (!showBox && !showName) continue;
            const isBot = showName && matchTelemetry.isBot(record.slot);
            const name = showName && (isBot ? '"BOT"' : jerseyNamesByCanvas.get(player.rigged?.atlas?.image));
            if (!showBox && !name) continue;
            if (!projectPlayerBounds(record.spheres, camera)) continue;

            if (showBox) drawPlayerBox(getTeamOverlayColor(playerIsBlue));
            if (name) drawPlayerName(record, name, isBot);
        }

        if (settings.aimPreview) {
            try {
                drawImpactPreview(entry, local, camera, now);
            } catch (error) {
                entry.impactPreview = null;
                impactDotRuntime = null;
                console.warn('[SpeedBall HUD] Could not draw the impact preview.', error);
            }
        } else if (entry.impactPreview) {
            entry.impactPreview.field = null;
        }

        if (overlayCanvas.style.visibility !== 'visible') overlayCanvas.style.visibility = 'visible';

        if (counterEnabled) {
            drawRemainingCounter(overlayContext, width, height, countRemainingPlayers(entry, localIsBlue), localIsBlue);
        }
    }

    function drawRemainingCounter(context, width, height, remaining, localIsBlue) {
        const showTeam = settings.teamCounter;
        const showEnemies = settings.enemyCounter;
        if (!showTeam && !showEnemies) return;

        const fontSize = Math.min(24, Math.max(14, Math.round(height * 0.025)));
        const top = Math.round(height * settings.position / 100);
        const gap = showTeam && showEnemies ? fontSize : 0;

        if (remaining.fontSize !== fontSize) {
            remaining.fontSize = fontSize;
            remaining.font = `bold ${fontSize}px system-ui, sans-serif`;
            remaining.measuredTeamText = '';
            remaining.measuredEnemyText = '';
        }
        if (remaining.fontRevision !== overlayFontRevision) {
            remaining.fontRevision = overlayFontRevision;
            remaining.measuredTeamText = '';
            remaining.measuredEnemyText = '';
        }
        context.font = remaining.font;
        if (showTeam && remaining.measuredTeamText !== remaining.teamText) {
            remaining.measuredTeamText = remaining.teamText;
            remaining.teamWidth = context.measureText(remaining.teamText).width;
        }
        if (showEnemies && remaining.measuredEnemyText !== remaining.enemyText) {
            remaining.measuredEnemyText = remaining.enemyText;
            remaining.enemyWidth = context.measureText(remaining.enemyText).width;
        }

        const teamWidth = showTeam ? remaining.teamWidth : 0;
        const enemyWidth = showEnemies ? remaining.enemyWidth : 0;
        const totalWidth = teamWidth + enemyWidth + gap;
        const scale = Math.min(1, width * 0.95 / totalWidth);
        const left = (width - totalWidth * scale) / 2;
        context.textAlign = 'left';
        context.textBaseline = 'top';
        context.lineWidth = 4;
        context.lineJoin = 'round';
        context.strokeStyle = '#000000';

        if (showTeam) {
            context.fillStyle = getTeamOverlayColor(localIsBlue);
            context.strokeText(remaining.teamText, left, top, teamWidth * scale);
            context.fillText(remaining.teamText, left, top, teamWidth * scale);
        }
        if (showEnemies) {
            const enemyLeft = left + (teamWidth + gap) * scale;
            context.fillStyle = getTeamOverlayColor(!localIsBlue);
            context.strokeText(remaining.enemyText, enemyLeft, top, enemyWidth * scale);
            context.fillText(remaining.enemyText, enemyLeft, top, enemyWidth * scale);
        }
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) hidePlayerOverlay();
        else invalidateOverlayGeometry();
    });

    document.addEventListener('fullscreenchange', () => {
        invalidateOverlayGeometry();
        hidePlayerOverlay();
    });
})();