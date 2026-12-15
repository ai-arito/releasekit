"use strict";

module.exports = class ClipErrorPlugin {
    constructor(TB) {
        this.TB = TB;
        this.name = TB.$.s("ReleaseKit エラー監視");
        this.plugin_text = TB.$.s("有効にするだけでスクリプトエラーを ReleaseKit へ自動送信します。");
        this.plugin_img = "no_image";
    }

    triggerInstall() {}

    defineComponents() { return {}; }
};
