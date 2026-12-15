window.ready = false;
window.nativeErrors = [];
window.addEventListener("error", function (event) {
  if (event instanceof ErrorEvent) {
    nativeErrors.push({
      message: event.message,
      prevented: event.defaultPrevented,
    });
    document.getElementById("browser-error").textContent = event.message;
  }
});
window.makeError = function (message, stack) {
  var error = new TypeError(message);
  if (stack !== undefined) error.stack = stack;
  return error;
};
window.fire = function (message, stack) {
  var error = makeError(message, stack);
  var event = new ErrorEvent("error", {
    error: error,
    message: "Uncaught TypeError: " + message,
    filename: "js/plugins/event.js",
    lineno: 12,
    colno: 4,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
window.Scene_Map = function Scene_Map() {};
window.SceneManager = {
  _scene: new window.Scene_Map(),
  goto: function (sceneClass) {
    this._scene = new sceneClass();
  },
  push: function (sceneClass) {
    this._scene = new sceneClass();
  },
};
window.Game_Map = function Game_Map() {};
window.Game_Map.prototype.setup = function (mapId) {
  this._mapId = mapId;
};
window.Game_Interpreter = function Game_Interpreter() {};
window.Game_Interpreter.prototype.setup = function (list, eventId) {
  this._eventId = eventId;
};
window.$dataMapInfos = [];
window.$dataMapInfos[7] = { id: 7, name: "森の入口" };
(async function () {
  window.$gameMap = new window.Game_Map();
  window.$gameMap._mapId = 7;
  window.$gameMap.mapId = function () {
    return this._mapId;
  };
  window.$gameMap._interpreter = new window.Game_Interpreter();
  window.$gameMap._interpreter._eventId = 4;
  window.$gameMap._interpreter.eventId = function () {
    return this._eventId;
  };
  window.originalPrintError = Graphics.printError;
  await PluginManager.setup($plugins);
  SceneManager.goto(window.Scene_Map);
  window.$gameMap.setup(7);
  window.$gameMap._interpreter.setup([], 4);
  window.ready = true;
})().catch(function (error) {
  window.bootError = error.stack;
  console.error(error);
});
