var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// package/dist/src/errors.js
var require_errors = __commonJS({
  "package/dist/src/errors.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.toPayload = exports.fromPayload = exports.DooTaskError = void 0;
    var CODES = [
      "unsupported",
      "cancelled",
      "permission_denied",
      "api_error",
      "invalid_args",
      "timeout",
      "version_mismatch",
      "auth_failed"
    ];
    var DooTaskError = class _DooTaskError extends Error {
      constructor(code, message = "", data) {
        super(message || code);
        this.name = "DooTaskError";
        this.code = code;
        this.data = data;
        Object.setPrototypeOf(this, _DooTaskError.prototype);
      }
    };
    exports.DooTaskError = DooTaskError;
    function fromPayload(raw) {
      const error = raw && typeof raw === "object" ? raw : {};
      const code = CODES.includes(error.code) ? error.code : "api_error";
      return new DooTaskError(code, typeof error.message === "string" ? error.message : "", error.data);
    }
    exports.fromPayload = fromPayload;
    function toPayload(error) {
      if (error instanceof DooTaskError) {
        return error.data === void 0 ? { code: error.code, message: error.message } : { code: error.code, message: error.message, data: error.data };
      }
      return { code: "api_error", message: error instanceof Error ? error.message : String(error !== null && error !== void 0 ? error : "") };
    }
    exports.toPayload = toPayload;
  }
});

// package/dist/src/channel.js
var require_channel = __commonJS({
  "package/dist/src/channel.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.detectTransport = exports.isEnvelope = exports.PROTOCOL_VERSION = void 0;
    exports.PROTOCOL_VERSION = 2;
    function isEnvelope(value) {
      return !!value && typeof value === "object" && value.dootask === exports.PROTOCOL_VERSION && typeof value.kind === "string";
    }
    exports.isEnvelope = isEnvelope;
    function frameTransport() {
      let origin = "";
      return {
        channel: "frame",
        send(message) {
          window.parent.postMessage(message, origin || "*");
        },
        listen(receive) {
          window.addEventListener("message", (event) => {
            if (event.source !== window.parent || !isEnvelope(event.data)) {
              return;
            }
            if (!origin && event.data.kind === "welcome") {
              origin = event.origin;
            }
            if (event.origin === origin) {
              receive(event.data);
            }
          });
        }
      };
    }
    function injectTransport(host) {
      return {
        channel: host.channel,
        send(message) {
          host.postMessage(JSON.stringify(message));
        },
        listen(receive) {
          window.__dootaskReceive = (raw) => {
            let message;
            try {
              message = JSON.parse(raw);
            } catch (_a) {
              return;
            }
            if (isEnvelope(message)) {
              receive(message);
            }
          };
        }
      };
    }
    var LAUNCH_PARAM = "dootask_launch";
    var ORIGIN_PARAM = "dootask_origin";
    var ORIGIN_STORAGE_KEY = "__dootask_bridge_origin__";
    var TOAST_BAND_HEIGHT = 120;
    function readStorage(key) {
      var _a;
      try {
        return (_a = localStorage.getItem(key)) !== null && _a !== void 0 ? _a : "";
      } catch (_b) {
        return "";
      }
    }
    function writeStorage(key, value) {
      try {
        localStorage.setItem(key, value);
      } catch (_a) {
      }
    }
    function normalizeOrigin(value) {
      try {
        const url = new URL(value);
        return /^https?:$/.test(url.protocol) ? url.origin : "";
      } catch (_a) {
        return "";
      }
    }
    function takeBridgeLaunch() {
      var _a, _b;
      const url = new URL(window.location.href);
      const code = (_a = url.searchParams.get(LAUNCH_PARAM)) !== null && _a !== void 0 ? _a : "";
      const origin = normalizeOrigin((_b = url.searchParams.get(ORIGIN_PARAM)) !== null && _b !== void 0 ? _b : "");
      if (url.searchParams.has(LAUNCH_PARAM) || url.searchParams.has(ORIGIN_PARAM)) {
        url.searchParams.delete(LAUNCH_PARAM);
        url.searchParams.delete(ORIGIN_PARAM);
        window.history.replaceState(window.history.state, "", url.href);
      }
      if (code && origin) {
        writeStorage(ORIGIN_STORAGE_KEY, origin);
        return { origin, code };
      }
      const saved = readStorage(ORIGIN_STORAGE_KEY);
      return saved ? { origin: saved, code: "" } : null;
    }
    function whenBody(run) {
      if (document.body) {
        run(document.body);
      } else {
        document.addEventListener("DOMContentLoaded", () => run(document.body), { once: true });
      }
    }
    function bridgeTransport(origin, code) {
      const frame = document.createElement("iframe");
      frame.src = `${origin}/bridge`;
      frame.title = "DooTask";
      frame.setAttribute("aria-hidden", "true");
      Object.assign(frame.style, {
        position: "fixed",
        top: "0",
        left: "0",
        width: "100%",
        height: "100%",
        border: "0",
        margin: "0",
        padding: "0",
        zIndex: "2147483647",
        background: "transparent",
        colorScheme: "normal"
      });
      let focusBefore = null;
      const setOverlay = (mode) => {
        const shown = mode === "full" || mode === "toast";
        frame.style.visibility = shown ? "visible" : "hidden";
        frame.style.pointerEvents = shown ? "auto" : "none";
        frame.style.height = mode === "toast" ? `${TOAST_BAND_HEIGHT}px` : "100%";
        frame.setAttribute("aria-hidden", shown ? "false" : "true");
        if (mode === "full" && document.activeElement !== frame) {
          focusBefore = document.activeElement;
          frame.focus();
        } else if (mode !== "full" && focusBefore) {
          if (document.activeElement === frame && focusBefore instanceof HTMLElement) {
            focusBefore.focus();
          }
          focusBefore = null;
        }
      };
      setOverlay("hidden");
      let launchCode = code;
      let loaded = false;
      let welcomed = false;
      const sent = [];
      const post = (message) => {
        var _a;
        return (_a = frame.contentWindow) === null || _a === void 0 ? void 0 : _a.postMessage(message, origin);
      };
      frame.addEventListener("load", () => {
        loaded = true;
        if (welcomed) {
          return;
        }
        post({ dootask: exports.PROTOCOL_VERSION, kind: "bridge", action: "launch", code: launchCode });
        launchCode = "";
        sent.forEach(post);
      });
      whenBody((body) => body.appendChild(frame));
      return {
        channel: "bridge",
        helloTimeout: 3e4,
        send(message) {
          if (!welcomed) {
            sent.push(message);
          }
          if (loaded) {
            post(message);
          }
        },
        listen(receive, fail) {
          window.addEventListener("message", (event) => {
            var _a;
            if (event.source !== frame.contentWindow || event.origin !== origin) {
              return;
            }
            const data = event.data;
            if ((data === null || data === void 0 ? void 0 : data.dootask) !== exports.PROTOCOL_VERSION) {
              return;
            }
            if (data.kind !== "bridge") {
              if (isEnvelope(data)) {
                if (data.kind === "welcome") {
                  welcomed = true;
                  sent.length = 0;
                }
                receive(data);
              }
              return;
            }
            switch (data.action) {
              case "overlay":
                setOverlay(data.mode);
                break;
              case "open":
                if (typeof data.url === "string" && /^https?:\/\//i.test(data.url)) {
                  window.open(data.url, "_blank", "noopener");
                }
                break;
              case "fail":
                setOverlay("hidden");
                fail(String((_a = data.message) !== null && _a !== void 0 ? _a : ""));
                break;
            }
          });
        }
      };
    }
    function detectTransport() {
      if (typeof window === "undefined") {
        return null;
      }
      if (window.__dootaskHost) {
        return injectTransport(window.__dootaskHost);
      }
      if (window.parent && window.parent !== window) {
        return frameTransport();
      }
      const launch = takeBridgeLaunch();
      if (launch) {
        return bridgeTransport(launch.origin, launch.code);
      }
      return null;
    }
    exports.detectTransport = detectTransport;
  }
});

// package/dist/src/client.js
var require_client = __commonJS({
  "package/dist/src/client.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.appToken = exports.listenerCount = exports.listen = exports.call = exports.ready = exports.SDK_VERSION = void 0;
    var errors_1 = require_errors();
    var channel_1 = require_channel();
    exports.SDK_VERSION = "2.0.0";
    var HELLO_TIMEOUT = 1e4;
    var TOKEN_RENEW_BEFORE = 10 * 60 * 1e3;
    var transport = (0, channel_1.detectTransport)();
    var pendingCalls = /* @__PURE__ */ new Map();
    var functions = /* @__PURE__ */ new Map();
    var listeners = /* @__PURE__ */ new Map();
    var seq = 0;
    var session = null;
    var token = { value: "", expiredAt: 0 };
    var readyPromise = null;
    function nextId(prefix) {
      seq += 1;
      return `${prefix}_${seq}`;
    }
    function send(kind, body) {
      transport === null || transport === void 0 ? void 0 : transport.send(Object.assign({ dootask: channel_1.PROTOCOL_VERSION, kind }, body));
    }
    function serialize(value) {
      if (typeof value === "function") {
        const id = nextId("fn");
        functions.set(id, value);
        return { __fn: id };
      }
      if (Array.isArray(value)) {
        return value.map(serialize);
      }
      if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        const result = {};
        Object.keys(value).forEach((key) => {
          if (value[key] !== void 0) {
            result[key] = serialize(value[key]);
          }
        });
        return result;
      }
      return value;
    }
    async function onCallback(message) {
      const fn = functions.get(String(message.fn));
      try {
        if (!fn) {
          throw new errors_1.DooTaskError("unsupported", "callback is gone");
        }
        const value = await fn(...Array.isArray(message.args) ? message.args : []);
        send("callback_result", { id: message.id, value });
      } catch (error) {
        send("callback_result", { id: message.id, error: (0, errors_1.toPayload)(error) });
      }
    }
    async function onEvent(message) {
      var _a;
      const name = String(message.name);
      if (session) {
        if (name === "theme" || name === "language" || name === "safe_area" || name === "presentation" || name === "capsule") {
          session.state[name] = message.data;
          if (name === "presentation") {
            session.env.presentation = message.data;
          }
        } else if (name === "token" && message.data) {
          token = { value: String(message.data.token), expiredAt: Number(message.data.expired_at) || 0 };
        }
      }
      const handlers = Array.from((_a = listeners.get(name)) !== null && _a !== void 0 ? _a : []);
      if (message.id === void 0) {
        handlers.forEach((handler) => {
          try {
            handler(message.data);
          } catch (error) {
            console.error("[dootask]", error);
          }
        });
        return;
      }
      let value = true;
      for (const handler of handlers) {
        try {
          const result = await handler(message.data);
          if (result === false || typeof result === "string") {
            value = result;
            break;
          }
        } catch (error) {
          console.error("[dootask]", error);
        }
      }
      send("reply", { id: message.id, value });
    }
    function forwardEscape(event) {
      if (event.key !== "Escape" || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"))) {
        return;
      }
      setTimeout(() => {
        if (!event.defaultPrevented) {
          call("sdk.escape").catch(() => {
          });
        }
      });
    }
    function connect() {
      if (!transport) {
        return Promise.reject(new errors_1.DooTaskError("unsupported", "not running in DooTask"));
      }
      const channel = transport;
      return new Promise((resolve, reject) => {
        var _a;
        const timer = setTimeout(() => {
          reject(new errors_1.DooTaskError("unsupported", "no response from DooTask"));
        }, (_a = channel.helloTimeout) !== null && _a !== void 0 ? _a : HELLO_TIMEOUT);
        const fail = (reason) => {
          clearTimeout(timer);
          reject(new errors_1.DooTaskError("auth_failed", reason));
        };
        channel.listen((message) => {
          var _a2, _b, _c, _d;
          switch (message.kind) {
            case "welcome":
              clearTimeout(timer);
              if (message.protocol !== channel_1.PROTOCOL_VERSION) {
                reject(new errors_1.DooTaskError("version_mismatch", `DooTask speaks protocol ${message.protocol}`));
                return;
              }
              token = { value: String((_a2 = message.token) !== null && _a2 !== void 0 ? _a2 : ""), expiredAt: Number(message.token_expired_at) || 0 };
              session = {
                appid: String((_b = message.appid) !== null && _b !== void 0 ? _b : ""),
                key: String((_c = message.key) !== null && _c !== void 0 ? _c : ""),
                env: Object.assign(Object.assign({}, message.env), { channel: channel.channel }),
                state: (_d = message.state) !== null && _d !== void 0 ? _d : {},
                capabilities: Array.isArray(message.capabilities) ? message.capabilities : []
              };
              window.addEventListener("keydown", forwardEscape);
              resolve(session);
              break;
            case "result": {
              const pending = pendingCalls.get(String(message.id));
              if (pending) {
                pendingCalls.delete(String(message.id));
                if (message.error !== void 0) {
                  pending.reject((0, errors_1.fromPayload)(message.error));
                } else {
                  pending.resolve(message.value);
                }
              }
              break;
            }
            case "event":
              void onEvent(message);
              break;
            case "callback":
              void onCallback(message);
              break;
          }
        }, fail);
        send("hello", { sdk: exports.SDK_VERSION });
      });
    }
    function ready2() {
      if (!readyPromise) {
        readyPromise = connect();
      }
      return readyPromise;
    }
    exports.ready = ready2;
    async function call(method, ...args) {
      await ready2();
      return new Promise((resolve, reject) => {
        const id = nextId("c");
        pendingCalls.set(id, { resolve, reject });
        send("call", { id, method, args: serialize(args) });
      });
    }
    exports.call = call;
    function listen(name, handler) {
      let set = listeners.get(name);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        listeners.set(name, set);
      }
      set.add(handler);
      return () => {
        set === null || set === void 0 ? void 0 : set.delete(handler);
      };
    }
    exports.listen = listen;
    function listenerCount(name) {
      var _a, _b;
      return (_b = (_a = listeners.get(name)) === null || _a === void 0 ? void 0 : _a.size) !== null && _b !== void 0 ? _b : 0;
    }
    exports.listenerCount = listenerCount;
    async function appToken() {
      await ready2();
      if (token.expiredAt - Date.now() < TOKEN_RENEW_BEFORE) {
        const result = await call("getAppToken");
        token = { value: result.token, expiredAt: Number(result.expired_at) || 0 };
      }
      return token.value;
    }
    exports.appToken = appToken;
  }
});

// package/dist/src/api.js
var require_api = __commonJS({
  "package/dist/src/api.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.onCapsuleMenu = exports.setCapsuleMenus = exports.setCapsulePosition = exports.onCapsuleChange = exports.getCapsuleRect = exports.onPresentationChange = exports.getPresentation = exports.openWindow = exports.popout = exports.onNativeBack = exports.onBeforeClose = exports.close = exports.setTaskFields = exports.getTaskFields = exports.setHostPreference = exports.getHostPreference = exports.openApp = exports.openAI = exports.openSearch = exports.joinMeeting = exports.startMeeting = exports.createGroup = exports.openDialogWithUser = exports.openDialog = exports.addTask = exports.openTask = exports.download = exports.previewImage = exports.selectImage = exports.selectUsers = exports.dialog = exports.toast = exports.request = exports.fetchUsers = exports.getUserInfo = exports.getAppToken = exports.onSafeAreaChange = exports.getSafeArea = exports.onLanguageChange = exports.getLanguageList = exports.getLanguage = exports.onThemeChange = exports.getTheme = exports.getSystemInfo = exports.isSupported = exports.capabilities = exports.getEnv = exports.isHosted = exports.ready = void 0;
    var client_1 = require_client();
    var errors_1 = require_errors();
    async function state(name) {
      return (await (0, client_1.ready)()).state[name];
    }
    async function ready2() {
      return Object.assign({}, (await (0, client_1.ready)()).env);
    }
    exports.ready = ready2;
    async function isHosted2() {
      try {
        await (0, client_1.ready)();
        return true;
      } catch (_a) {
        return false;
      }
    }
    exports.isHosted = isHosted2;
    async function getEnv2() {
      return ready2();
    }
    exports.getEnv = getEnv2;
    async function capabilities2() {
      return [...(await (0, client_1.ready)()).capabilities];
    }
    exports.capabilities = capabilities2;
    async function isSupported2(name) {
      try {
        return (await (0, client_1.ready)()).capabilities.includes(name);
      } catch (_a) {
        return false;
      }
    }
    exports.isSupported = isSupported2;
    async function getSystemInfo2() {
      return Object.assign({}, await state("system"));
    }
    exports.getSystemInfo = getSystemInfo2;
    function getTheme2() {
      return state("theme");
    }
    exports.getTheme = getTheme2;
    function onThemeChange2(cb) {
      return (0, client_1.listen)("theme", cb);
    }
    exports.onThemeChange = onThemeChange2;
    function getLanguage2() {
      return state("language");
    }
    exports.getLanguage = getLanguage2;
    async function getLanguageList2() {
      return Object.assign({}, await state("languageList"));
    }
    exports.getLanguageList = getLanguageList2;
    function onLanguageChange2(cb) {
      return (0, client_1.listen)("language", cb);
    }
    exports.onLanguageChange = onLanguageChange2;
    async function getSafeArea2() {
      return Object.assign({ top: 0, bottom: 0 }, await state("safe_area"));
    }
    exports.getSafeArea = getSafeArea2;
    function onSafeAreaChange2(cb) {
      return (0, client_1.listen)("safe_area", cb);
    }
    exports.onSafeAreaChange = onSafeAreaChange2;
    function getAppToken2() {
      return (0, client_1.appToken)();
    }
    exports.getAppToken = getAppToken2;
    function getUserInfo2() {
      return (0, client_1.call)("getUserInfo");
    }
    exports.getUserInfo = getUserInfo2;
    function fetchUsers2(ids) {
      return (0, client_1.call)("fetchUsers", ids);
    }
    exports.fetchUsers = fetchUsers2;
    function request2(path, options = {}) {
      return (0, client_1.call)("request", path, Object.assign(Object.assign({}, options), { method: options.method === "POST" ? "post" : "get" }));
    }
    exports.request = request2;
    exports.toast = {
      success: (text) => (0, client_1.call)("toast.success", text),
      error: (text) => (0, client_1.call)("toast.error", text),
      warning: (text) => (0, client_1.call)("toast.warning", text),
      info: (text) => (0, client_1.call)("toast.info", text)
    };
    exports.dialog = {
      alert: (options) => (0, client_1.call)("dialog.alert", options),
      info: (options) => (0, client_1.call)("dialog.info", options),
      success: (options) => (0, client_1.call)("dialog.success", options),
      warning: (options) => (0, client_1.call)("dialog.warning", options),
      error: (options) => (0, client_1.call)("dialog.error", options),
      /** 确定返回 true，取消返回 false */
      confirm: async (options) => await (0, client_1.call)("dialog.confirm", options) === true
    };
    function selectUsers2(options = {}) {
      return (0, client_1.call)("selectUsers", options);
    }
    exports.selectUsers = selectUsers2;
    function selectImage2(options = {}) {
      return (0, client_1.call)("selectImage", options);
    }
    exports.selectImage = selectImage2;
    function previewImage2(urls, index = 0) {
      return (0, client_1.call)("previewImage", Array.isArray(urls) ? urls : [urls], index);
    }
    exports.previewImage = previewImage2;
    function download2(url) {
      return (0, client_1.call)("download", url);
    }
    exports.download = download2;
    function openTask2(id) {
      return (0, client_1.call)("openTask", id);
    }
    exports.openTask = openTask2;
    function addTask(params = {}) {
      return (0, client_1.call)("addTask", params);
    }
    exports.addTask = addTask;
    function openDialog2(id) {
      return (0, client_1.call)("openDialog", id);
    }
    exports.openDialog = openDialog2;
    function openDialogWithUser2(userid) {
      return (0, client_1.call)("openDialogWithUser", userid);
    }
    exports.openDialogWithUser = openDialogWithUser2;
    function createGroup(userids) {
      return (0, client_1.call)("createGroup", userids);
    }
    exports.createGroup = createGroup;
    function startMeeting(params = {}) {
      return (0, client_1.call)("startMeeting", params);
    }
    exports.startMeeting = startMeeting;
    function joinMeeting() {
      return (0, client_1.call)("joinMeeting");
    }
    exports.joinMeeting = joinMeeting;
    function openSearch2(keyword) {
      return (0, client_1.call)("openSearch", keyword);
    }
    exports.openSearch = openSearch2;
    function openAI2(params = {}) {
      return (0, client_1.call)("openAI", params);
    }
    exports.openAI = openAI2;
    function openApp2(appid, key, query) {
      return (0, client_1.call)("openApp", appid, key, query);
    }
    exports.openApp = openApp2;
    function getHostPreference(key) {
      return (0, client_1.call)("getHostPreference", key);
    }
    exports.getHostPreference = getHostPreference;
    function setHostPreference(key, value) {
      return (0, client_1.call)("setHostPreference", key, value);
    }
    exports.setHostPreference = setHostPreference;
    function getTaskFields(taskId) {
      return (0, client_1.call)("getTaskFields", taskId);
    }
    exports.getTaskFields = getTaskFields;
    function setTaskFields(taskId, values) {
      return (0, client_1.call)("setTaskFields", taskId, values);
    }
    exports.setTaskFields = setTaskFields;
    function close2() {
      return (0, client_1.call)("close");
    }
    exports.close = close2;
    function onBeforeClose2(cb) {
      const first = (0, client_1.listenerCount)("before_close") === 0;
      const off = (0, client_1.listen)("before_close", cb);
      if (first) {
        (0, client_1.call)("sdk.onBeforeClose", true).catch((error) => console.error("[dootask]", error));
      }
      return () => {
        off();
        if ((0, client_1.listenerCount)("before_close") === 0) {
          (0, client_1.call)("sdk.onBeforeClose", false).catch((error) => console.error("[dootask]", error));
        }
      };
    }
    exports.onBeforeClose = onBeforeClose2;
    var nativeBackHandlers = [];
    var stopNativeBack = null;
    var sentIndicator = null;
    function syncNativeBack() {
      var _a, _b;
      const indicator = (_b = (_a = nativeBackHandlers[nativeBackHandlers.length - 1]) === null || _a === void 0 ? void 0 : _a.indicator) !== null && _b !== void 0 ? _b : null;
      if (indicator === sentIndicator) {
        return;
      }
      sentIndicator = indicator;
      (0, client_1.call)("sdk.onNativeBack", indicator === null ? false : { indicator }).catch((error) => console.error("[dootask]", error));
    }
    function onNativeBack2(cb, options = {}) {
      const handler = { cb, indicator: options.indicator !== false };
      nativeBackHandlers.push(handler);
      if (!stopNativeBack) {
        stopNativeBack = (0, client_1.listen)("native_back", () => {
          var _a;
          try {
            (_a = nativeBackHandlers[nativeBackHandlers.length - 1]) === null || _a === void 0 ? void 0 : _a.cb();
          } catch (error) {
            console.error("[dootask]", error);
          }
        });
      }
      syncNativeBack();
      return () => {
        const index = nativeBackHandlers.indexOf(handler);
        if (index < 0) {
          return;
        }
        nativeBackHandlers.splice(index, 1);
        if (nativeBackHandlers.length === 0 && stopNativeBack) {
          stopNativeBack();
          stopNativeBack = null;
        }
        syncNativeBack();
      };
    }
    exports.onNativeBack = onNativeBack2;
    function popout2() {
      return (0, client_1.call)("popout");
    }
    exports.popout = popout2;
    function openWindow(url, options = {}) {
      if (!/^https?:\/\//i.test(url)) {
        return Promise.reject(new errors_1.DooTaskError("invalid_args", "url must be an absolute http(s) address"));
      }
      return (0, client_1.call)("openWindow", url, options);
    }
    exports.openWindow = openWindow;
    function getPresentation2() {
      return (0, client_1.call)("getPresentation");
    }
    exports.getPresentation = getPresentation2;
    function onPresentationChange2(cb) {
      return (0, client_1.listen)("presentation", cb);
    }
    exports.onPresentationChange = onPresentationChange2;
    async function getCapsuleRect2() {
      return Object.assign({ top: 0, right: 0, width: 0, height: 0 }, await state("capsule"));
    }
    exports.getCapsuleRect = getCapsuleRect2;
    function onCapsuleChange(cb) {
      return (0, client_1.listen)("capsule", cb);
    }
    exports.onCapsuleChange = onCapsuleChange;
    function setCapsulePosition(position) {
      return (0, client_1.call)("setCapsulePosition", position);
    }
    exports.setCapsulePosition = setCapsulePosition;
    function setCapsuleMenus(menus) {
      return (0, client_1.call)("setCapsuleMenus", menus);
    }
    exports.setCapsuleMenus = setCapsuleMenus;
    function onCapsuleMenu(cb) {
      return (0, client_1.listen)("capsule.menu", (data) => {
        var _a;
        return cb(String((_a = data === null || data === void 0 ? void 0 : data.value) !== null && _a !== void 0 ? _a : ""));
      });
    }
    exports.onCapsuleMenu = onCapsuleMenu;
  }
});

// entry.mjs
var import_api = __toESM(require_api(), 1);
var {
  ready,
  isHosted,
  getEnv,
  capabilities,
  isSupported,
  getSystemInfo,
  getTheme,
  onThemeChange,
  getLanguage,
  getLanguageList,
  onLanguageChange,
  getSafeArea,
  onSafeAreaChange,
  getAppToken,
  getUserInfo,
  fetchUsers,
  request,
  toast,
  dialog,
  selectUsers,
  selectImage,
  previewImage,
  download,
  openApp,
  openAI,
  openTask,
  openDialog,
  openDialogWithUser,
  openSearch,
  close,
  popout,
  onBeforeClose,
  onNativeBack,
  getCapsuleRect,
  getPresentation,
  onPresentationChange
} = import_api.default;
var entry_default = import_api.default;
export {
  capabilities,
  close,
  entry_default as default,
  dialog,
  download,
  fetchUsers,
  getAppToken,
  getCapsuleRect,
  getEnv,
  getLanguage,
  getLanguageList,
  getPresentation,
  getSafeArea,
  getSystemInfo,
  getTheme,
  getUserInfo,
  isHosted,
  isSupported,
  onBeforeClose,
  onLanguageChange,
  onNativeBack,
  onPresentationChange,
  onSafeAreaChange,
  onThemeChange,
  openAI,
  openApp,
  openDialog,
  openDialogWithUser,
  openSearch,
  openTask,
  popout,
  previewImage,
  ready,
  request,
  selectImage,
  selectUsers,
  toast
};
