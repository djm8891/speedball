(() => {
    'use strict';

    const PLAYER_RECORD_EXPIRY_MS = 250;
    const PLAYER_STANCE_OUT = 6;
    const MAX_OVERLAY_PIXEL_RATIO = 2;
    const MIN_VERTICAL_FOV = 35;
    const MAX_VERTICAL_FOV = 110;
    const HUD_SETTINGS_STORAGE_KEY = 'speedball.overlay.settings.v1';
    const jerseyNamesByCanvas = new WeakMap();
    const chamUniformsByMaterial = new Map();
    const chamGearVariants = new WeakMap();
    const chamGearSourceByVariant = new WeakMap();
    const matchTelemetry = observeMatchTelemetry();

    hookJerseyNameRendering();

    const HUD_DEFAULTS = {
        // ESP
        enemyBoxes: true,
        enemyNames: true,
        teamBoxes: true,
        teamNames: true,
        nameSize: 13,
        style: 'full',
        thickness: 2,

        // Colors
        redteam: '#ffff00',
        blueteam: '#00ffff',
        outEnemyBoxColor: '#ff8f40',
        botNameColor: '#ff69b4',
        playerNameColor: '#ffffff',

        // Chams
        modelTint: false,
        redModelColor: '#ffff00',
        blueModelColor: '#00ffff',

        // Counter
        enemyCounter: true,
        teamCounter: true,
        position: 13,

        // Camera
        fovOverride: false,
        fov: 83,

        // Settings
        showAnalytics: true,
        menuShortcut: 'key:Ctrl+F10'
    };

    const settings = { ...HUD_DEFAULTS };

    try {
        const saved = JSON.parse(localStorage.getItem(HUD_SETTINGS_STORAGE_KEY)) || {};
        const legacy = {
            enemyBoxes: saved.boxes,
            enemyNames: saved.showNames,
            teamBoxes: saved.boxes !== false && saved.showTeam !== false,
            teamNames: saved.showNames !== false && (saved.showTeamNames ?? saved.showTeam) !== false,
            enemyCounter: saved.counter,
            teamCounter: saved.counter,
            menuShortcut: saved.menuHotkey === 'key:Insert' ? undefined : saved.menuHotkey
        };

        for (const key of Object.keys(HUD_DEFAULTS)) {
            const value = saved[key] ?? legacy[key];

            if (typeof value !== typeof HUD_DEFAULTS[key]) continue;
            if (key === 'style' && !['full', 'corners', 'filled'].includes(value)) continue;
            if (['redteam', 'blueteam', 'outEnemyBoxColor', 'botNameColor', 'playerNameColor', 'redModelColor', 'blueModelColor'].includes(key) &&
                !/^#[0-9a-f]{6}$/i.test(value)) continue;
            if (key === 'position' && !(value >= 0 && value <= 90)) continue;
            if (key === 'thickness' && !(value >= 1 && value <= 8)) continue;
            if (key === 'nameSize' && !(Number.isInteger(value) && value >= 10 && value <= 32)) continue;
            if (key === 'fov' && !(Number.isInteger(value) && value >= MIN_VERTICAL_FOV && value <= MAX_VERTICAL_FOV)) continue;
            if (key === 'menuShortcut' && !/^(?:key:.{1,64}|mouse:(?:[0-9]|[12][0-9]|3[01]))$/u.test(value)) continue;

            settings[key] = key === 'position' ? Math.max(1, value) : value;
        }
    } catch {}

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
                label {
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
                    background: #1007034d;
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
                #panel label {
                    min-height: 30px;
                    padding: 7px 0;
                    border-bottom: 1px solid #4a322c;
                }
                #panel label:last-child { border-bottom: 0; }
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
                #bind-hotkey {
                    padding: 5px 8px;
                    color: var(--theme-gold);
                    background: var(--theme-field);
                    border-color: var(--theme-edge);
                    overflow-wrap: anywhere;
                }
                #bind-hotkey:hover, #bind-hotkey[aria-pressed="true"] {
                    border-color: var(--theme-gold);
                }
                #hotkey-status { color: var(--theme-muted); font-size: 12px; }
                #hotkey-status:not(:empty) { margin: 6px 0 0; }
                @media (max-width: 305px) {
                    .hud-action kbd { display: none; }
                    #analytics-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
                    #panel { padding: 8px; }
                    #panel label { font-size: 13px; }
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
                    <kbd id="menu-hotkey">Ctrl+F10</kbd><span class="hud-chevron"></span>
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
                    <button type="button" role="tab" id="boxes-tab"
                        aria-controls="boxes-panel" aria-selected="true">ESP</button>
                    <button type="button" role="tab" id="colors-tab" tabindex="-1"
                        aria-controls="colors-panel" aria-selected="false">Colors</button>
                    <button type="button" role="tab" id="chams-tab" tabindex="-1"
                        aria-controls="chams-panel" aria-selected="false">Chams</button>
                    <button type="button" role="tab" id="counter-tab" tabindex="-1"
                        aria-controls="counter-panel" aria-selected="false">Counter</button>
                    <button type="button" role="tab" id="camera-tab" tabindex="-1"
                        aria-controls="camera-panel" aria-selected="false">Camera</button>
                    <button type="button" role="tab" id="settings-tab" tabindex="-1"
                        aria-controls="settings-panel" aria-selected="false">Settings</button>
                </div>

                <div role="tabpanel" id="boxes-panel" aria-labelledby="boxes-tab">
                    <label>Enemy Boxes
                        <input type="checkbox" name="enemyBoxes">
                    </label>
                    <label>Enemy Names
                        <input type="checkbox" name="enemyNames">
                    </label>
                    <label>Team Boxes
                        <input type="checkbox" name="teamBoxes">
                    </label>
                    <label>Team Names
                        <input type="checkbox" name="teamNames">
                    </label>
                    <label>Name Size
                        <input type="range" name="nameSize" min="10" max="32">
                        <span class="range-value" aria-hidden="true"></span>
                    </label>
                    <label>Box Style
                        <select name="style">
                            <option value="full">Full</option>
                            <option value="corners">Corners</option>
                            <option value="filled">Filled</option>
                        </select>
                    </label>
                    <label>Line Width
                        <input type="range" name="thickness" min="1" max="8">
                        <span class="range-value" aria-hidden="true"></span>
                    </label>
                </div>

                <div role="tabpanel" id="colors-panel" aria-labelledby="colors-tab" hidden>
                    <label>Red Team Color
                        <input type="color" name="redteam">
                    </label>
                    <label>Blue Team Color
                        <input type="color" name="blueteam">
                    </label>
                    <label>Out Enemy Box Color
                        <input type="color" name="outEnemyBoxColor">
                    </label>
                    <label>Bot Name Color
                        <input type="color" name="botNameColor">
                    </label>
                    <label>Player Name Color
                        <input type="color" name="playerNameColor">
                    </label>
                </div>

                <div role="tabpanel" id="chams-panel" aria-labelledby="chams-tab" hidden>
                    <label>Enable Chams
                        <input type="checkbox" name="modelTint">
                    </label>
                    <label>Red Model Color
                        <input type="color" name="redModelColor">
                    </label>
                    <label>Blue Model Color
                        <input type="color" name="blueModelColor">
                    </label>
                </div>

                <div role="tabpanel" id="counter-panel" aria-labelledby="counter-tab" hidden>
                    <label>Enemy Counter
                        <input type="checkbox" name="enemyCounter">
                    </label>
                    <label>Team Counter
                        <input type="checkbox" name="teamCounter">
                    </label>
                    <label>Vertical Position
                        <input type="range" name="position" min="1" max="90">
                        <span class="range-value" aria-hidden="true"></span>
                    </label>
                </div>

                <div role="tabpanel" id="camera-panel" aria-labelledby="camera-tab" hidden>
                    <label>FOV Override
                        <input type="checkbox" name="fovOverride">
                    </label>
                    <label>Vertical FOV
                        <input type="range" name="fov" min="${MIN_VERTICAL_FOV}" max="${MAX_VERTICAL_FOV}">
                        <span class="range-value" aria-hidden="true"></span>
                    </label>
                </div>

                <div role="tabpanel" id="settings-panel" aria-labelledby="settings-tab" hidden>
                    <label>Show Analytics
                        <input type="checkbox" name="showAnalytics">
                    </label>
                    <div class="hotkey-row">
                        <span id="hotkey-label">Menu Hotkey</span>
                        <button type="button" id="bind-hotkey" aria-pressed="false"
                            aria-labelledby="hotkey-label bind-hotkey">Ctrl+F10</button>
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
        const hotkeyButton = root.getElementById('bind-hotkey');
        const hotkeyBadge = root.getElementById('menu-hotkey');
        const hotkeyStatus = root.getElementById('hotkey-status');
        const backdrop = root.getElementById('menu-backdrop');
        const capturedMouseButtons = new Set();
        const capturedKeys = new Set();

        let bindingHotkey = false;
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

            bindingHotkey = false;
            pendingModifier = null;
            hotkeyStatus.textContent = '';
            syncHotkey();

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
            setMenuOpen(panel.hidden);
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
            const suffix = { position: '%', nameSize: ' px', fov: '°' };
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

        function hotkeyLabel() {
            const binding = settings.menuShortcut;
            if (binding.startsWith('mouse:')) {
                const index = Number(binding.slice(6));
                const labels = ['Left Click', 'Middle Click', 'Right Click', 'Mouse Back', 'Mouse Forward'];
                return labels[index] ?? `Mouse ${index + 1}`;
            }

            const code = binding.slice(4);
            return code === ' ' ? 'Space' : code.replace(/(^|\+)(?:Key|Digit)([A-Z0-9])$/, '$1$2');
        }

        function syncHotkey() {
            const label = hotkeyLabel();
            hotkeyBadge.textContent = label;
            hotkeyButton.textContent = bindingHotkey ? 'Cancel' : label;
            hotkeyButton.setAttribute('aria-pressed', String(bindingHotkey));
        }

        function finishHotkeyBinding(binding) {
            bindingHotkey = false;
            pendingModifier = null;
            settings.menuShortcut = binding;
            hotkeyStatus.textContent = '';
            syncHotkey();
            saveSettings();
            keepOnScreen();
        }

        hotkeyButton.addEventListener('click', () => {
            bindingHotkey = !bindingHotkey;
            pendingModifier = null;
            hotkeyStatus.textContent = bindingHotkey ? 'Press a key, key combination, or mouse button.' : '';
            syncHotkey();
            keepOnScreen();
        });

        syncHotkey();

        const analytics = createHudAnalytics(root, button => {
            nativeStatsClickTarget = button;

            try {
                button.click();
            } finally {
                nativeStatsClickTarget = null;
            }
        });
        analytics.sync();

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
                if (key === 'modelTint' || key === 'redModelColor' || key === 'blueModelColor') {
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
            bindingHotkey = false;
            pendingModifier = null;
            hotkeyStatus.textContent = '';
            syncHotkey();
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

                if (settings.menuShortcut === binding && (!panel.hidden || !editing)) {
                    capturedKeys.add(code);
                    consumeHotkeyEvent(event);
                    toggle();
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

            if (bindingHotkey) {
                if (path.includes(hotkeyButton) && event.button === 0) return;

                capturedMouseButtons.add(event.button);
                consumeHotkeyEvent(event);
                finishHotkeyBinding(binding);
            } else if (!path.includes(host) && settings.menuShortcut === binding) {
                capturedMouseButtons.add(event.button);
                consumeHotkeyEvent(event);
                toggle();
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
                settings.menuShortcut === `mouse:${event.button}` && !isHudInput(event);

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
        const botNames = new Map();
        const state = {
            get value() { return board?.isConnected ? ping : null; },
            getBotName(slot) { return board?.isConnected ? botNames.get(slot) ?? null : null; },
            onUpdate: null
        };

        function readRoster(roster) {
            botNames.clear();

            for (const player of roster) {
                if (player?.bot === true && Number.isInteger(player.slot) && player.slot >= 0) {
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
                        publish(null);
                    }

                    if (currentBoard) readRoster(message.roster);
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
                strip.hidden = !settings.showAnalytics;

                if (settings.showAnalytics) {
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

    function refreshChamColors() {
        for (const tint of chamUniformsByMaterial.values()) {
            tint.enabled.value = settings.modelTint ? 1 : 0;
            tint.color.value.set(tint.isBlue ? settings.blueModelColor : settings.redModelColor);
        }
    }

    function attachChamShader(material, isBlue) {
        if (!material?.color?.isColor) return;

        const current = chamUniformsByMaterial.get(material);
        if (current) {
            if (current.isBlue !== isBlue) {
                current.isBlue = isBlue;
                current.color.value.set(isBlue ? settings.blueModelColor : settings.redModelColor);
            }
            return;
        }

        const tint = {
            isBlue,
            color: { value: material.color.clone().set(isBlue ? settings.blueModelColor : settings.redModelColor) },
            enabled: { value: 1 }
        };
        const compile = material.onBeforeCompile;
        const cacheKey = material.customProgramCacheKey;

        // Change only the final RGB output of the native material.
        material.onBeforeCompile = function (shader, renderer) {
            compile.call(this, shader, renderer);

            const output = '#include <opaque_fragment>';
            if (!shader.fragmentShader.includes(output)) return;

            shader.uniforms.sblModelTint = tint.color;
            shader.uniforms.sblModelTintEnabled = tint.enabled;
            shader.fragmentShader = `
uniform vec3 sblModelTint;
uniform float sblModelTintEnabled;
` + shader.fragmentShader.replace(output, `
if (sblModelTintEnabled > 0.5) {
    float sblTintShade = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
    outgoingLight = sblModelTint * mix(0.4, 1.15, clamp(sblTintShade, 0.0, 1.0));
}
${output}`);
        };
        material.customProgramCacheKey = function () {
            return cacheKey.call(this) + '|sbl-model-tint';
        };
        material.addEventListener('dispose', () => chamUniformsByMaterial.delete(material));
        chamUniformsByMaterial.set(material, tint);
        material.needsUpdate = true;
    }

    function getChamGearMaterial(original, isBlue) {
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

        let material = variants.get(isBlue);
        if (!material) {
            material = original.clone();
            material.onBeforeCompile = original.onBeforeCompile.bind(original);
            material.customProgramCacheKey = original.customProgramCacheKey.bind(original);
            attachChamShader(material, isBlue);
            chamGearSourceByVariant.set(material, original);
            variants.set(isBlue, material);
        }
        return material;
    }

    function attachPlayerChamTint(character) {
        if (!settings.modelTint && chamUniformsByMaterial.size === 0) return;

        const isBlue = Number(character.team) === 1;
        if (settings.modelTint) {
            attachChamShader(character.rigged?.body?.material, isBlue);
            attachChamShader(character.bodyMat, isBlue);
            attachChamShader(character.headband?.material, isBlue);
        }

        for (const mesh of character.meshes ?? []) {
            const current = mesh.material;
            const original = chamGearSourceByVariant.get(current) ?? current;
            if (!settings.modelTint) {
                if (original !== current) mesh.material = original;
                continue;
            }

            // The game shares gear materials across players. Keep separate team variants
            // and leave the native shadow and outline materials on their original meshes.
            if (original === character.bodyMat || !original?.userData?.cel ||
                !original.color?.isColor || original.userData.shadowOnly || original.userData.hullScale) continue;

            const material = getChamGearMaterial(original, isBlue);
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

        if (!settings.fovOverride) {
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
        record.out = !record.alive && state.st === PLAYER_STANCE_OUT;
        record.time = performance.now();

        if (character.isLocal) {
            entry.local = record;
        }

        attachPlayerChamTint(character);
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

    function getOutMarkerCoverBounds(entry, scene, now) {
        if (entry.outMarkerCover && now - entry.outMarkerCover.time < 500) {
            return entry.outMarkerCover.bounds;
        }

        const bounds = [];
        scene.traverseVisible(mesh => {
            if (!mesh.isMesh || !/^bunker-/.test(mesh.name) || mesh.name.endsWith('-ink')) return;

            const geometry = mesh.geometry;
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            if (!geometry.boundingBox) return;

            if (mesh.isInstancedMesh) {
                const matrix = mesh.matrixWorld.clone();
                for (let index = 0; index < mesh.count; index++) {
                    mesh.getMatrixAt(index, matrix);
                    matrix.premultiply(mesh.matrixWorld);
                    bounds.push(geometry.boundingBox.clone().applyMatrix4(matrix));
                }
            } else {
                bounds.push(geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
            }
        });

        entry.outMarkerCover = { bounds, time: now };
        return bounds;
    }

    function segmentIntersectsCover(origin, target, bounds) {
        let start = 0;
        let end = 1;

        for (const axis of ['x', 'y', 'z']) {
            const delta = target[axis] - origin[axis];
            const min = bounds.min[axis];
            const max = bounds.max[axis];
            if (Math.abs(delta) < 1e-8) {
                if (origin[axis] < min || origin[axis] > max) return false;
                continue;
            }

            const a = (min - origin[axis]) / delta;
            const b = (max - origin[axis]) / delta;
            start = Math.max(start, Math.min(a, b));
            end = Math.min(end, Math.max(a, b));
            if (start > end) return false;
        }

        return true;
    }

    function canShowOutMarker(entry, record, camera, now) {
        const player = record.character;
        if ((player.rigged?.object?.visible ?? player.root?.visible) !== true) return false;

        const bounds = getOutMarkerCoverBounds(entry, player.deps.scene, now);
        if (bounds.length === 0) return false;

        const matrix = camera.matrixWorld.elements;
        const origin = { x: matrix[12], y: matrix[13], z: matrix[14] };
        const projectedPoint = camera.position.clone();
        const spheres = record.spheres;

        for (const offset of [0, 4, 8]) {
            const target = { x: spheres[offset], y: spheres[offset + 1], z: spheres[offset + 2] };
            if (!Number.isFinite(target.x + target.y + target.z) || !(spheres[offset + 3] > 0)) continue;

            projectedPoint.set(target.x, target.y, target.z).project(camera);
            if (Math.abs(projectedPoint.x) <= 1 && Math.abs(projectedPoint.y) <= 1 &&
                Math.abs(projectedPoint.z) <= 1 &&
                !bounds.some(cover => segmentIntersectsCover(origin, target, cover))) return true;
        }
        return false;
    }

    function drawPlayerOverlay(entry, renderer, camera) {
        const now = performance.now();
        const local = entry.local;
        const counterEnabled = settings.enemyCounter || settings.teamCounter;
        const overlayEnabled = settings.enemyBoxes || settings.enemyNames ||
            settings.teamBoxes || settings.teamNames || counterEnabled;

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
        let teamRemaining = 0;
        let enemyRemaining = 0;

        for (const record of entry.players) {
            const player = record.character;

            if (player.disposed || now - record.time > PLAYER_RECORD_EXPIRY_MS) {
                entry.players.delete(record);
                continue;
            }

            const playerIsBlue = Number(player.team) === 1;
            const isTeammate = playerIsBlue === localIsBlue;
            const outEnemy = !isTeammate && record.out;

            if (record.alive) {
                if (isTeammate) teamRemaining++;
                else enemyRemaining++;
            } else if (!outEnemy) {
                continue;
            }

            if (player.isLocal || !record.spheres) continue;

            const showBox = isTeammate ? settings.teamBoxes : settings.enemyBoxes;
            const showName = isTeammate ? settings.teamNames : settings.enemyNames;
            const botName = showName ? matchTelemetry.getBotName(record.slot) : null;
            const name = showName && (botName || jerseyNamesByCanvas.get(player.rigged?.atlas?.image));

            if (!showBox && !name && !(outEnemy && showName)) continue;
            if (!projectPlayerBounds(record.spheres, camera)) continue;
            if (outEnemy && !canShowOutMarker(entry, record, camera, now)) continue;

            if (showBox) drawPlayerBox(outEnemy ? settings.outEnemyBoxColor : getTeamOverlayColor(playerIsBlue));
            if (outEnemy) {
                const label = name ? `${name} · OUT` : 'OUT';
                drawPlayerName(label, botName !== null);
            } else if (name) {
                drawPlayerName(name, botName !== null);
            }
        }

        if (overlayCanvas.style.visibility !== 'visible') overlayCanvas.style.visibility = 'visible';

        if (!counterEnabled) return;

        const labels = [];

        if (settings.teamCounter) {
            labels.push({
                text: `Team remaining: ${teamRemaining}`,
                color: getTeamOverlayColor(localIsBlue)
            });
        }

        if (settings.enemyCounter) {
            labels.push({
                text: `Live enemies tracked: ${enemyRemaining}`,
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