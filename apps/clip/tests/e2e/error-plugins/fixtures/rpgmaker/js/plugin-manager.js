window.PluginManager = {
  _parameters: {},
  _scripts: [],
  parameters: function (name) {
    return this._parameters[name.toLowerCase()];
  },
  setup: async function (plugins) {
    for (const plugin of plugins) {
      if (plugin.status && !this._scripts.includes(plugin.name)) {
        this._parameters[plugin.name.toLowerCase()] = plugin.parameters;
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "js/plugins/" + plugin.name + ".js";
          script.async = false;
          script.onload = resolve;
          script.onerror = reject;
          document.body.appendChild(script);
        });
        this._scripts.push(plugin.name);
      }
    }
  },
};
