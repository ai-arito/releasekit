/*:
 * @target MZ
 * @plugindesc スクリプトエラーを ReleaseKit へ自動送信します（RPGツクール MZ / MV 対応・Sentry Envelope v3）。
 * @author ReleaseKit
 *
 * @param gameVersion
 * @text ゲームバージョン
 * @type string
 * @default __CLIP_GAME_VERSION__
 *
 * @param projectId
 * @text 作品 ID（通常は変更不要）
 * @type string
 * @default __CLIP_PROJECT_ID__
 *
 * @param ingestToken
 * @text 送信専用トークン（通常は変更不要）
 * @type string
 * @default __CLIP_INGEST_TOKEN__
 *
 * @help
 * ReleaseKit のエラー監視画面からダウンロードした ClipErrorCollector.js を
 * js/plugins/ に置き、プラグイン管理で追加して ON にするだけで動作します。
 * 作品 ID・Sentry DSN・送信キーは最初から埋め込まれています。
 *
 * エラーメッセージ・スタックトレース・発生場面（シーン／マップ／イベント）・
 * 直前の操作履歴（最大30件）・起動セッション・実行環境・ランダムな端末 ID を
 * Sentry Envelope 形式で送ります。
 * ホームディレクトリのユーザー名と IP アドレスは送信前に自動で伏せます。
 * プレイヤー名やセーブデータは収集しません。
 */
(function () {
    "use strict";
    if (window.__clipRpgMakerErrorsInstalled) return;

    var DEFAULTS = {
        projectId: "__CLIP_PROJECT_ID__",
        ingestToken: "__CLIP_INGEST_TOKEN__",
        publicKey: "__CLIP_PUBLIC_KEY__",
        dsn: "__CLIP_DSN__",
        endpoint: "__CLIP_ENDPOINT__",
        envelopeEndpoint: "__CLIP_ENVELOPE_ENDPOINT__",
        gameVersion: "__CLIP_GAME_VERSION__"
    };

    var parameters = (typeof PluginManager !== "undefined" && PluginManager && typeof PluginManager.parameters === "function")
        ? (PluginManager.parameters("ClipErrorCollector") || {})
        : {};

    function pick(paramValue, defaultValue) {
        if (typeof paramValue === "string" && paramValue.trim() && paramValue.indexOf("__CLIP_") !== 0) {
            return paramValue.trim();
        }
        if (typeof defaultValue === "string" && defaultValue.trim() && defaultValue.indexOf("__CLIP_") !== 0) {
            return defaultValue.trim();
        }
        return "";
    }

    var config = {
        projectId: pick(parameters.projectId, DEFAULTS.projectId),
        ingestToken: pick(parameters.ingestToken, DEFAULTS.ingestToken),
        publicKey: pick("", DEFAULTS.publicKey),
        dsn: pick("", DEFAULTS.dsn),
        endpoint: pick("", DEFAULTS.endpoint),
        envelopeEndpoint: pick("", DEFAULTS.envelopeEndpoint),
        gameVersion: pick(parameters.gameVersion, DEFAULTS.gameVersion) || "1.0.0"
    };

    var engineKey = "rpgmaker";
    var SDK_NAME = "clip.rpgmaker";
    var SDK_VERSION = "3.0.0";
    var breadcrumbs = [];
    var MAX_BREADCRUMBS = 30;

    function mask(value) {
        return String(value)
            .replace(/((?:[\\/]|%2f|%5c)(?:Users|home|Documents(?: |%20)and(?: |%20)Settings)(?:[\\/]|%2f|%5c))(?:(?!(?:[\\/]|%2f|%5c))[^\r\n"'<>])+/gi, "$1[USER]")
            .replace(/(^|[^a-z0-9_])(?:[a-f0-9]{0,4}:){2,}[a-f0-9:.]*(?:%[a-z0-9_.-]+)?/gi, "$1[IP]")
            .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[IP]");
    }

    function cut(value, length) {
        var result = value.slice(0, length);
        return /[\uD800-\uDBFF]$/.test(result) ? result.slice(0, -1) : result;
    }

    function line(value, length) {
        return cut(mask(value).replace(/[\r\n\u0000]/g, " ").trim(), length);
    }

    function pushBreadcrumb(category, message, data) {
        try {
            var entry = {
                t: Date.now(),
                category: category,
                message: line(message, 300)
            };
            if (data && typeof data === "object") {
                var clean = {};
                var count = 0;
                Object.keys(data).forEach(function (k) {
                    if (count >= 10) return;
                    var v = data[k];
                    if (typeof v === "string") clean[k] = line(v, 200);
                    else if (typeof v === "number" && isFinite(v)) clean[k] = v;
                    else if (typeof v === "boolean" || v === null) clean[k] = v;
                    count += 1;
                });
                if (count > 0) entry.data = clean;
            }
            breadcrumbs.push(entry);
            if (breadcrumbs.length > MAX_BREADCRUMBS) breadcrumbs.shift();
        } catch (e) {
        }
    }

    function engineVersion() {
        try {
            if (typeof Utils !== "undefined" && Utils && Utils.RPGMAKER_VERSION) {
                return line(Utils.RPGMAKER_VERSION, 100);
            }
        } catch (e) {}
        return "";
    }

    function context() {
        var metadata = {};
        try {
            if (typeof Utils !== "undefined" && Utils && Utils.RPGMAKER_NAME) {
                metadata.makerName = line(Utils.RPGMAKER_NAME, 100);
            }
            if (typeof SceneManager !== "undefined" && SceneManager && SceneManager._scene && SceneManager._scene.constructor) {
                if (SceneManager._scene.constructor.name) {
                    metadata.scene = line(SceneManager._scene.constructor.name, 100);
                }
            }
            if (typeof $gameMap !== "undefined" && $gameMap && typeof $gameMap.mapId === "function") {
                var mapId = $gameMap.mapId();
                if (typeof mapId === "number" && isFinite(mapId)) {
                    metadata.mapId = mapId;
                    if (typeof $dataMapInfos !== "undefined" && $dataMapInfos && $dataMapInfos[mapId] && $dataMapInfos[mapId].name) {
                        metadata.mapName = line($dataMapInfos[mapId].name, 200);
                    }
                }
                if ($gameMap._interpreter && typeof $gameMap._interpreter.eventId === "function") {
                    var eventId = $gameMap._interpreter.eventId();
                    if (typeof eventId === "number" && isFinite(eventId)) metadata.eventId = eventId;
                }
            }
            if (typeof $gameTemp !== "undefined" && $gameTemp && Array.isArray($gameTemp._commonEventQueue) && $gameTemp._commonEventQueue.length > 0) {
                var ce = $gameTemp._commonEventQueue[0];
                if (typeof ce === "number" && isFinite(ce)) metadata.commonEventId = ce;
            }
        } catch (e) {}
        return metadata;
    }

    function installEngineHook(capture) {
        window.__clipRpgMakerErrorsInstalled = true;
        if (typeof Graphics !== "undefined" && Graphics && typeof Graphics.printError === "function") {
            var originalPrintError = Graphics.printError;
            Graphics.printError = function (name, message, error) {
                // MZ passes Error for caught script exceptions. Resource/load failures are excluded.
                if (error instanceof Error) capture(error, message, "");
                return originalPrintError.apply(this, arguments);
            };
        }
        if (typeof SceneManager !== "undefined" && SceneManager) {
            ["goto", "push"].forEach(function (method) {
                if (typeof SceneManager[method] === "function") {
                    var orig = SceneManager[method];
                    SceneManager[method] = function (sceneClass) {
                        var sceneName = sceneClass && sceneClass.name ? sceneClass.name : "Scene";
                        pushBreadcrumb("scene", method + " " + sceneName, { action: method, scene: sceneName });
                        return orig.apply(this, arguments);
                    };
                }
            });
        }
        if (typeof Game_Map !== "undefined" && Game_Map && Game_Map.prototype && typeof Game_Map.prototype.setup === "function") {
            var origMapSetup = Game_Map.prototype.setup;
            Game_Map.prototype.setup = function (mapId) {
                var name = (typeof $dataMapInfos !== "undefined" && $dataMapInfos && $dataMapInfos[mapId] && $dataMapInfos[mapId].name)
                    ? $dataMapInfos[mapId].name : "";
                pushBreadcrumb("map", name ? "Map " + mapId + " (" + name + ")" : "Map " + mapId, { mapId: mapId });
                return origMapSetup.apply(this, arguments);
            };
        }
        if (typeof Game_Interpreter !== "undefined" && Game_Interpreter && Game_Interpreter.prototype && typeof Game_Interpreter.prototype.setup === "function") {
            var origInterpSetup = Game_Interpreter.prototype.setup;
            Game_Interpreter.prototype.setup = function (list, eventId) {
                if (typeof eventId === "number" && eventId > 0) {
                    pushBreadcrumb("event", "Event " + eventId, { eventId: eventId });
                }
                return origInterpSetup.apply(this, arguments);
            };
        }
    }

    function randomId() {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.prototype.map.call(bytes, function (byte) {
            return ("0" + byte.toString(16)).slice(-2);
        }).join("");
    }

    function parseJsStackToSentryFrames(stackText) {
        if (!stackText) return [];
        var lines = String(stackText).split(/\r?\n/);
        var frames = [];
        for (var i = 0; i < lines.length && frames.length < 24; i += 1) {
            var raw = lines[i].trim();
            if (!raw) continue;
            var m = /^at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)$/.exec(raw);
            if (m) {
                frames.push({
                    function: m[1],
                    filename: m[2],
                    lineno: Number(m[3]),
                    colno: Number(m[4]),
                    in_app: /js\/plugins\//i.test(m[2]) && !/ClipErrorCollector\.js/i.test(m[2])
                });
                continue;
            }
            var m2 = /^at\s+(.+?):(\d+):(\d+)$/.exec(raw);
            if (m2) {
                frames.push({
                    function: "<anonymous>",
                    filename: m2[1],
                    lineno: Number(m2[2]),
                    colno: Number(m2[3]),
                    in_app: /js\/plugins\//i.test(m2[1]) && !/ClipErrorCollector\.js/i.test(m2[1])
                });
                continue;
            }
            var m3 = /^(.*?)@(.+?):(\d+):(\d+)$/.exec(raw);
            if (m3) {
                frames.push({
                    function: m3[1] || "<anonymous>",
                    filename: m3[2],
                    lineno: Number(m3[3]),
                    colno: Number(m3[4]),
                    in_app: /js\/plugins\//i.test(m3[2]) && !/ClipErrorCollector\.js/i.test(m3[2])
                });
            }
        }
        // Sentry expects frames ordered oldest-first (caller -> crash)
        return frames.reverse();
    }

    var authKey = config.publicKey || config.ingestToken;
    var envelopeEndpoint = config.envelopeEndpoint || ("https://clip.releasekit.example.com/api/" + encodeURIComponent(config.projectId) + "/envelope/");
    var dsnUrl = config.dsn || ("https://" + authKey + "@clip.releasekit.example.com/" + encodeURIComponent(config.projectId));
    var authHeader = "Sentry sentry_version=7, sentry_client=" + SDK_NAME + "/" + SDK_VERSION + ", sentry_key=" + authKey;
    var sessionId = randomId();
    var sessionStartedIso = new Date().toISOString();

    function buildErrorEnvelope(report) {
        var sentAt = new Date().toISOString();
        var envHeader = {
            event_id: report.externalId,
            dsn: dsnUrl,
            sent_at: sentAt,
            sdk: { name: SDK_NAME, version: SDK_VERSION }
        };
        var frames = parseJsStackToSentryFrames(report.error && report.error.stack ? report.error.stack : "");
        var sentryBreadcrumbs = (report.breadcrumbs || []).map(function (b) {
            var item = {
                timestamp: b.t / 1000,
                category: b.category,
                message: b.message
            };
            if (b.data) item.data = b.data;
            return item;
        });
        var eventPayload = {
            event_id: report.externalId,
            timestamp: report.occurredAt / 1000,
            platform: "javascript",
            level: "error",
            release: report.gameVersion,
            environment: "production",
            sdk: { name: SDK_NAME, version: SDK_VERSION },
            exception: {
                values: [{
                    type: report.error.name || "Error",
                    value: report.error.message || "Error",
                    mechanism: { type: "onerror", handled: false },
                    stacktrace: frames.length > 0 ? { frames: frames } : undefined
                }]
            },
            contexts: {
                rpgmaker: report.context || {},
                os: { name: (report.environment && report.environment.platform) || "Unknown" }
            },
            tags: {
                engine: engineKey,
                engineVersion: report.engineVersion || ""
            },
            breadcrumbs: { values: sentryBreadcrumbs },
            user: { id: report.reporterId },
            request: {
                headers: {
                    "User-Agent": (report.environment && report.environment.userAgent) || ""
                }
            },
            extra: {
                _clipRawStack: report.error.stack || "",
                _clipOccurrences: report.occurrences,
                _clipExternalRevision: report.externalRevision
            }
        };
        var sessionPayload = {
            sid: sessionId,
            did: report.reporterId,
            init: false,
            started: sessionStartedIso,
            timestamp: sentAt,
            status: "errored",
            errors: 1,
            attrs: {
                release: report.gameVersion,
                environment: "production"
            }
        };
        return JSON.stringify(envHeader) + "\n" +
            JSON.stringify({ type: "event" }) + "\n" +
            JSON.stringify(eventPayload) + "\n" +
            JSON.stringify({ type: "session" }) + "\n" +
            JSON.stringify(sessionPayload);
    }

    function fit(payload) {
        if (payload.error && typeof payload.error.message === "string") {
            payload.error.message = cut(payload.error.message, 4000);
        }
        if (payload.error && typeof payload.error.stack === "string") {
            payload.error.stack = cut(payload.error.stack, 16000);
        }
        var sizeOf = function () { return new Blob([buildErrorEnvelope(payload)]).size; };
        if (sizeOf() <= 65536) return payload;
        while (payload.breadcrumbs && payload.breadcrumbs.length > 0 && sizeOf() > 65536) {
            payload.breadcrumbs.shift();
        }
        if (sizeOf() <= 65536) return payload;
        var stack = (payload.error && payload.error.stack) || "";
        var low = 0;
        var high = stack.length;
        while (low < high) {
            var mid = Math.ceil((low + high) / 2);
            payload.error.stack = cut(stack, mid);
            if (sizeOf() <= 65536) low = mid;
            else high = mid - 1;
        }
        payload.error.stack = cut(stack, low);
        if (sizeOf() > 65536 && payload.error.message) {
            var msg = payload.error.message;
            low = 1;
            high = msg.length;
            while (low < high) {
                var mid2 = Math.ceil((low + high) / 2);
                payload.error.message = cut(msg, mid2);
                if (sizeOf() <= 65536) low = mid2;
                else high = mid2 - 1;
            }
            payload.error.message = cut(msg, low);
        }
        return payload;
    }

    var key = "clip.error.v2." + engineKey + "." + config.projectId;
    var state;
    var reporterId;
    try {
        var hasValidAuth = /^[a-f0-9]{32}$/i.test(config.publicKey) || /^clip_tok_\S+$/.test(config.ingestToken);
        if (!config.projectId || !hasValidAuth ||
                !config.gameVersion || /[\r\n\u0000]/.test(config.gameVersion) ||
                config.gameVersion.length > 100) return;
        reporterId = window.localStorage.getItem("clip.error.reporterId");
        if (reporterId === null) {
            reporterId = randomId();
            window.localStorage.setItem("clip.error.reporterId", reporterId);
        }
        var saved = window.localStorage.getItem(key);
        state = saved === null ? { reports: [], retryAt: 0 } : JSON.parse(saved);
        if (!/^[a-f0-9]{32}$/.test(reporterId) || !Array.isArray(state.reports) ||
                state.reports.length > 20 || typeof state.retryAt !== "number" ||
                !isFinite(state.retryAt) || !state.reports.every(function (entry) {
                    return entry && typeof entry.signature === "string" && entry.report &&
                        entry.report.error && typeof entry.report.error.message === "string" &&
                        /^[a-f0-9]{32}$/.test(entry.report.externalId) &&
                        typeof entry.report.occurrences === "number" &&
                        isFinite(entry.report.occurrences) && entry.report.occurrences >= 1;
                })) return;
    } catch (error) {
        return;
    }

    var seen = Object.create(null);
    var attempted = Object.create(null);
    var updateAt = Object.create(null);
    var retries = 0;
    var sending = null;
    var stopped = false;
    var timer = null;
    var notified = false;
    state.reports.forEach(function (entry) { seen[entry.signature] = entry; });

    function parseRateLimitBackoffMs(xhr, category) {
        var nowMs = Date.now();
        var retryAfter = xhr.getResponseHeader("Retry-After");
        var until = /^\d+$/.test(retryAfter || "") ? nowMs + Number(retryAfter) * 1000 : Date.parse(retryAfter || "");
        var best = Math.max(nowMs + 60000, isFinite(until) ? until : 0);
        var sentryHeader = xhr.getResponseHeader("X-Sentry-Rate-Limits");
        if (sentryHeader) {
            var entries = String(sentryHeader).split(",");
            for (var i = 0; i < entries.length; i += 1) {
                var parts = entries[i].trim().split(":");
                var secs = Number(parts[0]);
                if (!isFinite(secs) || secs <= 0) continue;
                var cats = (parts[1] || "").trim();
                if (!cats || cats === "default" || cats.split(";").indexOf(category) !== -1) {
                    var cand = nowMs + secs * 1000;
                    if (cand > best) best = cand;
                }
            }
        }
        return best;
    }

    function sendStartupSession() {
        try {
            var gameVer = line(config.gameVersion, 100);
            var sessionGateKey = "clip.session.lastSent." + config.projectId + "." + gameVer;
            var nowMs = Date.now();
            try {
                var lastSent = Number(window.localStorage.getItem(sessionGateKey) || "0");
                if (isFinite(lastSent) && lastSent > 0 && nowMs - lastSent < 86400000) return;
                window.localStorage.setItem(sessionGateKey, String(nowMs));
            } catch (e) {}
            var nowIso = new Date().toISOString();
            var envHeader = {
                dsn: dsnUrl,
                sent_at: nowIso,
                sdk: { name: SDK_NAME, version: SDK_VERSION }
            };
            var sessionBody = {
                sid: sessionId,
                did: reporterId,
                init: true,
                started: sessionStartedIso,
                timestamp: nowIso,
                status: "ok",
                errors: 0,
                attrs: {
                    release: gameVer,
                    environment: "production"
                }
            };
            var payload = JSON.stringify(envHeader) + "\n" +
                JSON.stringify({ type: "session" }) + "\n" +
                JSON.stringify(sessionBody);
            var xhr = new XMLHttpRequest();
            xhr.onload = function () {
                if (xhr.status === 429) {
                    var backoffUntil = parseRateLimitBackoffMs(xhr, "session");
                    try {
                        window.localStorage.setItem(sessionGateKey, String(backoffUntil));
                    } catch (e) {}
                }
            };
            xhr.open("POST", envelopeEndpoint, true);
            xhr.timeout = 10000;
            xhr.setRequestHeader("X-Sentry-Auth", authHeader);
            xhr.setRequestHeader("Content-Type", "application/x-sentry-envelope");
            xhr.send(payload);
        } catch (e) {
        }
    }

    function save() {
        try {
            window.localStorage.setItem(key, JSON.stringify(state));
            return true;
        } catch (error) {
            return false;
        }
    }

    function notify() {
        if (notified) return;
        notified = true;
        function show() {
            var notice = document.createElement("div");
            notice.setAttribute("role", "status");
            notice.setAttribute("aria-live", "polite");
            notice.textContent = "エラーを作者に送りました";
            notice.style.cssText = "--clip-surface:#1e1e1e;--clip-ink:#f2f2f2;--clip-rule:#2e2e2e;" +
                "position:fixed;bottom:16px;right:16px;max-width:calc(100vw - 32px);" +
                "padding:8px 12px;border:1px solid var(--clip-rule);border-radius:6px;" +
                "background:var(--clip-surface);color:var(--clip-ink);font:inherit;font-size:12px;" +
                "line-height:1.5;pointer-events:none;z-index:2147483647;";
            document.body.appendChild(notice);
            window.setTimeout(function () { notice.remove(); }, 4000);
        }
        if (document.body) show();
        else document.addEventListener("DOMContentLoaded", show, { once: true });
    }

    function schedule() {
        if (stopped || timer !== null) return;
        var nextUpdate = Math.min.apply(null, state.reports.map(function (entry) {
            return updateAt[entry.report.externalId] || 0;
        }));
        var delay = Math.max(0, state.retryAt - Date.now(), nextUpdate - Date.now());
        timer = window.setTimeout(function () {
            timer = null;
            drain();
        }, Math.min(delay, 2147483647));
    }

    function drain() {
        if (stopped || sending || state.reports.length === 0) return;
        var entry = state.reports.filter(function (candidate) {
            return (updateAt[candidate.report.externalId] || 0) <= Date.now();
        })[0];
        if (!entry || state.retryAt > Date.now()) { schedule(); return; }
        var id = entry.report.externalId;
        if (attempted[id]) {
            if (retries >= 3) { stopped = true; return; }
            retries += 1;
        }
        attempted[id] = true;
        sending = entry;
        delete updateAt[id];
        var revision = entry.report.externalRevision;
        var xhr = new XMLHttpRequest();
        function failed() {
            sending = null;
            stopped = true;
        }
        xhr.onerror = failed;
        xhr.ontimeout = failed;
        xhr.onabort = failed;
        xhr.onload = function () {
            sending = null;
            if (xhr.status >= 200 && xhr.status < 300) {
                var index = state.reports.indexOf(entry);
                if (index !== -1 && entry.report.externalRevision === revision) state.reports.splice(index, 1);
                delete attempted[id];
                state.retryAt = 0;
                if (!save()) stopped = true;
                notify();
                drain();
            } else if (xhr.status === 429) {
                state.retryAt = parseRateLimitBackoffMs(xhr, "error");
                if (!save() || retries >= 3) stopped = true;
                else schedule();
            } else failed();
        };
        try {
            var fitted = fit(entry.report);
            xhr.open("POST", envelopeEndpoint, true);
            xhr.timeout = 15000;
            xhr.setRequestHeader("X-Sentry-Auth", authHeader);
            xhr.setRequestHeader("Content-Type", "application/x-sentry-envelope");
            xhr.send(buildErrorEnvelope(fitted));
        } catch (error) { failed(); }
    }

    function enqueue(entry) {
        state.reports.push(entry);
        if (state.reports.length > 20) state.reports.shift();
    }

    function capture(error, message, location) {
        try {
            var rawMessage = error && typeof error.message === "string" ? error.message : String(message);
            var text = mask(rawMessage).trim() || "Error";
            var errorName = line(error && error.name ? error.name : "Error", 200) || "Error";
            var stack = error && typeof error.stack === "string" ? mask(error.stack) : "";
            var header = error && error.name ? mask(error.name) + ": " + mask(rawMessage) : mask(rawMessage);
            var frames = stack === header ? [] : stack.indexOf(header + "\n") === 0 ?
                stack.slice(header.length + 1).split("\n") : stack.split("\n");
            var nonEmptyFrames = frames.filter(function (frame) { return frame.trim().length > 0; });
            var head = nonEmptyFrames[0] || mask(location);
            var signature = JSON.stringify([errorName, text, head]);
            var existing = seen[signature];
            if (existing) {
                existing.report.occurrences += 1;
                existing.report.externalRevision = existing.report.occurrences;
                var queued = state.reports.indexOf(existing) !== -1;
                if ((!queued || sending === existing) && !updateAt[existing.report.externalId]) {
                    updateAt[existing.report.externalId] = Date.now() + 60000;
                }
                if (!queued) enqueue(existing);
                save();
                drain();
                return;
            }
            var ua = navigator.userAgent || "";
            var platform = /Android/i.test(ua) ? "Android" : /iPhone|iPad|iPod/i.test(ua) ? "iOS" :
                /Win/i.test(ua) ? "Windows" : /Mac/i.test(ua) ? "macOS" : /Linux/i.test(ua) ? "Linux" : (navigator.platform || "Unknown");
            var formattedStack = nonEmptyFrames.length > 0
                ? errorName + ": " + text + "\n" + nonEmptyFrames.slice(0, 16).join("\n")
                : (location ? errorName + ": " + text + "\n    at " + mask(location) : "");
            var report = fit({
                engine: engineKey,
                engineVersion: engineVersion() || undefined,
                gameVersion: line(config.gameVersion, 100),
                error: {
                    name: errorName,
                    message: text,
                    stack: formattedStack || undefined
                },
                context: context(),
                breadcrumbs: breadcrumbs.slice(),
                environment: {
                    platform: line(platform, 100),
                    userAgent: line(ua, 300)
                },
                externalId: randomId(),
                externalRevision: 1,
                occurrences: 1,
                reporterId: reporterId,
                occurredAt: Date.now()
            });
            var entry = { signature: signature, report: report };
            seen[signature] = entry;
            enqueue(entry);
            if (save()) notify();
            drain();
        } catch (reportingError) {
        }
    }

    window.addEventListener("error", function (event) {
        if (!(event instanceof ErrorEvent)) return;
        capture(event.error, event.message, event.filename + ":" + event.lineno + ":" + event.colno);
    });
    window.addEventListener("unhandledrejection", function (event) {
        var reason = event.reason;
        var message = reason === null || typeof reason !== "object" ? String(reason) : Object.prototype.toString.call(reason);
        capture(reason, message, "");
    });

    installEngineHook(capture);
    sendStartupSession();
    drain();
})();
