(() => {
    'use strict';

    const PLAYER_RECORD_EXPIRY_MS = 250;
    const PLAYER_FREE_STANCE = 0;
    const PLAYER_OUT_STANCE = 6;
    const BOUNCE_STATUS = { NONE: 0, METER: 1, CHECK: 2 };
    const MAX_OVERLAY_PIXEL_RATIO = 2;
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
        botNameColor: '#ff69b4',
        playerNameColor: '#ffffff',

        // Chams
        modelTint: false,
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
                    cursor: grab;
                    touch-action: none;
                    user-select: none;
                }
                #menu-button:active { cursor: grabbing }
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
                #hud-workspace.has-player-preview { grid-template-columns: minmax(0, 1fr) minmax(225px, .96fr); }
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
                #player-preview {
                    min-width: 0;
                    margin-top: 39px;
                    background: #171210;
                }
                #player-preview .card-title { margin-bottom: 0; }
                #player-preview-canvas {
                    display: block;
                    width: 100%;
                    height: clamp(270px, 44dvh, 440px);
                    background: radial-gradient(ellipse at 50% 82%, #39271f, #1c1513 53%, #171210 79%);
                }
                .preview-controls {
                    display: flex;
                    flex-wrap: wrap;
                    justify-content: center;
                    gap: 6px;
                    margin: 0 -13px;
                    padding: 9px 8px 6px;
                    border-top: 1px solid #3d2b23;
                }
                .preview-controls button {
                    padding: 5px 11px;
                    border: 1px solid var(--theme-edge);
                    border-radius: 6px;
                    background: #2c201a;
                    color: var(--theme-muted);
                    font-size: 12px;
                }
                .preview-controls button[aria-pressed="true"] {
                    background: #4b3020;
                    border-color: #bd8242;
                    color: var(--theme-ink);
                }
                #preview-bot { margin-left: 4px; }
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
                    #hud-workspace.has-player-preview { grid-template-columns: minmax(0, 1fr); }
                    #player-preview { margin-top: 0; }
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

                <div id="hud-workspace">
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
                                <span id="botNameColor-label">Bot Name Color</span>
                                <input type="color" name="botNameColor" aria-labelledby="botNameColor-label">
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
                                <span id="modelTint-label">Enable Chams</span>
                                <input type="checkbox" name="modelTint" aria-labelledby="modelTint-label">
                            </div>
                            <div class="setting-row">
                                <span id="selfChams-label">Self Chams</span>
                                <input type="checkbox" name="selfChams" aria-labelledby="selfChams-label">
                            </div>
                            <div class="setting-row">
                                <span id="redModelColor-label">Red Model Color</span>
                                <input type="color" name="redModelColor" aria-labelledby="redModelColor-label">
                            </div>
                            <div class="setting-row">
                                <span id="blueModelColor-label">Blue Model Color</span>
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

                    <aside id="player-preview" class="option-card" aria-labelledby="player-preview-label" hidden>
                        <h3 class="card-title" id="player-preview-label">Player Preview</h3>
                        <canvas id="player-preview-canvas" aria-label="Sample paintball player with the selected overlay settings"></canvas>
                        <div class="preview-controls" role="group" aria-label="Preview player">
                            <button type="button" data-preview-player="enemy" aria-pressed="true">Enemy</button>
                            <button type="button" data-preview-player="team" aria-pressed="false">Team</button>
                            <button type="button" data-preview-player="self" aria-pressed="false" hidden>Self</button>
                            <button type="button" id="preview-bot" aria-pressed="false">Bot</button>
                        </div>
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
        const playerPreview = createHudPlayerPreview(root, panel);
        const capturedMouseButtons = new Set();
        const capturedKeys = new Set();

        let bindingHotkey = null;
        let pendingModifier = null;
        let focusedBeforeMenu = null;
        let pointerBeforeMenu = null;
        let gamePauseWasOpen = false;
        let hudPointerReleasePending = false;
        let gamePointerStateNeedsSync = false;
        let drag = null;
        let suppressClick = false;
        let nativeStatsClickTarget = null;
        let compactPosition = null;
        let expandedPosition = null;

        function place(right, top) {
            const rect = host.getBoundingClientRect();
            const viewport = document.documentElement;
            const maxRight = Math.max(0, viewport.clientWidth - rect.width);
            const maxTop = Math.max(0, viewport.clientHeight - rect.height);

            host.style.right = Math.min(maxRight, Math.max(0, right)) + 'px';
            host.style.top = Math.min(maxTop, Math.max(0, top)) + 'px';
        }

        function keepOnScreen() {
            place(parseFloat(host.style.right), parseFloat(host.style.top));
        }

        button.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0) return;

            suppressClick = false;
            drag = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                right: parseFloat(host.style.right),
                top: parseFloat(host.style.top)
            };

            button.setPointerCapture(event.pointerId);
        });

        button.addEventListener('pointermove', event => {
            if (!drag || event.pointerId !== drag.id) return;

            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;

            if (!suppressClick && Math.hypot(dx, dy) < 5) return;

            suppressClick = true;
            place(drag.right - dx, drag.top + dy);
        });

        button.addEventListener('lostpointercapture', event => {
            if (drag && event.pointerId === drag.id) drag = null;
        });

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
            const position = { right: parseFloat(host.style.right), top: parseFloat(host.style.top) };
            if (open) compactPosition = position;
            else expandedPosition = position;

            panel.hidden = !open;
            backdrop.hidden = !open;
            host.classList.toggle('hud-open', open);
            button.setAttribute('aria-expanded', String(open));
            const viewport = document.documentElement;
            const rect = host.getBoundingClientRect();
            const center = { right: (viewport.clientWidth - rect.width) / 2, top: (viewport.clientHeight - rect.height) / 2 };
            const nextPosition = open ? (expandedPosition ?? center) : (compactPosition ?? position);
            place(nextPosition.right, nextPosition.top);
            playerPreview.draw();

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

        button.addEventListener('click', event => {
            if (!suppressClick || event.detail === 0) toggle();
            suppressClick = false;
        });

        function selectTab(selectedTab) {
            for (const tab of tabs) {
                const selected = tab === selectedTab;
                tab.setAttribute('aria-selected', String(selected));
                tab.tabIndex = selected ? 0 : -1;
                root.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
            }

            panel.scrollTop = 0;
            playerPreview.selectTab(selectedTab.id);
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
                if (['modelTint', 'selfChams', 'redModelColor', 'blueModelColor', 'modelTintTransparency'].includes(key)) {
                    refreshChamColors();
                }
                playerPreview.draw();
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
            playerPreview.draw();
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

    function createHudPlayerPreview(root, panel) {
        const workspace = root.getElementById('hud-workspace');
        const preview = root.getElementById('player-preview');
        const canvas = root.getElementById('player-preview-canvas');
        const context = canvas.getContext('2d');
        const sampleButtons = [...preview.querySelectorAll('[data-preview-player]')];
        const botButton = root.getElementById('preview-bot');
        const image = new Image();
        let sample = 'enemy';
        let showBot = false;

        function draw() {
            if (panel.hidden || preview.hidden || !context || !image.naturalWidth) return;

            const { clientWidth: panelWidth, clientHeight: panelHeight } = canvas;
            if (!panelWidth || !panelHeight) return;

            const scale = Math.min(MAX_OVERLAY_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1));
            const pixelWidth = Math.round(panelWidth * scale);
            const pixelHeight = Math.round(panelHeight * scale);
            if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
            if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
            context.setTransform(scale, 0, 0, scale, 0, 0);
            context.clearRect(0, 0, panelWidth, panelHeight);

            const isLocal = sample === 'self';
            const isEnemy = sample === 'enemy';
            const team = activeOverlayScene?.local?.character.team;
            const localIsBlue = team == null || Number(team) === 1;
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

            const tint = getChamTintStrength(isLocal);
            if (tint > 0) {
                context.save();
                context.globalCompositeOperation = 'source-atop';
                context.globalAlpha = tint;
                context.fillStyle = isBlue ? settings.blueModelColor : settings.redModelColor;
                context.fillRect(x, y, bodyWidth, bodyHeight);
                context.restore();
            }

            if (showBox) strokePlayerBox(context, x - 5, y - 4, bodyWidth + 10, bodyHeight + 8, getTeamOverlayColor(isBlue));
            if (showName) {
                const name = showBot ? 'BOT' : 'PLAYER';
                context.font = `bold ${settings.nameSize}px system-ui, sans-serif`;
                context.textAlign = 'center';
                context.textBaseline = 'bottom';
                context.lineJoin = 'round';
                context.lineWidth = 3;
                context.strokeStyle = '#000000';
                context.fillStyle = showBot ? settings.botNameColor : settings.playerNameColor;
                context.strokeText(name, panelWidth / 2, y - 8, panelWidth - 16);
                context.fillText(name, panelWidth / 2, y - 8, panelWidth - 16);
            }
        }

        function syncSample() {
            for (const button of sampleButtons) {
                button.setAttribute('aria-pressed', String(sample === button.dataset.previewPlayer));
            }
            botButton.setAttribute('aria-pressed', String(showBot));
            draw();
        }

        for (const button of sampleButtons) {
            button.addEventListener('click', () => {
                sample = button.dataset.previewPlayer;
                syncSample();
            });
        }
        botButton.addEventListener('click', () => {
            showBot = !showBot;
            syncSample();
        });
        image.addEventListener('load', draw, { once: true });
        image.src = 'data:image/webp;base64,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';
        new ResizeObserver(draw).observe(canvas);

        return {
            draw,
            selectTab(tabId) {
                const isEsp = tabId === 'boxes-tab';
                const isChams = tabId === 'chams-tab';
                preview.hidden = !isEsp && !isChams;
                workspace.classList.toggle('has-player-preview', !preview.hidden);
                sampleButtons.find(button => button.dataset.previewPlayer === 'self').hidden = !isChams;
                botButton.hidden = !isEsp;
                if (isEsp && sample === 'self') sample = 'team';
                syncSample();
            }
        };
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

    function getChamTintStrength(isLocal) {
        return !panicModeActive && settings.modelTint && (!isLocal || settings.selfChams)
            ? (100 - settings.modelTintTransparency) / 100
            : 0;
    }

    function refreshChamColors() {
        for (const tint of chamUniformsByMaterial.values()) {
            tint.strength.value = getChamTintStrength(tint.isLocal);
            tint.color.value.set(tint.isBlue ? settings.blueModelColor : settings.redModelColor);
        }
    }

    function attachChamShader(material, isBlue, isLocal) {
        if (!material?.color?.isColor) return;

        const current = chamUniformsByMaterial.get(material);
        if (current) {
            if (current.isBlue !== isBlue || current.isLocal !== isLocal) {
                current.isBlue = isBlue;
                current.isLocal = isLocal;
                current.color.value.set(isBlue ? settings.blueModelColor : settings.redModelColor);
                current.strength.value = getChamTintStrength(isLocal);
            }
            return;
        }

        const tint = {
            isBlue,
            isLocal,
            color: { value: material.color.clone().set(isBlue ? settings.blueModelColor : settings.redModelColor) },
            strength: { value: getChamTintStrength(isLocal) }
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

    function getChamGearMaterial(original, isBlue, isLocal) {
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

        const variantKey = `${isBlue}:${isLocal}`;
        let material = variants.get(variantKey);
        if (!material) {
            material = original.clone();
            material.onBeforeCompile = original.onBeforeCompile.bind(original);
            material.customProgramCacheKey = original.customProgramCacheKey.bind(original);
            attachChamShader(material, isBlue, isLocal);
            chamGearSourceByVariant.set(material, original);
            variants.set(variantKey, material);
        }
        return material;
    }

    function attachPlayerChamTint(character) {
        if (!settings.modelTint && chamUniformsByMaterial.size === 0) return;

        const isBlue = Number(character.team) === 1;
        const isLocal = Boolean(character.isLocal);
        const tintPlayer = !panicModeActive && settings.modelTint && (!isLocal || settings.selfChams);
        if (tintPlayer) {
            attachChamShader(character.rigged?.body?.material, isBlue, isLocal);
            attachChamShader(character.bodyMat, isBlue, isLocal);
            attachChamShader(character.headband?.material, isBlue, isLocal);
        }

        for (const mesh of character.meshes ?? []) {
            const current = mesh.material;
            const original = chamGearSourceByVariant.get(current) ?? current;
            if (!tintPlayer) {
                if (original !== current) mesh.material = original;
                continue;
            }

            // Keep local gear independent of teammates' shared materials.
            if (original === character.bodyMat || !original?.userData?.cel ||
                !original.color?.isColor || original.userData.shadowOnly || original.userData.hullScale) continue;

            const material = getChamGearMaterial(original, isBlue, isLocal);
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

        attachPlayerChamTint(character);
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
        overlayContext.fillStyle = isBot ? settings.botNameColor : settings.playerNameColor;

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

        overlayContext.strokeStyle = '#171717';
        overlayContext.lineWidth = settings.trajectoryArcWidth + 1.5;
        overlayContext.stroke();
        overlayContext.strokeStyle = settings.trajectoryArcColor;
        overlayContext.lineWidth = settings.trajectoryArcWidth;
        overlayContext.stroke();
        overlayContext.restore();
    }

    function drawTrajectoryEndCrosshair(x, y, impactRadius) {
        const gap = impactRadius ? impactRadius + 2 : 2;
        const reach = Math.max(settings.trajectoryEndCrosshairSize / 2, gap + 2);

        overlayContext.save();
        overlayContext.lineCap = 'butt';
        overlayContext.beginPath();
        overlayContext.moveTo(x - reach, y);
        overlayContext.lineTo(x - gap, y);
        overlayContext.moveTo(x + gap, y);
        overlayContext.lineTo(x + reach, y);
        overlayContext.moveTo(x, y - reach);
        overlayContext.lineTo(x, y - gap);
        overlayContext.moveTo(x, y + gap);
        overlayContext.lineTo(x, y + reach);
        overlayContext.strokeStyle = '#171717';
        overlayContext.lineWidth = 3.5;
        overlayContext.stroke();
        overlayContext.strokeStyle = settings.trajectoryArcColor;
        overlayContext.lineWidth = 1.5;
        overlayContext.stroke();
        overlayContext.restore();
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
        if (settings.trajectoryEndCrosshair) drawTrajectoryEndCrosshair(x, y, impactRadius);
        if (!result.playerImpact) return;

        overlayContext.save();
        overlayContext.beginPath();
        overlayContext.arc(x, y, impactRadius, 0, Math.PI * 2);
        overlayContext.fillStyle = settings.impactDotColor;
        overlayContext.strokeStyle = '#171717';
        overlayContext.lineWidth = 2;
        overlayContext.stroke();
        overlayContext.fill();
        overlayContext.restore();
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
            const botName = showName ? matchTelemetry.getBotName(record.slot) : null;
            const name = showName && (botName || jerseyNamesByCanvas.get(player.rigged?.atlas?.image));

            if (!showBox && !name) continue;
            if (!projectPlayerBounds(record.spheres, camera)) continue;

            if (showBox) drawPlayerBox(getTeamOverlayColor(playerIsBlue));
            if (name) drawPlayerName(name, botName !== null);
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

        if (!counterEnabled) return;

        const labels = [];
        const remaining = countRemainingPlayers(entry, localIsBlue);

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

        const fontSize = Math.min(24, Math.max(14, Math.round(height * 0.025)));
        const top = Math.round(height * settings.position / 100);
        const gap = fontSize;

        overlayContext.font = `bold ${fontSize}px system-ui, sans-serif`;
        overlayContext.textAlign = 'left';
        overlayContext.textBaseline = 'top';
        overlayContext.lineWidth = 4;
        overlayContext.lineJoin = 'round';
        overlayContext.strokeStyle = '#000000';

        const labelWidths = labels.map(({ text }) => overlayContext.measureText(text).width);
        const totalWidth = labelWidths.reduce((sum, value) => sum + value, 0) +
            gap * (labels.length - 1);
        const scale = Math.min(1, width * 0.95 / totalWidth);
        let left = (width - totalWidth * scale) / 2;

        for (const [index, { text, color }] of labels.entries()) {
            const labelWidth = labelWidths[index] * scale;
            overlayContext.fillStyle = color;
            overlayContext.strokeText(text, left, top, labelWidth);
            overlayContext.fillText(text, left, top, labelWidth);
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