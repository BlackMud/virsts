import {
  DEFAULT_RENDER_SETTINGS,
  normalizeRenderSettings,
  type RenderSettings,
} from "../demo/renderSettings";

type NumericSettingKey =
  | "bloomThreshold"
  | "bloomStrength"
  | "bloomRadius"
  | "exposure"
  | "directionalLightIntensity"
  | "ambientIntensity"
  | "shadowBias";

type BooleanSettingKey =
  | "bloomEnabled"
  | "shadowsEnabled"
  | "spotShadowEnabled"
  | "sortOpaqueBatches";

interface NumericConfig {
  key: NumericSettingKey;
  label: string;
  min: number;
  max: number;
  step: number;
  decimals: number;
}

const STYLE_ID = "render-settings-panel-style";

const PANEL_STYLE = `
.render-settings-panel {
  position: fixed;
  top: 66px;
  right: 16px;
  z-index: 120;
  width: min(300px, calc(100vw - 32px));
  max-height: calc(100vh - 86px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  border: 1px solid rgba(148, 180, 220, 0.22);
  border-radius: 14px;
  background: linear-gradient(180deg, rgba(21, 27, 38, 0.95), rgba(11, 15, 23, 0.93));
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  color: #e7edf6;
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
}
.render-settings-panel.is-collapsed { width: auto; min-width: 148px; }
.render-settings-panel.is-collapsed .render-settings-body { display: none; }
.render-settings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 12px 10px 14px;
}
.render-settings-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.render-settings-title::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #6cb6ff;
  box-shadow: 0 0 12px rgba(108, 182, 255, 0.9);
}
.render-settings-collapse {
  border: none;
  border-radius: 6px;
  padding: 4px 8px;
  background: rgba(255, 255, 255, 0.06);
  color: #b9c8db;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.render-settings-collapse:hover { background: rgba(108, 182, 255, 0.16); color: #fff; }
.render-settings-body {
  overflow-y: auto;
  padding: 0 12px 12px;
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 180, 220, 0.35) transparent;
}
.render-settings-intro {
  margin: -2px 0 6px;
  color: #8294aa;
  font-size: 11px;
}
.render-settings-group {
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  padding: 7px 0 3px;
}
.render-settings-group > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  list-style: none;
  padding: 2px 0;
  color: #cbd8e8;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
}
.render-settings-group > summary::-webkit-details-marker { display: none; }
.render-settings-group > summary::after {
  content: "\\25B8";
  display: inline-block;
  color: #7f95af;
  font-size: 11px;
  transition: transform 0.16s ease;
}
.render-settings-group[open] > summary::after { transform: rotate(90deg); }
.render-settings-group-body {
  display: grid;
  gap: 9px;
  padding: 7px 0 5px;
}
.render-setting-row { display: grid; gap: 4px; }
.render-setting-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  color: #c4d0e0;
  font-size: 12px;
}
.render-setting-value {
  min-width: 42px;
  padding: 1px 6px;
  border: 1px solid rgba(108, 182, 255, 0.18);
  border-radius: 6px;
  background: rgba(108, 182, 255, 0.1);
  color: #8fc7ff;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.render-settings-panel input[type="range"] {
  width: 100%;
  height: 16px;
  margin: 0;
  accent-color: #6cb6ff;
  cursor: pointer;
}
.render-settings-panel input[type="range"]:disabled { opacity: 0.4; cursor: not-allowed; }
.render-setting-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: #c4d0e0;
  font-size: 12px;
  cursor: pointer;
}
.render-setting-toggle input {
  width: 16px;
  height: 16px;
  accent-color: #6cb6ff;
  cursor: pointer;
}
.render-settings-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.render-settings-reset {
  border: 1px solid rgba(148, 180, 220, 0.28);
  border-radius: 8px;
  padding: 6px 10px;
  background: rgba(148, 180, 220, 0.08);
  color: #dce9f9;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.render-settings-reset:hover { background: rgba(108, 182, 255, 0.16); border-color: rgba(108, 182, 255, 0.45); }
.render-settings-note { color: #7f91a8; font-size: 10px; text-align: right; }
@media (max-width: 640px) {
  .render-settings-panel { top: 60px; right: 8px; width: min(280px, calc(100vw - 16px)); max-height: calc(100vh - 72px); }
}
`;

const BLOOM_SLIDERS: NumericConfig[] = [
  {
    key: "bloomThreshold",
    label: "亮部阈值",
    min: 0,
    max: 4,
    step: 0.05,
    decimals: 2,
  },
  {
    key: "bloomStrength",
    label: "泛光强度",
    min: 0,
    max: 2,
    step: 0.01,
    decimals: 2,
  },
  {
    key: "bloomRadius",
    label: "模糊半径",
    min: 0,
    max: 3,
    step: 0.05,
    decimals: 2,
  },
];

const LIGHT_SLIDERS: NumericConfig[] = [
  {
    key: "directionalLightIntensity",
    label: "平行光强度",
    min: 0,
    max: 5,
    step: 0.05,
    decimals: 2,
  },
  {
    key: "ambientIntensity",
    label: "环境光强度",
    min: 0,
    max: 2,
    step: 0.02,
    decimals: 2,
  },
];

export class RenderSettingsPanel {
  public readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly collapseButton: HTMLButtonElement;
  private readonly inputs = new Map<keyof RenderSettings, HTMLInputElement>();
  private readonly numericConfigs = new Map<NumericSettingKey, NumericConfig>();
  private readonly outputs = new Map<NumericSettingKey, HTMLOutputElement>();
  private readonly listeners = new Set<(settings: RenderSettings) => void>();
  private settings: RenderSettings;
  private collapsed = false;

  constructor(initial: unknown = DEFAULT_RENDER_SETTINGS) {
    this.settings = normalizeRenderSettings(initial);
    this.ensureStyles();

    const root = document.createElement("aside");
    root.id = "render-settings-panel";
    root.className = "render-settings-panel";
    root.setAttribute("aria-label", "渲染参数");

    const header = document.createElement("div");
    header.className = "render-settings-header";
    const title = document.createElement("h2");
    title.className = "render-settings-title";
    title.textContent = "渲染参数";
    this.collapseButton = document.createElement("button");
    this.collapseButton.type = "button";
    this.collapseButton.className = "render-settings-collapse";
    this.collapseButton.dataset.action = "toggle-panel";
    this.collapseButton.setAttribute("aria-controls", "render-settings-body");
    this.collapseButton.setAttribute("aria-expanded", "true");
    this.collapseButton.title = "折叠 / 展开渲染参数面板";
    header.append(title, this.collapseButton);

    this.body = document.createElement("div");
    this.body.id = "render-settings-body";
    this.body.className = "render-settings-body";
    const intro = document.createElement("p");
    intro.className = "render-settings-intro";
    intro.textContent = "拖动滑块或切换开关，当前画面实时更新。";
    this.body.appendChild(intro);

    this.addGroup("Bloom 后处理", (groupBody) => {
      this.addToggle(groupBody, "bloomEnabled", "启用 Bloom");
      for (const config of BLOOM_SLIDERS) this.addSlider(groupBody, config);
    });
    this.addGroup("色调映射", (groupBody) => {
      this.addSlider(groupBody, {
        key: "exposure",
        label: "曝光",
        min: 0.25,
        max: 3,
        step: 0.05,
        decimals: 2,
      });
    });
    this.addGroup("光照", (groupBody) => {
      for (const config of LIGHT_SLIDERS) this.addSlider(groupBody, config);
    });
    this.addGroup("阴影", (groupBody) => {
      this.addToggle(groupBody, "shadowsEnabled", "启用平行光阴影");
      this.addToggle(groupBody, "spotShadowEnabled", "启用聚光灯阴影");
      this.addSlider(groupBody, {
        key: "shadowBias",
        label: "深度偏移 Bias",
        min: 0,
        max: 1,
        step: 0.01,
        decimals: 2,
      });
    });
    this.addGroup("渲染选项", (groupBody) => {
      this.addToggle(groupBody, "sortOpaqueBatches", "不透明批次排序");
    });

    const footer = document.createElement("div");
    footer.className = "render-settings-footer";
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "render-settings-reset";
    reset.dataset.action = "reset";
    reset.textContent = "恢复默认";
    const note = document.createElement("span");
    note.className = "render-settings-note";
    note.textContent = "实时应用";
    footer.append(reset, note);
    this.body.appendChild(footer);

    root.append(header, this.body);
    this.element = root;

    this.collapseButton.addEventListener("click", () => {
      this.setCollapsed(!this.collapsed);
    });
    reset.addEventListener("click", () => {
      this.settings = normalizeRenderSettings(DEFAULT_RENDER_SETTINGS);
      this.sync();
      this.emit();
    });

    this.sync();
  }

  public onChange(listener: (settings: RenderSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 用 Worker 回传的快照静默刷新 UI（不触发 onChange）。 */
  public setSettings(input: unknown): void {
    this.settings = normalizeRenderSettings(input);
    this.sync();
  }

  public setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.element.classList.toggle("is-collapsed", collapsed);
    this.body.hidden = collapsed;
    this.collapseButton.textContent = collapsed ? "展开" : "收起";
    this.collapseButton.setAttribute("aria-expanded", String(!collapsed));
  }

  private ensureStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = PANEL_STYLE;
    document.head.appendChild(style);
  }

  private addGroup(
    titleText: string,
    build: (body: HTMLElement) => void,
  ): void {
    const group = document.createElement("details");
    group.className = "render-settings-group";
    group.dataset.category = titleText;
    group.open = true;
    const summary = document.createElement("summary");
    summary.textContent = titleText;
    const groupBody = document.createElement("div");
    groupBody.className = "render-settings-group-body";
    group.append(summary, groupBody);
    this.body.appendChild(group);
    build(groupBody);
  }

  private addToggle(
    parent: HTMLElement,
    key: BooleanSettingKey,
    labelText: string,
  ): void {
    const label = document.createElement("label");
    label.className = "render-setting-toggle";
    label.htmlFor = `rs-${key}`;
    const text = document.createElement("span");
    text.textContent = labelText;
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = `rs-${key}`;
    input.dataset.setting = key;
    input.addEventListener("change", () => {
      this.settings = { ...this.settings, [key]: input.checked };
      this.sync();
      this.emit();
    });
    label.append(text, input);
    parent.appendChild(label);
    this.inputs.set(key, input);
  }

  private addSlider(parent: HTMLElement, config: NumericConfig): void {
    this.numericConfigs.set(config.key, config);
    const row = document.createElement("div");
    row.className = "render-setting-row";
    const head = document.createElement("div");
    head.className = "render-setting-head";
    const label = document.createElement("label");
    label.htmlFor = `rs-${config.key}`;
    label.textContent = config.label;
    label.title = config.key;
    const output = document.createElement("output");
    output.htmlFor = `rs-${config.key}`;
    output.className = "render-setting-value";
    output.dataset.output = config.key;
    head.append(label, output);

    const input = document.createElement("input");
    input.type = "range";
    input.id = `rs-${config.key}`;
    input.dataset.setting = config.key;
    input.min = String(config.min);
    input.max = String(config.max);
    input.step = String(config.step);
    input.addEventListener("input", () => {
      this.settings = {
        ...this.settings,
        [config.key]: Number(input.value),
      };
      this.sync();
      this.emit();
    });

    row.append(head, input);
    parent.appendChild(row);
    this.inputs.set(config.key, input);
    this.outputs.set(config.key, output);
  }

  private sync(): void {
    for (const [key, input] of this.inputs) {
      const value = this.settings[key];
      if (typeof value === "boolean") {
        input.checked = value;
      } else {
        input.value = String(value);
        const config = this.numericConfigs.get(key as NumericSettingKey);
        const output = this.outputs.get(key as NumericSettingKey);
        if (config && output)
          output.textContent = value.toFixed(config.decimals);
      }
    }
    const disableBloom = !this.settings.bloomEnabled;
    for (const key of [
      "bloomThreshold",
      "bloomStrength",
      "bloomRadius",
    ] as const) {
      const input = this.inputs.get(key);
      if (input) input.disabled = disableBloom;
    }
    const shadowBias = this.inputs.get("shadowBias");
    if (shadowBias) shadowBias.disabled = !this.settings.shadowsEnabled;
  }

  private emit(): void {
    const snapshot = { ...this.settings };
    for (const listener of this.listeners) listener(snapshot);
  }
}
