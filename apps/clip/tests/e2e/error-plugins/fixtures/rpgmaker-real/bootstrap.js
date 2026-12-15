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
window.firePrintError = function (message, stack) {
  var error = makeError(message, stack);
  Graphics.printError("Error", message, error);
};
(async function () {
  window.originalPrintError = Graphics.printError;
  PluginManager.setup($plugins);
  var deadline = Date.now() + 10000;
  while (window.__clipRpgMakerErrorsInstalled !== true) {
    PluginManager.checkErrors();
    if (Date.now() >= deadline) {
      throw new Error("ClipErrorCollector installation timed out");
    }
    await new Promise(function (resolve) {
      window.setTimeout(resolve, 20);
    });
  }
  PluginManager.checkErrors();
  window.ready = true;
})().catch(function (error) {
  window.bootError = error.stack;
  console.error(error);
});
