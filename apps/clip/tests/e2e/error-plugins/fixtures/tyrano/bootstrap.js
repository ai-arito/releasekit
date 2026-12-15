window.ready = false;
window.nativeErrors = [];
window.kagErrors = [];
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
(async function () {
  var kag = tyrano.plugin.kag;
  window.TYRANO = { kag: kag };
  kag.ftag.kag = kag;
  kag.error = function (str) {
    window.kagErrors.push(String(str));
  };
  $.isHTTP = function (path) {
    return /^https?:/.test(path);
  };
  var scripts = [];
  var installed = false;
  kag.ftag.startTag = async function (name, pm) {
    if (installed) return;
    if (name !== "call") throw new Error("Unexpected " + name);
    var init = await (await fetch("data/scenario/" + pm.storage)).text();
    for (var row of init.trim().split(/\r?\n/)) {
      var match = /^\[loadjs storage="([^"]+)"\]$/.exec(row);
      if (match) {
        scripts.push(match[1]);
        await new Promise((resolve) => {
          tyrano.plugin.kag.tag.loadjs.start.call(
            { kag: { ftag: { nextOrder: resolve } } },
            { storage: match[1], type: "" },
          );
        });
      } else if (row !== "[return]")
        throw new Error("Unexpected init row " + row);
    }
    installed = true;
    kag.stat.current_scenario = "chapter01.ks";
    kag.ftag.array_tag = [
      { name: "label", pm: { label_name: "arrival" }, line: 10 },
      { name: "eval", pm: { exp: "f.hp += 1" }, line: 14 },
      { name: "label", pm: { label_name: "future" }, line: 20 },
    ];
    kag.ftag.current_order_index = 1;
    kag.ftag.startTag("jump", { storage: "chapter01.ks", target: "*arrival" });
    kag.ftag.startTag("bg", { storage: "forest.jpg" });
    window.installation = { first: first, init: init, scripts: scripts };
    window.ready = true;
  };
  var first = await (await fetch("data/scenario/first.ks")).text();
  var match = /^\[plugin name="([^"]+)"\]$/.exec(first.trim());
  if (!match) throw new Error("Invalid first.ks");
  tyrano.plugin.kag.tag.plugin.start.call(
    { kag: kag },
    { name: match[1], storage: "init.ks" },
  );
})().catch(function (error) {
  window.bootError = error.stack;
  console.error(error);
});
