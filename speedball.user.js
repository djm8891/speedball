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
        impactDotColor: '#ff0000',
        impactDotSize: 6,
        trajectoryArcColor: '#ffff00',
        trajectoryArcWidth: 1.5,
        trajectoryEndCrosshair: true,
        trajectoryEndCrosshairSize: 16,

        // ESP
        enemyBoxes: true,
        enemyNames: true,
        teamBoxes: true,
        teamNames: true,
        nameSize: 13,
        style: 'full',
        thickness: 2,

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
                #menu-button:has(#analytics-strip:not([hidden])) + #panel {
                    max-height: min(70dvh, calc(100dvh - 135px));
                }
                .hud-chevron {
                    width: 7px;
                    height: 7px;
                    margin-bottom: 3px;
                    border-right: 2px solid var(--theme-gold);
                    border-bottom: 2px solid var(--theme-gold);
                    transform: rotate(45deg);
                }
                #menu-button[aria-expanded="true"] .hud-chevron {
                    margin-bottom: -3px;
                    transform: rotate(225deg);
                }
                #panel {
                    margin-top: 8px;
                    padding: 12px;
                    max-height: 70vh;
                    max-height: min(70dvh, calc(100dvh - 85px));
                    border-radius: 13px;
                    background: linear-gradient(155deg, #2c1b19, #1b1514 72%);
                    scrollbar-color: var(--theme-edge) #211716;
                    overscroll-behavior: contain;
                }
                #panel [role="tablist"] {
                    gap: 4px;
                    padding: 4px;
                    border: 1px solid #503529;
                    border-radius: 9px;
                    background: #170f0e;
                }
                #panel [role="tab"] {
                    flex: 1 1 auto;
                    min-height: 34px;
                    border: 1px solid transparent;
                    border-radius: 6px;
                    padding: 5px 4px;
                    color: var(--theme-muted);
                    font: 650 13px/1.2 system-ui, sans-serif;
                }
                #panel [role="tab"]:hover { color: var(--theme-ink); }
                #panel [role="tab"][aria-selected="true"] {
                    color: #24170f;
                    border-color: #ffd18a;
                    background: linear-gradient(145deg, #ffd18a, #f2a856);
                }
                #panel [role="tabpanel"] { padding: 7px 2px 10px; }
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
                @media (max-width: 305px) {
                    .hud-action kbd { display: none; }
                    #analytics-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
                    #panel { padding: 8px; }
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
                        aria-controls="aim-panel" aria-selected="true">Aim</button>
                    <button type="button" role="tab" id="boxes-tab" tabindex="-1"
                        aria-controls="boxes-panel" aria-selected="false">ESP</button>
                    <button type="button" role="tab" id="chams-tab" tabindex="-1"
                        aria-controls="chams-panel" aria-selected="false">Chams</button>
                    <button type="button" role="tab" id="counter-tab" tabindex="-1"
                        aria-controls="counter-panel" aria-selected="false">Counter</button>
                    <button type="button" role="tab" id="camera-tab" tabindex="-1"
                        aria-controls="camera-panel" aria-selected="false">Camera</button>
                    <button type="button" role="tab" id="settings-tab" tabindex="-1"
                        aria-controls="settings-panel" aria-selected="false">Settings</button>
                </div>

                <div role="tabpanel" id="aim-panel" aria-labelledby="aim-tab">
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
                        <span id="impactDotColor-label">Impact Dot Color</span>
                        <input type="color" name="impactDotColor" aria-labelledby="impactDotColor-label">
                    </div>
                    <div class="setting-row">
                        <span id="impactDotSize-label">Impact Dot Size</span>
                        <input type="range" name="impactDotSize" aria-labelledby="impactDotSize-label" min="2" max="24">
                        <span class="range-value" aria-hidden="true"></span>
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
                    <div class="setting-row">
                        <span id="trajectoryEndCrosshair-label">End Crosshair</span>
                        <input type="checkbox" name="trajectoryEndCrosshair" aria-labelledby="trajectoryEndCrosshair-label">
                    </div>
                    <div class="setting-row">
                        <span id="trajectoryEndCrosshairSize-label">Crosshair Size</span>
                        <input type="range" name="trajectoryEndCrosshairSize" aria-labelledby="trajectoryEndCrosshairSize-label" min="8" max="36">
                        <span class="range-value" aria-hidden="true"></span>
                    </div>
                </div>

                <div role="tabpanel" id="boxes-panel" aria-labelledby="boxes-tab" hidden>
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
                    <div class="setting-row">
                        <span id="nameSize-label">Name Size</span>
                        <input type="range" name="nameSize" aria-labelledby="nameSize-label" min="10" max="32">
                        <span class="range-value" aria-hidden="true"></span>
                    </div>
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

                <div role="tabpanel" id="chams-panel" aria-labelledby="chams-tab" hidden>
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

                <div role="tabpanel" id="counter-panel" aria-labelledby="counter-tab" hidden>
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

                <div role="tabpanel" id="camera-panel" aria-labelledby="camera-tab" hidden>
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

                <div role="tabpanel" id="settings-panel" aria-labelledby="settings-tab" hidden>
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
            panel.hidden = !open;
            backdrop.hidden = !open;
            button.setAttribute('aria-expanded', String(open));
            keepOnScreen();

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
                    next = (index + tabs.length - 1) % tabs.length;
                    break;
                case 'ArrowRight':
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

        overlayContext.beginPath();

        if (settings.style === 'corners') {
            const dx = width / 4;
            const dy = Math.min(height / 4, dx);

            for (let side = 0; side < 2; side++) {
                const startX = x + side * width;
                const endX = startX + (side ? -dx : dx);

                for (let edge = 0; edge < 2; edge++) {
                    const startY = top + edge * height;

                    overlayContext.moveTo(endX, startY);
                    overlayContext.lineTo(startX, startY);
                    overlayContext.lineTo(startX, startY + (edge ? -dy : dy));
                }
            }
        } else {
            overlayContext.rect(x, top, width, height);

            if (settings.style === 'filled') {
                overlayContext.fillStyle = color + '38';
                overlayContext.fill();
            }
        }

        overlayContext.strokeStyle = '#000000';
        overlayContext.lineWidth = settings.thickness + 3;
        overlayContext.stroke();

        overlayContext.strokeStyle = color;
        overlayContext.lineWidth = settings.thickness;
        overlayContext.stroke();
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