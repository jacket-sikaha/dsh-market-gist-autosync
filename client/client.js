window.__ModuleLoader__.load({
  id: "dsh-market-gist-autosync",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require("react");

    // -- minimal same-origin fetch helper --------------------------------------
    function api(path) {
      var relative = path.replace(/^\/+/, "");
      if (typeof document === "undefined") return "/" + relative;
      return new URL(relative, document.baseURI).pathname;
    }

    function rpc(action, extra) {
      var body = { action: action };
      if (extra !== undefined) body = Object.assign({}, body, extra);
      return fetch(api("/dsh-market-gist-autosync/rpc"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then(function (res) {
        return res.json().catch(function () {
          return { ok: false, code: "other", error: "HTTP " + res.status };
        });
      });
    }

    // -- tiny UI primitives (no external deps) ---------------------------------
    function SectionTitle(props) {
      var isDirty = !!props.dirty;
      return React.createElement(
        "div",
        {
          style: {
            margin: "18px 0 6px",
            fontSize: 13,
            fontWeight: 600,
            color: "var(--gmp-ink)",
            display: "flex",
            alignItems: "center",
            gap: 6,
          },
        },
        React.createElement("span", {
          style: {
            display: "inline-block",
            width: 3,
            height: 14,
            background: "var(--gmp-accent)",
            borderRadius: 2,
          },
        }),
        // 标题文字包裹一层 relative，红点用 absolute 定位到文字右上角
        React.createElement(
          "span",
          { style: { position: "relative" } },
          props.children,
          isDirty
            ? React.createElement("span", {
                title: "有未保存的修改",
                style: {
                  position: "absolute",
                  top: 2,
                  right: -8,
                  width: 5,
                  height: 5,
                  borderRadius: "50%",
                  background: "var(--gmp-accent)",
                },
              })
            : null,
        ),
      );
    }

    function Hint(props) {
      return React.createElement(
        "div",
        { style: { fontSize: 11, color: "var(--gmp-ink-3)", marginBottom: 8 } },
        props.children,
      );
    }

    function Field(props) {
      return React.createElement(
        "div",
        { style: { marginBottom: 12 } },
        React.createElement(
          "label",
          {
            style: {
              display: "block",
              fontSize: 12,
              color: "var(--gmp-ink-2)",
              marginBottom: 4,
            },
          },
          props.label,
        ),
        React.createElement("input", {
          type: props.type || "text",
          value: props.value,
          placeholder: props.placeholder,
          onChange: function (e) {
            props.onChange(e.target.value);
          },
          style: {
            width: "100%",
            boxSizing: "border-box",
            padding: "7px 10px",
            fontSize: 13,
            border: "1px solid var(--gmp-line-strong)",
            borderRadius: 6,
            background: "var(--gmp-card)",
            color: "var(--gmp-ink)",
          },
        }),
        props.hint
          ? React.createElement(
              "div",
              { style: { fontSize: 11, color: "var(--gmp-ink-3)", marginTop: 3 } },
              props.hint,
            )
          : null,
      );
    }

    function Toggle(props) {
      return React.createElement(
        "label",
        {
          style: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 12,
            cursor: "pointer",
          },
        },
        React.createElement("input", {
          type: "checkbox",
          checked: props.value,
          onChange: function (e) {
            props.onChange(e.target.checked);
          },
        }),
        React.createElement("span", { style: { fontSize: 13 } }, props.label),
      );
    }

    function Button(props) {
      return React.createElement(
        "button",
        {
          type: "button",
          onClick: props.onClick,
          disabled: props.disabled,
          style: {
            padding: "7px 14px",
            fontSize: 13,
            borderRadius: 6,
            cursor: props.disabled ? "default" : "pointer",
            border: "1px solid var(--gmp-accent)",
            background: props.primary === false ? "var(--gmp-card)" : "var(--gmp-accent)",
            color: props.primary === false ? "var(--gmp-accent)" : "var(--gmp-btn-fg)",
            opacity: props.disabled ? 0.5 : 1,
            marginRight: 8,
          },
        },
        props.children,
      );
    }

    function fmtBytes(n) {
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
      return (n / 1024 / 1024).toFixed(2) + " MB";
    }
    function fmtTime(iso) {
      if (!iso) return "-";
      var d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      function p(x) {
        return String(x).padStart(2, "0");
      }
      return (
        d.getFullYear() +
        "-" +
        p(d.getMonth() + 1) +
        "-" +
        p(d.getDate()) +
        " " +
        p(d.getHours()) +
        ":" +
        p(d.getMinutes())
      );
    }
    // 相对时间：用于「上次备份：x 分钟前」
    function fmtAgo(iso) {
      if (!iso) return "-";
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "-";
      var sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
      if (sec < 60) return "刚刚";
      var min = Math.floor(sec / 60);
      if (min < 60) return min + " 分钟前";
      var hr = Math.floor(min / 60);
      if (hr < 24) return hr + " 小时前";
      var day = Math.floor(hr / 24);
      if (day < 30) return day + " 天前";
      return fmtTime(iso);
    }

    function sumBytes(items) {
      var total = 0;
      for (var i = 0; i < items.length; i++) total += items[i].bytes;
      return total;
    }

    // 用时：恢复进度里显示 12.4s / 1 分 05 秒
    function fmtDuration(ms) {
      if (!isFinite(ms) || ms < 0) return "-";
      var sec = ms / 1000;
      if (sec < 60) return sec.toFixed(1) + "s";
      var min = Math.floor(sec / 60);
      var rest = Math.round(sec - min * 60);
      return min + " 分 " + (rest < 10 ? "0" + rest : rest) + " 秒";
    }

    // -- 纸 · 墨 · 朱：插件自己的主题层 -------------------------------------------
    // 所有颜色只在这里定义。浅色是宣纸、墨字、朱砂印；深色是夜读的靛墨。
    // 宿主页面其余部分不受影响：变量挂在 .gmp-root 上，弹窗都渲染在它内部。
    var GMP_LIGHT = [
      "--gmp-page:#f3ecdd;",
      "--gmp-card:#fffdf8;",
      "--gmp-bar:#f2ecdf;",
      "--gmp-input:#fffdf8;",
      "--gmp-ink:#1f1b16;",
      "--gmp-ink-2:#4d463b;",
      "--gmp-ink-3:#857b6a;",
      "--gmp-line:rgba(31,27,22,.12);",
      "--gmp-line-strong:rgba(31,27,22,.24);",
      "--gmp-accent:#c2452d;",
      "--gmp-moss:#3f6b52;",
      "--gmp-amber:#946416;",
      "--gmp-btn-bg:#1f1b16;",
      "--gmp-btn-fg:#fbf6ea;",
      "--gmp-chip:rgba(31,27,22,.05);",
      "--gmp-tint:rgba(194,69,45,.10);",
      "--gmp-tint-warn:rgba(148,100,22,.10);",
      "--gmp-tint-moss:rgba(63,107,82,.10);",
      "--gmp-shadow:rgba(74,52,24,.16);",
    ].join("");
    var GMP_DARK = [
      "--gmp-page:#12151b;",
      "--gmp-card:#1d2129;",
      "--gmp-bar:#12151a;",
      "--gmp-input:#1d2129;",
      "--gmp-ink:#efe8d8;",
      "--gmp-ink-2:#bcb4a3;",
      "--gmp-ink-3:#8b8476;",
      "--gmp-line:rgba(239,232,216,.12);",
      "--gmp-line-strong:rgba(239,232,216,.24);",
      "--gmp-accent:#e07157;",
      "--gmp-moss:#82b092;",
      "--gmp-amber:#d6a557;",
      "--gmp-btn-bg:#efe8d8;",
      "--gmp-btn-fg:#161920;",
      "--gmp-chip:rgba(239,232,216,.07);",
      "--gmp-tint:rgba(224,113,87,.14);",
      "--gmp-tint-warn:rgba(214,165,87,.13);",
      "--gmp-tint-moss:rgba(130,176,146,.14);",
      "--gmp-shadow:rgba(0,0,0,.45);",
    ].join("");
    var GMP_CSS = [
      ".gmp-root{" + GMP_LIGHT + "font-family:\"Noto Sans SC\",\"Microsoft YaHei UI\",\"PingFang SC\",\"Hiragino Sans GB\",sans-serif;color:var(--gmp-ink);background:radial-gradient(120% 80% at 0% 0%,var(--gmp-card) 0%,var(--gmp-page) 58%);border:1px solid var(--gmp-line);border-radius:16px;padding:14px 20px 20px;box-sizing:border-box;box-shadow:0 1px 0 rgba(255,255,255,.35) inset,0 10px 30px -22px var(--gmp-shadow);}",
      "@media (prefers-color-scheme:dark){.gmp-root{" + GMP_DARK + "}}",
      ".dark .gmp-root,[data-theme=\"dark\"] .gmp-root,[data-color-scheme=\"dark\"] .gmp-root{" + GMP_DARK + "}",
      ".gmp-root *{box-sizing:border-box}",
      ".gmp-root input,.gmp-root select,.gmp-root textarea{font-family:inherit;color:var(--gmp-ink);background:var(--gmp-input);}",
      ".gmp-root input::placeholder{color:var(--gmp-ink-3);opacity:.75}",
      ".gmp-root h2{font-family:\"Noto Serif SC\",\"Source Han Serif SC\",\"Songti SC\",\"STSong\",serif;letter-spacing:.02em}",
      ".gmp-root button{font-family:inherit}",
      ".gmp-root a{color:var(--gmp-accent)}",
      // 建议是一张浮动弹窗：盖在设置页上，正文里不再插一大块卡片。
      // 字体、圆角、按钮高度都与插件里的其他弹窗同一档（13px 正文 / 12px 注释），
      // 纸墨朱只留在底色、主按钮和右上角落章上，不再用海报式大标题。
      ".gmp-advisor-backdrop{position:fixed;inset:0;z-index:900;display:flex;padding:20px;background:rgba(15,23,42,.45);overflow-y:auto;animation:gmp-backdrop-in .18s ease both}",
      ".gmp-card{position:relative;width:min(460px,100%);margin:auto;flex:none;background:var(--gmp-card);border:1px solid var(--gmp-line-strong);border-radius:12px;padding:18px 20px 14px;box-shadow:0 20px 50px rgba(15,23,42,.28);overflow:hidden;animation:gmp-card-in .24s cubic-bezier(.2,.7,.2,1) both}",
      ".gmp-restore-dialog{width:min(600px,100%)}",
      ".gmp-card::before{content:\"\";position:absolute;left:0;top:0;height:2px;width:44%;background:linear-gradient(90deg,var(--gmp-accent),rgba(194,69,45,0) 100%)}",
      ".gmp-card.has-stamp .gmp-card-lead{padding-right:72px}",
      ".gmp-card:focus{outline:none}",
      ".gmp-card-lead{position:relative;z-index:1}",
      ".gmp-eyebrow{display:flex;align-items:center;gap:6px;font-size:11px;letter-spacing:.08em;color:var(--gmp-ink-3);font-weight:600}",
      ".gmp-eyebrow i{display:inline-block;width:5px;height:5px;border-radius:50%;background:var(--gmp-accent)}",
      ".gmp-h{font-family:inherit;font-weight:600;font-size:15px;line-height:1.55;margin:6px 0 4px;color:var(--gmp-ink);letter-spacing:0;overflow-wrap:anywhere}",
      ".gmp-num{font-family:\"Cascadia Mono\",\"JetBrains Mono\",Consolas,monospace;font-weight:600;color:var(--gmp-accent);font-size:.95em;letter-spacing:0;padding:0 1px}",
      ".gmp-sub{font-size:13px;line-height:1.7;color:var(--gmp-ink-2);margin:0}",
      ".gmp-sub .gmp-num{color:inherit;font-weight:600}",
      ".gmp-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:14px}",
      ".gmp-btn{appearance:none;border:1px solid transparent;border-radius:6px;padding:7px 14px;font-size:13px;font-weight:600;line-height:1.4;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:7px;transition:transform .12s ease,opacity .15s ease,background .15s ease}",
      ".gmp-btn:active{transform:translateY(1px)}",
      ".gmp-btn:disabled{opacity:.6;cursor:default}",
      ".gmp-btn-primary{background:var(--gmp-accent);color:var(--gmp-btn-fg)}",
      ".gmp-btn-primary:hover:not(:disabled){opacity:.9}",
      ".gmp-btn-ghost{background:transparent;color:var(--gmp-ink-2);font-weight:500}",
      ".gmp-btn-ghost:hover{background:var(--gmp-chip);color:var(--gmp-ink)}",
      ".gmp-spinner{width:11px;height:11px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:gmp-spin .7s linear infinite;display:inline-block}",
      ".gmp-more{display:flex;align-items:center;gap:8px;width:100%;margin-top:12px;padding:10px 0 0;background:none;border:none;border-top:1px solid var(--gmp-line);color:var(--gmp-ink-2);font-size:12px;cursor:pointer;text-align:left}",
      ".gmp-more:hover{color:var(--gmp-ink)}",
      ".gmp-plus{width:16px;height:16px;border-radius:50%;border:1px solid var(--gmp-line-strong);display:inline-flex;align-items:center;justify-content:center;font-size:12px;line-height:1;transition:transform .25s ease;flex:none}",
      ".gmp-more[aria-expanded=\"true\"] .gmp-plus{transform:rotate(45deg)}",
      ".gmp-more .gmp-hint{margin-left:auto;color:var(--gmp-ink-3);font-size:11px}",
      ".gmp-details{overflow:hidden}",
      ".gmp-details-in{margin-top:4px;animation:gmp-rise .24s ease both}",
      ".gmp-group{margin-top:12px}",
      ".gmp-group-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
      ".gmp-dot{width:5px;height:5px;border-radius:50%;flex:none;background:var(--gmp-ink-3)}",
      ".gmp-tone-ok .gmp-dot{background:var(--gmp-moss)}",
      ".gmp-tone-switch .gmp-dot{background:var(--gmp-accent)}",
      ".gmp-tone-warn .gmp-dot{background:var(--gmp-amber)}",
      ".gmp-tone-skip .gmp-dot{background:var(--gmp-ink-3)}",
      ".gmp-group-title{font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--gmp-ink)}",
      ".gmp-group-count{font-family:\"Cascadia Mono\",Consolas,monospace;font-size:11px;color:var(--gmp-ink-3)}",
      ".gmp-group-desc{font-size:12px;line-height:1.6;color:var(--gmp-ink-3);margin:2px 0 2px 11px}",
      ".gmp-row{display:grid;grid-template-columns:minmax(128px,184px) minmax(0,1fr);column-gap:14px;row-gap:2px;padding:7px 0;border-bottom:1px solid var(--gmp-line);animation:gmp-row-in .22s ease both}",
      ".gmp-row:last-child{border-bottom:none}",
      ".gmp-row-name{font-size:13px;font-weight:600;color:var(--gmp-ink);word-break:break-word;line-height:1.55}",
      ".gmp-vers{display:flex;align-items:center;flex-wrap:wrap;gap:5px;min-width:0}",
      ".gmp-ver{font-family:\"Cascadia Mono\",\"JetBrains Mono\",Consolas,monospace;font-size:11.5px;line-height:1.5;border-radius:4px;padding:1px 6px;word-break:break-all}",
      ".gmp-ver-same{color:var(--gmp-ink-2);background:var(--gmp-chip)}",
      ".gmp-ver-old{color:var(--gmp-ink-3);text-decoration:line-through;text-decoration-thickness:1px}",
      ".gmp-ver-arrow{color:var(--gmp-accent);font-size:11.5px;font-weight:700}",
      ".gmp-ver-new{color:var(--gmp-accent);background:var(--gmp-tint);font-weight:600}",
      ".gmp-ver-warn{color:var(--gmp-amber);background:var(--gmp-tint-warn);font-weight:600}",
      ".gmp-badge{font-size:10.5px;line-height:1.5;padding:1px 6px;border-radius:4px;color:var(--gmp-amber);background:var(--gmp-tint-warn);font-weight:600;white-space:nowrap}",
      ".gmp-tone-switch .gmp-badge{color:var(--gmp-accent);background:var(--gmp-tint)}",
      ".gmp-row-note{grid-column:1/-1;font-size:12px;line-height:1.6;color:var(--gmp-ink-3);margin:1px 0 0}",
      ".gmp-foot{margin:12px 0 0;font-size:11.5px;line-height:1.65;color:var(--gmp-ink-3)}",
      ".gmp-foot::before{content:\"※ \";color:var(--gmp-accent);font-weight:700}",
      ".gmp-stamp{position:absolute;right:18px;top:16px;width:52px;height:52px;border:2px solid currentColor;border-radius:7px;color:var(--gmp-accent);display:flex;align-items:center;justify-content:center;font-family:\"Noto Serif SC\",\"Songti SC\",serif;font-weight:700;font-size:13px;letter-spacing:.04em;writing-mode:vertical-rl;transform:rotate(5deg);animation:gmp-stamp-in .4s cubic-bezier(.2,1.4,.4,1) both;pointer-events:none;opacity:.9;box-shadow:inset 0 0 0 1px var(--gmp-card),inset 0 0 0 2.5px currentColor;z-index:2}",
      ".gmp-stamp.muted{color:var(--gmp-ink-3)}",
      ".gmp-linkbtn{appearance:none;background:none;border:none;padding:0;color:var(--gmp-accent);font-size:12px;font-weight:600;cursor:pointer;text-decoration:underline;text-underline-offset:3px}",
      ".gmp-rp-plugins{margin-top:10px;padding-top:6px;border-top:1px dashed var(--gmp-line)}",
      ".gmp-tabs{display:flex;gap:2px;overflow-x:auto;border-bottom:1px solid var(--gmp-line);scrollbar-width:thin}",
      ".gmp-tab{appearance:none;background:none;border:none;border-bottom:2px solid transparent;margin-bottom:-1px;padding:5px 8px 6px;font-size:12px;color:var(--gmp-ink-2);cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:4px;border-radius:4px 4px 0 0}",
      ".gmp-tab:hover{color:var(--gmp-ink);background:var(--gmp-chip)}",
      ".gmp-tab[aria-selected=\"true\"]{color:var(--gmp-ink);font-weight:600;border-bottom-color:var(--gmp-accent)}",
      ".gmp-tab:focus-visible{outline:2px solid var(--gmp-accent);outline-offset:-2px}",
      ".gmp-tab-count{font-family:\"Cascadia Mono\",\"JetBrains Mono\",Consolas,monospace;font-size:10.5px;color:var(--gmp-ink-3);font-weight:500}",
      ".gmp-plugin-list{height:clamp(180px,32vh,260px);overflow-y:auto;overscroll-behavior:contain;margin-top:2px;padding:2px 4px 2px 0;outline:none}",
      ".gmp-plugin-list:focus-visible{outline:2px solid var(--gmp-accent);outline-offset:2px;border-radius:4px}",
      ".gmp-plugin-row{display:flex;align-items:flex-start;gap:8px;padding:6px 2px;border-bottom:1px solid var(--gmp-line)}",
      ".gmp-plugin-row:last-child{border-bottom:none}",
      ".gmp-plugin-main{flex:1;min-width:0}",
      ".gmp-plugin-name{font-size:12.5px;font-weight:600;color:var(--gmp-ink);word-break:break-word;line-height:1.5}",
      ".gmp-plugin-meta{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:2px}",
      ".gmp-plugin-reason{font-size:11.5px;line-height:1.55;color:var(--gmp-ink-3);margin:2px 0 0}",
      ".gmp-pstatus{flex:none;font-size:10.5px;font-weight:600;line-height:1.5;padding:1px 6px;border-radius:4px;white-space:nowrap}",
      ".gmp-pstatus-ok,.gmp-pstatus-present{color:var(--gmp-moss);background:var(--gmp-tint-moss)}",
      ".gmp-pstatus-running{color:var(--gmp-accent);background:var(--gmp-tint)}",
      ".gmp-pstatus-failed{color:var(--gmp-btn-fg);background:var(--gmp-accent)}",
      ".gmp-pstatus-pending,.gmp-pstatus-skipped,.gmp-pstatus-unknown,.gmp-pstatus-unreached{color:var(--gmp-ink-3);background:var(--gmp-chip)}",
      ".gmp-pstatus-disabled{color:var(--gmp-amber);background:var(--gmp-tint-warn)}",
      ".gmp-policy{margin-top:12px;padding:10px 12px;border:1px solid var(--gmp-line);border-radius:8px;background:var(--gmp-chip)}",
      ".gmp-policy-title{font-size:12px;font-weight:600;color:var(--gmp-ink-2);margin:0 0 6px}",
      ".gmp-policy-options{display:flex;flex-wrap:wrap;gap:6px 14px}",
      ".gmp-policy-option{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--gmp-ink-2);cursor:pointer;padding:2px 0}",
      ".gmp-policy-option input{accent-color:var(--gmp-accent);margin:0}",
      ".gmp-policy-option:has(input:focus-visible){outline:2px solid var(--gmp-accent);outline-offset:2px;border-radius:4px}",
      ".gmp-policy-option:has(input:checked){color:var(--gmp-ink);font-weight:600}",
      ".gmp-policy-hint{margin:6px 0 0;font-size:11.5px;line-height:1.6;color:var(--gmp-ink-3)}",
      ".gmp-eyebrow.ok i{background:var(--gmp-moss)}",
      ".gmp-restore-dialog .gmp-plugin-list{height:236px;scrollbar-width:thin;scrollbar-color:var(--gmp-line-strong) transparent}",
      ".gmp-restore-dialog .gmp-plugin-list::-webkit-scrollbar{width:8px}",
      ".gmp-restore-dialog .gmp-plugin-list::-webkit-scrollbar-thumb{background:var(--gmp-line-strong);border-radius:4px}",
      ".gmp-hrow{display:flex;align-items:baseline;gap:10px;margin:6px 0 4px}",
      ".gmp-hrow .gmp-h{flex:1;min-width:0;margin:0}",
      ".gmp-time{font-family:\"Cascadia Mono\",\"JetBrains Mono\",Consolas,monospace;font-size:11px;font-weight:500;color:var(--gmp-ink-3);white-space:nowrap}",
      ".gmp-callout{margin-top:10px;padding:8px 12px;background:var(--gmp-tint-warn);border:1px solid var(--gmp-line-strong);border-radius:8px;font-size:12px;color:var(--gmp-amber);line-height:1.65}",
      ".gmp-callout b{display:block;font-weight:600}",
      ".gmp-errbox{margin-top:10px;padding:8px 12px;background:var(--gmp-tint);border:1px solid var(--gmp-line-strong);border-radius:8px;font-size:12px;color:var(--gmp-ink-2);line-height:1.65}",
      ".gmp-errbox b{display:block;color:var(--gmp-accent);font-weight:600}",
      ".gmp-bar{margin:12px 0 4px;height:4px;border-radius:2px;background:var(--gmp-line);overflow:hidden}",
      ".gmp-bar i{display:block;height:100%;border-radius:2px;background:var(--gmp-accent)}",
      ".gmp-bar-moss i{background:var(--gmp-moss)}",
      ".gmp-rail{margin-top:6px}",
      ".gmp-stage{display:flex;align-items:stretch;gap:8px;font-size:12.5px;line-height:1.5;min-height:22px}",
      ".gmp-stage-ic{position:relative;width:14px;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px}",
      ".gmp-stage-ic::before{content:\"\";position:absolute;left:50%;top:-3px;bottom:-3px;width:1px;background:var(--gmp-line);transform:translateX(-50%)}",
      ".gmp-stage:first-child .gmp-stage-ic::before{top:50%}",
      ".gmp-stage:last-child .gmp-stage-ic::before{bottom:50%}",
      ".gmp-stage-ic span{position:relative;z-index:1;background:var(--gmp-card);padding:0 1px;line-height:1}",
      ".gmp-stage-lb{color:var(--gmp-ink);flex:none}",
      ".gmp-stage-pending .gmp-stage-lb,.gmp-stage-unreached .gmp-stage-lb{color:var(--gmp-ink-3)}",
      ".gmp-stage-running .gmp-stage-lb{font-weight:600}",
      ".gmp-stage-fail .gmp-stage-lb{color:var(--gmp-accent);font-weight:600}",
      ".gmp-stage-dt{flex:1;text-align:right;font-size:11px;color:var(--gmp-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;align-self:center}",
      ".gmp-stage-fail .gmp-stage-dt{color:var(--gmp-accent)}",
      ".gmp-stage-ms{width:42px;text-align:right;font-family:\"Cascadia Mono\",\"JetBrains Mono\",Consolas,monospace;font-weight:500;font-size:11px;color:var(--gmp-ink-3);flex:none;align-self:center}",
      ".gmp-dlg-foot{display:flex;align-items:center;gap:8px;margin-top:12px;padding-top:10px;border-top:1px solid var(--gmp-line)}",
      ".gmp-dlg-foot .gmp-hint{font-size:11px;color:var(--gmp-ink-3)}",
      ".gmp-grow{flex:1}",
      ".gmp-strip{margin-top:10px;display:flex;align-items:center;gap:8px;padding:9px 10px;border:1px solid var(--gmp-line-strong);border-radius:8px;background:var(--gmp-chip);position:relative;overflow:hidden;appearance:none;width:100%;text-align:left;font:inherit;color:inherit;cursor:pointer}",
      ".gmp-strip-dot{width:7px;height:7px;border-radius:50%;flex:none}",
      ".gmp-strip-st{font-size:13px;font-weight:600;color:var(--gmp-ink);white-space:nowrap}",
      ".gmp-strip-st.gmp-tone-fail{color:var(--gmp-accent)}",
      ".gmp-strip-sm{font-size:11.5px;color:var(--gmp-ink-2);flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".gmp-strip-more{font-size:12px;font-weight:600;color:var(--gmp-accent);white-space:nowrap}",
      ".gmp-strip-track{position:absolute;left:0;right:0;bottom:0;height:2px;background:var(--gmp-line)}",
      ".gmp-strip-track i{display:block;height:100%;background:var(--gmp-accent);transition:width .3s ease}",
      "@keyframes gmp-pulse{0%,100%{opacity:1}50%{opacity:.35}}",
      ".gmp-pulse{animation:gmp-pulse 1.2s ease-in-out infinite}",
      "@keyframes gba-indeterminate{0%{transform:translateX(-120%)}100%{transform:translateX(320%)}}",
      "@keyframes gmp-backdrop-in{from{opacity:0}to{opacity:1}}",
      "@keyframes gmp-card-in{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}",
      "@keyframes gmp-rise{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}",
      "@keyframes gmp-row-in{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}",
      "@keyframes gmp-stamp-in{from{opacity:0;transform:rotate(5deg) scale(1.5)}to{opacity:.9;transform:rotate(5deg) scale(1)}}",
      "@keyframes gmp-spin{to{transform:rotate(360deg)}}",
      "@keyframes gmp-slide{from{transform:translateX(-100%)}to{transform:translateX(300%)}}",
      "@media (max-width:720px){.gmp-root{padding:12px 12px 16px}.gmp-advisor-backdrop{padding:12px}.gmp-card{padding:16px 16px 12px}.gmp-card.has-stamp .gmp-card-lead{padding-right:60px}.gmp-stamp{width:44px;height:44px;font-size:12px;right:14px;top:14px}.gmp-row{grid-template-columns:1fr;row-gap:3px}.gmp-more .gmp-hint{display:none}.gmp-actions .gmp-btn{flex:1 1 auto}}",
      "@media (max-width:720px){.gmp-plugin-list{height:clamp(150px,26vh,210px)}.gmp-policy-options{flex-direction:column;gap:4px}.gmp-restore-dialog .gmp-plugin-list{height:clamp(150px,26vh,210px)}}",
      ".gmp-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}",
      "@media (prefers-reduced-motion:reduce){.gmp-advisor-backdrop,.gmp-card,.gmp-details-in,.gmp-row,.gmp-stamp{animation:none}.gmp-spinner{animation-duration:2s}.gmp-pulse,.gmp-strip-track i,.gmp-bar i{animation:none}}",
    ].join("\n");

    // 把标题里的数字（版本号、个数）单独染成朱色等宽字，像批注里的朱笔圈点。
    function highlightNums(text) {
      var parts = String(text == null ? "" : text).split(/(\d[\w.\-]*)/g);
      return parts.map(function (part, i) {
        if (i % 2 === 1) {
          return React.createElement("span", { key: i, className: "gmp-num" }, part);
        }
        return part;
      });
    }

    var GMP_GROUPS = {
      backup: {
        switch: ["改记成适配的旧版本", "只改备份里记的版本，这台电脑上已装的不动"],
        skip: ["这份备份先不带", "已发布的版本里没有声明支持这台 DSH 的"],
        host: ["随 DSH 提供", "由 DSH 自带，备份不用记版本"],
        keep: ["适配这台 DSH", "备份里记下现在这个版本"],
        note: ["需要留意", "保留原来的版本范围，换机器后照原样尝试"],
      },
      restore: {
        switch: ["换成适配的旧版本", "原版本不适配，换成声明支持这台 DSH 的最新版"],
        skip: ["先跳过", "已发布的版本里没有声明支持这台 DSH 的"],
        host: ["随 DSH 提供", "由 DSH 自带，不用另装"],
        keep: ["原样恢复", "声明支持这台 DSH，版本不动"],
        note: ["需要留意", "仓库没法核对的插件，按你选的方式处理"],
      },
    };
    var GMP_TONE = { switch: "switch", skip: "skip", host: "ok", keep: "ok", note: "warn" };

    /**
     * 建议卡片。它只做五件事：说结论、给两个按钮、把明细收起来、
     * 做完盖章、取消后说清什么都没动。props.phase: suggest | working | done | cancelled。
     */
    function AdvisorCard(props) {
      var advice = props.advice;
      var phase = props.phase || "suggest";
      var mode = advice.mode === "backup" ? "backup" : "restore";
      var dialogRef = React.useRef(null);
      var openState = React.useState(false);
      var open = openState[0];
      var setOpen = openState[1];
      var items = Array.isArray(advice.items) ? advice.items : [];
      var counts = advice.counts || { keep: 0, switch: 0, skip: 0, note: 0 };
      var total = items.length;
      // 随 DSH 提供的插件只说明现状：不装、不记版本，不能算进“会备份/恢复的插件”。
      var hostCount = items.filter(function (it) { return it.action === "keep" && it.host === true; }).length;
      var versioned = total - hostCount;
      var restorable = versioned - (counts.skip || 0) - (counts.note || 0);
      var changes = (counts.switch || 0) + (counts.skip || 0);
      var isWorking = phase === "working";
      var policyPending = props.policyPending === true;
      var primaryLabel = "";
      if (isWorking) {
        primaryLabel = mode === "backup" ? "正在备份…" : "正在恢复…";
      } else if (mode === "backup") {
        if (advice.status === "ok" && changes > 0) primaryLabel = "按建议备份";
        else if (advice.status === "ok" && versioned === 0) primaryLabel = "只备份配置文件";
        else if (advice.status === "ok") primaryLabel = "备份这 " + versioned + " 个";
        else if (advice.status === "offline" && changes > 0) primaryLabel = "按建议备份";
        else primaryLabel = "照常备份";
      } else {
        if (advice.status === "ok" && restorable + (counts.note || 0) === 0) primaryLabel = "只恢复配置文件";
        else if (advice.status === "ok" && changes > 0) primaryLabel = "按建议恢复";
        else if (advice.status === "ok") primaryLabel = "按原样恢复";
        else primaryLabel = "照原样恢复";
      }
      var stamp = null;
      if (phase === "done") stamp = mode === "backup" ? "已备份" : "已恢复";
      else if (phase === "cancelled") stamp = "已取消";
      var eyebrow = mode === "backup" ? "备份 · 给你的建议" : "恢复 · 给你的建议";
      var headline = advice.headline;
      var sub = advice.sub;
      if (phase === "cancelled") {
        headline = "好，这次先不动。";
        sub = "没有上传，也没有改动任何东西。";
      } else if (phase === "done" && props.resultText) {
        sub = props.resultText;
      }
      var groups = ["switch", "skip", "keep", "note"].map(function (key) {
        return { key: key, rows: items.filter(function (it) {
          if (key === "keep") return it.action === "keep" && it.host !== true;
          return it.action === key;
        }) };
      }).filter(function (g) { return g.rows.length > 0; });
      if (hostCount > 0) {
        groups.splice(Math.min(2, groups.length), 0, {
          key: "host", rows: items.filter(function (it) { return it.action === "keep" && it.host === true; }),
        });
      }
      var labels = GMP_GROUPS[mode];
      var footnote = mode === "backup"
        ? "只改备份里记的版本。这台电脑上已经装好的插件，一个都不会动。"
        : "恢复只写配置并补装缺失依赖，不会先给已装插件做快照；只有配置文件写到一半失败、或依赖全部装不上且一个都没装成时，才回滚这次写入的文件。";

      // 模态浮窗：打开时锁住背景滚动、把焦点移进窗口；Esc 等于取消/收起，
      // 工作期间不能关；Tab 在窗口里的按钮之间循环。卸载时把焦点还给打开它的按钮。
      React.useEffect(function () {
        // 打开时按钮会先变禁用（查询建议要一点时间），浏览器会因此把焦点移走；
        // 所以优先用点击那一刻记下的按钮，卸载时焦点才还得回去。
        var opener = props.opener || document.activeElement;
        var previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        if (dialogRef.current) dialogRef.current.focus({ preventScroll: true });
        return function () {
          document.body.style.overflow = previousOverflow;
          if (opener && typeof opener.focus === "function" && !opener.disabled) {
            try { opener.focus({ preventScroll: true }); } catch (e) {}
          }
        };
      }, []);
      React.useEffect(function () {
        function onKeyDown(e) {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            // 进行中不能关窗，Esc 也被窗口吃掉，别让它顺带关掉宿主设置页。
            if (phase === "working") return;
            if (phase === "suggest") props.onCancel();
            else props.onDismiss();
            return;
          }
          if (e.key !== "Tab" || !dialogRef.current) return;
          var focusable = dialogRef.current.querySelectorAll(
            "button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex=\"-1\"])",
          );
          if (!focusable.length) {
            e.preventDefault();
            dialogRef.current.focus({ preventScroll: true });
            return;
          }
          var first = focusable[0];
          var last = focusable[focusable.length - 1];
          var active = document.activeElement;
          if (e.shiftKey) {
            if (active === first || !dialogRef.current.contains(active)) {
              e.preventDefault();
              last.focus();
            }
          } else if (active === last || active === dialogRef.current || !dialogRef.current.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
        document.addEventListener("keydown", onKeyDown, true);
        return function () {
          document.removeEventListener("keydown", onKeyDown, true);
        };
      });
      function onBackdropDown(e) {
        if (e.target !== e.currentTarget || phase === "working") return;
        if (phase === "suggest") props.onCancel();
        else props.onDismiss();
      }

      var actions;
      if (phase === "done") {
        actions = React.createElement("div", { className: "gmp-actions" },
          React.createElement("button", { type: "button", className: "gmp-linkbtn", onClick: props.onDismiss }, mode === "restore" ? "知道了" : "收起这张卡片"));
      } else if (phase === "cancelled") {
        actions = React.createElement("div", { className: "gmp-actions" },
          React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-primary", onClick: props.onReplan }, "重新看看"),
          React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-ghost", onClick: props.onDismiss }, "收起"));
      } else {
        actions = React.createElement("div", { className: "gmp-actions" },
          React.createElement("button", {
            type: "button", className: "gmp-btn gmp-btn-primary", disabled: isWorking || policyPending, onClick: props.onAccept,
          },
            isWorking ? React.createElement("span", { className: "gmp-spinner" }) : null,
            isWorking ? primaryLabel : (policyPending ? "正在按新的处理方式重新核对…" : (props.busy ? "请稍候…" : primaryLabel))),
          isWorking ? null : React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-ghost", onClick: props.onCancel }, "取消"));
      }

      var policy = null;
      if (mode === "restore" && counts.note > 0 && typeof props.notePolicy === "string") {
        var policyMeta = [
          { value: "disable", label: "装好但先禁用", hint: "先按备份装上，不启用；确认没问题后在插件页打开" },
          { value: "skip", label: "先跳过不装", hint: "不装这些插件，也不写进启动清单" },
          { value: "enable", label: "照原样启用", hint: "按备份原样安装并启用，风险自己确认" },
        ];
        var currentPolicy = props.notePolicy;
        var policyHint = "";
        for (var pi = 0; pi < policyMeta.length; pi++) {
          if (policyMeta[pi].value === currentPolicy) policyHint = policyMeta[pi].hint;
        }
        policy = React.createElement(
          "fieldset",
          { className: "gmp-policy" },
          React.createElement("legend", { className: "gmp-policy-title" }, "没法核对的 " + counts.note + " 个插件，恢复时怎么处理？"),
          React.createElement(
            "div",
            { className: "gmp-policy-options", role: "radiogroup", "aria-label": "没法核对的插件的处理方式" },
            policyMeta.map(function (opt) {
              return React.createElement(
                "label",
                { key: opt.value, className: "gmp-policy-option" },
                React.createElement("input", {
                  type: "radio",
                  name: "gmp-note-policy",
                  value: opt.value,
                  checked: currentPolicy === opt.value,
                  disabled: isWorking || policyPending,
                  onChange: function (e) {
                    if (typeof props.onNotePolicyChange === "function") props.onNotePolicyChange(e.target.value);
                  },
                }),
                opt.label,
              );
            }),
          ),
          React.createElement("p", { className: "gmp-policy-hint" }, policyHint + (policyPending ? "（正在按新选择重新核对…）" : "")),
        );
      }

      var details = null;
      if (open && total > 0) {
        details = React.createElement("div", { className: "gmp-details" },
          React.createElement("div", { className: "gmp-details-in" },
            groups.map(function (g) {
              var meta = labels[g.key];
              return React.createElement("div", { key: g.key, className: "gmp-group gmp-tone-" + GMP_TONE[g.key] },
                React.createElement("div", { className: "gmp-group-head" },
                  React.createElement("span", { className: "gmp-dot" }),
                  React.createElement("span", { className: "gmp-group-title" }, meta[0]),
                  React.createElement("span", { className: "gmp-group-count" }, g.rows.length + " 个")),
                React.createElement("div", { className: "gmp-group-desc" }, meta[1]),
                g.rows.map(function (it) {
                  var vers;
                  if (it.action === "switch") {
                    vers = [
                      React.createElement("span", { key: "o", className: "gmp-ver gmp-ver-old" }, it.from),
                      React.createElement("span", { key: "a", className: "gmp-ver-arrow" }, "→"),
                      React.createElement("span", { key: "n", className: "gmp-ver gmp-ver-new" }, it.to),
                    ];
                  } else if (it.action === "keep") {
                    vers = [React.createElement("span", { key: "s", className: "gmp-ver gmp-ver-same" }, it.from)];
                  } else if (it.action === "skip") {
                    vers = [
                      React.createElement("span", { key: "o", className: "gmp-ver gmp-ver-old" }, it.from),
                      React.createElement("span", { key: "b", className: "gmp-badge" }, mode === "backup" ? "不带" : "先跳过"),
                    ];
                  } else {
                    vers = [
                      React.createElement("span", { key: "w", className: "gmp-ver gmp-ver-warn" }, it.from),
                      React.createElement("span", { key: "b", className: "gmp-badge" }, it.title),
                    ];
                  }
                  return React.createElement("div", { key: it.name, className: "gmp-row" },
                    React.createElement("div", { className: "gmp-row-name" }, it.name),
                    React.createElement("div", { className: "gmp-vers" }, vers),
                    React.createElement("p", { className: "gmp-row-note" }, it.reason));
                }));
            }),
            React.createElement("p", { className: "gmp-foot" }, footnote)));
      }

      return React.createElement("div", { className: "gmp-advisor-backdrop", onMouseDown: onBackdropDown },
        React.createElement("div", {
          ref: dialogRef, tabIndex: -1, role: "dialog", "aria-modal": "true",
          "aria-labelledby": "gmp-advisor-title", "aria-describedby": "gmp-advisor-sub",
          "aria-busy": isWorking ? "true" : undefined,
          className: "gmp-card" + (stamp ? " has-stamp" : ""), "data-mode": mode, "data-phase": phase,
        },
          React.createElement("div", { className: "gmp-card-lead" },
            React.createElement("div", { className: "gmp-eyebrow" }, React.createElement("i"), eyebrow),
            React.createElement("div", { className: "gmp-h", id: "gmp-advisor-title", role: "heading", "aria-level": 3 }, highlightNums(headline)),
            React.createElement("p", { className: "gmp-sub", id: "gmp-advisor-sub" }, highlightNums(sub)),
            policy,
            actions),
          stamp ? React.createElement("div", { className: "gmp-stamp" + (phase === "cancelled" ? " muted" : ""), "aria-hidden": "true" }, stamp) : null,
          total > 0 ? React.createElement("button", {
            type: "button", className: "gmp-more", "aria-expanded": open ? "true" : "false",
            onClick: function () { setOpen(!open); },
          },
            React.createElement("span", { className: "gmp-plus" }, "+"),
            React.createElement("span", null, open ? "收起，不看了" : "展开看看这 " + total + " 个插件"),
            React.createElement("span", { className: "gmp-hint" }, open ? "" : "逐个看版本")) : null,
          details));
    }

    // 备份内容展示弹窗。主要 = 决定装哪些插件、怎么加载；备份插件列表 = 这些
    // 插件各自的名字与版本约束（恢复时就按它装）；次要只在真有其他配置时出现。
    function PreviewDialog(props) {
      var p = props.preview;
      var limit = props.limitBytes || 1048576;
      var rows = Array.isArray(p.entries) ? p.entries : [];
      var plugins = Array.isArray(p.plugins) ? p.plugins : [];
      var primary = rows.filter(function (r) {
        return r.tier === "primary";
      });
      var secondary = rows.filter(function (r) {
        return r.tier === "secondary";
      });
      var rest = Math.max(0, limit - p.totalBytes);

      // 分组统一成 {label, value} 行：文件组的右侧是体积，插件组的右侧是版本。
      function group(key, title, items, note, summary) {
        return React.createElement(
          "div",
          { key: key, style: { marginBottom: 16 } },
          React.createElement(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                marginBottom: 4,
              },
            },
            React.createElement(
              "span",
              { style: { fontSize: 12, fontWeight: 600, color: "var(--gmp-ink)" } },
              title,
            ),
            React.createElement(
              "span",
              { style: { fontSize: 11, color: "var(--gmp-ink-3)" } },
              summary || "共 " + items.length + " 项",
            ),
          ),
          note
            ? React.createElement(
                "div",
                {
                  style: {
                    fontSize: 11,
                    color: "var(--gmp-ink-3)",
                    marginBottom: 6,
                    lineHeight: 1.6,
                  },
                },
                note,
              )
            : null,
          items.length === 0
            ? React.createElement(
                "div",
                { style: { fontSize: 11, color: "var(--gmp-ink-3)" } },
                "（无）",
              )
            : items.map(function (r) {
                return React.createElement(
                  "div",
                  {
                    key: r.label,
                    style: {
                      display: "flex",
                      gap: 8,
                      alignItems: "baseline",
                      padding: "3px 0",
                      borderBottom: "1px dashed var(--gmp-line)",
                    },
                  },
                  React.createElement(
                    "span",
                    {
                      style: {
                        flex: 1,
                        fontSize: 11,
                        color: "var(--gmp-ink)",
                        wordBreak: "break-all",
                        fontFamily:
                          "ui-monospace, SFMono-Regular, Menlo, monospace",
                      },
                    },
                    r.label,
                  ),
                  React.createElement(
                    "span",
                    {
                      style: {
                        fontSize: 11,
                        color: "var(--gmp-ink-2)",
                        whiteSpace: "nowrap",
                        fontVariantNumeric: "tabular-nums",
                      },
                    },
                    r.value,
                  ),
                );
              }),
        );
      }

      function fileRows(items) {
        return items.map(function (r) {
          return { label: r.path, value: fmtBytes(r.bytes) };
        });
      }

      function pluginRows(items) {
        return items.map(function (r) {
          return { label: r.name, value: r.version || "—" };
        });
      }

      return React.createElement(
        "div",
        {
          onClick: props.onClose,
          style: {
            position: "fixed",
            inset: 0,
            background: "rgba(15,23,42,0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: 24,
          },
        },
        React.createElement(
          "div",
          {
            onClick: function (e) {
              e.stopPropagation();
            },
            style: {
              width: "min(560px, 100%)",
              maxHeight: "78vh",
              display: "flex",
              flexDirection: "column",
              background: "var(--gmp-card)",
              borderRadius: 10,
              boxShadow: "0 20px 50px rgba(15,23,42,0.28)",
              overflow: "hidden",
            },
          },
          React.createElement(
            "div",
            {
              style: {
                padding: "12px 16px",
                borderBottom: "1px solid var(--gmp-line)",
                display: "flex",
                alignItems: "center",
                gap: 8,
              },
            },
            React.createElement(
              "div",
              { style: { flex: 1, fontSize: 13, fontWeight: 600, color: "var(--gmp-ink)" } },
              "备份内容展示",
            ),
            React.createElement(
              "div",
              { style: { fontSize: 11, color: "var(--gmp-ink-3)" } },
              "profile「" + p.profileName + "」",
            ),
            React.createElement(
              "button",
              {
                type: "button",
                onClick: props.onClose,
                "aria-label": "关闭",
                style: {
                  border: "none",
                  background: "transparent",
                  fontSize: 14,
                  color: "var(--gmp-ink-3)",
                  cursor: "pointer",
                  padding: "0 2px",
                  lineHeight: 1,
                },
              },
              "✕",
            ),
          ),
          React.createElement(
            "div",
            { style: { overflowY: "auto", padding: "12px 16px" } },
            group(
              "primary",
              "主要",
              fileRows(primary),
              "决定装哪些插件、怎么加载。这几项缺一个，恢复出来的 profile 就不是原样。",
              "共 " + primary.length + " 项 · " + fmtBytes(sumBytes(primary)),
            ),
            group(
              "plugins",
              "备份插件列表",
              pluginRows(plugins),
              "恢复时按这些版本约束重新安装；没有版本号的是宿主自带的插件。",
              "共 " + plugins.length + " 个插件",
            ),
            secondary.length > 0
              ? group(
                  "secondary",
                  "次要",
                  fileRows(secondary),
                  "其他配置，写回也不会改变行为。",
                  "共 " + secondary.length + " 项 · " + fmtBytes(sumBytes(secondary)),
                )
              : null,
          ),
          React.createElement(
            "div",
            {
              style: {
                padding: "10px 16px",
                borderTop: "1px solid var(--gmp-line)",
                display: "flex",
                alignItems: "center",
                gap: 8,
              },
            },
            React.createElement(
              "div",
              { style: { flex: 1, fontSize: 11, color: "var(--gmp-ink-3)" } },
              "共 " +
                rows.length +
                " 个文件 · 合计 " +
                fmtBytes(p.totalBytes) +
                " / 上限 " +
                fmtBytes(limit) +
                " · 余量 " +
                fmtBytes(rest),
            ),
            React.createElement(Button, { onClick: props.onClose, primary: false }, "关闭"),
          ),
        ),
      );
    }

    // 恢复进度卡片。阶段顺序由 host 推进：每个进度事件都表示「上一阶段完成」，
    // 所以这里只读 status，不自己跑状态机。
    // 完成后收敛成一行汇总，「查看详情」才展开阶段明细与日志。
    var STAGE_ICON = { ok: "✓", fail: "✕", running: "●", pending: "○" };
    var STAGE_COLOR = { ok: "var(--gmp-moss)", fail: "var(--gmp-accent)", running: "var(--gmp-accent)", pending: "var(--gmp-ink-3)" };
    var PLUGIN_TABS = [
      { key: "all", label: "全部" },
      { key: "keep", label: "原样恢复" },
      { key: "switch", label: "换版本" },
      { key: "skip", label: "先跳过" },
      { key: "host", label: "随 DSH 提供" },
      { key: "note", label: "需要留意" },
      { key: "unknown", label: "其他" },
    ];
    var PLUGIN_STATUS_LABEL = {
      pending: "待处理",
      running: "安装中",
      ok: "已恢复",
      failed: "失败",
      skipped: "已跳过",
      present: "已存在",
      unknown: "待核对",
      unreached: "未执行",
      disabled: "已装但禁用",
    };
    function pluginsFromAdvice(advice) {
      if (!advice || !Array.isArray(advice.items)) return [];
      return advice.items.map(function (it) {
        var host = it.action === "keep" && it.host === true;
        var out = {
          name: it.name,
          category: host ? "host" : it.action || "unknown",
          status: host ? "present" : it.action === "skip" ? "skipped" : "unknown",
        };
        if (typeof it.from === "string" && it.from !== "") out.from = it.from;
        if (typeof it.to === "string" && it.to !== "") out.to = it.to;
        if (typeof it.title === "string" && it.title !== "") out.title = it.title;
        if (typeof it.reason === "string" && it.reason !== "") out.reason = it.reason;
        return out;
      });
    }

    // 慢路径按插件推进，能给出确定比例；快路径只知道包数，退回不确定条。
    function stageRatio(stages) {
      for (var i = 0; i < stages.length; i++) {
        var st = stages[i];
        if (st.key !== "install") continue;
        var m = /^(\d+)\/(\d+)$/.exec(String(st.detail || ""));
        if (!m) continue;
        if (st.status === "running") return { done: Number(m[1]) - 1, total: Number(m[2]) };
        if (st.status === "ok") return { done: Number(m[1]), total: Number(m[2]) };
      }
      return null;
    }

    // 恢复弹窗里复用的零件：进度摘要文案、当前阶段、用时。
    function restoreSummaryLine(summary) {
      if (!summary) return "";
      if (!summary.ok) return summary.message || "恢复失败";
      return (
        "已恢复 " +
        summary.files +
        " 个文件" +
        (summary.installed ? "，安装 " + summary.installed + " 个插件" : "") +
        (summary.skipped ? "，跳过 " + summary.skipped + " 个本机记录" : "") +
        (summary.disabled ? "，" + summary.disabled + " 个先装好但禁用" : "")
      );
    }
    function findRunningStage(stages) {
      for (var i = 0; i < stages.length; i++) {
        if (stages[i].status === "running") return stages[i];
      }
      return null;
    }
    function progressElapsed(p, now) {
      var summary = p && p.summary ? p.summary : null;
      if (summary && typeof summary.durationMs === "number") return summary.durationMs;
      return p && p.startedAt ? (now || Date.now()) - p.startedAt : 0;
    }

    // 插件清单面板：顶部 Tab 按类别切换，清单固定高度、在框内滚动，不把整个弹窗撑长。
    function PluginPanel(props) {
      var plugins = Array.isArray(props.plugins) ? props.plugins : [];
      var suggest = props.suggest === true;
      var tabState = React.useState("all");
      var activeTab = tabState[0];
      var setActiveTab = tabState[1];
      var tabCounts = {};
      for (var pi = 0; pi < plugins.length; pi++) {
        var pcat = plugins[pi].category || "unknown";
        tabCounts[pcat] = (tabCounts[pcat] || 0) + 1;
      }
      var tabDefs = [];
      if (plugins.length > 0) {
        tabDefs.push({ key: "all", label: "全部", count: plugins.length });
        for (var ti = 0; ti < PLUGIN_TABS.length; ti++) {
          var tabDef = PLUGIN_TABS[ti];
          if (tabDef.key !== "all" && tabCounts[tabDef.key] > 0) {
            tabDefs.push({ key: tabDef.key, label: tabDef.label, count: tabCounts[tabDef.key] });
          }
        }
      }
      var effectiveTab = "all";
      for (var ei = 0; ei < tabDefs.length; ei++) {
        if (tabDefs[ei].key === activeTab) {
          effectiveTab = activeTab;
          break;
        }
      }
      var visiblePlugins =
        effectiveTab === "all"
          ? plugins
          : plugins.filter(function (item) {
              return (item.category || "unknown") === effectiveTab;
            });
      // 只有可见清单换了（切 Tab、或第二次 planned 事件重新分类）才回到顶部；
      // 仅状态更新（名字与类别不变）保留读者当前滚动位置。
      var listSignature = effectiveTab;
      for (var si = 0; si < visiblePlugins.length; si++) {
        listSignature += "|" + visiblePlugins[si].name + ":" + (visiblePlugins[si].category || "unknown");
      }
      var listRef = React.useRef(null);
      React.useEffect(
        function () {
          var el = listRef.current;
          if (el) el.scrollTop = 0;
        },
        [listSignature],
      );
      if (tabDefs.length === 0) return null;

      function onTabKeyDown(e) {
        var keys = tabDefs.map(function (d) {
          return d.key;
        });
        var idx = keys.indexOf(effectiveTab);
        if (idx < 0) idx = 0;
        var next = -1;
        if (e.key === "ArrowRight") next = (idx + 1) % keys.length;
        else if (e.key === "ArrowLeft") next = (idx - 1 + keys.length) % keys.length;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = keys.length - 1;
        if (next < 0) return;
        e.preventDefault();
        var key = keys[next];
        setActiveTab(key);
        try {
          var el = document.getElementById("gmp-ptab-" + key);
          if (el) el.focus();
        } catch (_) {}
      }

      function pluginRow(it) {
        var cat = it.category || "unknown";
        var status = it.status || "unknown";
        var from = typeof it.from === "string" ? it.from : "";
        var to = typeof it.to === "string" ? it.to : "";
        var verNodes = [];
        if (cat !== "host" && from) {
          if (cat === "switch" && to && to !== from) {
            verNodes.push(React.createElement("span", { key: "from", className: "gmp-ver gmp-ver-old" }, from));
            verNodes.push(React.createElement("span", { key: "arrow", className: "gmp-ver-arrow" }, "→"));
            verNodes.push(React.createElement("span", { key: "to", className: "gmp-ver gmp-ver-new" }, to));
          } else if (cat === "skip") {
            verNodes.push(React.createElement("span", { key: "from", className: "gmp-ver gmp-ver-old" }, from));
          } else if (cat === "note") {
            verNodes.push(React.createElement("span", { key: "from", className: "gmp-ver gmp-ver-warn" }, from));
          } else {
            verNodes.push(React.createElement("span", { key: "from", className: "gmp-ver gmp-ver-same" }, from));
          }
        }
        var reason =
          typeof it.reason === "string" && it.reason
            ? it.reason
            : typeof it.title === "string"
              ? it.title
              : "";
        // 还在看建议时，徽标说的是「打算怎么处理」；开始恢复后，说的是「现在到哪一步」。
        var badge = "";
        var badgeTone = status;
        if (suggest) {
          if (cat === "host") {
            badge = "随 DSH 提供";
            badgeTone = "present";
          } else if (cat === "keep") {
            badge = "原样恢复";
            badgeTone = "present";
          } else if (cat === "switch") {
            badge = "换版本";
            badgeTone = "running";
          } else if (cat === "skip") {
            badge = "先跳过";
            badgeTone = "skipped";
          } else if (cat === "note") {
            badge = "需要留意";
            badgeTone = "disabled";
          } else {
            badge = "待核对";
            badgeTone = "unknown";
          }
        } else if (cat === "host") {
          badge = "随 DSH 提供";
          badgeTone = "present";
        } else {
          badge = PLUGIN_STATUS_LABEL[status] || "";
        }
        return React.createElement(
          "div",
          { key: it.name, className: "gmp-plugin-row" },
          React.createElement(
            "div",
            { className: "gmp-plugin-main" },
            React.createElement("div", { className: "gmp-plugin-name" }, it.name),
            verNodes.length > 0
              ? React.createElement("div", { className: "gmp-plugin-meta" }, verNodes)
              : null,
            reason ? React.createElement("p", { className: "gmp-plugin-reason" }, reason) : null,
          ),
          badge
            ? React.createElement("span", { className: "gmp-pstatus gmp-pstatus-" + badgeTone }, badge)
            : null,
        );
      }

      var tabButtons = tabDefs.map(function (t) {
        var selected = t.key === effectiveTab;
        return React.createElement(
          "button",
          {
            key: t.key,
            type: "button",
            role: "tab",
            id: "gmp-ptab-" + t.key,
            "aria-selected": selected ? "true" : "false",
            "aria-controls": "gmp-ppanel",
            tabIndex: selected ? 0 : -1,
            className: "gmp-tab",
            onClick: function () {
              setActiveTab(t.key);
            },
          },
          t.label,
          React.createElement("span", { className: "gmp-tab-count" }, String(t.count)),
        );
      });
      return React.createElement(
        "div",
        { className: "gmp-rp-plugins" },
        React.createElement(
          "div",
          {
            role: "tablist",
            "aria-label": "按类别查看插件",
            className: "gmp-tabs",
            onKeyDown: onTabKeyDown,
          },
          tabButtons,
        ),
        React.createElement(
          "div",
          {
            ref: listRef,
            role: "tabpanel",
            id: "gmp-ppanel",
            "aria-labelledby": "gmp-ptab-" + effectiveTab,
            tabIndex: 0,
            className: "gmp-plugin-list",
          },
          visiblePlugins.map(pluginRow),
        ),
      );
    }
    // 恢复弹窗：建议、进行中、完成、失败、已取消都在同一个窗口里切换；
    // 主页面只留一条状态条，点「查看详情」再回到这里。
    function RestoreDialog(props) {
      var advisor = props.advisor || null;
      var p = props.progress || null;
      var stages = p && Array.isArray(p.stages) ? p.stages : [];
      var running = findRunningStage(stages);
      var summary = (p && p.summary) || null;
      var elapsed = progressElapsed(p, props.now);
      var counters = (p && p.counters) || null;
      var ratio = stageRatio(stages);
      var logLines = p && Array.isArray(p.lines) ? p.lines : [];
      var stderr = p && Array.isArray(p.stderr) ? p.stderr : [];
      var advice = advisor && advisor.advice ? advisor.advice : null;
      var plugins =
        p && Array.isArray(p.plugins) && p.plugins.length > 0
          ? p.plugins
          : pluginsFromAdvice(advice);
      var counts = (advice && advice.counts) || { keep: 0, switch: 0, skip: 0, note: 0 };
      var items = advice && Array.isArray(advice.items) ? advice.items : [];
      var hostCount = 0;
      for (var hi = 0; hi < items.length; hi++) {
        if (items[hi].action === "keep" && items[hi].host === true) hostCount++;
      }
      var versioned = items.length - hostCount;
      var restorable = versioned - (counts.skip || 0) - (counts.note || 0);
      var changes = (counts.switch || 0) + (counts.skip || 0);
      var policyPending = props.policyPending === true;
      var busy = props.busy === true;
      var phase;
      if (advisor && advisor.phase === "suggest") phase = "suggest";
      else if (advisor && advisor.phase === "cancelled") phase = "cancelled";
      else if (p && (p.active || p.done !== true)) phase = "working";
      else if (p && p.done === true && (p.success === false || (p.summary && p.summary.ok === false))) phase = "failed";
      else if (p && p.done === true) phase = "done";
      else if (advisor && advisor.phase === "working") phase = "working";
      else phase = "done";

      var logState = React.useState(false);
      var logsOpen = logState[0];
      var setLogsOpen = logState[1];
      var dialogRef = React.useRef(null);
      var logRef = React.useRef(null);
      var stderrRef = React.useRef(null);

      // 模态浮窗：打开时锁住背景滚动、把焦点移进窗口；Esc 等于取消/收起，
      // 进行中不能关；Tab 在窗口里的可操作元素之间循环。卸载时把焦点还给打开它的按钮。
      React.useEffect(function () {
        var opener = props.opener || document.activeElement;
        var previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        if (dialogRef.current) dialogRef.current.focus({ preventScroll: true });
        return function () {
          document.body.style.overflow = previousOverflow;
          if (opener && opener.isConnected !== false && typeof opener.focus === "function" && !opener.disabled) {
            try { opener.focus({ preventScroll: true }); } catch (e) {}
          }
        };
      }, []);
      React.useEffect(function () {
        function onKeyDown(e) {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            // 进行中不能关窗，Esc 也被窗口吃掉，别让它顺带关掉宿主设置页。
            if (phase === "working") return;
            if (phase === "suggest") props.onCancel();
            else props.onClose();
            return;
          }
          if (e.key !== "Tab" || !dialogRef.current) return;
          var focusable = dialogRef.current.querySelectorAll(
            "button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex=\"-1\"])",
          );
          if (!focusable.length) {
            e.preventDefault();
            dialogRef.current.focus({ preventScroll: true });
            return;
          }
          var first = focusable[0];
          var last = focusable[focusable.length - 1];
          var active = document.activeElement;
          if (e.shiftKey) {
            if (active === first || !dialogRef.current.contains(active)) {
              e.preventDefault();
              last.focus();
            }
          } else if (active === last || active === dialogRef.current || !dialogRef.current.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
        document.addEventListener("keydown", onKeyDown, true);
        return function () {
          document.removeEventListener("keydown", onKeyDown, true);
        };
      });
      React.useEffect(
        function () {
          var el = logRef.current;
          if (el) el.scrollTop = el.scrollHeight;
          var se = stderrRef.current;
          if (se) se.scrollTop = se.scrollHeight;
        },
        [logLines.length, stderr.length, logsOpen],
      );
      function onBackdropDown(e) {
        if (e.target !== e.currentTarget || phase === "working") return;
        if (phase === "suggest") props.onCancel();
        else props.onClose();
      }

      var eyebrowText =
        phase === "suggest"
          ? "恢复 · 给你的建议"
          : phase === "cancelled"
            ? "恢复 · 已取消"
            : phase === "working"
              ? "恢复 · 进行中"
              : phase === "done"
                ? "恢复 · 已完成"
                : "恢复 · 未完成";
      var stamp = phase === "done" ? "已恢复" : phase === "cancelled" ? "已取消" : null;
      var titleText = "";
      var subText = "";
      var timeText = "";
      var extra = null;
      var barNode = null;
      var railNode = null;
      var panelNode = null;
      var footNode = null;

      if (phase === "suggest") {
        titleText = advice ? advice.headline : "";
        subText = advice ? advice.sub : "";
        if (counts.note > 0 && typeof props.notePolicy === "string") {
          var policyMeta = [
            { value: "disable", label: "装好但先禁用", hint: "先按备份装上，不启用；确认没问题后在插件页打开" },
            { value: "skip", label: "先跳过不装", hint: "不装这些插件，也不写进启动清单" },
            { value: "enable", label: "照原样启用", hint: "按备份原样安装并启用，风险自己确认" },
          ];
          var currentPolicy = props.notePolicy;
          var policyHint = "";
          for (var pi = 0; pi < policyMeta.length; pi++) {
            if (policyMeta[pi].value === currentPolicy) policyHint = policyMeta[pi].hint;
          }
          extra = React.createElement(
            "fieldset",
            { className: "gmp-policy" },
            React.createElement("legend", { className: "gmp-policy-title" }, "没法核对的 " + counts.note + " 个插件，恢复时怎么处理？"),
            React.createElement(
              "div",
              { className: "gmp-policy-options", role: "radiogroup", "aria-label": "没法核对的插件的处理方式" },
              policyMeta.map(function (opt) {
                return React.createElement(
                  "label",
                  { key: opt.value, className: "gmp-policy-option" },
                  React.createElement("input", {
                    type: "radio",
                    name: "gmp-note-policy",
                    value: opt.value,
                    checked: currentPolicy === opt.value,
                    disabled: policyPending,
                    onChange: function (e) {
                      if (typeof props.onNotePolicyChange === "function") props.onNotePolicyChange(e.target.value);
                    },
                  }),
                  opt.label,
                );
              }),
            ),
            React.createElement("p", { className: "gmp-policy-hint" }, policyHint + (policyPending ? "（正在按新选择重新核对…）" : "")),
          );
        }
        var primaryLabel = "照原样恢复";
        if (advice && advice.status === "ok") {
          if (restorable + (counts.note || 0) === 0) primaryLabel = "只恢复配置文件";
          else if (changes > 0) primaryLabel = "按建议恢复";
          else primaryLabel = "按原样恢复";
        }
        if (policyPending) primaryLabel = "正在按新的处理方式重新核对…";
        else if (busy) primaryLabel = "请稍候…";
        panelNode = React.createElement(PluginPanel, { plugins: pluginsFromAdvice(advice), suggest: true });
        footNode = React.createElement(
          "div",
          { className: "gmp-dlg-foot" },
          React.createElement("span", { className: "gmp-hint" }, "还没写任何文件"),
          React.createElement("span", { className: "gmp-grow" }),
          React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-ghost", onClick: props.onCancel }, "取消"),
          React.createElement(
            "button",
            {
              type: "button",
              className: "gmp-btn gmp-btn-primary",
              disabled: policyPending || busy,
              onClick: props.onAccept,
            },
            primaryLabel,
          ),
        );
      } else if (phase === "cancelled") {
        titleText = "好，这次先不动。";
        subText = "没有恢复任何东西，本机也没改动。";
        panelNode = React.createElement(PluginPanel, { plugins: pluginsFromAdvice(advice), suggest: true });
        footNode = React.createElement(
          "div",
          { className: "gmp-dlg-foot" },
          React.createElement("span", { className: "gmp-grow" }),
          React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-ghost", onClick: props.onClose }, "收起"),
          React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-primary", onClick: props.onReplan }, "重新看看"),
        );
      } else if (phase === "working") {
        titleText = "正在" + (running ? running.label : "恢复");
        timeText = "已用 " + fmtDuration(elapsed);
        if (counters) {
          subText = "已解析 " + counters.resolved + " 个包（新增 " + counters.added + " 个）";
        }
        var barInner;
        if (ratio && ratio.total > 0) {
          barInner = {
            width: Math.min(100, Math.round((ratio.done / ratio.total) * 100)) + "%",
            transition: "width .3s ease",
          };
        } else {
          barInner = { width: "35%", animation: "gba-indeterminate 1.1s ease-in-out infinite" };
        }
        barNode = React.createElement("div", { className: "gmp-bar" }, React.createElement("i", { style: barInner }));
        railNode = stages.length > 0 ? React.createElement("div", { className: "gmp-rail" }, stages.map(stageRow)) : null;
        panelNode = React.createElement(PluginPanel, { plugins: plugins, suggest: false });
      } else if (phase === "done") {
        titleText = "恢复完成";
        timeText = "用时 " + fmtDuration(summary && typeof summary.durationMs === "number" ? summary.durationMs : elapsed);
        subText = restoreSummaryLine(summary);
        extra = React.createElement(
          "div",
          { className: "gmp-callout" },
          React.createElement("b", null, "需要重启 DSH 才会生效"),
          "新装的插件与被覆盖的配置都在下次启动时加载，现在仍是恢复前的状态。",
        );
        barNode = React.createElement(
          "div",
          { className: "gmp-bar gmp-bar-moss" },
          React.createElement("i", { style: { width: "100%" } }),
        );
        railNode = stages.length > 0 ? React.createElement("div", { className: "gmp-rail" }, stages.map(stageRow)) : null;
        panelNode = React.createElement(PluginPanel, { plugins: plugins, suggest: false });
      } else {
        titleText = "恢复失败";
        timeText = "用时 " + fmtDuration(summary && typeof summary.durationMs === "number" ? summary.durationMs : elapsed);
        subText = (summary && summary.message) || "恢复失败";
        var writtenFiles = summary && typeof summary.files === "number" ? summary.files : 0;
        var failCode = (summary && summary.code) || "";
        var failMessage = (summary && summary.message) || "";
        var rolledBack = /已回滚/.test(failMessage);
        var notInstalled = 0;
        for (var ni = 0; ni < plugins.length; ni++) {
          var nst = plugins[ni].status;
          if (nst === "pending" || nst === "unreached" || nst === "unknown" || nst === "failed") notInstalled++;
        }
        var errTitle = "没有自动回滚";
        var errText = "";
        var hidePanel = false;
        if (failCode === "restore_in_progress") {
          errTitle = "另一个窗口正在恢复";
          errText = "这个窗口没有写入任何文件，等那边完成后刷新页面查看结果。";
          hidePanel = true;
        } else if (failCode === "client_network") {
          errTitle = "没收到宿主的回复";
          errText = "可能网络中断，本机可能已开始恢复；请刷新页面查看恢复状态，或稍后重试。";
        } else if (rolledBack) {
          errTitle = "已自动回滚";
          errText =
            "已写入的文件已尽量还原到恢复前，已装好的插件不动" +
            (notInstalled > 0 ? "；" + notInstalled + " 个插件没有装上。详细输出见运行日志。" : "。详细输出见运行日志。");
        } else if (writtenFiles === 0) {
          errTitle = "还没写入任何文件";
          errText = "恢复在写入文件前就停下了，本机没有改动。详细输出见运行日志。";
        } else {
          var keptText = "已写入的 " + writtenFiles + " 个文件保留，已装好的插件不动";
          var restText =
            notInstalled > 0
              ? "；其余 " + notInstalled + " 个插件没有安装。详细输出见运行日志。"
              : "。详细输出见运行日志。";
          errText = keptText + restText;
        }
        extra = React.createElement(
          "div",
          { className: "gmp-errbox" },
          React.createElement("b", null, errTitle),
          errText,
        );
        var failPercent = 0;
        if (ratio && ratio.total > 0) {
          failPercent = Math.min(100, Math.round((ratio.done / ratio.total) * 100));
        } else if (stages.length > 0) {
          var okCount = 0;
          for (var fi = 0; fi < stages.length; fi++) {
            if (stages[fi].status === "ok") okCount++;
          }
          failPercent = Math.round((okCount / stages.length) * 100);
        }
        barNode = React.createElement(
          "div",
          { className: "gmp-bar" },
          React.createElement("i", { style: { width: failPercent + "%", transition: "width .3s ease" } }),
        );
        railNode = stages.length > 0 ? React.createElement("div", { className: "gmp-rail" }, stages.map(stageRow)) : null;
        panelNode = hidePanel ? null : React.createElement(PluginPanel, { plugins: plugins, suggest: false });
      }

      var hasLogs = logLines.length > 0 || stderr.length > 0;
      var showLogs = logsOpen && phase !== "suggest" && phase !== "cancelled" && hasLogs;
      var logsNode = null;
      if (showLogs) {
        logsNode = React.createElement(
          "div",
          { id: "gmp-rp-logs" },
          logLines.length > 0
            ? React.createElement(
                "div",
                {
                  ref: logRef,
                  style: {
                    marginTop: 8,
                    padding: "6px 8px",
                    background: "var(--gmp-card)",
                    border: "1px solid var(--gmp-line)",
                    borderRadius: 6,
                    maxHeight: 150,
                    overflowY: "auto",
                    fontFamily: "monospace",
                    fontSize: 11,
                    color: "var(--gmp-ink-2)",
                    lineHeight: 1.7,
                  },
                },
                logLines.map(function (line, i) {
                  return React.createElement("div", { key: i }, line);
                }),
              )
            : null,
          stderr.length > 0
            ? React.createElement(
                "div",
                null,
                React.createElement(
                  "div",
                  { style: { marginTop: 8, marginBottom: 2, color: "var(--gmp-ink-3)", fontSize: 11 } },
                  "pnpm 输出",
                ),
                React.createElement(
                  "div",
                  {
                    ref: stderrRef,
                    style: {
                      padding: "6px 8px",
                      background: "var(--gmp-card)",
                      border: "1px solid var(--gmp-line-strong)",
                      borderRadius: 6,
                      maxHeight: 130,
                      overflowY: "auto",
                      fontFamily: "monospace",
                      fontSize: 11,
                      color: "var(--gmp-accent)",
                      whiteSpace: "pre-wrap",
                      lineHeight: 1.6,
                    },
                  },
                  stderr.join("\n"),
                ),
              )
            : null,
        );
      }

      var logButton = null;
      if (hasLogs && phase !== "suggest" && phase !== "cancelled") {
        logButton = React.createElement(
          "button",
          {
            type: "button",
            className: "gmp-linkbtn",
            "aria-expanded": logsOpen ? "true" : "false",
            "aria-controls": logsOpen ? "gmp-rp-logs" : undefined,
            onClick: function () {
              setLogsOpen(!logsOpen);
            },
          },
          logsOpen ? "收起日志" : "运行日志",
        );
      }
      if (phase === "working") {
        footNode = React.createElement(
          "div",
          { className: "gmp-dlg-foot" },
          logButton,
          React.createElement("span", { className: "gmp-grow" }),
          React.createElement("span", { className: "gmp-hint" }, "恢复进行中，完成前不能关闭"),
        );
      } else if (phase === "done") {
        footNode = React.createElement(
          "div",
          { className: "gmp-dlg-foot" },
          logButton,
          React.createElement("span", { className: "gmp-grow" }),
          React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-primary", onClick: props.onClose }, "知道了"),
        );
      } else if (phase === "failed") {
        footNode = React.createElement(
          "div",
          { className: "gmp-dlg-foot" },
          logButton,
          React.createElement("span", { className: "gmp-grow" }),
          React.createElement("button", { type: "button", className: "gmp-btn gmp-btn-ghost", onClick: props.onClose }, "关闭"),
        );
      }

      function stageRow(st, index) {
        var status = st.status || "pending";
        var detail = st.detail || "";
        if (phase === "failed") {
          if (status === "fail" && !detail) detail = "失败";
          if (status === "pending" && !detail) {
            for (var k = 0; k < index; k++) {
              if (stages[k].status === "fail") {
                detail = "未执行";
                break;
              }
            }
          }
        }
        return React.createElement(
          "div",
          { key: st.key || index, className: "gmp-stage gmp-stage-" + status },
          React.createElement(
            "span",
            { className: "gmp-stage-ic", style: { color: STAGE_COLOR[status] || STAGE_COLOR.pending } },
            status === "running"
              ? React.createElement("span", { className: "gmp-pulse" }, "●")
              : React.createElement("span", null, STAGE_ICON[status] || "○"),
          ),
          React.createElement("span", { className: "gmp-stage-lb" }, st.label),
          React.createElement("span", { className: "gmp-stage-dt" }, detail),
          typeof st.ms === "number" && st.ms > 0
            ? React.createElement("span", { className: "gmp-stage-ms" }, fmtDuration(st.ms))
            : null,
        );
      }

      var liveText = "";
      if (phase === "working") {
        liveText = "正在" + (running ? running.label : "恢复") + (running && running.detail ? "，" + running.detail : "");
      }
      return React.createElement(
        "div",
        { className: "gmp-advisor-backdrop", onMouseDown: onBackdropDown },
        React.createElement(
          "div",
          {
            ref: dialogRef,
            tabIndex: -1,
            role: "dialog",
            "aria-modal": "true",
            "aria-labelledby": "gmp-restore-title",
            "aria-describedby": "gmp-restore-sub",
            "aria-busy": phase === "working" ? "true" : undefined,
            className: "gmp-card gmp-restore-dialog" + (stamp ? " has-stamp" : ""),
            "data-phase": phase,
          },
          React.createElement(
            "div",
            { className: "gmp-card-lead" },
            React.createElement(
              "div",
              { className: "gmp-eyebrow" + (phase === "done" ? " ok" : "") },
              React.createElement("i", { className: phase === "working" ? "gmp-pulse" : undefined }),
              eyebrowText,
            ),
            React.createElement(
              "div",
              { className: "gmp-hrow" },
              React.createElement("div", { className: "gmp-h", id: "gmp-restore-title", role: "heading", "aria-level": 3 }, highlightNums(titleText)),
              timeText ? React.createElement("span", { className: "gmp-time" }, timeText) : null,
            ),
            React.createElement("p", { className: "gmp-sub", id: "gmp-restore-sub" }, highlightNums(subText)),
            extra,
          ),
          stamp ? React.createElement("div", { className: "gmp-stamp" + (phase === "cancelled" ? " muted" : ""), "aria-hidden": "true" }, stamp) : null,
          barNode,
          railNode,
          panelNode,
          logsNode,
          footNode,
          React.createElement("div", { className: "gmp-sr", role: "status", "aria-live": "polite" }, liveText),
        ),
      );
    }

    // 主页面只留这一行状态：当前阶段/结果、用时与进度；点整行重新打开恢复弹窗。
    function RestoreStatusStrip(props) {
      var p = props.progress || {};
      var stages = Array.isArray(p.stages) ? p.stages : [];
      var done = p.done === true;
      var failed = done && (p.success === false || (p.summary && p.summary.ok === false));
      var running = findRunningStage(stages);
      var elapsed = progressElapsed(p, props.now);
      var ratio = stageRatio(stages);
      var summary = p.summary || null;
      var tone = failed ? "var(--gmp-accent)" : done ? "var(--gmp-moss)" : "var(--gmp-accent)";
      var stateText = failed ? "恢复失败" : done ? "恢复完成" : running ? "正在" + running.label : "正在恢复";
      var detailText = "";
      if (!done) {
        detailText =
          ratio && ratio.total > 0
            ? Math.min(ratio.done + 1, ratio.total) + "/" + ratio.total + " · 已用 " + fmtDuration(elapsed)
            : "已用 " + fmtDuration(elapsed);
      } else {
        detailText = "用时 " + fmtDuration(elapsed);
        var line = restoreSummaryLine(summary);
        if (line) detailText += " · " + line;
      }
      var track = null;
      if (!done) {
        var innerStyle =
          ratio && ratio.total > 0
            ? { width: Math.min(100, Math.round((ratio.done / ratio.total) * 100)) + "%" }
            : { width: "35%", animation: "gba-indeterminate 1.1s ease-in-out infinite" };
        track = React.createElement(
          "span",
          { className: "gmp-strip-track" },
          React.createElement("i", { style: innerStyle }),
        );
      }
      return React.createElement(
        "button",
        {
          type: "button",
          className: "gmp-strip",
          onClick: props.onOpen,
          "aria-haspopup": "dialog",
          "aria-label": stateText + "，" + detailText + "，查看详情",
        },
        React.createElement("span", {
          className: "gmp-strip-dot" + (!done ? " gmp-pulse" : ""),
          style: { background: tone },
        }),
        React.createElement("span", { className: "gmp-strip-st" + (failed ? " gmp-tone-fail" : "") }, stateText),
        React.createElement("span", { className: "gmp-strip-sm" }, detailText),
        React.createElement("span", { className: "gmp-strip-more" }, "查看详情 ›"),
        track,
      );
    }


    // -- the settings section component ----------------------------------------
    function GistBackupSection() {
      var state = React.useState({
        loaded: false,
        gistToken: "",
        gistId: "",
        deviceName: "",
        scheduleEnabled: false,
        scheduleIntervalValue: "24",
        scheduleIntervalUnit: "hour",
        uploads: [],
        envTokenSet: false,
        activeProfile: "desktop",
        version: "",
        restoreGist: "",
        progress: null,
        message: null,
        busy: false,
        // 备份内容预览弹窗（点「查看备份内容」时拉一次，关掉即丢弃）
        previewOpen: false,
        preview: null,
        previewLimit: 1048576,
        // 恢复弹窗是否打开（主页面只留一条状态条，点开才看流程与清单）
        restoreDialogOpen: false,
        // 忙碌时每 500ms 跳一次，驱动「已用 x.xs」重新渲染
        tickAt: 0,
        // baseline = 已保存值的快照，用于「未保存修改」红点
        baseline: null,
        // host 报告的下次定时备份预计时间（epoch ms），关闭时为 null
        nextRunAt: null,
        // 版本建议卡片：{ mode:"backup"|"restore", phase:"suggest"|"working"|"done"|"cancelled", advice, gist, resultText }
        advisor: null,
        // 恢复时没法核对插件的处理方式：disable（默认）| skip | enable
        notePolicy: "disable",
        // 换了处理方式、正在按新选择重新核对建议（期间锁住选项和主按钮）
        policyPending: false,
        // 未恢复插件清单（missing.json）：[{ name, spec?, reason, since, attemptedAt? }]
        missing: [],
        // 一键装回进行中
        missingBusy: false,
      });
      function setState(patch) {
        state[1](function (s) {
          return Object.assign({}, s, patch);
        });
      }
      // Toast 自动消失计时器（跨渲染存活）
      var msgTimer = React.useRef(null);
      // 恢复进度轮询（点「恢复」时启动，完成后停止）
      var pollTimer = React.useRef(null);
      // 已处理过的进度序号：seq 没变就跳过 setState，否则每 300ms 白重渲染一次
      var pollSeq = React.useRef(-1);
      // 打开建议浮窗的按钮：浮窗卸载时把焦点还给它
      var advisorOpener = React.useRef(null);

      function stopPolling() {
        if (pollTimer.current) {
          clearInterval(pollTimer.current);
          pollTimer.current = null;
        }
      }

      // 把 host 侧状态落到本地。done=true 时顺手收尾：停轮询、放开 busy。
      // 结果不弹 toast、不再弹单独的「重启提示」：结论都在恢复弹窗和状态条里。
      function applyProgress(p) {
        if (!p || typeof p !== "object") return;
        var seq = typeof p.seq === "number" ? p.seq : -1;
        if (seq === pollSeq.current) return;
        pollSeq.current = seq;
        var patch = { progress: p };
        if (p.done === true) {
          stopPolling();
          patch.busy = false;
        }
        setState(patch);
      }

      function startPolling() {
        stopPolling();
        pollTimer.current = setInterval(function () {
          rpc("restoreProgress")
            .then(function (p) {
              if (p && p.ok) applyProgress(p);
            })
            .catch(function () {
              /* 轮询失败不打断主流程：恢复响应本身还会回一次最终状态 */
            });
        }, 300);
      }

      React.useEffect(function () {
        rpc("getConfig")
          .then(function (r) {
            if (r.ok) {
              var c = r.config || {};
              var nextRunAt =
                typeof r.nextRunAt === "number" ? r.nextRunAt : null;
              setState({
                loaded: true,
                gistToken: c.gistToken || "",
                gistId: c.gistId || "",
                deviceName: c.deviceName || r.deviceNameDetected || "",
                scheduleEnabled: !!c.scheduleEnabled,
                scheduleIntervalValue: String(c.scheduleIntervalValue || 24),
                scheduleIntervalUnit:
                  c.scheduleIntervalUnit === "minute" ? "minute" : "hour",
                uploads: Array.isArray(c.uploads) ? c.uploads : [],
                envTokenSet: !!r.envTokenSet,
                activeProfile: r.activeProfile || "desktop",
                version: typeof r.version === "string" ? r.version : "",
                nextRunAt: nextRunAt,
                missing: Array.isArray(r.missing) ? r.missing : [],
      // 初始加载即为「已保存」状态
                baseline: {
                  gistToken: c.gistToken || "",
                  gistId: c.gistId || "",
                  scheduleEnabled: !!c.scheduleEnabled,
                  scheduleIntervalValue: String(c.scheduleIntervalValue || 24),
                  scheduleIntervalUnit:
                    c.scheduleIntervalUnit === "minute" ? "minute" : "hour",
                },
              });
            } else {
              setState({ loaded: true, message: { ok: false, text: r.error } });
            }
          })
          .catch(function (e) {
            setState({
              loaded: true,
              message: { ok: false, text: String((e && e.message) || e) },
            });
          });
      }, []);

      // 一键装回（installMissing RPC）：逐项独立，返回后刷新清单。
      function installMissing(names) {
        setState({ missingBusy: true });
        var extra = names ? { names: names } : {};
        return rpc("installMissing", extra)
          .then(function (r) {
            setState({
              missingBusy: false,
              missing: Array.isArray(r.missing) ? r.missing : [],
            });
            if (r.ok) {
              showMessage({ ok: true, text: r.summary || "装回完成" });
            } else {
              showMessage({ ok: false, text: r.error || r.summary || "装回失败" });
            }
            return r;
          })
          .catch(function (e) {
            setState({ missingBusy: false });
            showMessage({ ok: false, text: String((e && e.message) || e) });
          });
      }

      // 关掉未恢复卡片（用户自行处理或不要了）
      function dismissMissing(names) {
        var extra = names ? { names: names } : {};
        rpc("clearMissing", extra)
          .then(function (r) {
            if (r && r.ok) {
              setState({ missing: Array.isArray(r.missing) ? r.missing : [] });
            }
          })
          .catch(function () {
            /* 关不掉不影响主流程 */
          });
      }

      // 刷新页面后自动接上正在跑的恢复（host 侧状态一直在内存里）
      React.useEffect(function () {
        var cancelled = false;
        rpc("restoreProgress")
          .then(function (p) {
            if (cancelled || !p || !p.ok) return;
            if (p.active === true) {
              // seq 减一：让紧接着的第一次轮询能落地，把卡片推进到最新一帧
              pollSeq.current = typeof p.seq === "number" ? p.seq - 1 : -1;
              setState({ busy: true, progress: p });
              startPolling();
            } else if (p.summary) {
              // 上次恢复已结束：把结论留在卡片上，免得刷新后就看不到结果
              pollSeq.current = typeof p.seq === "number" ? p.seq : -1;
              setState({ progress: p });
            }
          })
          .catch(function () {
            /* 拿不到进度不影响正常操作 */
          });
        return function () {
          cancelled = true;
          stopPolling();
        };
      }, []);

      // 忙碌时每 500ms 跳一次，让「已用 12.4s」走起来（进度轮询在 seq 没变时
      // 不重渲染，所以计时得单独驱动）
      React.useEffect(function () {
        if (!state[0].busy) return undefined;
        var timer = setInterval(function () {
          setState({ tickAt: Date.now() });
        }, 500);
        return function () {
          clearInterval(timer);
        };
      }, [state[0].busy]);

      // 页面可见时轮询上传记录：后台定时备份完成后，前端无需重启或手动刷新
      // 就能看到新记录。只更新 uploads 字段，不打断用户正在编辑的其他输入。
      React.useEffect(function () {
        var timer = setInterval(function () {
          rpc("listUploads")
            .then(function (u) {
              if (u && Array.isArray(u.uploads)) {
                // nextRunAt 随轮询一起刷新（定时器每跳一次都会变）
                setState({
                  uploads: u.uploads,
                  nextRunAt:
                    typeof u.nextRunAt === "number" ? u.nextRunAt : null,
                });
              }
            })
            .catch(function () {
              /* 轮询出错静默忽略，下次再试 */
            });
        }, 5000);
        return function () {
          clearInterval(timer);
        };
      }, []);

      function showMessage(r) {
        // 浮动 toast：成功 3.5s、失败 6s 后自动消失，也可手动点 ✕ 关闭
        if (msgTimer.current) {
          clearTimeout(msgTimer.current);
          msgTimer.current = null;
        }
        var m = r.ok
          ? { ok: true, text: r.message || r.gistUrl || "成功" }
          : { ok: false, text: r.error };
        setState({ message: m });
        // 成功提示里可能带一段说明（例如备份时排除了哪些本地依赖，以及原因）。
        // 固定 3.5s 对一段要读完的清单太短，等于没提示 —— 按长度放宽上限 15s。
        var base = m.ok ? 3500 : 6000;
        var scaled = Math.min(
          base + Math.max(0, String(m.text).length - 24) * 90,
          15000,
        );
        msgTimer.current = setTimeout(function () {
          msgTimer.current = null;
          setState({ message: null });
        }, scaled);
      }

      function dismissMessage() {
        if (msgTimer.current) {
          clearTimeout(msgTimer.current);
          msgTimer.current = null;
        }
        setState({ message: null });
      }

      // 一个「保存设置」按钮管全部可写项：Token、Gist ID、备份内容、定时。
      // host 端 saveConfig 是部分合并，未传字段保持磁盘原值 —— 所以这里要把
      // 需要落盘的字段一次全带上，不能指望别的按钮补。
      function save() {
        setState({ busy: true });
        rpc("saveConfig", {
          config: {
            gistToken: state[0].gistToken,
            gistId: state[0].gistId,
            deviceName: state[0].deviceName,
            scheduleEnabled: state[0].scheduleEnabled,
            scheduleIntervalValue:
              parseInt(state[0].scheduleIntervalValue, 10) || 24,
            scheduleIntervalUnit: state[0].scheduleIntervalUnit,
          },
        })
          .then(function (r) {
            setState({ busy: false });
            if (r.ok) {
              // 保存成功 → 更新 baseline，红点消失
              setState({
                baseline: Object.assign({}, state[0].baseline, {
                  gistToken: state[0].gistToken,
                  gistId: state[0].gistId,
                  scheduleEnabled: state[0].scheduleEnabled,
                  scheduleIntervalValue: String(state[0].scheduleIntervalValue),
                  scheduleIntervalUnit: state[0].scheduleIntervalUnit,
                }),
              });
            }
            showMessage(r.ok ? { ok: true, message: "设置已保存" } : r);
          })
          .catch(function (e) {
            setState({ busy: false, message: { ok: false, text: String(e) } });
          });
      }

      // 查看当前备份内容：走 host 的只读预览（与真正备份同一条收集路径），
      // 所以这里的体积就是上传时会占的体积。
      function openPreview() {
        setState({ busy: true });
        rpc("previewBackup", {})
          .then(function (r) {
            setState({ busy: false });
            if (r.ok && r.preview) {
              setState({
                previewOpen: true,
                preview: r.preview,
                previewLimit:
                  typeof r.limitBytes === "number" ? r.limitBytes : 1048576,
              });
            } else {
              showMessage(r);
            }
          })
          .catch(function (e) {
            setState({ busy: false, message: { ok: false, text: String(e) } });
          });
      }

      function closePreview() {
        setState({ previewOpen: false });
      }

      function test() {
        setState({ busy: true });
        // 用界面上当前的 Token 测，而不是上次保存的 —— 保存按钮与 Token 输入框
        // 是两个控件，刚粘贴新 Token 还没保存就说「连接失败」是假的。
        rpc("testConnection", { token: state[0].gistToken })
          .then(function (r) {
            setState({ busy: false });
            showMessage(
              r.ok ? { ok: true, message: r.message || "连接正常" } : r,
            );
          })
          .catch(function (e) {
            setState({ busy: false, message: { ok: false, text: String(e) } });
          });
      }

      // 先问一问：这台 DSH 上，哪些插件能原样带走、哪些该换版本或先不带。
      // 只读：不上传、不改本机任何东西。拿到建议后由用户决定接受或取消。
      // 每次请求编一个号：只认最后一次请求的响应。快速连点处理方式时，
      // 先发后到的旧建议不会把新选择对应的建议盖回去。
      var planSeq = React.useRef(0);

      function requestPlan(mode, gistValue, policyOverride) {
        // 按钮马上会因 busy 变禁用并丢焦点，先把点击时的它记下来；
        // 弹窗内部（如「重新看看」）触发的重核对不覆盖最初打开弹窗的元素。
        var activeNow = document.activeElement;
        var activeInDialog = !!(activeNow && activeNow.closest && activeNow.closest(".gmp-restore-dialog"));
        advisorOpener.current = activeNow && activeNow !== document.body && !activeInDialog ? activeNow : null;
        var seq = ++planSeq.current;
        setState({ busy: true });
        // policyOverride 必须优先：changeNotePolicy 刚 setState 完，这一次渲染里的
        // state[0].notePolicy 还是旧值，拿它去算计划指纹，用户确认时就会 plan_stale。
        var policy = policyOverride !== undefined ? policyOverride : state[0].notePolicy;
        var extra = mode === "backup" ? {} : { gist: gistValue, notePolicy: policy };
        function settlePlanError() {
          var patch = { busy: false, policyPending: false };
          // 换三选一后的重新核对失败：把界面选项退回到上一张已生效建议对应的值。
          if (policyOverride !== undefined && state[0].advisor && typeof state[0].advisor.notePolicy === "string") {
            patch.notePolicy = state[0].advisor.notePolicy;
          }
          return patch;
        }
        rpc(mode === "backup" ? "planBackup" : "planRestore", extra)
          .then(function (r) {
            if (seq !== planSeq.current) return;
            if (r && r.ok && r.advice) {
              setState({
                advisor: { mode: mode, phase: "suggest", advice: r.advice, planId: r.planId || null, gist: gistValue, notePolicy: mode === "restore" ? policy : undefined, resultText: "" },
                restoreDialogOpen: mode === "restore",
                busy: false,
                policyPending: false,
                progress: mode === "restore" && !(state[0].progress && state[0].progress.done === true) ? null : state[0].progress,
              });
            } else {
              setState(settlePlanError());
              showMessage(r && r.error ? r : { ok: false, error: "没能拿到版本建议，请稍后再试" });
            }
          })
          .catch(function (e) {
            if (seq !== planSeq.current) return;
            setState(settlePlanError());
            showMessage({ ok: false, error: String((e && e.message) || e) });
          });
      }

      // 点「立即备份」只出建议卡；真正上传发生在用户点主按钮之后。
      function backup() {
        // Pass the current field value: empty really means "create a fresh gist",
        // instead of silently reusing the last-saved gistId on disk.
        requestPlan("backup", state[0].gistId);
      }

      function acceptAdvisor() {
        var a = state[0].advisor;
        if (!a || a.phase !== "suggest") return;
        if (a.mode === "backup") startBackup(a);
        else startRestore(a);
      }

      function cancelAdvisor() {
        var a = state[0].advisor;
        if (!a || a.phase !== "suggest") return;
        // 还在路上的建议（比如换了处理方式后的重新核对）就此作废，取消后不再弹回来。
        planSeq.current += 1;
        setState({ advisor: Object.assign({}, a, { phase: "cancelled" }), policyPending: false, busy: false });
      }

      function dismissAdvisor() {
        var s = state[0];
        var a = s.advisor;
        // 恢复的弹窗只关窗、不清进度：主页面留一条状态条，点「查看详情」还能回来。
        // 取消后的建议不留到下次打开：关窗即丢弃。
        if ((a && a.mode === "restore") || s.restoreDialogOpen) {
          setState({ restoreDialogOpen: false, advisor: a && a.phase === "cancelled" ? null : a });
        } else {
          setState({ advisor: null });
        }
      }

      function replanAdvisor() {
        var a = state[0].advisor;
        if (a) requestPlan(a.mode, a.gist);
      }

      // 换三选一后，旧计划指纹不再匹配：重取一份建议卡（新 planId），旧卡换成新卡。
      function changeNotePolicy(value) {
        var a = state[0].advisor;
        if (a && a.mode === "restore" && a.phase === "suggest") {
          // 重新核对期间锁住选项和主按钮：否则用户可能拿按旧处理方式算出的
          // 计划指纹去确认，落进 plan_stale。value 直接传给 requestPlan。
          setState({ notePolicy: value, policyPending: true });
          requestPlan("restore", a.gist, value);
        } else {
          setState({ notePolicy: value });
        }
      }

      function startBackup(a) {
        // Only an answered advisor (ok / partially offline) may adjust the backup
        // copy. When the host version is unknown nothing is changed.
        var compat = a.advice.status === "ok" || a.advice.status === "offline";
        setState({ busy: true, advisor: Object.assign({}, a, { phase: "working" }) });
        rpc("backupNow", { gist: a.gist, compat: compat, planId: a.planId || undefined })
          .then(function (r) {
            if (r.ok) {
              var done = Object.assign({}, a, {
                phase: "done",
                resultText:
                  "已上传 " + fmtBytes(r.bytes) + (r.isNew ? "，新建了 Gist。" : "。") +
                  "这台电脑上已经装好的插件，一个都没动。",
              });
              setState({
                busy: false,
                gistId: r.gistId,
                advisor: done,
                baseline: Object.assign({}, state[0].baseline, { gistId: r.gistId }),
              });
              // Records now live in the host's storage domain — refetch rather than
              // constructing the row client-side.
              rpc("listUploads")
                .then(function (u) {
                  if (u && Array.isArray(u.uploads)) setState({ uploads: u.uploads });
                })
                .catch(function () {});
              showMessage({
                ok: true,
                message:
                  "备份成功 " + fmtBytes(r.bytes) +
                  (r.isNew ? "（已新建 Gist）" : "") +
                  (r.message || ""),
              });
            } else if (r && r.code === "plan_stale") {
              // 用户看到的建议已经过期（插件清单或 DSH 版本变了）：不执行旧建议，
              // 立刻按现在的情况重新核对，让用户再看一眼新结论。
              setState({ busy: false, advisor: null });
              showMessage({ ok: true, message: "情况有变化，已经按现在的插件重新核对，请再看一眼。" });
              requestPlan(a.mode, a.gist);
            } else {
              setState({ busy: false, advisor: Object.assign({}, a, { phase: "suggest" }) });
              showMessage(r);
            }
          })
          .catch(function (e) {
            setState({ busy: false, advisor: Object.assign({}, a, { phase: "suggest" }) });
            showMessage({ ok: false, error: String((e && e.message) || e) });
          });
      }

      function clearUploads() {
        if (!window.confirm("确定清空所有上传记录？此操作不可撤销。")) return;
        rpc("clearUploads")
          .then(function () {
            setState({ uploads: [] });
            showMessage({ ok: true, message: "上传记录已清空" });
          })
          .catch(function (e) {
            showMessage({ ok: false, text: String(e) });
          });
      }

      function restore(gistValue) {
        // 点「恢复」先拿建议，不再用浏览器确认框。真正写文件在用户点卡片主按钮之后。
        requestPlan("restore", gistValue);
      }

      function startRestore(a) {
        var gistValue = a.gist;
        // Only an answered advisor (status ok) may change versions or skip plugins.
        // Offline / unknown host restores the backup exactly as written.
        var compat = a.advice.status === "ok";
        // 先摆一帧占位状态：host 的第一份快照要等 RPC 进去才有。
        // 弹窗留在原地，从「建议」切到「进行中」，不再换一张卡。
        var startedAt = Date.now();
        pollSeq.current = -2;
        setState({
          busy: true,
          tickAt: startedAt,
          restoreDialogOpen: true,
          advisor: Object.assign({}, a, { phase: "working" }),
          progress: { active: true, done: false, success: null, startedAt: startedAt, stages: [], lines: [], stderr: [], seq: -2 },
        });
        startPolling();
        rpc("restore", { gist: gistValue, compat: compat, planId: a.planId || undefined, notePolicy: state[0].notePolicy })
          .then(function (r) {
            stopPolling();
            var p = r && r.progress ? r.progress : null;
            if (p) pollSeq.current = typeof p.seq === "number" ? p.seq : -1;
            var patch = { busy: false };
            if (r && r.ok) {
              patch.advisor = Object.assign({}, a, {
                phase: "done",
                resultText: "已恢复 " + (typeof r.restored === "number" ? r.restored : 0) + " 个文件，重启 DSH 后生效。",
              });
              patch.progress = p || { active: false, done: true, success: true, startedAt: startedAt, updatedAt: Date.now(), seq: Date.now(), stages: [], counters: null, plugins: [], lines: [], stderr: [], summary: { ok: true, files: typeof r.restored === "number" ? r.restored : 0, installed: 0, skipped: 0, disabled: 0, durationMs: Date.now() - startedAt, message: "" } };
            } else if (r && r.code === "plan_stale") {
              // 备份内容或宿主版本在确认前变了：不恢复、不写入，关窗重新核对后再让用户决定。
              setState({ busy: false, progress: null, advisor: null, restoreDialogOpen: false });
              showMessage({ ok: true, message: "备份或 DSH 版本有变化，已经重新核对，请再看一眼建议。" });
              requestPlan(a.mode, a.gist);
              return;
            } else {
              // 失败：弹窗切到「未完成」，保留已跑的阶段、日志与清单进度，不弹 toast。
              patch.advisor = Object.assign({}, a, { phase: "done" });
              patch.restoreDialogOpen = true;
              patch.progress = p || { active: false, done: true, success: false, startedAt: startedAt, updatedAt: Date.now(), seq: Date.now(), stages: [], counters: null, plugins: [], lines: [], stderr: [], summary: { ok: false, files: 0, installed: 0, skipped: 0, disabled: 0, durationMs: Date.now() - startedAt, code: r && r.code ? r.code : undefined, message: (r && r.error) || "恢复失败" } };
            }
            setState(patch);
          })
          .catch(function (e) {
            stopPolling();
            setState({
              busy: false,
              restoreDialogOpen: true,
              advisor: Object.assign({}, a, { phase: "done" }),
              progress: { active: false, done: true, success: false, startedAt: startedAt, updatedAt: Date.now(), seq: Date.now(), stages: [], counters: null, plugins: [], lines: [], stderr: [], summary: { ok: false, files: 0, installed: 0, skipped: 0, disabled: 0, durationMs: Date.now() - startedAt, code: "client_network", message: String((e && e.message) || e) } },
            });
          });
      }

      var s = state[0];
      if (!s.loaded)
        return React.createElement(
          "div",
          { style: { padding: 16, fontSize: 13, color: "var(--gmp-ink-3)" } },
          "加载中…",
        );

      // 未保存修改检测：当前值与 baseline（上次保存/加载时的快照）对比
      var b = s.baseline || {};
      var varsDirty = s.gistToken !== b.gistToken || s.gistId !== b.gistId;
      var schedDirty =
        s.scheduleEnabled !== b.scheduleEnabled ||
        String(s.scheduleIntervalValue) !== String(b.scheduleIntervalValue) ||
        s.scheduleIntervalUnit !== b.scheduleIntervalUnit;

      var msg = s.message;
      // 浮动 toast：固定在视口右上角，不随内容滚动，无需拉到底部查看
      var toastStyle = {
        position: "fixed",
        top: 16,
        right: 16,
        zIndex: 9999,
        maxWidth: 380,
        padding: "10px 34px 10px 14px",
        borderRadius: 8,
        fontSize: 13,
        lineHeight: 1.5,
        wordBreak: "break-all",
        boxShadow: "0 4px 16px rgba(0,0,0,0.14), 0 1px 4px rgba(0,0,0,0.08)",
        border: "1px solid",
        animation: "dsh-gist-toast-in 0.18s ease-out",
      };
      if (msg && msg.ok)
        toastStyle = Object.assign({}, toastStyle, {
          background: "var(--gmp-tint-moss)",
          color: "var(--gmp-moss)",
          borderColor: "var(--gmp-line-strong)",
        });
      else if (msg)
        toastStyle = Object.assign({}, toastStyle, {
          background: "var(--gmp-tint)",
          color: "var(--gmp-accent)",
          borderColor: "var(--gmp-line-strong)",
        });

      return React.createElement(
        "div",
        { className: "gmp-root", style: { padding: "14px 20px 20px", maxWidth: 640 } },
        // toast 滑入动画（仅本组件使用）
        React.createElement(
          "style",
          null,
          GMP_CSS + "\n@keyframes dsh-gist-toast-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:translateY(0)}}",
        ),
        React.createElement(
          "h2",
          {
            style: {
              margin: "0 0 4px",
              fontSize: 19,
              fontWeight: 700,
              display: "flex",
              alignItems: "center",
              gap: 8,
            },
          },
          "Gist 配置备份",
          s.version
            ? React.createElement(
                "span",
                {
                  title: "dsh-market-gist-autosync 插件版本",
                  style: {
                    fontSize: 11,
                    fontWeight: 400,
                    color: "var(--gmp-ink-3)",
                    background: "var(--gmp-chip)",
                    borderRadius: 10,
                    padding: "1px 8px",
                    lineHeight: "16px",
                  },
                },
                "v" + s.version,
              )
            : null,
        ),
        React.createElement(
          "p",
          { style: { margin: "0 0 8px", fontSize: 12, color: "var(--gmp-ink-3)" } },
          "备份当前 profile「" +
            s.activeProfile +
            "」的配置到私有 Gist，格式与插件市场（dshmarket）完全兼容、可互相恢复。",
        ),

        // ===== 备份设置 =====
        React.createElement(SectionTitle, { dirty: varsDirty }, "备份设置"),
        // Token 与 Gist ID、备份内容一起由底部「保存设置」提交（一个按钮管全部）
        React.createElement(
          "div",
          { style: { marginBottom: 12 } },
          React.createElement(
            "label",
            {
              style: {
                display: "block",
                fontSize: 12,
                color: "var(--gmp-ink-2)",
                marginBottom: 4,
              },
            },
            "Gist Token",
          ),
          React.createElement(
            "div",
            { style: { display: "flex", gap: 8, alignItems: "center" } },
            React.createElement("input", {
              type: "password",
              value: s.gistToken,
              placeholder: "ghp_...（需要 gist 权限）",
              onChange: function (e) {
                setState({ gistToken: e.target.value });
              },
              style: {
                flex: 1,
                boxSizing: "border-box",
                padding: "7px 10px",
                fontSize: 13,
                border: "1px solid var(--gmp-line-strong)",
                borderRadius: 6,
                background: "var(--gmp-card)",
                color: "var(--gmp-ink)",
              },
            }),
          ),
          React.createElement(
            "div",
            {
              style: {
                fontSize: 11,
                color: "var(--gmp-ink-3)",
                marginTop: 3,
                lineHeight: 1.6,
              },
            },
            s.envTokenSet
              ? "检测到环境变量 DSH_GITHUB_TOKEN 已设置 —— 将优先使用它，此处可留空"
              : React.createElement(
                  React.Fragment,
                  null,
                  "没有 Token？",
                  React.createElement(
                    "a",
                    {
                      href: "https://github.com/settings/tokens",
                      target: "_blank",
                      rel: "noreferrer",
                      style: { color: "var(--gmp-accent)", textDecoration: "none" },
                    },
                    "前往 GitHub 创建",
                  ),
                  "（勾 gist 权限），或用环境变量 DSH_GITHUB_TOKEN 代替。改完点「保存设置」生效。",
                ),
          ),
        ),
        React.createElement(Field, {
          label: "Gist ID 或 URL",
          value: s.gistId,
          placeholder:
            "留空则每次新建；填已有 gist id 或 https://gist.github.com/<user>/<id> 则更新它",
          onChange: function (v) {
            setState({ gistId: v });
          },
          hint: "新建成功后会自动把 gist id 存回这里",
        }),
        // 备份内容：一行说明 + 预览按钮。配置清单很长，塞进正文没人读得下去，
        // 所以只在需要时用弹窗列出来（按主要/次要分组）。
        React.createElement(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              gap: 8,
              margin: "0 0 10px",
            },
          },
          React.createElement(
            "span",
            {
              style: { flex: 1, fontSize: 11, color: "var(--gmp-ink-3)", lineHeight: 1.6 },
            },
            "备份 profile 里的配置文件，不含 node_modules、pnpm-lock.yaml、*.bak、*.tmp、符号链接与隐藏目录。",
          ),
          React.createElement(
            Button,
            { onClick: openPreview, disabled: s.busy, primary: false },
            "查看备份内容",
          ),
        ),
        // 排除清单不可配置：隐藏目录（含宿主的 .plugin-manager 安装日志）、
        // node_modules、pnpm-lock.yaml、*.bak、*.tmp、符号链接都不进备份，与
        // dshmarket 1.70.1+ 的遍历规则（含 d915bd1 的 .tmp 排除）一致，
        // 所以备份里没有需要用户再决定的项。

        // ===== 执行 =====
        React.createElement(SectionTitle, { dirty: schedDirty }, "执行"),
        React.createElement(Toggle, {
          label: "定时备份",
          value: s.scheduleEnabled,
          onChange: function (v) {
            setState({ scheduleEnabled: v });
          },
        }),
        s.scheduleEnabled
          ? React.createElement(
              "div",
              {
                style: {
                  fontSize: 11,
                  color: "var(--gmp-amber)",
                  background: "var(--gmp-tint-warn)",
                  border: "1px solid var(--gmp-line-strong)",
                  borderRadius: 6,
                  padding: "6px 10px",
                  margin: "0 0 10px",
                  lineHeight: 1.6,
                },
              },
              "⚠ 定时备份仅在 DSH 运行期间执行。DSH 关闭、退出或电脑休眠时不会备份，也不会补跑错过的周期。",
            )
          : null,
        React.createElement(
          "div",
          {
            style: {
              display: "flex",
              gap: 8,
              alignItems: "center",
              marginBottom: 12,
            },
          },
          React.createElement(
            "span",
            { style: { fontSize: 12, color: "var(--gmp-ink-2)" } },
            "每隔",
          ),
          React.createElement("input", {
            type: "number",
            min: "1",
            value: s.scheduleIntervalValue,
            onChange: function (e) {
              setState({ scheduleIntervalValue: e.target.value });
            },
            style: {
              width: 80,
              padding: "7px 10px",
              fontSize: 13,
              border: "1px solid var(--gmp-line-strong)",
              borderRadius: 6,
              boxSizing: "border-box",
            },
          }),
          React.createElement(
            "select",
            {
              value: s.scheduleIntervalUnit,
              onChange: function (e) {
                setState({ scheduleIntervalUnit: e.target.value });
              },
              style: {
                padding: "7px 10px",
                fontSize: 13,
                border: "1px solid var(--gmp-line-strong)",
                borderRadius: 6,
                background: "var(--gmp-card)",
              },
            },
            React.createElement("option", { value: "minute" }, "分钟"),
            React.createElement("option", { value: "hour" }, "小时"),
          ),
          React.createElement(
            "span",
            { style: { fontSize: 11, color: "var(--gmp-ink-3)" } },
            "执行一次",
          ),
        ),
        // 上次备份 + 下次预计：nextRunAt 由 host 随轮询刷新。
        // “上次备份”指最近一次成功备份——失败的尝试不算，否则一个失败的
        // 定时会让 UI 显示“上次备份：刚刚”，掩盖备份链实际已断。
        (function () {
          var lastOk =
            s.uploads && s.uploads.find(function (u) { return u.status !== "failed"; });
          var lastText = lastOk
            ? "上次备份：" + fmtAgo(lastOk.uploadedAt)
            : s.uploads && s.uploads.length > 0
              ? "上次成功备份：无"
              : "尚未备份";
          return React.createElement(
            "div",
            { style: { fontSize: 11, color: "var(--gmp-ink-3)", margin: "0 0 10px" } },
            lastText,
            s.scheduleEnabled
              ? s.nextRunAt
                ? " · 下次预计：" + fmtTime(new Date(s.nextRunAt).toISOString())
                : ""
              : " · 定时备份未开启",
          );
        })(),
        React.createElement(
          "div",
          { style: { marginTop: 4 } },
          React.createElement(
            Button,
            { onClick: save, disabled: s.busy, primary: false },
            "保存设置",
          ),
          React.createElement(
            Button,
            { onClick: test, disabled: s.busy, primary: false },
            "测试连接",
          ),
          React.createElement(
            Button,
            { onClick: backup, disabled: s.busy },
            "立即备份",
          ),
        ),
        React.createElement(
          "div",
          {
            style: {
              fontSize: 11,
              color: "var(--gmp-ink-3)",
              margin: "6px 0 0",
              lineHeight: 1.6,
            },
          },
          "「保存设置」一次保存上方全部项：Token、Gist ID、备份内容与定时设置。",
        ),
        // 备份建议：点「立即备份」后出现在这里，由用户决定接受或取消
        s.advisor && s.advisor.mode === "backup"
          ? React.createElement(AdvisorCard, {
              advice: s.advisor.advice,
              phase: s.advisor.phase,
              resultText: s.advisor.resultText,
              busy: s.busy,
              opener: advisorOpener.current,
              onAccept: acceptAdvisor,
              onCancel: cancelAdvisor,
              onDismiss: dismissAdvisor,
              onReplan: replanAdvisor,
            })
          : null,

        // ===== 恢复 =====
        React.createElement(SectionTitle, null, "恢复"),
        React.createElement(
          Hint,
          null,
          "兼容插件市场（dshmarket）的备份。合并恢复：package.json 与现有插件合并（不删除已装插件），其他配置文件覆盖。重启后生效。",
        ),
        React.createElement(
          "div",
          { style: { display: "flex", gap: 8, alignItems: "center" } },
          React.createElement("input", {
            type: "text",
            value: s.restoreGist,
            placeholder: "Gist id 或 URL（留空用上方已保存的 Gist ID）",
            onChange: function (e) {
              setState({ restoreGist: e.target.value });
            },
            style: {
              flex: 1,
              padding: "7px 10px",
              fontSize: 13,
              border: "1px solid var(--gmp-line-strong)",
              borderRadius: 6,
              boxSizing: "border-box",
            },
          }),
          React.createElement(
            Button,
            {
              onClick: function () {
                restore(s.restoreGist);
              },
              disabled: s.busy,
              primary: false,
            },
            "恢复",
          ),
        ),
        // 恢复流程都收进弹窗，主页面只留一条状态条；点「查看详情」回到弹窗
        s.progress && (s.progress.active || s.progress.done)
          ? React.createElement(RestoreStatusStrip, {
              progress: s.progress,
              now: s.tickAt,
              onOpen: function () {
                advisorOpener.current = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
                setState({ restoreDialogOpen: true });
              },
            })
          : null,
        s.restoreDialogOpen && ((s.advisor && s.advisor.mode === "restore") || (s.progress && (s.progress.active || s.progress.done)))
          ? React.createElement(RestoreDialog, {
              advisor: s.advisor && s.advisor.mode === "restore" ? s.advisor : null,
              progress: s.progress,
              now: s.tickAt,
              notePolicy: s.notePolicy,
              policyPending: s.policyPending,
              busy: s.busy,
              opener: advisorOpener.current,
              onAccept: acceptAdvisor,
              onCancel: cancelAdvisor,
              onReplan: replanAdvisor,
              onNotePolicyChange: changeNotePolicy,
              onClose: dismissAdvisor,
            })
          : null,

        // ===== 未恢复插件（missing.json）=====
        s.missing && s.missing.length > 0
          ? React.createElement(
              "div",
              {
                style: {
                  border: "1px solid var(--gmp-line-strong)",
                  borderRadius: 8,
                  padding: "12px 14px",
                  margin: "20px 0 0",
                  background: "var(--gmp-card)",
                },
              },
              React.createElement(
                "div",
                {
                  style: {
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 6,
                  },
                },
                React.createElement(
                  "span",
                  { style: { fontSize: 13, fontWeight: 600, color: "var(--gmp-ink-2)" } },
                  "未恢复插件（" + s.missing.length + "）",
                ),
                React.createElement(
                  "button",
                  {
                    onClick: function () { dismissMissing(null); },
                    style: {
                      border: "none",
                      background: "none",
                      cursor: "pointer",
                      fontSize: 12,
                      color: "var(--gmp-ink-3)",
                      padding: 2,
                    },
                    title: "全部标记为已处理（不再提示）",
                  },
                  "全部忽略",
                ),
              ),
              React.createElement(
                "p",
                {
                  style: {
                    fontSize: 12,
                    color: "var(--gmp-ink-3)",
                    margin: "0 0 8px",
                  },
                },
                "这些插件没跟着备份来到这台机器。点「装回」会从 registry 按包名拉最新生产版：latest 与本机 DSH 兼容就装 latest，否则装最新兼容版；没发布到 npm 的只能手动发版或拷贝源码。",
              ),
              React.createElement(
                "div",
                null,
                s.missing.map(function (m) {
                  return React.createElement(
                    "div",
                    {
                      key: m.name,
                      style: {
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        padding: "6px 0",
                        borderBottom: "1px solid var(--gmp-line)",
                        fontSize: 12,
                      },
                    },
                    React.createElement(
                      "div",
                      { style: { minWidth: 0, flex: 1 } },
                      React.createElement(
                        "div",
                        {
                          style: {
                            color: "var(--gmp-ink-2)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          },
                          title: m.spec ? m.name + "（" + m.spec + "）" : m.name,
                        },
                        m.name,
                      ),
                      React.createElement(
                        "div",
                        { style: { color: "var(--gmp-ink-3)", fontSize: 11 } },
                        m.reason || "",
                      ),
                    ),
                    React.createElement(
                      "div",
                      { style: { display: "flex", gap: 6, flexShrink: 0 } },
                      React.createElement(
                        "button",
                        {
                          disabled: s.missingBusy,
                          onClick: function () { installMissing([m.name]); },
                          style: {
                            border: "1px solid var(--gmp-line-strong)",
                            borderRadius: 6,
                            padding: "2px 10px",
                            fontSize: 12,
                            background: "var(--gmp-card)",
                            color: "var(--gmp-accent)",
                            cursor: s.missingBusy ? "wait" : "pointer",
                          },
                        },
                        s.missingBusy ? "装回中…" : "装回",
                      ),
                      React.createElement(
                        "button",
                        {
                          onClick: function () { dismissMissing([m.name]); },
                          style: {
                            border: "none",
                            background: "none",
                            cursor: "pointer",
                            fontSize: 12,
                            color: "var(--gmp-ink-3)",
                            padding: "2px 4px",
                          },
                          title: "标记为已处理（不再提示）",
                        },
                        "忽略",
                      ),
                    ),
                  );
                }),
              ),
              React.createElement(
                "button",
                {
                  disabled: s.missingBusy,
                  onClick: function () { installMissing(null); },
                  style: {
                    marginTop: 10,
                    width: "100%",
                    border: "1px solid var(--gmp-line-strong)",
                    borderRadius: 6,
                    padding: "6px 12px",
                    fontSize: 12,
                    background: "var(--gmp-card)",
                    color: "var(--gmp-accent)",
                    cursor: s.missingBusy ? "wait" : "pointer",
                  },
                },
                s.missingBusy ? "装回中…" : "一键全部装回",
              ),
            )
          : null,

        // ===== 上传记录 =====
        React.createElement(
          "div",
          {
            style: {
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              margin: "20px 0 8px",
            },
          },
          React.createElement(
            "span",
            { style: { fontSize: 13, fontWeight: 600, color: "var(--gmp-ink-2)" } },
            "上传记录",
          ),
          s.uploads && s.uploads.length > 0
            ? React.createElement(
                "button",
                {
                  onClick: clearUploads,
                  style: {
                    border: "1px solid var(--gmp-line-strong)",
                    borderRadius: 6,
                    padding: "2px 10px",
                    fontSize: 12,
                    background: "var(--gmp-card)",
                    color: "var(--gmp-accent)",
                    cursor: "pointer",
                  },
                },
                "清空记录",
              )
            : null,
        ),
        s.uploads && s.uploads.length > 0
          ? React.createElement(
              "div",
              {
                style: {
                  border: "1px solid var(--gmp-line-strong)",
                  borderRadius: 8,
                  overflow: "hidden",
                },
              },
              // 表头与数据行同处一个滚动容器：sticky 表头 + 同一 grid 模板，
              // 滚动条出现时两者列宽依然对齐（表头不再单独占一行宽）
              React.createElement(
                "div",
                { style: { maxHeight: 240, overflowY: "auto" } },
                // 表头（sticky 固定在滚动区顶部）
                React.createElement(
                  "div",
                  {
                    style: {
                      display: "grid",
                      gridTemplateColumns: "1fr 64px 84px 140px 56px 64px",
                      gap: 8,
                      padding: "6px 12px",
                      fontSize: 11,
                      color: "var(--gmp-ink-3)",
                      background: "var(--gmp-bar)",
                      borderBottom: "1px solid var(--gmp-line-strong)",
                      position: "sticky",
                      top: 0,
                      zIndex: 1,
                    },
                  },
                  React.createElement("span", null, "Gist ID"),
                  React.createElement("span", null, "执行方式"),
                  React.createElement("span", null, "设备"),
                  React.createElement("span", null, "上传时间"),
                  React.createElement("span", null, "状态"),
                  React.createElement(
                    "span",
                    { style: { textAlign: "right" } },
                    "大小",
                  ),
                ),
                s.uploads.map(function (u, idx) {
                  var isFailed = u.status === "failed";
                  var isNew = u.status === "new";
                  var badgeStyle = {
                    display: "inline-block",
                    padding: "1px 7px",
                    borderRadius: 10,
                    fontSize: 11,
                    lineHeight: "16px",
                    background: isFailed
                      ? "var(--gmp-tint)"
                      : isNew
                        ? "var(--gmp-tint)"
                        : "var(--gmp-chip)",
                    color: isFailed
                      ? "var(--gmp-accent)"
                      : isNew
                        ? "var(--gmp-accent)"
                        : "var(--gmp-ink-2)",
                  };
                  var badgeText = isFailed ? "失败" : isNew ? "新建" : "更新";
                  // 执行方式：定时器触发 or 手动点击；旧记录无 source 字段 → "-"
                  var srcLabel =
                    u.source === "scheduled"
                      ? "定时"
                      : u.source === "manual"
                        ? "手动"
                        : "-";
                  var srcStyle = {
                    display: "inline-block",
                    padding: "1px 6px",
                    borderRadius: 10,
                    fontSize: 11,
                    lineHeight: "16px",
                    background:
                      u.source === "scheduled"
                        ? "var(--gmp-tint)"
                        : u.source === "manual"
                          ? "var(--gmp-tint-warn)"
                          : "var(--gmp-chip)",
                    color:
                      u.source === "scheduled"
                        ? "var(--gmp-accent)"
                        : u.source === "manual"
                          ? "var(--gmp-amber)"
                          : "var(--gmp-ink-2)",
                  };
                  return React.createElement(
                    "div",
                    {
                      key: (u.uploadedAt || "") + idx,
                      style: {
                        display: "grid",
                        gridTemplateColumns: "1fr 64px 84px 140px 56px 64px",
                        gap: 8,
                        padding: "7px 12px",
                        borderTop: "1px solid var(--gmp-chip)",
                        fontSize: 12,
                        alignItems: "center",
                      },
                    },
                    React.createElement(
                      "a",
                      {
                        href: "https://gist.github.com/" + u.gistId,
                        target: "_blank",
                        rel: "noreferrer",
                        style: {
                          color: "var(--gmp-accent)",
                          textDecoration: "none",
                          fontFamily: "monospace",
                          fontSize: 11,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        },
                        title: u.gistId,
                      },
                      u.gistId,
                    ),
                    React.createElement("span", { style: srcStyle }, srcLabel),
                    React.createElement(
                      "span",
                      {
                        style: {
                          color: "var(--gmp-ink-2)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        },
                        title: u.deviceName,
                      },
                      u.deviceName || "-",
                    ),
                    React.createElement(
                      "span",
                      { style: { color: "var(--gmp-ink-3)", fontSize: 11 } },
                      fmtTime(u.uploadedAt),
                    ),
                    React.createElement(
                      "span",
                      { style: badgeStyle, title: isFailed ? u.error || "" : "" },
                      badgeText,
                    ),
                    React.createElement(
                      "span",
                      { style: { color: "var(--gmp-ink-3)", textAlign: "right" } },
                      isFailed ? "-" : fmtBytes(u.bytes),
                    ),
                  );
                }),
              ),
            )
          : React.createElement(Hint, null, "暂无上传记录"),

        // 浮动 toast 提示（右上角，自动消失，可手动关闭）
        msg
          ? React.createElement(
              "div",
              { style: toastStyle },
              msg.text,
              React.createElement(
                "button",
                {
                  type: "button",
                  onClick: dismissMessage,
                  title: "关闭",
                  style: {
                    position: "absolute",
                    top: 6,
                    right: 8,
                    border: "none",
                    background: "none",
                    cursor: "pointer",
                    fontSize: 14,
                    lineHeight: 1,
                    color: "inherit",
                    opacity: 0.6,
                    padding: 2,
                  },
                },
                "✕",
              ),
            )
          : null,

        // 备份内容预览弹窗（挂在树尾，覆盖层自身 fixed 定位）
        s.previewOpen && s.preview
          ? React.createElement(PreviewDialog, {
              preview: s.preview,
              limitBytes: s.previewLimit,
              onClose: closePreview,
            })
          : null,

      );
    }

    // -- plugin entry -----------------------------------------------------------
    var name = "dsh-market-gist-autosync";
    var inject = ["slots"];

    function apply(ctx) {
      ctx.slots.inject("settings.section", function () {
        return ctx.slots.register(
          {
            name: "settings.section",
            id: "gist-backup",
            order: 41,
            label: function () {
              return "Gist 备份";
            },
          },
          function () {
            return React.createElement(GistBackupSection);
          },
        );
      });
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
});
