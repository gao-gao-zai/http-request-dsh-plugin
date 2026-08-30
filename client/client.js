window.__ModuleLoader__.load({
  id: "http-request-dsh-plugin",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var react = require("react");
    var react_jsx_runtime = require("react/jsx-runtime");
    var jsx = react_jsx_runtime.jsx;
    var jsxs = react_jsx_runtime.jsxs;
    var Fragment = react_jsx_runtime.Fragment;
    var primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var Button = primitives.Button;
    var Input = primitives.Input;
    var IconChevronDownOutline14 = primitives.IconChevronDownOutline14;
    var IconCloseOutline16 = primitives.IconCloseOutline16;
    var IconPlusOutline16 = primitives.IconPlusOutline16;
    var client_runtime = require("@deepseek-ai/dsh-client-runtime/client");
    var createSnapshotStore = client_runtime.createSnapshotStore;

    //#region Locale dictionaries
    var zh = {
      cardTitle: "HTTP 请求工具",
      cardDesc: "配置 http_request 工具的凭据白名单和返回限制。",
      credentialPrefixes: "凭据白名单前缀",
      credentialPrefixesHint: "只有以这些前缀开头的凭据目标才能被读取。",
      defaultMaxChars: "默认返回字符数",
      defaultMaxCharsHint: "不传 maxChars 时的默认值。",
      maxCharsLimit: "返回字符数上限",
      maxCharsLimitHint: "单次请求 maxChars 不能超过此值。",
      save: "保存",
      discard: "放弃",
      overridden: "已覆盖",
      reset: "重置",
      unsaved: "未保存",
      saving: "保存中…",
      saved: "已保存",
      failed: "保存失败",
      saveFailed: "保存失败",
      readOnly: "当前连接为只读，无法保存配置。",
      expand: "展开",
      collapse: "收起",
      addPrefix: "添加前缀",
      removePrefix: "移除",
      prefixPlaceholder: "输入前缀，例如 newapi/",
    };

    var en = {
      cardTitle: "HTTP Request",
      cardDesc: "Configure credential whitelist prefixes and return limits for the http_request tool.",
      credentialPrefixes: "Credential Whitelist Prefixes",
      credentialPrefixesHint: "Only targets starting with an allowed prefix can be read from the OS credential store.",
      defaultMaxChars: "Default Max Characters",
      defaultMaxCharsHint: "Default value when maxChars is not provided.",
      maxCharsLimit: "Max Characters Limit",
      maxCharsLimitHint: "A single request's maxChars cannot exceed this limit.",
      save: "Save",
      discard: "Discard",
      overridden: "Overridden",
      reset: "Reset",
      unsaved: "Unsaved",
      saving: "Saving…",
      saved: "Saved",
      failed: "Save failed",
      saveFailed: "Save failed",
      readOnly: "This connection is read-only; settings cannot be saved.",
      expand: "Expand",
      collapse: "Collapse",
      addPrefix: "Add prefix",
      removePrefix: "Remove",
      prefixPlaceholder: "Enter a prefix, e.g. newapi/",
    };

    //#region Helpers
    function nonNegativeInteger(value, fallback) {
      var number = Number(value);
      return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : fallback;
    }

    function cloneArray(arr) {
      if (!Array.isArray(arr)) return [];
      return arr.slice();
    }

    //#region Card form controller
    function HttpRequestCardForm(scope) {
      this.scope = scope;
      this.staged = {};
      this.saving = false;
      this.failed = false;
      this.store = createSnapshotStore(this.projection());
      var self = this;
      scope.subscribe(function () {
        self.publish();
      });
    }

    HttpRequestCardForm.prototype.projection = function () {
      var snapshot = this.scope.getSnapshot();
      var available = snapshot.status === "ready";
      return {
        available: available,
        writable: snapshot.writable,
        dirty: Object.keys(this.staged).length > 0,
        invalid: false,
        saving: this.saving,
        failed: this.failed,
        credentialPrefixes: this.arrayField("credentialPrefixes"),
        defaultMaxChars: this.scalarField("defaultMaxChars", function (v) { return typeof v === "number" ? String(v) : ""; }),
        maxCharsLimit: this.scalarField("maxCharsLimit", function (v) { return typeof v === "number" ? String(v) : ""; }),
      };
    };

    HttpRequestCardForm.prototype.scalarField = function (name, format) {
      var staged = this.staged[name];
      var snapshot = this.scope.getSnapshot();
      if (staged !== undefined) return { text: staged.text, overridden: !staged.clear, invalid: false };
      var value = snapshot.value;
      var user = snapshot.user;
      return {
        text: value !== undefined ? format(value[name]) : "",
        overridden: user !== undefined && Object.hasOwn(user, name),
        invalid: false,
      };
    };

    HttpRequestCardForm.prototype.arrayField = function (name) {
      var staged = this.staged[name];
      var snapshot = this.scope.getSnapshot();
      if (staged !== undefined) {
        return { items: staged.items, overridden: !staged.clear, invalid: false };
      }
      var value = snapshot.value;
      var user = snapshot.user;
      return {
        items: value !== undefined && Array.isArray(value[name]) ? cloneArray(value[name]) : [],
        overridden: user !== undefined && Object.hasOwn(user, name),
        invalid: false,
      };
    };

    HttpRequestCardForm.prototype.inject = function () {
      var self = this;
      return {
        hooks: { httpRequestCard: this.store },
        edit: function (field, text) { self.stage(field, text); },
        editArray: function (field, items) { self.stageArray(field, items); },
        resetField: function (field) { self.stageClear(field); },
        save: function () { self.save(); },
        discard: function () { self.discard(); },
      };
    };

    HttpRequestCardForm.prototype.stage = function (field, text) {
      this.staged[field] = { text: text, clear: false };
      this.failed = false;
      this.publish();
    };

    HttpRequestCardForm.prototype.stageArray = function (field, items) {
      this.staged[field] = { items: cloneArray(items), clear: false };
      this.failed = false;
      this.publish();
    };

    HttpRequestCardForm.prototype.stageClear = function (field) {
      var snapshot = this.scope.getSnapshot();
      var base = snapshot.base;
      if (field === "credentialPrefixes") {
        this.staged[field] = { items: Array.isArray(base && base.credentialPrefixes) ? cloneArray(base.credentialPrefixes) : [], clear: true };
      } else if (field === "defaultMaxChars") {
        this.staged[field] = { text: base && typeof base.defaultMaxChars === "number" ? String(base.defaultMaxChars) : "", clear: true };
      } else if (field === "maxCharsLimit") {
        this.staged[field] = { text: base && typeof base.maxCharsLimit === "number" ? String(base.maxCharsLimit) : "", clear: true };
      }
      this.failed = false;
      this.publish();
    };

    HttpRequestCardForm.prototype.save = async function () {
      var self = this;
      if (this.saving) return;
      this.saving = true;
      this.failed = false;
      this.publish();

      var fields = Object.keys(this.staged);
      var landed = true;
      for (var i = 0; i < fields.length; i++) {
        var field = fields[i];
        var staged = self.staged[field];
        try {
          var expected;
          if (field === "credentialPrefixes") {
            if (staged.clear) {
              await self.scope.unset(field);
              expected = void 0;
            } else {
              expected = cloneArray(staged.items);
              await self.scope.set(field, expected);
            }
          } else if (staged.clear) {
            await self.scope.unset(field);
            expected = void 0;
          } else {
            expected = nonNegativeInteger(staged.text, 0);
            await self.scope.set(field, expected);
          }

          // SettingsScope can settle after a rejected Host response, so reload
          // and verify the user layer instead of treating settlement as success.
          await self.scope.load();
          var user = self.scope.getSnapshot().user;
          var actual = user === void 0 ? void 0 : user[field];
          var matches = expected === void 0
            ? actual === void 0
            : Array.isArray(expected)
              ? Array.isArray(actual) && expected.length === actual.length && expected.every(function (item, index) { return item === actual[index]; })
              : actual === expected;
          if (!matches) landed = false;
        } catch (_err) {
          landed = false;
        }
      }

      if (landed) self.staged = {};
      self.saving = false;
      self.failed = !landed;
      self.publish();
    };

    HttpRequestCardForm.prototype.discard = function () {
      if (Object.keys(this.staged).length === 0 && !this.failed) return;
      this.staged = {};
      this.failed = false;
      this.publish();
    };

    HttpRequestCardForm.prototype.publish = function () {
      var snapshot = this.projection();
      this.store.set(snapshot);
    };

    HttpRequestCardForm.prototype.dispose = function () {
      this.scope.dispose();
    };

    //#region Card component
    function HttpRequestCard(props) {
      var t = props.t;
      var state = props.useHttpRequestCard(function (snapshot) { return snapshot; });
      var openState = react.useState(false);
      var open = openState[0];
      var setOpen = openState[1];

      if (!state.available) return null;

      return jsxs("li", {
        style: {
          listStyle: "none",
          border: "1px solid var(--dsw-alias-border-l2, #e5e7eb)",
          borderRadius: "8px",
          marginBottom: "10px",
          maxWidth: "640px",
        },
        children: [
          jsxs("button", {
            type: "button",
            style: {
              display: "flex",
              alignItems: "center",
              gap: "8px",
              width: "100%",
              padding: "12px 16px",
              background: "none",
              border: "none",
              cursor: "pointer",
              fontSize: "13px",
              color: "var(--dsw-alias-label-primary)",
              textAlign: "left",
            },
            "aria-expanded": open,
            "aria-label": t(open ? "collapse" : "expand") + ": " + t("cardTitle"),
            onClick: function () {
              setOpen(!open);
            },
            children: [
              jsxs("span", {
                style: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 },
                children: [
                  jsx("span", {
                    style: { fontWeight: 600, fontSize: "14px" },
                    children: t("cardTitle"),
                  }),
                  jsx("span", {
                    style: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" },
                    children: t("cardDesc"),
                  }),
                ],
              }),
              state.dirty ? jsx("span", {
                style: { fontSize: "11px", color: "var(--dsw-alias-state-warning, #b45309)", whiteSpace: "nowrap" },
                children: t("unsaved"),
              }) : null,
              jsx(IconChevronDownOutline14, {
                style: {
                  flexShrink: 0,
                  transform: open ? "rotate(180deg)" : "rotate(0deg)",
                  transition: "transform 0.15s ease",
                  color: "var(--dsw-alias-label-secondary)",
                },
              }),
            ],
          }),
          open ? jsxs("div", {
            style: { padding: "0 16px 14px 16px" },
            children: [
              !state.writable ? jsx("p", {
                style: { fontSize: "12px", color: "var(--dsw-alias-state-danger, #dc2626)", margin: "0 0 10px 0" },
                role: "status",
                children: t("readOnly"),
              }) : null,
              jsx(PrefixListField, {
                t: t,
                field: state.credentialPrefixes,
                disabled: !state.writable || state.saving,
                label: "credentialPrefixes",
                hint: "credentialPrefixesHint",
                onEdit: function (items) { props.editArray("credentialPrefixes", items); },
                onReset: function () { props.resetField("credentialPrefixes"); },
              }),
              jsx(ScalarField, {
                t: t,
                field: state.defaultMaxChars,
                disabled: !state.writable || state.saving,
                onEdit: function (text) { props.edit("defaultMaxChars", text); },
                onReset: function () { props.resetField("defaultMaxChars"); },
                label: "defaultMaxChars",
                hint: "defaultMaxCharsHint",
                inputId: "http-request-default-max-chars",
                numeric: true,
              }),
              jsx(ScalarField, {
                t: t,
                field: state.maxCharsLimit,
                disabled: !state.writable || state.saving,
                onEdit: function (text) { props.edit("maxCharsLimit", text); },
                onReset: function () { props.resetField("maxCharsLimit"); },
                label: "maxCharsLimit",
                hint: "maxCharsLimitHint",
                inputId: "http-request-max-chars-limit",
                numeric: true,
              }),
              jsxs("div", {
                style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "16px" },
                children: [
                  state.failed ? jsx("p", {
                    style: { color: "var(--dsw-alias-state-danger, #dc2626)", fontSize: "12px", margin: "0", flex: 1 },
                    role: "status",
                    children: t("saveFailed"),
                  }) : null,
                  jsx("button", {
                    type: "button",
                    disabled: !state.dirty || state.saving,
                    onClick: function () { props.discard(); },
                    style: {
                      padding: "4px 12px",
                      fontSize: "12px",
                      borderRadius: "6px",
                      border: "1px solid var(--dsw-alias-border-l2, #d9dde3)",
                      background: "none",
                      cursor: "pointer",
                      color: "var(--dsw-alias-label-secondary)",
                    },
                    children: t("discard"),
                  }),
                  jsx("button", {
                    type: "button",
                    disabled: !state.dirty || state.invalid || state.saving,
                    onClick: function () { props.save(); },
                    style: {
                      padding: "4px 12px",
                      fontSize: "12px",
                      borderRadius: "6px",
                      border: "none",
                      background: "var(--dsw-alias-brand-primary, #4f6ef7)",
                      color: "#fff",
                      cursor: "pointer",
                    },
                    children: t(state.saving ? "saving" : "save"),
                  }),
                ],
              }),
            ],
          }) : null,
        ],
      });
    }

    // Single-value field (number / text)
    function ScalarField(props) {
      var t = props.t;
      var field = props.field;
      var disabled = props.disabled;
      return jsxs("div", {
        style: { marginTop: "12px" },
        children: [
          jsxs("label", {
            style: { display: "block", fontSize: "12px", fontWeight: 500, color: "var(--dsw-alias-label-secondary)", marginBottom: "4px" },
            children: [
              t(props.label),
              field.overridden ? jsx("span", { style: { color: "var(--dsw-alias-brand-primary)", marginLeft: "6px", fontSize: "11px" }, children: t("overridden") }) : null,
            ],
          }),
          jsxs("div", { style: { display: "flex", gap: "6px", alignItems: "center" }, children: [
            jsx(Input, {
              id: props.inputId,
              type: props.numeric ? "number" : "text",
              value: field.text,
              disabled: disabled,
              style: { flex: 1, maxWidth: props.numeric ? "200px" : "none" },
              onInput: function (e) { props.onEdit(e.target.value); },
            }),
            field.overridden ? jsx(Button, {
              size: "small",
              variant: "secondary",
              disabled: disabled,
              onClick: function () { props.onReset(); },
              children: t("reset"),
            }) : null,
          ] }),
          jsx("p", {
            style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary)", margin: "2px 0 0 0" },
            children: t(props.hint),
          }),
        ],
      });
    }

    // List field for credential prefixes
    function PrefixListField(props) {
      var t = props.t;
      var field = props.field;
      var disabled = props.disabled;
      var items = field.items;

      function updateItem(index, value) {
        var next = cloneArray(items);
        next[index] = value;
        props.onEdit(next);
      }

      function removeItem(index) {
        var next = cloneArray(items);
        next.splice(index, 1);
        props.onEdit(next);
      }

      function addItem() {
        var next = cloneArray(items);
        next.push("");
        props.onEdit(next);
      }

      return jsxs("div", {
        style: { marginTop: "12px" },
        children: [
          jsxs("label", {
            style: { display: "block", fontSize: "12px", fontWeight: 500, color: "var(--dsw-alias-label-secondary)", marginBottom: "4px" },
            children: [
              t(props.label),
              field.overridden ? jsx("span", { style: { color: "var(--dsw-alias-brand-primary)", marginLeft: "6px", fontSize: "11px" }, children: t("overridden") }) : null,
            ],
          }),
          jsx("div", {
            style: { display: "flex", flexDirection: "column", gap: "4px" },
            children: items.map(function (item, index) {
              return jsxs("div", {
                key: index,
                style: { display: "flex", gap: "4px", alignItems: "center" },
                children: [
                  jsx(Input, {
                    value: item,
                    disabled: disabled,
                    placeholder: t("prefixPlaceholder"),
                    style: { flex: 1 },
                    onInput: function (e) { updateItem(index, e.target.value); },
                  }),
                  jsx(Button, {
                    size: "small",
                    variant: "secondary",
                    disabled: disabled,
                    title: t("removePrefix"),
                    onClick: function () { removeItem(index); },
                    children: jsx(IconCloseOutline16, {}),
                  }),
                ],
              });
            }),
          }),
          jsxs("div", {
            style: { display: "flex", gap: "6px", marginTop: "4px" },
            children: [
              jsx(Button, {
                size: "small",
                variant: "secondary",
                disabled: disabled,
                onClick: function () { addItem(); },
                children: jsxs(Fragment, { children: [jsx(IconPlusOutline16, {}), " ", t("addPrefix")] }),
              }),
              field.overridden ? jsx(Button, {
                size: "small",
                variant: "secondary",
                disabled: disabled,
                onClick: function () { props.onReset(); },
                children: t("reset"),
              }) : null,
            ],
          }),
          jsx("p", {
            style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary)", margin: "2px 0 0 0" },
            children: t(props.hint),
          }),
        ],
      });
    }

    //#region Plugin exports
    var name = "http-request-dsh-plugin-client";
    var inject = ["slots", "settingsScope", "locale"];

    function apply(ctx) {
      var NS = "http-request-mcp";

      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: zh, en: en });
      }, "http-request-dsh-plugin: locale");

      var scope = ctx.settingsScope.bind({ namespace: "http-request-mcp" });
      var form = new HttpRequestCardForm(scope);

      ctx.effect(function () {
        return ctx.slots.inject("settings.plugin.item", function () {
          return ctx.slots.register(
            {
              name: "settings.plugin.item",
              key: "http-request-mcp",
              locale: NS,
              inject: function () { return form.inject(); },
            },
            HttpRequestCard
          );
        });
      }, "http-request-dsh-plugin: card registration");

      ctx.effect(function () {
        return function () {
          form.dispose();
        };
      }, "http-request-dsh-plugin: form cleanup");
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});