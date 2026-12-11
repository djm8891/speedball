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
    let captureHudPreviewFrame = null;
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
                <img class="hud-logo" src="data:image/webp;base64,UklGRo4YAABXRUJQVlA4WAoAAAAwAAAAfwAAfwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZBTFBICgMAAAGgRGvbIUl6/z8jo6Kybdu2bWts23ZjNTZWNlc1K9vaeWWtsnfjyXeQEfl/f3zfaBURE4D/f6bWuXOr1pEnJNaRo83jDYb5JrzdrrQZbzNrVg6PterbPGZWuCStVlxeZxY1IFt6ZgdzO85d08sB1xRaoZyf/ANbP30si6vmL2eMhyq2nZGqlTHamlIzGO/jOp3KmJ1GFzLq4Qqdyrg/69Sa7zJ28ykXnbR5VM2VYxGjX1GobcSBdRa9a7qPrytL+GxOZfr3DDgjOpbTAW4OQ+91IsmIlm4vSX3EsRSsO4kn2cpoqvytQMqWqPSacJeTWbFztGIwR/KIQp5qDwx1Ckm6Iofq9UIo/vXYAo6KB/JNWOBUzdIwE5pdlUfNO4V5rBnTZt1Uy8Iwt97sddV8kEoeH/yLp+oI2qUARwPoo9rHYYYUYWdgp2onhJlaiB5UfUCYOcV+vlm3agTaI+xUQ24NNMSQaqAudnyCwIkdXULBjGsQ/D0rEH6dEYlAzYbOkDQhhegP+jUSyK7R7tftkPba/Qj5m5TjK93FBmhHTpCCfnz/K7Lx2KxwE/XLbaShYAbZFmqpHUwC4RM73gvVzQ6mgbDHjttDwQ5moXrZ0TcUDjRjVDA8bMWEcLBitIAzop8AvA2dJeBM8CJw3+m3BcLuFfUqUsAS5V6H/Hzl2sVqVH4/SK+i8tdAegmV3wnpUdR+s1RG9c+Vaui3R2gi9b9cxtG6iRbslHnBgtNFKrTwYJF5JqwTeduEiSI0sbN5TsKZUIdkxYQNIqkJNfOcSMWC9yDqLOgnAwtg3UlST+rnpaardyCkvXpODE8otwryE3T7FDHqlkQxQbOpiFOxpxBpTa1vEe0crVw8OEUnj5jP1ChB3CvUaTjEnirzMMo46ltFZqCkPW9o4YhjS5OhvK7aecyS7duXTOyaegBtHaVYBVVHfRbdXe3Qdnhce7tB4y73RnN5DVpn29+P4NPtKVTPDhQ6oh0G+q4bXgjy8faeFdjp0sHT1x14+s7LL79855mHbp41InP4nzVWUDggjhMAAFBEAJ0BKoAAgAA+ZSaORaQiIRn9nyhABkS2AGagOUPr5fzJ6z/gf7b+v+BzNJ3U53/9N6j/0B7A/6sfrN61/qi/aX1AfsF+vnvc+h7/P+oL/X/9B1iXoN+Wp+4Pwd/17/cfuN7Uv/x9gD0AP/pxHn87/DP9QP1V9dv7v+N/7O+rfi49p+4HrrYx+t/+q7rf7v5o/vJ/A95fw6/y/UI/HP5t/jvSJeb9DPnvQI9tvrH+x/N//E/J7My8Ff6X3AvzF8rnwMKAH6F9Cr/r/zn+k/cb26fS3/p/x3wE/zH+z/8f+8+13///dF+3H//92r9qGVWnKfvQJiJHlw2yWhPQ4V6cdpR2VEfFVuL8ouRdpK8NRkdrqlLEfWTgCRmAlmBAdP/fkVf2zTMI3Tn5nC8NjeCkx9bWjLBAW15VLOsd7IACk4cz1i3L/4lf8NIp/gmhts7L0PwRGmlVL7DTTeee60/UUlQXOuNf9lJQwJIa8xtUD5PdOiY4GQbIt+uhzqCOlrpKPEiRS+6lL410eRYDf+FeUg5Nd48RA+DJPinz7tMhaA83YCRJwORmr/0Uh64WZFk+CRFgF7fSnULO0Z/f5OVv5ZFxKwCDM6mOPJbSR836aPRiw9+DVJrEdyERF/x0SCwTk3GFGQ5VsK5BzX7DrXNLwMns6+9Kc6SsaJb2lJOwf/aJP8o6TBYsO7HT1wxm5bvkf+h579ci28KCN3PZ4MpKilwYltXUjBNBgAD+/gbQLms8o4QvaO19ADDaouhMfVJdyHuxss1TNrGUOCOqTZjtLzFrB4JNtV5DkOe2Fhks76qCS9+QWv2ftwDmb6oJQV9MGwBvelh02XRM/Iv+PryI/ZeePO/Nxl+lg+u8NnHaZjAeeel+9ZI/FWiR+W2LCZEI/8RYsf/7HVhIgAHmWaYaQzAg1KDWeP+f1urgSa8zMoryRjqPI6nNMh+X33hEbsI6FFYWBDa9eOltDVTL6/fHq/j5BMj/hCSQcRO18Ls9FDckSPDeGbrRFMLNdZnEHP4l9hJx5if5xExJZiDR+jpsG4zi5/lPVXLmZJZkOZVk8WJU9VDOlgztXrv+e6RfneSpm7gnnpB3DitnnkE+RWbblqC5pxNtHGPynWlnrkFoS4JiKRGEYztsAKsgpA3ItxPm0H0pQj/6nOYB+qmWkZ0nXm4ex+qRGUiW05+4TB+yUFav2DEN0zh8UR5SsU0dbMonHWLvh/kuTLUsR/GiDwn2/225o6tKnPmZajAU2dfASntbM3Sh1FmZ7qPsz+guFntlXBomk79/3W5kNzeBW0fyyqL88rRpQujEBejAAB/NymsduVJVZfLamfVNjf2BauyM1HNU4giRemtEL5NUlyG3nE9thf7ZEhoz+clLqkfLz30nYuMxYNn/iINBpdZtTz4fWXm9LdOodPT5I4qsnazI4dpeBBT1fMKn6lAP6Rt4bsnuTRVI2aC96to34V6CK/Sj5ICBnw1DUd6oH0+aDw0ja23L0ipOcj7wtciGwmxfbdqW/F+9tV3c9vtP2Heole3n+cMEYFC2MCqRmH2W+9Wdl3Bk/N96Mfzs4jIWmIm6YO9hjkaz6RdV77xo892r7v2d/VZ36VOztHe5fdL8jRpPFpL94uWnm+PqkxWW7GRC93N+nu8rv+DWMHvo7q8pY6RNv/6UHvXClL+h4tH4LrrauS7u9O9PD0DJcdeVfRVd+t7DtZbR4Z5knbtNWodP1ollYAccqbWZ1e+zcC8s+rmtCi0rYlmCYPlKFzzy1+AZn/mdYXC/xgpIRD18oxD5XIch9QZlzmRIp/Hdf9liqAfkKKnfKonlafyFd85CeSEKUV1f+OTTLli5xGGdeCk6sUse0NrHJjr7v0sgBHN+qn3VN2jw2vwZXrMY/Ls2DPAkArKyWqVQ9mmpXbgx+YfWRDZ46WuzCGedG/RLSq8Wn8Mdm0YhUQgkDkArAMOKWOJtzNqqcPk3I1MGzpT/AIt7mIxeykeCz3Tjsx7gvGsuyO6Wc+D5VYBTqe6kKj9eGri+SYvz+yPFfbqxnJjDYrVIIX47V2ooG4LKXt9iMK4ybmQwhJF2LpUX7VmkA86xha7Fk+RupYS5kRihe6W02koje6gGCWMJUL0OKSklR8cLLxrspzpkrqmbkv+JThGZ7DcICBzjEJfsGHwaoGcZ1JIlOTSg5ydH/K/ZUtBow5/vyx+ADzTGQ78sSSGqrDhwgT2BiXkBjpeSo0c/eHKKJTA8tnJoljvVY0U3qFsS+WdWoJIL7v9mXw3UnwXE5UkspfQwjdXYb/gjdgWLzUuuCIljlRDBIRk12bAeGYcQHi1s5WUhApExCiRMY6UT25p4tGQeAJ1qh6QPfWUiyGcZ64S+/+Nngv30gV+b+jAex7Pf3iAoBs/gn4fp+LGhLlyMQaWaVukJeCref4/5eBv9CxKc6iX0qioaaPkTtLejIubdXdv44w+u813T4ownTjoPJab7Zyqm1cOH1IQGcRjE2PWsCxdCULhKtjJWClpxstEirxF7V8UptL3iKPy7tjiWT0I0oJpljklvq/swRWPNS9iXRakACpWBWejNK6AleESqNhmDGsLJnKrgmAt5HQ0hYLXOvND/a8MJmROXrPMnOcyOloFVTP0IRSCw5e1eYU6PHQN2SCd0mZwyBAguHKtsTbKgymdaUZafc8tK+zSWKhp5OAFMgSIKyojJHK2JBmzjntPz99lT44rMhjD+oOWJ4dRX60SemL9aHCil7n+bgwqGFGrvle2Tfa/4pQx3cLdMtjLtEDu+IefJtmfcegEtVnwKTRYUxNH65W5THiXw8v8kkhrWf9iZuutM+MKe/aXWohrEvl+wixT1ZsziohpBpUM6eieCIp8PgO6V7K9fmZlCmYyinkgcrkxYQPpSj+S8apVb/iihEzBkaSUGs6k8OG6dhOx+C9p+lyWH7XXBWOQ4wnPJmQ1V33jcI+bUpXxatRp8asdZZtVNuEUQP99nTXqojkgNg1aISIccjsaKbSZ3EcI/Pxv3lvbgSJ+We8DOfH8/3K1gZjfpIC9+WP067KLjHLdb/3JWd1tyYMRp7cvny6TYHVhxFvHEVB7cN57J1kjdM5MztBkd2Uya1nzSMd0/iqZ318aqY4sNpEEBDTdumZjmffEhQ2npQLEG/ehIrp/h1kZx5E1l5PP3ABOp53QU0gOjVP29NP6+cZ/X/XHwg3M1cgTc+PUdRV8wPnk/hlriGvmQFyKC3ziLF25ubtKTwohHfgxzqJmK58si4ivVzjU5SFEGf5iK1vshbfDiqqRap8k3QCAdoLU+EPHVDWzfB3hob52hwH9yo1H062K0VK1PyMH3481fUDT/Id0zwb4pOcEQi/LNWCg/X1ONoMCgdTLifuZO1EehLlwlG+AEM/sG9/dYF60Nuwb2itlKmSmYN56t7jVeNmn9O0HSoYtJ+4PkjdMG9AVutEl8zAx+0aeONPor5JSfekzs0Ixp/APZZmiPkcgqjhkLW9XDDcBf/WBAu8KoJgv59uxJSGSY7xmuXQz7i1EjVyu0c6MIC4iflrSlruvDBZCVKpKfVicfSjI1ENNQJq73BMmB6xOfXaDC5N5bePfaP1iihiNYKsiA7DOdg5nA9MOOGWCcyaKTJ/PnxlPIulfNiuzJ8dV++NvDrtwSj2Q51umgUj1o/ypvb0U22f018jgoMkLAFu0h01BjgUjGy0rkZVx7rAm4O8mu2SsC0dCT/R9vJYCLcQw2aUNXJiFygyzlcHduZSE+AlaDnFUwUj+wB7ajjl+l64o+NPMgH4tsXG42jW0GqYz0x+wm8IC2iIwtFy8g/aF8vw5fU5/wfa6ZTw8/pRSMKRH5cR1ZTsuhcbnCjPnG4N834cP3V4wtk8FtOlkpJWNIQLxev4A5aKISc10gOCST/iac1Lr3x+ezBLGIf4HiTCsosmnTcliQI2jqTWGVIWvSpO239VyTklnnb9Iubbe/usmMMIKxwlSnH3B+Oj+mkWT0M4t+UWnvHetnkVn0mLC8Vdqi/E/BZQ/14WFynm//RJPJ1XHL1NBtnJ33zwFHxALUIIfhhlT5ge+elTLwOeGZJACcxiasdO8AdYv97DMoRhl4o8+SlG0Ho2ORfAzF3zNg/7BWMstR/VMlhpS9Z789Yb9v6eWYvx+uyiPVXSYnlhOFPkp3moGJibXdu/28MfcFFo15eDI4xomtvz0+DPxBpKueki9N+6ALPowGyLJ6sA9Elv91BkF+d/V26eax5KGLKBDfQJwCgQhxin/NuVt135ui/XP4O5NbRRMphAdM1Ab80Yxz21FXR1wrA9i6ApoMRkkMTLiR8BBBBKWQWSs+9E9fSXwaCr9Monuzzrg/LnUTf02ti6IhS12a/rfRCsrLL2ToJAh3eeEGOfRv6M8fCtdbcsuIyQBarEZr/jZ//yXDwdvPkNEgZDmvCXQdeeiBjsDlqjfugVI8PDhUBsB2J6u2YyX/qt5pVLjcK8dd26bnmfZ+/Z4HhOOFbreoJSwWepNbYsl6nK+aqpBgi+4m7Qkq0ygxraLei910JrciaHyQhgq58d7OhLwpB7299PTz0KsfKI1qx82e2YYo2koWFLyrFWfIsMMUM1569xzfvgzzxg1dowo5NXIHz3fBjD48Mxpc/nOEBpSHLEv9mnKTZXTEAsmvj33z3DSfhtnBQwnqWls6e2omcd/23xcG87/Tml0nPS5SXPPbm52VB6+q/6vsgle241vh/NIGF2WrntotpnYci6az/ybUmdqqeaAMuhvxmW91/TxdZ9A5kde725XH07TTbFMHhUJ5/DNOWhn+dHXYXer48DRzy/L9+INS+6qPrIq0Es0597BqLSBRja3/kZSyu8CVnWgyQflT1UcfK2aTpwFutS212QBFEU+hI0yrqFbNoPf/aOkgeVGl5LCwQdEqf5g7eq9lW3/K73isjz/YRFSXzGDQO+0P4qGhJGQ7PpKJnOieiyLc0Dr9jGUxhwtwaT+OtVOlVbTaOUimGygYrGlNNOZI1+K6TkzClga7nqZlhcxWpwkWzJ6DKrGiZzgTd3RPkQcMTigdNGWz6mB3EYIIjLrLIRDU6VbNSkcWGVzCYnO+aCU6Gpqkr1HfCm+FHCk+dJ46cXsUJ6rSB8rJNWNQawVUu51iVGXT9t67XGcl3XzmmZ9Fap2wh30r+S46hUiJFzeFNNsNHwO2+GLaeWR7iYtOX3syM3bUlzL+hAdKbGvAemCgNSMLi4PTk2B2tGRQ+8ujYtVoyUWbDTnRB6l2wFg5juek6nYh0529PdaN33MIOxwu1kMZgu+fy1ZyrYp68BqylGeT+BNs0Mo6iFp/Hed061+vSSPzOFjl9bq0yn+8UduZakGIefky440JtS3JMNOiAn/JVXtFT5kNS9ui4R+YkeK2KgWBv+Gq8BZQJCANR7xxAL1+s0h7sAkLvFxJbNiRqYSTsgOpjhDkh2X0d4Ci36aa/GK/38gE5gSaIoFskQeLUEivUSBWXo9TUoiCVamTjofc7E/h7msFArBwU7h2wdQnA9lh+A+Wggd0YUWcCW+9p+6t6krTDnIs4lk+3K3WtULC+E79ySpTzt7ZEblNzpclpkUPup3hcLncXJPbW7u8sklJFT0t0bQ14wEVfN63JGORVxK4P+VPaFec2bu/Arpo3+kkirSHLpjyDW8V2IapovTubTzJ2T0ferxj2YzQpnX3XrQUWwNvhLP4FzFOdYNOl2baSfnvVdN5cWJUSxzDZGGcGVLT39HtLfxgSTyl3wd1H9B4LPzsxS5UxHI9OzcSx1c1nhRVt1MjYRPwbo1u+J6O2gnX4J7fNcbHK8ycJBEy5sWmJfq122PXgvgvFht++LQoNZ/RRCsGcbUFu2IbtcBksKTIKKpK2HofJt0VuAb0vxfZEcE0nsn11qmS+wctpfvLpahDxCIIaGRrhO122YHnuC7GaRzuKH6q60GhUKY9Qdiq7fHteSJnylocOh/5S74rDZdEz8pYcYtelTuS7LO3/hKg6/8XgzILWhOtTqaAs4degEKLA0FbY6AbXdCsxn/jSdTIYlBXqRjiEgYrtcG4zpuroisYl/TsQe44UnFSTVQZIlKYD+cK8rjDgOR2ac0xf1/j4rOZgfCzz30cP7lkb0GTecGCy6XvuCZ//iN7rShh8M3ifLZ1o2icvXPxdZrIPrLo5/E83gqVQ7HPjU0rlZlbi4IkkT1hL8cs/f313iQ4C1yGhmLT7eQr6pyFYdoAWo+UEU7Dv5wTVa5t/08jex+IIVXkmDbavkICfNrZdRQgj6EV0ZhV40YNtybJiWuQhI/R3VpgRKdOAJohFSOuCNX0fByHHhYkZ0SWkCstf0CgaUZzCd3C7D7AIxi6yFNdGPHjK641A7DdDLtNvGAorckgrlkZgnEb/eFuZQAjeM/zwEzc6LvvQWELTaZbcEEYXJtPPuoyhb4A47cpHmvYNZiI4u3hy7I0B9/TjwrT4MpFo1YUCCeogVK/ZOZgi/2OQ5JhjgC+MwU8xDxKFiTY8lVx6WPeus1snxFeOgYnKq67639TtOOqJ20dEh4UgwOkGmEJTgDw4O1JKnqh3HHy3SlNkyP6kW9npyCqB4cDhpBFRzXJ0o9QkA9aay0R7jFMbU84tzvzNR+F08fzrUuFAsJ/TtF+z6wN6IdAwvOVqDX0VQ/J4xr/t5AAAAAA"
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
        const panes = Object.fromEntries(['aim', 'player', 'counter'].map(key => {
            const canvas = root.getElementById(`${key}-preview-canvas`);
            return [key, { element: root.getElementById(`${key}-preview`), canvas, context: canvas.getContext('2d') }];
        }));
        const image = new Image();
        const fieldImage = new Image();
        const aimImage = new Image();
        let activePane = 'aim';
        let sample = 'enemy';
        let lastCapture = -Infinity;
        let livePane = null;

        function localTeamIsBlue() {
            const team = activeOverlayScene?.local?.character.team;
            return team == null || Number(team) === 1;
        }

        function draw(frame = null) {
            if (panel.hidden || !activePane) return;
            if (!frame && livePane === activePane && performance.now() - lastCapture < 250) return;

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

            if (frame && drawLivePreview(context, panelWidth, panelHeight, frame)) return;

            if (activePane === 'aim') {
                drawHudAimPreview(context, panelWidth, panelHeight, aimImage);
                return;
            }

            drawHudPreviewField(context, panelWidth, panelHeight, fieldImage);
            drawRemainingCounter(context, panelWidth, panelHeight, { team: 3, enemies: 2 }, localTeamIsBlue());
        }

        function drawLivePreview(context, panelWidth, panelHeight, { source, entry, viewWidth, viewHeight }) {
            // Fit the complete rendered frame to preserve the game's vertical and horizontal framing.
            const fit = Math.min(panelWidth / viewWidth, panelHeight / viewHeight);
            context.save();
            context.translate((panelWidth - viewWidth * fit) / 2, (panelHeight - viewHeight * fit) / 2);
            context.scale(fit, fit);
            try {
                context.drawImage(source, 0, 0, viewWidth, viewHeight);
                if (activePane === 'aim' && settings.aimPreview) {
                    drawImpactPreviewResult(context, entry.impactPreview?.result, entry.camera, viewWidth, viewHeight);
                }
                if (activePane === 'counter' && (settings.enemyCounter || settings.teamCounter)) {
                    const localIsBlue = Number(entry.local.character.team) === 1;
                    drawRemainingCounter(context, viewWidth, viewHeight, countRemainingPlayers(entry, localIsBlue), localIsBlue);
                }
                livePane = activePane;
                return true;
            } catch {
                livePane = null;
                return false;
            } finally {
                context.restore();
            }
        }

        captureHudPreviewFrame = (source, entry) => {
            if (panel.hidden || document.hidden || !activePane || activePane === 'player' || !entry.local ||
                entry.local.character.disposed || !source?.width || !source?.height) return;

            const now = performance.now();
            if (now - lastCapture < 1000 / 15) return;
            lastCapture = now;
            const selectedPane = activePane;
            // Read the drawing buffer after the game's synchronous post-processing pass.
            queueMicrotask(() => {
                if (panel.hidden || activePane !== selectedPane) return;
                const rect = source.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) draw({ source, entry, viewWidth: rect.width, viewHeight: rect.height });
            });
        };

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
        image.src = 'data:image/webp;base64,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';
        fieldImage.addEventListener('load', () => draw(), { once: true });
        fieldImage.src = 'data:image/webp;base64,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';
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
                    'aim-tab': 'aim', 'boxes-tab': 'player', 'chams-tab': 'player', 'counter-tab': 'counter'
                };
                activePane = tabPreviews[tabId] ?? null;
                livePane = null;
                lastCapture = -Infinity;
                for (const [key, { element }] of Object.entries(panes)) element.hidden = key !== activePane;
                workspace.classList.toggle('has-preview', activePane !== null);
                if (tabId === 'boxes-tab' && sample === 'self') sample = 'team';
                draw();
            }
        };
    }

    function drawHudPreviewField(context, width, height, image) {
        if (!image.naturalWidth) return;

        const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
        const imageWidth = image.naturalWidth * scale;
        const imageHeight = image.naturalHeight * scale;
        context.drawImage(image, (width - imageWidth) / 2, (height - imageHeight) / 2, imageWidth, imageHeight);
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
        const muzzleX = left + imageWidth * 0.460;
        const muzzleY = top + imageHeight * 0.611;
        const targetX = left + imageWidth * 0.803;
        const targetY = top + imageHeight * 0.422;

        context.save();
        context.lineCap = 'round';
        context.beginPath();
        context.moveTo(muzzleX, muzzleY);
        context.bezierCurveTo(left + imageWidth * 0.55, top + imageHeight * 0.59,
            left + imageWidth * 0.71, top + imageHeight * 0.37, targetX, targetY);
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
                    captureHudPreviewFrame?.(renderer.domElement, entry);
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

    function drawTrajectoryDepthBoundary(context, start, end, camera, screen, viewWidth, viewHeight) {
        const view = camera.matrixWorldInverse.elements;
        const startDepth = -(view[2] * start.x + view[6] * start.y + view[10] * start.z + view[14]);
        const endDepth = -(view[2] * end.x + view[6] * end.y + view[10] * end.z + view[14]);
        const limit = endDepth < camera.near ? camera.near : camera.far;
        const t = (limit - startDepth) / (endDepth - startDepth);
        if (!(t > 0 && t <= 1)) return;

        screen.set(start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t,
            start.z + (end.z - start.z) * t).project(camera);
        if (Number.isFinite(screen.x) && Number.isFinite(screen.y)) {
            context.lineTo((screen.x + 1) * viewWidth / 2, (1 - screen.y) * viewHeight / 2);
        }
    }

    function drawTrajectoryArc(context, trajectory, camera, screen, viewWidth, viewHeight) {
        context.save();
        context.lineCap = 'round';
        context.lineJoin = 'round';
        context.beginPath();
        let previous = null;
        for (const point of trajectory) {
            if (!point || !projectImpactPreviewPoint(point, camera, screen)) {
                if (point && previous) drawTrajectoryDepthBoundary(context, previous, point, camera, screen, viewWidth, viewHeight);
                previous = null;
                continue;
            }

            const x = (screen.x + 1) * viewWidth / 2;
            const y = (1 - screen.y) * viewHeight / 2;
            if (previous) context.lineTo(x, y);
            else context.moveTo(x, y);
            previous = point;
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
        if (result) drawTrajectoryArc(overlayContext, result.trajectory, camera, screen, width, height);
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
        drawImpactPreviewResult(overlayContext, entry.impactPreview.result, camera, width, height);
    }

    function drawImpactPreviewResult(context, result, camera, viewWidth, viewHeight) {
        if (!result) return;

        const screen = camera.position.clone();
        drawTrajectoryArc(context, result.trajectory, camera, screen, viewWidth, viewHeight);
        const endPoint = result.playerImpact ?? (settings.trajectoryEndCrosshair ? result.trajectory.findLast(Boolean) : null);
        if (!endPoint || !projectImpactPreviewPoint(endPoint, camera, screen) || Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1) return;

        const x = (screen.x + 1) * viewWidth / 2;
        const y = (1 - screen.y) * viewHeight / 2;
        const impactRadius = result.playerImpact ? settings.impactDotSize / 2 : 0;
        drawTrajectoryEndpoint(context, x, y, impactRadius);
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