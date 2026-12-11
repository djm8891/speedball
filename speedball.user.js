(() => {
    'use strict';

    const PLAYER_RECORD_EXPIRY_MS = 250;
    const PLAYER_FREE_STANCE = 0;
    const PLAYER_OUT_STANCE = 6;
    const BOUNCE_STATUS = { NONE: 0, METER: 1, CHECK: 2 };
    const MAX_OVERLAY_PIXEL_RATIO = 2;
    const BOT_COLOR = '#ff69b4';
    const MIN_VERTICAL_FOV = 35;
    const MAX_VERTICAL_FOV = 110;
    const HUD_SETTINGS_STORAGE_KEY = 'speedball.overlay.settings.v1';
    const jerseyNamesByCanvas = new WeakMap();
    const chamUniformsByMaterial = new Map();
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
        const context = CanvasRenderingContext2D.prototype;
        const fillText = context.fillText;

        context.fillText = function (text, x, y, maxWidth) {
            const result = Reflect.apply(fillText, this, arguments);
            const canvas = this.canvas;

            if (
                maxWidth !== 320 ||
                x !== 0 || y !== 0 ||
                this.textBaseline !== 'middle' ||
                typeof text !== 'string' || text.length > 20 ||
                canvas.isConnected || canvas.height === 0 ||
                Math.abs(canvas.width - canvas.height * 2) > 1
            ) {
                return result;
            }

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
                #reset-config {
                    padding: 7px 10px;
                    color: var(--theme-ink);
                    border-color: var(--theme-edge);
                    background: #33211c;
                }
                #reset-config:hover { border-color: var(--theme-red); background: #4a2520; }
                #config-status { color: var(--theme-muted); }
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
                            <div class="hotkey-row">
                                <span id="hotkey-label">Menu Hotkey</span>
                                <button type="button" id="bind-hotkey" aria-pressed="false"
                                    aria-labelledby="hotkey-label bind-hotkey">Ctrl+F8</button>
                            </div>
                            <div class="hotkey-row">
                                <span id="panic-hotkey-label">Panic Mode</span>
                                <button type="button" id="bind-panic-hotkey" aria-pressed="false"
                                    aria-labelledby="panic-hotkey-label bind-panic-hotkey">Ctrl+F10</button>
                            </div>
                            <div id="hotkey-status" role="status"></div>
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
                    <aside id="counter-preview" class="option-card hud-preview" aria-labelledby="counter-preview-label" hidden>
                        <h3 class="card-title" id="counter-preview-label">Counter Preview</h3>
                        <canvas id="counter-preview-canvas" class="preview-canvas" aria-label="Sample remaining-player counters with the selected labels, colors, and position"></canvas>
                    </aside>
                    <aside id="camera-preview" class="option-card hud-preview" aria-labelledby="camera-preview-label" hidden>
                        <h3 class="card-title" id="camera-preview-label">Camera Preview</h3>
                        <canvas id="camera-preview-canvas" class="preview-canvas" aria-label="Sample field seen at the selected vertical field of view"></canvas>
                    </aside>
                </div>
            </section>
        `;

        const panel = root.getElementById('panel');
        const button = root.getElementById('menu-button');
        const tabList = root.querySelector('[role="tablist"]');
        const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'));
        const controls = root.querySelectorAll('input, select');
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
        const panes = Object.fromEntries(['aim', 'player', 'counter', 'camera'].map(key => {
            const canvas = root.getElementById(`${key}-preview-canvas`);
            return [key, { element: root.getElementById(`${key}-preview`), canvas, context: canvas.getContext('2d') }];
        }));
        const image = new Image();
        const fieldImage = new Image();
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

            drawHudPreviewField(context, panelWidth, panelHeight, fieldImage, activePane === 'camera');
            if (activePane === 'aim') drawHudAimPreview(context, panelWidth, panelHeight, image);
            if (activePane === 'counter') drawRemainingCounter(context, panelWidth, panelHeight, { team: 3, enemies: 2 }, localTeamIsBlue());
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

        image.addEventListener('load', draw, { once: true });
        image.src = 'data:image/webp;base64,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';
        fieldImage.addEventListener('load', draw, { once: true });
        fieldImage.src = 'data:image/webp;base64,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';
        const resizeObserver = new ResizeObserver(draw);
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
                    'aim-tab': 'aim', 'boxes-tab': 'player', 'chams-tab': 'player', 'counter-tab': 'counter', 'camera-tab': 'camera'
                };
                activePane = tabPreviews[tabId] ?? null;
                for (const [key, { element }] of Object.entries(panes)) element.hidden = key !== activePane;
                workspace.classList.toggle('has-preview', activePane !== null);
                if (tabId === 'boxes-tab' && sample === 'self') sample = 'team';
                draw();
            }
        };
    }

    function drawHudPreviewField(context, width, height, image, useCameraFov) {
        if (!image.naturalWidth) return;

        let zoom = 1;
        if (useCameraFov) {
            const nativeFov = activeOverlayScene?.nativeFov ?? activeOverlayScene?.camera?.fov ?? HUD_DEFAULTS.fov;
            const fov = settings.fovOverride ? settings.fov : nativeFov;
            const angle = Math.min(MAX_VERTICAL_FOV, Math.max(MIN_VERTICAL_FOV, fov));
            zoom = Math.tan(MAX_VERTICAL_FOV * Math.PI / 360) / Math.tan(angle * Math.PI / 360);
        }

        const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * zoom;
        const imageWidth = image.naturalWidth * scale;
        const imageHeight = image.naturalHeight * scale;
        context.drawImage(image, (width - imageWidth) / 2, (height - imageHeight) / 2, imageWidth, imageHeight);
    }

    function drawHudAimPreview(context, width, height, image) {
        // These example paths let the controls be previewed outside of a match.
        const paths = [
            { enabled: settings.enemyTrajectories, label: 'Enemy', start: 0.40, rise: 0.07, end: [0.67, 0.45] },
            { enabled: settings.teamTrajectories, label: 'Team', start: 0.55, rise: 0.25, end: [0.73, 0.57] },
            { enabled: settings.aimPreview, label: '', start: 0.73, rise: 0.39, end: [0.84, 0.69] }
        ];
        const targetX = width * 0.84;
        const targetY = height * 0.69;
        const hasTarget = settings.aimPreview && image.naturalWidth > 0;
        if (hasTarget) {
            const bodyHeight = Math.min(85, height * 0.24);
            const bodyWidth = bodyHeight * image.naturalWidth / image.naturalHeight;
            context.drawImage(image, targetX - bodyWidth / 2, targetY - bodyHeight * 0.28, bodyWidth, bodyHeight);
        }

        context.save();
        context.lineCap = 'round';
        for (const { enabled, label, start, rise, end } of paths) {
            if (!enabled) continue;
            const startX = width * 0.08;
            const startY = height * start;
            context.beginPath();
            context.moveTo(startX, startY);
            context.quadraticCurveTo(width * 0.50, height * rise, width * end[0], height * end[1]);
            strokeTrajectoryPath(context);
            if (label) {
                context.font = '600 11px system-ui, sans-serif';
                context.textAlign = 'left';
                context.textBaseline = 'top';
                context.fillStyle = '#fff8ec';
                context.fillText(label, startX, startY + 6);
            }
        }
        context.restore();

        if (settings.aimPreview) {
            drawTrajectoryEndpoint(context, targetX, targetY, hasTarget ? settings.impactDotSize / 2 : 0);
        }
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
        const botNames = new Map();
        const state = {
            get value() { return board?.isConnected ? ping : null; },
            get counterMatch() { return board?.isConnected ? counterMatch : null; },
            getBotName(slot) { return board?.isConnected ? botNames.get(slot) ?? null : null; },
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
            botNames.clear();
            counterMatch.slots.clear();

            for (const player of roster) {
                if (!Number.isInteger(player?.slot) || player.slot < 0) continue;
                counterMatch.slots.add(player.slot);
                if (player.bot === true) {
                    botNames.set(player.slot, typeof player.name === 'string' ? player.name.trim().toUpperCase() : '');
                }
            }
        }

        function publish(value) {
            if (ping === value) return;

            ping = value;
            state.onUpdate?.(value);
        }

        // The game parses its match messages before it renders the scoreboard.
        // Observe those parsed values without depending on the match transport.
        JSON.parse = new Proxy(JSON.parse, {
            apply(target, thisArg, args) {
                const message = Reflect.apply(target, thisArg, args);

                if (message?.t === 'welcome' && message.matchId != null &&
                    Number.isInteger(message.slot) && Array.isArray(message.roster)) {
                    const currentBoard = document.querySelector('.gm .gm-board');

                    if (currentBoard && (board !== currentBoard ||
                        matchId !== message.matchId || localSlot !== message.slot)) {
                        board = currentBoard;
                        matchId = message.matchId;
                        localSlot = message.slot;
                        counterMatch = { slots: new Set() };
                        publish(null);
                    }

                    if (currentBoard) {
                        readRoster(message.roster);
                        readWeaponModifiers(message.mods);
                    }
                } else if (board?.isConnected && localSlot >= 0 &&
                    (message?.t === 'mods' || (message?.t === 'build' && message.mods))) {
                    readWeaponModifiers(message.mods);
                } else if (board?.isConnected && message?.t === 'roster' && Array.isArray(message.roster)) {
                    readRoster(message.roster);
                } else if (board?.isConnected && localSlot >= 0 &&
                    message?.t === 'stats' && Array.isArray(message.rows)) {
                    const row = message.rows.find(entry => entry?.slot === localSlot);

                    if (row) {
                        const ms = row.ms;
                        publish(Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null);
                    }
                }

                return message;
            }
        });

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
        let activatedNet = null;
        let nextNetAttempt = 0;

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
            const current = document.querySelector('.gm .gm-net');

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
            const nativeFps = document.querySelector('.gm .gm-fps:not([hidden])')?.textContent ?? '';
            const timing = nativeFps.match(/(\d+)\s+FPS\s*·\s*([\d.]+)\s*ms/i);
            const networkFps = net.match(/·\s*(\d+)\s+fps\s*$/i);
            const fps = Number(timing?.[1] ?? networkFps?.[1] ?? browserFps);
            const frameMs = timing ? Number(timing[2]) : 1000 / fps;
            const latency = net.match(/^ping\s+(\d+)\s*ms\s+jitter\s+([\d.]+)\s*ms/im);
            const offline = /^local\s*·/im.test(net);
            const hasNetworkSample = Boolean(latency && !offline && Number(latency[1]) > 0);
            const boardPing = document.querySelector(
                '.gm-board:not([hidden]) .row.me[data-slot] .stat.ping'
            )?.textContent.trim();

            setReading(fpsOutput, fps > 0 ? String(Math.round(fps)) : '—');
            setReading(frameOutput, fps > 0 && Number.isFinite(frameMs) ? `${frameMs.toFixed(1)} ms` : '—');
            updatePing(matchTelemetry.value ?? (/^\d+$/.test(boardPing ?? '') ? Number(boardPing) : null));
            setReading(jitterOutput, hasNetworkSample ? `${latency[2]} ms` : '—');
        }

        function sample(now) {
            if (sampleStart === null || now - sampleStart > 2000) {
                sampleStart = now;
                frames = 0;
            } else {
                frames++;
                const elapsed = now - sampleStart;

                if (elapsed >= 600) {
                    updateReadings(frames * 1000 / elapsed, now);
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
                animation = null;
                sampleStart = null;
                frames = 0;
                releaseNetStats();
                netPanel = null;
                nextNetAttempt = 0;

                for (const output of [fpsOutput, pingOutput, frameOutput, jitterOutput]) {
                    setReading(output, '—');
                }
            }
        };
    }

    function getChamTintStrength(group) {
        return !panicModeActive && settings[`${group}Chams`]
            ? (100 - settings.modelTintTransparency) / 100
            : 0;
    }

    function getChamColor(isBlue, isBot = false) {
        return isBot ? BOT_COLOR : (isBlue ? settings.blueModelColor : settings.redModelColor);
    }

    function refreshChamColors() {
        for (const tint of chamUniformsByMaterial.values()) {
            tint.strength.value = getChamTintStrength(tint.group);
            tint.color.value.set(getChamColor(tint.isBlue, tint.isBot));
        }
    }

    function attachChamShader(material, isBlue, group, isBot) {
        if (!material?.color?.isColor) return;

        const current = chamUniformsByMaterial.get(material);
        if (current) {
            if (current.isBlue !== isBlue || current.group !== group || current.isBot !== isBot) {
                current.isBlue = isBlue;
                current.group = group;
                current.isBot = isBot;
                current.color.value.set(getChamColor(isBlue, isBot));
                current.strength.value = getChamTintStrength(group);
            }
            return;
        }

        const tint = {
            isBlue,
            group,
            isBot,
            color: { value: material.color.clone().set(getChamColor(isBlue, isBot)) },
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
        material.addEventListener('dispose', () => chamUniformsByMaterial.delete(material));
        chamUniformsByMaterial.set(material, tint);
        material.needsUpdate = true;
    }

    function getChamGearMaterial(original, isBlue, group, isBot) {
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

        const variantKey = `${isBlue}:${group}:${isBot}`;
        let material = variants.get(variantKey);
        if (!material) {
            material = original.clone();
            material.onBeforeCompile = original.onBeforeCompile.bind(original);
            material.customProgramCacheKey = original.customProgramCacheKey.bind(original);
            attachChamShader(material, isBlue, group, isBot);
            chamGearSourceByVariant.set(material, original);
            variants.set(variantKey, material);
        }
        return material;
    }

    function attachPlayerChamTint(character, slot, localTeam) {
        if (!(settings.enemyChams || settings.teamChams || settings.selfChams) && chamUniformsByMaterial.size === 0) return;
        if (!character.isLocal && localTeam == null) return;

        const isBlue = Number(character.team) === 1;
        const isTeammate = isBlue === (Number(localTeam) === 1);
        const group = character.isLocal ? 'self' : (isTeammate ? 'team' : 'enemy');
        const isBot = matchTelemetry.getBotName(slot) !== null;
        const tintPlayer = getChamTintStrength(group) > 0;
        for (const material of [character.rigged?.body?.material, character.bodyMat, character.headband?.material]) {
            if (tintPlayer || chamUniformsByMaterial.has(material)) attachChamShader(material, isBlue, group, isBot);
        }

        for (const mesh of character.meshes ?? []) {
            const current = mesh.material;
            const original = chamGearSourceByVariant.get(current) ?? current;
            if (!tintPlayer) {
                if (original !== current) mesh.material = original;
                continue;
            }

            // Keep gear variants independent when players and bots share the source material.
            if (original === character.bodyMat || !original?.userData?.cel ||
                !original.color?.isColor || original.userData.shadowOnly || original.userData.hullScale) continue;

            const material = getChamGearMaterial(original, isBlue, group, isBot);
            if (material !== current) mesh.material = material;
        }
    }

    const PLAYER_MODEL_NAME_PATTERN = /^character-(red|blue)-/;
    const overlayStateByScene = new WeakMap();
    const hookedPlayerPrototypes = new WeakSet();
    const overlayRecordsByPlayer = new WeakMap();

    let overlayCanvas, overlayContext, gameCanvas, activeOverlayScene;
    let lastOverlayDrawTime = -Infinity;
    let width = 0, height = 0, pixelRatio = 1;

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
                players: new Set(),
                counterPlayers: new Map(),
                counterMatch: null,
                local: null,
                nativeFov: null,
                appliedFov: null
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
                time: 0
            };

            overlayRecordsByPlayer.set(character, record);
        } else if (record.entry !== entry) {
            record.entry.players.delete(record);
            if (record.entry.local === record) record.entry.local = null;
            record.entry = entry;
        }

        entry.players.add(record);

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

        attachPlayerChamTint(character, record.slot, entry.local?.character.team);
    }

    function updateCounterPlayer(entry, state, isBlueTeam) {
        const counterMatch = matchTelemetry.counterMatch;
        if (entry.counterMatch !== counterMatch) {
            entry.counterPlayers.clear();
            entry.counterMatch = counterMatch;
        }

        const slot = state.id;
        if (!Number.isInteger(slot) || slot < 0) return;

        const bouncePending = state.bnc === BOUNCE_STATUS.METER || state.bnc === BOUNCE_STATUS.CHECK;
        if (state.alive === 1 || state.alive === true || bouncePending) {
            entry.counterPlayers.set(slot, isBlueTeam);
        } else if ((state.alive === 0 || state.alive === false) &&
            state.st === PLAYER_OUT_STANCE && state.bnc === BOUNCE_STATUS.NONE) {
            entry.counterPlayers.delete(slot);
        }
    }

    function countRemainingPlayers(entry, localIsBlue) {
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
        return { team, enemies };
    }

    function hidePlayerOverlay() {
        if (overlayCanvas && overlayCanvas.style.visibility !== 'hidden') {
            overlayCanvas.style.visibility = 'hidden';
        }
    }

    function prepareOverlayCanvas(canvas) {
        if (!canvas?.isConnected || !document.body) {
            hidePlayerOverlay();
            return false;
        }

        const fullscreen = document.fullscreenElement;

        if (
            fullscreen &&
            (fullscreen === canvas || !fullscreen.contains(canvas))
        ) {
            hidePlayerOverlay();
            return false;
        }

        const parent = fullscreen || document.body;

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
                return false;
            }
        }

        if (overlayCanvas.parentNode !== parent) {
            parent.appendChild(overlayCanvas);
        }

        const rect = canvas.getBoundingClientRect();

        if (!(rect.width > 0 && rect.height > 0)) {
            hidePlayerOverlay();
            return false;
        }

        const dpr = Math.min(MAX_OVERLAY_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1));
        const pw = Math.max(1, Math.round(rect.width * dpr));
        const ph = Math.max(1, Math.round(rect.height * dpr));

        const resized = overlayCanvas.width !== pw || overlayCanvas.height !== ph;
        const scaleChanged = resized || width !== rect.width || height !== rect.height;
        if (overlayCanvas.width !== pw) overlayCanvas.width = pw;
        if (overlayCanvas.height !== ph) overlayCanvas.height = ph;

        if (
            gameCanvas !== canvas ||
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

        gameCanvas = canvas;
        width = rect.width;
        height = rect.height;
        pixelRatio = dpr;

        if (scaleChanged) overlayContext.setTransform(pw / width, 0, 0, ph / height, 0, 0);
        return true;
    }

    const PLAYER_BODY_SPHERE_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 14, 15];
    const box = new Float64Array(4);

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
                context.fillStyle = color + '38';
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

    function drawPlayerName(name, isBot) {
        const fontSize = settings.nameSize;
        const padding = 4;
        if (width <= padding * 2 || height < fontSize + padding * 2) return;

        overlayContext.save();
        overlayContext.font = `bold ${fontSize}px system-ui, "Noto Sans CJK SC", "Noto Sans CJK JP", "Microsoft YaHei", "Yu Gothic", sans-serif`;
        overlayContext.textAlign = 'center';
        overlayContext.textBaseline = 'top';
        overlayContext.lineJoin = 'round';
        overlayContext.lineWidth = 3;
        overlayContext.strokeStyle = '#000000';
        overlayContext.fillStyle = isBot ? BOT_COLOR : settings.playerNameColor;

        const maxWidth = Math.min(fontSize * 16, width - padding * 2);
        const halfWidth = Math.min(overlayContext.measureText(name).width, maxWidth) / 2;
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
                    impactAimByCamera.set(this.cam, { field, targets, targetCount });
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

    function isPreviewPointVisible(point, eye, field, tolerance = 0.07) {
        const cover = field.segHit(eye[12], eye[13], eye[14], point.x, point.y, point.z);
        return !cover || (1 - cover.t) * Math.hypot(point.x - eye[12], point.y - eye[13], point.z - eye[14]) <= tolerance;
    }

    function makeVisiblePlayerCollision(targets, count, eye, field) {
        const point = {};
        return (_ball, ax, ay, az, bx, by, bz, hit) => {
            const dx = bx - ax, dy = by - ay, dz = bz - az;
            const lengthSquared = dx * dx + dy * dy + dz * dz;
            if (lengthSquared <= 0) return false;

            let first = 1;
            for (let target = 0; target < count; target++) {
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

                    point.x = ax + dx * t;
                    point.y = ay + dy * t;
                    point.z = az + dz * t;
                    if (!isPreviewPointVisible(point, eye, field, 0)) continue;

                    first = t;
                    hit.t = t;
                    hit.target = target;
                    hit.sphere = offset / 4;
                }
            }
            return first < 1;
        };
    }

    function predictImpact(local, camera, aim, modifiers, runtime) {
        const { field, targets, targetCount } = aim;
        const pose = local.impactPose;
        const state = local.impactState;
        if (!pose?.muzzle || !pose.gunDir || !pose.head || !state || state.frozen || state.bnc) return null;

        // The native pose keeps a separate aimed muzzle before applying the sprint carry pose.
        const previewReadyStance = local.previewReadyStance;
        const muzzle = previewReadyStance ? (pose.aimedMuzzle ?? pose.muzzle) : pose.muzzle;
        const origin = runtime.scaleMuzzle(field, state.x, state.z, muzzle, {});
        const pocket = pose.pocket;
        if (pocket && field.segHit(pocket.x, pocket.y, pocket.z, muzzle.x, muzzle.y, muzzle.z)) return null;

        const useMuzzleDirection = !previewReadyStance && (state.carry > 0.35 || runtime.isMuzzleOffAim(state, field, pose));
        const pitchCosine = Math.cos(state.aimPitch);
        const direction = useMuzzleDirection ? pose.gunDir : {
            x: Math.sin(state.aimYaw) * pitchCosine,
            y: Math.sin(state.aimPitch),
            z: Math.cos(state.aimYaw) * pitchCosine
        };
        const firstShotMultiplier = state.pullGap + runtime.stepSeconds >= 0.6 ? modifiers.first : 1;
        const speed = runtime.ball.ballSpeed * modifiers.speed * firstShotMultiplier *
            (state.chop > 0 ? runtime.chopSpeed : 1);
        const velocity = {
            x: direction.x * speed + (previewReadyStance ? 0 : state.vx),
            y: direction.y * speed,
            z: direction.z * speed + (previewReadyStance ? 0 : state.vz)
        };

        // Use only the current aim candidates supplied by the game for the preview.
        const eye = camera.matrixWorld.elements;
        const playerCollision = Number.isInteger(runtime.hit.PLAYER) &&
            targets && Number.isInteger(targetCount) && targetCount > 0
            ? makeVisiblePlayerCollision(targets, Math.min(targetCount, targets.length), eye, field)
            : null;
        return simulateTrajectory(origin, velocity, eye, field, runtime, playerCollision);
    }

    function simulateTrajectory(origin, velocity, eye, field, runtime, playerCollision = null) {
        const preview = {
            id: 0, life: 0, alive: true, bounces: 0,
            x: origin.x, y: origin.y, z: origin.z,
            vx: velocity.x, vy: velocity.y, vz: velocity.z
        };
        if (!Number.isFinite(preview.x + preview.y + preview.z + preview.vx + preview.vy + preview.vz)) return null;

        const impact = {};
        const trajectory = [origin];
        const maxSteps = Math.ceil(runtime.ball.maxBallLife / runtime.stepSeconds);
        let endVisible = false;
        let playerImpact = null;
        for (let tick = 0; tick < maxSteps; tick++) {
            // Retain the final flight segment even when its start falls between display samples.
            const x = preview.x, y = preview.y, z = preview.z;
            const stopped = runtime.step(preview, field, runtime.stepSeconds, playerCollision, impact);
            if (stopped && impact.kind !== runtime.hit.GONE) {
                const playerHit = playerCollision && impact.kind === runtime.hit.PLAYER;
                const surfaceHit = impact.kind === runtime.hit.SOLID || impact.kind === runtime.hit.GROUND;
                if (playerHit || surfaceHit) {
                    const previous = trajectory[trajectory.length - 1];
                    if (previous.x !== x || previous.y !== y || previous.z !== z) trajectory.push({ x, y, z });
                    trajectory.push(impact);
                    endVisible = isPreviewPointVisible(impact, eye, field, playerHit ? 0 : 0.07);
                    if (playerHit && endVisible) playerImpact = impact;
                }
                break;
            }

            if (tick % 2 === 0 || stopped || tick === maxSteps - 1) {
                trajectory.push({ x: preview.x, y: preview.y, z: preview.z });
            }
            if (stopped) break;
        }

        const visibleTrajectory = trajectory.map(sample =>
            (sample === impact ? endVisible : isPreviewPointVisible(sample, eye, field, 0)) ? sample : null
        );
        const lastVisible = visibleTrajectory.findLastIndex(Boolean);
        if (lastVisible >= 0 && lastVisible < trajectory.length - 1) {
            let visible = trajectory[lastVisible];
            let hidden = trajectory[lastVisible + 1];
            for (let step = 0; step < 7; step++) {
                const middle = {
                    x: (visible.x + hidden.x) / 2,
                    y: (visible.y + hidden.y) / 2,
                    z: (visible.z + hidden.z) / 2
                };
                if (isPreviewPointVisible(middle, eye, field, 0)) visible = middle;
                else hidden = middle;
            }
            visibleTrajectory[lastVisible + 1] = visible;
        }
        return { playerImpact, trajectory: visibleTrajectory };
    }

    function projectImpactPreviewPoint(point, camera, screen) {
        screen.set(point.x, point.y, point.z).project(camera);
        return Number.isFinite(screen.x) && Number.isFinite(screen.y) && Math.abs(screen.z) <= 1;
    }

    function drawTrajectoryDepthBoundary(start, end, camera, screen) {
        const view = camera.matrixWorldInverse.elements;
        const startDepth = -(view[2] * start.x + view[6] * start.y + view[10] * start.z + view[14]);
        const endDepth = -(view[2] * end.x + view[6] * end.y + view[10] * end.z + view[14]);
        const limit = endDepth < camera.near ? camera.near : camera.far;
        const t = (limit - startDepth) / (endDepth - startDepth);
        if (!(t > 0 && t <= 1)) return;

        screen.set(start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t,
            start.z + (end.z - start.z) * t).project(camera);
        if (Number.isFinite(screen.x) && Number.isFinite(screen.y)) {
            overlayContext.lineTo((screen.x + 1) * width / 2, (1 - screen.y) * height / 2);
        }
    }

    function drawTrajectoryArc(trajectory, camera, screen) {
        overlayContext.save();
        overlayContext.lineCap = 'round';
        overlayContext.lineJoin = 'round';
        overlayContext.beginPath();
        let previous = null;
        for (const point of trajectory) {
            if (!point || !projectImpactPreviewPoint(point, camera, screen)) {
                if (point && previous) drawTrajectoryDepthBoundary(previous, point, camera, screen);
                previous = null;
                continue;
            }

            const x = (screen.x + 1) * width / 2;
            const y = (1 - screen.y) * height / 2;
            if (previous) overlayContext.lineTo(x, y);
            else overlayContext.moveTo(x, y);
            previous = point;
        }

        strokeTrajectoryPath(overlayContext);
        overlayContext.restore();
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

    function drawOtherPlayerTrajectory(record, camera, screen, field, now) {
        const pose = record.impactPose;
        const state = record.impactState;
        const character = record.character;
        if (character.visible === false || character.root?.visible === false || !pose?.muzzle || !pose.gunDir || !state) return;

        const runtime = impactDotRuntime;
        const eye = camera.matrixWorld.elements;
        const origin = Number.isFinite(state.x) && Number.isFinite(state.z)
            ? runtime.scaleMuzzle(field, state.x, state.z, pose.muzzle, {})
            : pose.muzzle;
        if (!Number.isFinite(origin.x + origin.y + origin.z) ||
            !isPreviewPointVisible(origin, eye, field, 0)) {
            record.trajectoryPreview = null;
            return;
        }

        const previous = record.trajectoryPreview;
        if (!previous || previous.field !== field || now - previous.time >= 1000 / 30) {
            const direction = pose.gunDir;
            const length = Math.hypot(direction.x, direction.y, direction.z);
            if (!(length > 0 && Number.isFinite(length))) return;

            // Use the rendered marker direction and stock speed for other players.
            const speed = runtime.ball.ballSpeed / length;
            const velocity = {
                x: direction.x * speed + (Number.isFinite(state.vx) ? state.vx : 0),
                y: direction.y * speed,
                z: direction.z * speed + (Number.isFinite(state.vz) ? state.vz : 0)
            };
            record.trajectoryPreview = { field, time: now, result: simulateTrajectory(origin, velocity, eye, field, runtime) };
        }

        const result = record.trajectoryPreview.result;
        if (result) drawTrajectoryArc(result.trajectory, camera, screen);
    }

    function drawImpactPreview(entry, local, camera, now) {
        const aim = impactAimByCamera.get(camera);
        const modifiers = matchTelemetry.getWeaponModifiers(local.slot);
        if (!local.alive || !impactDotRuntime || !aim || !modifiers) {
            entry.impactPreview = null;
            return;
        }

        // Sample the trajectory at up to 30 Hz, then project it with the current camera every frame.
        const previous = entry.impactPreview;
        if (!previous || previous.field !== aim.field || previous.modifiers !== modifiers ||
            previous.previewReadyStance !== local.previewReadyStance ||
            now - previous.time >= 1000 / 30) {
            entry.impactPreview = {
                field: aim.field,
                modifiers,
                previewReadyStance: local.previewReadyStance,
                time: now,
                result: predictImpact(local, camera, aim, modifiers, impactDotRuntime)
            };
        }
        const result = entry.impactPreview.result;
        if (!result) return;

        const screen = camera.position.clone();
        drawTrajectoryArc(result.trajectory, camera, screen);
        const endPoint = result.playerImpact ?? (settings.trajectoryEndCrosshair ? result.trajectory.findLast(Boolean) : null);
        if (!endPoint || !projectImpactPreviewPoint(endPoint, camera, screen) || Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1) return;

        const x = (screen.x + 1) * width / 2;
        const y = (1 - screen.y) * height / 2;
        const impactRadius = result.playerImpact ? settings.impactDotSize / 2 : 0;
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
        overlayContext.clearRect(0, 0, width, height);

        const localIsBlue = Number(local.character.team) === 1;
        const trajectoryField = playerTrajectoriesEnabled && impactDotRuntime
            ? impactAimByCamera.get(camera)?.field
            : null;
        const trajectoryScreen = trajectoryField ? camera.position.clone() : null;

        for (const record of entry.players) {
            const player = record.character;

            if (player.disposed || now - record.time > PLAYER_RECORD_EXPIRY_MS) {
                entry.players.delete(record);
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
            const botName = matchTelemetry.getBotName(record.slot);
            const isBot = botName !== null;
            const name = showName && (botName || jerseyNamesByCanvas.get(player.rigged?.atlas?.image));
            if (!showBox && !name) continue;
            if (!projectPlayerBounds(record.spheres, camera)) continue;

            if (showBox) drawPlayerBox(isBot ? BOT_COLOR : getTeamOverlayColor(playerIsBlue));
            if (name) drawPlayerName(name, isBot);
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
            entry.impactPreview = null;
        }

        if (overlayCanvas.style.visibility !== 'visible') overlayCanvas.style.visibility = 'visible';

        if (counterEnabled) {
            drawRemainingCounter(overlayContext, width, height, countRemainingPlayers(entry, localIsBlue), localIsBlue);
        }
    }

    function drawRemainingCounter(context, width, height, remaining, localIsBlue) {
        const labels = [];

        if (settings.teamCounter) {
            labels.push({
                text: `Team remaining: ${remaining.team}`,
                color: getTeamOverlayColor(localIsBlue)
            });
        }

        if (settings.enemyCounter) {
            labels.push({
                text: `Enemies remaining: ${remaining.enemies}`,
                color: getTeamOverlayColor(!localIsBlue)
            });
        }

        if (!labels.length) return;

        const fontSize = Math.min(24, Math.max(14, Math.round(height * 0.025)));
        const top = Math.round(height * settings.position / 100);
        const gap = fontSize;

        context.font = `bold ${fontSize}px system-ui, sans-serif`;
        context.textAlign = 'left';
        context.textBaseline = 'top';
        context.lineWidth = 4;
        context.lineJoin = 'round';
        context.strokeStyle = '#000000';

        const labelWidths = labels.map(({ text }) => context.measureText(text).width);
        const totalWidth = labelWidths.reduce((sum, value) => sum + value, 0) +
            gap * (labels.length - 1);
        const scale = Math.min(1, width * 0.95 / totalWidth);
        let left = (width - totalWidth * scale) / 2;

        for (const [index, { text, color }] of labels.entries()) {
            const labelWidth = labelWidths[index] * scale;
            context.fillStyle = color;
            context.strokeText(text, left, top, labelWidth);
            context.fillText(text, left, top, labelWidth);
            left += labelWidth + gap * scale;
        }
    }

    setInterval(() => {
        if (performance.now() - lastOverlayDrawTime > PLAYER_RECORD_EXPIRY_MS) hidePlayerOverlay();
    }, PLAYER_RECORD_EXPIRY_MS);

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) hidePlayerOverlay();
    });

    document.addEventListener('fullscreenchange', hidePlayerOverlay);
})();